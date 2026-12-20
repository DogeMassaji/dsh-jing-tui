import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { zstdDecompress } from 'node:zlib'

/** Artifact names owned by the JSONL session store. */
export const SESSION_LOG_ZSTD = 'session.v4.jsonl.zstd'
export const SESSION_LOG_PLAIN = 'session.v4.jsonl'
export const SESSION_LOCK = 'session.lock'

const QUARANTINE_ROOT = '.prune-quarantine'
const QUARANTINE_UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const QUARANTINE_ENTRY = new RegExp(`^(.+)-${QUARANTINE_UUID}$`, 'u')

/** Why a session directory is not a deletion candidate. */
export type PruneSkipReason =
  | 'subagent'
  | 'cwd-mismatch'
  | 'id-mismatch'
  | 'no-log'
  | 'extra-files'
  | 'named'
  | 'has-messages'
  | 'has-turns'
  | 'has-events'
  | 'locked'
  | 'lock-unknown'
  | 'unreadable'
  | 'outside-root'
  | 'remove-failed'

/** Immutable metadata a scan reads from the log's first line. */
export interface PruneSessionHeader {
  id: string
  cwd?: string
  origin?: string
  createdAt?: number
}

/** The two facts a scan needs: who the session is and what it recorded. */
export interface PruneSessionLog {
  header: PruneSessionHeader
  /** Event `type` values in log order, header excluded. */
  eventTypes: readonly string[]
}

/** A zero-turn, unnamed session that may be deleted. */
export interface PruneCandidate {
  id: string
  dir: string
  /** Encoded workspace directory name under the session root. */
  workspace: string
  cwd?: string
  createdAt?: number
  bytes: number
}

export interface PruneSkip {
  dir: string
  id?: string
  reason: PruneSkipReason
  detail?: string
}

export interface PruneScanResult {
  candidates: PruneCandidate[]
  skipped: PruneSkip[]
  /** Quarantine residuals restored during startup recovery. */
  recovered: string[]
}

export interface PruneScanOptions {
  /** Session root, normally `$DSH_HOME/sessions`. */
  root: string
  /** Only sessions whose header cwd resolves here; ignored when `all`. */
  cwd?: string
  all?: boolean
  /**
   * Inspect only this session id. Other directory entries are skipped before
   * their logs are read, which keeps a single-session reclaim cheap.
   */
  sessionId?: string
  /**
   * Writer-lock probe: true means held, false free, undefined cannot tell.
   * Defaults to a POSIX `flock(1)` probe.
   */
  probeLock?: (lockPath: string) => Promise<boolean | undefined>
  /** Log reader; injectable so tests can feed event types without zstd. */
  readLog?: (path: string) => Promise<PruneSessionLog>
}

export interface PruneRemoveOptions {
  root: string
  probeLock?: (lockPath: string) => Promise<boolean | undefined>
  readLog?: (path: string) => Promise<PruneSessionLog>
  removeDir?: (dir: string) => Promise<void>
}

export interface PruneRemoveResult {
  removed: string[]
  skipped: PruneSkip[]
  /** Quarantine residuals restored during startup recovery. */
  recovered: string[]
}

import { emptinessOf } from '../../core/session/empty-session.js'

export { emptinessOf } from '../../core/session/empty-session.js'

interface DirectoryIdentity {
  readonly dev: number
  readonly ino: number
}

interface QuarantineRecovery {
  readonly recovered: string[]
  readonly skipped: PruneSkip[]
}

interface InspectSuccess {
  readonly ok: true
  readonly realDir: string
  readonly identity: DirectoryIdentity
}

interface InspectFailure {
  readonly ok: false
  readonly skip: PruneSkip
}

type InspectResult = InspectSuccess | InspectFailure

interface PreparedPath {
  readonly ok: boolean
  readonly path?: string
  readonly detail?: string
}

function isEnoent(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === 'ENOENT'
}

function isEexist(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === 'EEXIST'
}

function isSafePathComponent(name: string): boolean {
  return (
    name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\') && !name.includes('\0')
  )
}

function parseQuarantineEntryName(name: string): string | undefined {
  const match = QUARANTINE_ENTRY.exec(name)
  const id = match?.[1]
  return id !== undefined && isSafePathComponent(id) ? id : undefined
}

function sameIdentity(left: DirectoryIdentity, right: DirectoryIdentity): boolean {
  if (left.ino !== 0 || right.ino !== 0) return left.dev === right.dev && left.ino === right.ino
  return true
}

async function readIdentity(path: string): Promise<DirectoryIdentity | undefined> {
  try {
    const stats = await stat(path)
    if (!stats.isDirectory()) return undefined
    return { dev: stats.dev, ino: stats.ino }
  } catch {
    return undefined
  }
}

async function quarantineWorkspaceReal(quarantineRootReal: string, workspaceName: string): Promise<PreparedPath> {
  if (!isSafePathComponent(workspaceName)) return { ok: false, detail: 'workspace name is not a safe path component' }
  const workspacePath = join(quarantineRootReal, workspaceName)
  let existing: Awaited<ReturnType<typeof lstat>>
  try {
    existing = await lstat(workspacePath)
  } catch (error) {
    if (!isEnoent(error)) return { ok: false, detail: errorMessage(error) }
    try {
      await mkdir(workspacePath)
    } catch (mkdirError) {
      if (!isEexist(mkdirError)) return { ok: false, detail: errorMessage(mkdirError) }
    }
    try {
      existing = await lstat(workspacePath)
    } catch (statError) {
      return { ok: false, detail: errorMessage(statError) }
    }
  }
  if (existing.isSymbolicLink() || !existing.isDirectory()) {
    return { ok: false, detail: 'quarantine workspace is not a safe directory' }
  }
  try {
    const resolved = await realpath(workspacePath)
    if (dirname(resolved) !== quarantineRootReal || basename(resolved) !== workspaceName) {
      return { ok: false, detail: 'quarantine workspace is outside the session root' }
    }
    return { ok: true, path: resolved }
  } catch (error) {
    return { ok: false, detail: errorMessage(error) }
  }
}

async function cleanupQuarantineWorkspace(workspacePath: string): Promise<void> {
  try {
    if ((await readdir(workspacePath)).length === 0) await rmdir(workspacePath)
  } catch {
    // An empty leftover directory is harmless and retried by recovery.
  }
}

/**
 * Recover leftovers in `.prune-quarantine` after a crash between rename and
 * delete. Only well-formed quarantine directories inside the quarantine root
 * are restored to their original path when that path is free; anything
 * suspicious is left untouched and reported.
 */
async function recoverQuarantine(rootReal: string): Promise<QuarantineRecovery> {
  const recovered: string[] = []
  const skipped: PruneSkip[] = []
  const quarantineRoot = join(rootReal, QUARANTINE_ROOT)
  let rootStat: Awaited<ReturnType<typeof lstat>>
  try {
    rootStat = await lstat(quarantineRoot)
  } catch (error) {
    if (isEnoent(error)) return { recovered, skipped }
    skipped.push({ dir: quarantineRoot, reason: 'remove-failed', detail: errorMessage(error) })
    return { recovered, skipped }
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    skipped.push({
      dir: quarantineRoot,
      reason: 'remove-failed',
      detail: 'quarantine root is not a safe directory',
    })
    return { recovered, skipped }
  }
  let quarantineRootReal: string
  try {
    quarantineRootReal = await realpath(quarantineRoot)
  } catch (error) {
    skipped.push({ dir: quarantineRoot, reason: 'remove-failed', detail: errorMessage(error) })
    return { recovered, skipped }
  }
  if (dirname(quarantineRootReal) !== rootReal || basename(quarantineRootReal) !== QUARANTINE_ROOT) {
    skipped.push({
      dir: quarantineRoot,
      reason: 'remove-failed',
      detail: 'quarantine root is outside the session root',
    })
    return { recovered, skipped }
  }
  let workspaces: Dirent[]
  try {
    workspaces = await readdir(quarantineRootReal, { withFileTypes: true })
  } catch (error) {
    skipped.push({ dir: quarantineRoot, reason: 'remove-failed', detail: errorMessage(error) })
    return { recovered, skipped }
  }
  for (const workspaceEntry of workspaces) {
    const workspacePath = join(quarantineRootReal, workspaceEntry.name)
    if (!isSafePathComponent(workspaceEntry.name)) {
      skipped.push({
        dir: workspacePath,
        reason: 'remove-failed',
        detail: 'quarantine entry has an unsafe name',
      })
      continue
    }
    let workspaceStat: Awaited<ReturnType<typeof lstat>>
    try {
      workspaceStat = await lstat(workspacePath)
    } catch (error) {
      skipped.push({ dir: workspacePath, reason: 'remove-failed', detail: errorMessage(error) })
      continue
    }
    if (workspaceStat.isSymbolicLink() || !workspaceStat.isDirectory()) {
      skipped.push({
        dir: workspacePath,
        reason: 'remove-failed',
        detail: 'quarantine workspace is not a safe directory',
      })
      continue
    }
    let workspaceReal: string
    try {
      workspaceReal = await realpath(workspacePath)
    } catch (error) {
      skipped.push({ dir: workspacePath, reason: 'remove-failed', detail: errorMessage(error) })
      continue
    }
    if (dirname(workspaceReal) !== quarantineRootReal || basename(workspaceReal) !== workspaceEntry.name) {
      skipped.push({
        dir: workspacePath,
        reason: 'remove-failed',
        detail: 'quarantine workspace is outside the quarantine root',
      })
      continue
    }
    let entries: Dirent[]
    try {
      entries = await readdir(workspaceReal, { withFileTypes: true })
    } catch (error) {
      skipped.push({ dir: workspaceReal, reason: 'remove-failed', detail: errorMessage(error) })
      continue
    }
    for (const entry of entries) {
      const entryPath = join(workspaceReal, entry.name)
      let entryStat: Awaited<ReturnType<typeof lstat>>
      try {
        entryStat = await lstat(entryPath)
      } catch (error) {
        skipped.push({ dir: entryPath, reason: 'remove-failed', detail: errorMessage(error) })
        continue
      }
      if (entryStat.isSymbolicLink() || !entryStat.isDirectory()) {
        skipped.push({
          dir: entryPath,
          reason: 'remove-failed',
          detail: 'quarantine entry is not a safe directory',
        })
        continue
      }
      const id = parseQuarantineEntryName(entry.name)
      if (id === undefined) {
        skipped.push({
          dir: entryPath,
          reason: 'remove-failed',
          detail: 'quarantine entry has an unrecognized name',
        })
        continue
      }
      const targetWorkspace = join(rootReal, workspaceEntry.name)
      let targetWorkspaceStat: Awaited<ReturnType<typeof lstat>> | undefined
      try {
        targetWorkspaceStat = await lstat(targetWorkspace)
      } catch (error) {
        if (!isEnoent(error)) {
          skipped.push({ dir: entryPath, id, reason: 'remove-failed', detail: errorMessage(error) })
          continue
        }
      }
      if (targetWorkspaceStat === undefined) {
        try {
          await mkdir(targetWorkspace)
          targetWorkspaceStat = await lstat(targetWorkspace)
        } catch (error) {
          skipped.push({ dir: entryPath, id, reason: 'remove-failed', detail: errorMessage(error) })
          continue
        }
      }
      if (targetWorkspaceStat.isSymbolicLink() || !targetWorkspaceStat.isDirectory()) {
        skipped.push({
          dir: entryPath,
          id,
          reason: 'remove-failed',
          detail: 'original workspace path is not a safe directory',
        })
        continue
      }
      try {
        const targetWorkspaceReal = await realpath(targetWorkspace)
        if (dirname(targetWorkspaceReal) !== rootReal || basename(targetWorkspaceReal) !== workspaceEntry.name) {
          skipped.push({
            dir: entryPath,
            id,
            reason: 'remove-failed',
            detail: 'original workspace path is outside the session root',
          })
          continue
        }
      } catch (error) {
        skipped.push({ dir: entryPath, id, reason: 'remove-failed', detail: errorMessage(error) })
        continue
      }
      const target = join(targetWorkspace, id)
      try {
        await lstat(target)
        skipped.push({
          dir: entryPath,
          id,
          reason: 'remove-failed',
          detail: `original session path already exists; left at ${entryPath}`,
        })
        continue
      } catch (error) {
        if (!isEnoent(error)) {
          skipped.push({ dir: entryPath, id, reason: 'remove-failed', detail: errorMessage(error) })
          continue
        }
      }
      try {
        await rename(entryPath, target)
        recovered.push(target)
      } catch (error) {
        skipped.push({
          dir: entryPath,
          id,
          reason: 'remove-failed',
          detail: `could not restore quarantine entry: ${errorMessage(error)}`,
        })
      }
    }
    await cleanupQuarantineWorkspace(workspaceReal)
  }
  return { recovered, skipped }
}

/**
 * List empty sessions. Pure with respect to DSH: it only reads the on-disk
 * corpus and never opens a session through the runtime.
 */
export async function findEmptySessions(options: PruneScanOptions): Promise<PruneScanResult> {
  const root = resolve(options.root)
  const probeLock = options.probeLock ?? probeWriterLock
  const readLog = options.readLog ?? readSessionLog
  const wanted = options.all === true ? undefined : resolve(options.cwd ?? process.cwd())
  const candidates: PruneCandidate[] = []
  const skipped: PruneSkip[] = []
  const recovered: string[] = []

  let workspaces: Dirent[]
  try {
    await lstat(root)
    const rootReal = await realpath(root).catch(() => root)
    const recovery = await recoverQuarantine(rootReal)
    recovered.push(...recovery.recovered)
    skipped.push(...recovery.skipped)
    workspaces = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (isEnoent(error)) return { candidates, skipped, recovered }
    throw error
  }

  for (const workspace of workspaces) {
    if (!workspace.isDirectory() || workspace.name.startsWith('.')) continue
    const workspaceDir = join(root, workspace.name)
    const entries = await readdir(workspaceDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const id = entry.name
      if (options.sessionId !== undefined && id !== options.sessionId) continue
      const dir = join(workspaceDir, id)
      const files = await readdir(dir).catch(() => [])
      const logName = files.find((name) => name === SESSION_LOG_ZSTD || name === SESSION_LOG_PLAIN)
      if (logName === undefined) {
        skipped.push({ dir, id, reason: 'no-log' })
        continue
      }
      const extras = files.filter((name) => name !== logName && name !== SESSION_LOCK)
      if (extras.length > 0) {
        skipped.push({ dir, id, reason: 'extra-files', detail: extras.join(', ') })
        continue
      }

      const logPath = join(dir, logName)
      let log: PruneSessionLog
      try {
        log = await readLog(logPath)
      } catch (error) {
        skipped.push({ dir, id, reason: 'unreadable', detail: errorMessage(error) })
        continue
      }
      if (log.header.id !== id) {
        skipped.push({ dir, id, reason: 'id-mismatch', detail: log.header.id })
        continue
      }
      if (log.header.origin === 'subagent') {
        skipped.push({ dir, id, reason: 'subagent' })
        continue
      }
      if (wanted !== undefined) {
        if (log.header.cwd === undefined || resolve(log.header.cwd) !== wanted) {
          skipped.push({ dir, id, reason: 'cwd-mismatch', detail: log.header.cwd })
          continue
        }
      }
      const reason = emptinessOf(log.eventTypes)
      if (reason !== undefined) {
        skipped.push({ dir, id, reason })
        continue
      }

      const locked = await probeLock(join(dir, SESSION_LOCK))
      if (locked === true) {
        skipped.push({ dir, id, reason: 'locked' })
        continue
      }
      if (locked === undefined) {
        skipped.push({ dir, id, reason: 'lock-unknown' })
        continue
      }

      let bytes = 0
      try {
        bytes = (await stat(logPath)).size
      } catch {
        // Size is display-only.
      }
      candidates.push({
        id,
        dir,
        workspace: workspace.name,
        ...(log.header.cwd === undefined ? {} : { cwd: log.header.cwd }),
        ...(log.header.createdAt === undefined ? {} : { createdAt: log.header.createdAt }),
        bytes,
      })
    }
  }

  candidates.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  return { candidates, skipped, recovered }
}

/**
 * Delete candidates after re-checking identity, emptiness and the writer lock.
 * A candidate is only removed while the probe reports the lock as free; an
 * unknown state (no `flock` support) refuses deletion instead of guessing.
 * Each candidate is quarantined first so races can be undone, and a new
 * directory created at the original path is never overwritten or removed.
 */
export async function removeEmptySessions(
  candidates: readonly PruneCandidate[],
  options: PruneRemoveOptions,
): Promise<PruneRemoveResult> {
  const root = resolve(options.root)
  const rootReal = await realpath(root).catch(() => root)
  const probeLock = options.probeLock ?? probeWriterLock
  const readLog = options.readLog ?? readSessionLog
  const removeDir = options.removeDir ?? (async (dir: string) => rm(dir, { recursive: true, maxRetries: 3 }))
  const removed: string[] = []
  const skipped: PruneSkip[] = []
  const recovered: string[] = []

  const recovery = await recoverQuarantine(rootReal)
  recovered.push(...recovery.recovered)
  skipped.push(...recovery.skipped)

  const inspect = async (
    targetDir: string,
    candidate: PruneCandidate,
    reportDir: string,
    allowedParent: string | undefined,
  ): Promise<InspectResult> => {
    let realDir: string
    try {
      realDir = await realpath(targetDir)
    } catch {
      return { ok: false, skip: { dir: reportDir, id: candidate.id, reason: 'outside-root' } }
    }
    let targetStat: Awaited<ReturnType<typeof lstat>>
    try {
      targetStat = await lstat(targetDir)
    } catch {
      return { ok: false, skip: { dir: reportDir, id: candidate.id, reason: 'outside-root' } }
    }
    if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
      return { ok: false, skip: { dir: reportDir, id: candidate.id, reason: 'outside-root' } }
    }
    const insideRoot =
      allowedParent === undefined
        ? dirname(dirname(realDir)) === rootReal &&
          basename(realDir) === candidate.id &&
          isSafePathComponent(basename(dirname(realDir)))
        : dirname(realDir) === allowedParent
    if (!insideRoot) return { ok: false, skip: { dir: reportDir, id: candidate.id, reason: 'outside-root' } }

    const identity = await readIdentity(realDir)
    if (identity === undefined) {
      return { ok: false, skip: { dir: reportDir, id: candidate.id, reason: 'unreadable' } }
    }

    let files: string[]
    try {
      files = await readdir(realDir)
    } catch (error) {
      return {
        ok: false,
        skip: { dir: reportDir, id: candidate.id, reason: 'unreadable', detail: errorMessage(error) },
      }
    }
    const logName = files.find((name) => name === SESSION_LOG_ZSTD || name === SESSION_LOG_PLAIN)
    if (logName === undefined) return { ok: false, skip: { dir: reportDir, id: candidate.id, reason: 'no-log' } }
    const extras = files.filter((name) => name !== logName && name !== SESSION_LOCK)
    if (extras.length > 0) {
      return {
        ok: false,
        skip: { dir: reportDir, id: candidate.id, reason: 'extra-files', detail: extras.join(', ') },
      }
    }

    let log: PruneSessionLog
    try {
      log = await readLog(join(realDir, logName))
    } catch (error) {
      return {
        ok: false,
        skip: { dir: reportDir, id: candidate.id, reason: 'unreadable', detail: errorMessage(error) },
      }
    }
    if (log.header.origin === 'subagent') {
      return { ok: false, skip: { dir: reportDir, id: candidate.id, reason: 'subagent' } }
    }
    if (log.header.id !== candidate.id) {
      return {
        ok: false,
        skip: { dir: reportDir, id: candidate.id, reason: 'id-mismatch', detail: log.header.id },
      }
    }
    const reason = emptinessOf(log.eventTypes)
    if (reason !== undefined) return { ok: false, skip: { dir: reportDir, id: candidate.id, reason } }

    const locked = await probeLock(join(realDir, SESSION_LOCK))
    if (locked !== false) {
      return {
        ok: false,
        skip: {
          dir: reportDir,
          id: candidate.id,
          reason: locked === true ? 'locked' : 'lock-unknown',
        },
      }
    }
    const finalIdentity = await readIdentity(realDir)
    if (finalIdentity === undefined || !sameIdentity(identity, finalIdentity)) {
      return {
        ok: false,
        skip: {
          dir: reportDir,
          id: candidate.id,
          reason: 'remove-failed',
          detail: 'session directory changed during inspection',
        },
      }
    }
    return { ok: true, realDir, identity }
  }

  const quarantineRoot = join(rootReal, QUARANTINE_ROOT)
  let quarantineRootReal: string | undefined
  const prepareQuarantineRoot = async (): Promise<PreparedPath> => {
    if (quarantineRootReal !== undefined) return { ok: true, path: quarantineRootReal }
    try {
      let existing: Awaited<ReturnType<typeof lstat>> | undefined
      try {
        existing = await lstat(quarantineRoot)
      } catch (error) {
        if (!isEnoent(error)) throw error
      }
      if (existing !== undefined && (existing.isSymbolicLink() || !existing.isDirectory())) {
        return { ok: false, detail: 'quarantine root is not a safe directory' }
      }
      await mkdir(quarantineRoot, { recursive: true })
      const resolvedQuarantine = await realpath(quarantineRoot)
      if (dirname(resolvedQuarantine) !== rootReal || basename(resolvedQuarantine) !== QUARANTINE_ROOT) {
        return { ok: false, detail: 'quarantine root is outside the session root' }
      }
      quarantineRootReal = resolvedQuarantine
      return { ok: true, path: resolvedQuarantine }
    } catch (error) {
      return { ok: false, detail: errorMessage(error) }
    }
  }

  for (const candidate of candidates) {
    const dir = resolve(candidate.dir)
    const pre = await inspect(dir, candidate, dir, undefined)
    if (!pre.ok) {
      skipped.push(pre.skip)
      continue
    }
    const workspaceName = basename(dirname(pre.realDir))
    const preparedRoot = await prepareQuarantineRoot()
    if (!preparedRoot.ok || preparedRoot.path === undefined) {
      skipped.push({
        dir,
        id: candidate.id,
        reason: 'remove-failed',
        detail: preparedRoot.detail ?? 'quarantine root is unavailable',
      })
      continue
    }
    const preparedWorkspace = await quarantineWorkspaceReal(preparedRoot.path, workspaceName)
    if (!preparedWorkspace.ok || preparedWorkspace.path === undefined) {
      skipped.push({
        dir,
        id: candidate.id,
        reason: 'remove-failed',
        detail: preparedWorkspace.detail ?? 'quarantine workspace is unavailable',
      })
      continue
    }
    const workspaceQuarantine = preparedWorkspace.path
    const quarantineDir = join(workspaceQuarantine, `${candidate.id}-${randomUUID()}`)
    const originalPathPresent = async (): Promise<boolean> => {
      try {
        await lstat(dir)
        return true
      } catch (error) {
        return !isEnoent(error)
      }
    }
    const restore = async (): Promise<boolean> => {
      if (await originalPathPresent()) return false
      try {
        await rename(quarantineDir, dir)
        await cleanupQuarantineWorkspace(workspaceQuarantine)
        return true
      } catch {
        return false
      }
    }

    try {
      await rename(dir, quarantineDir)
    } catch (error) {
      skipped.push({ dir, id: candidate.id, reason: 'remove-failed', detail: errorMessage(error) })
      continue
    }

    if (await originalPathPresent()) {
      skipped.push({
        dir,
        id: candidate.id,
        reason: 'remove-failed',
        detail: `original session path was recreated during quarantine; left at ${quarantineDir}`,
      })
      continue
    }

    let movedIdentity: DirectoryIdentity | undefined
    try {
      const movedStat = await lstat(quarantineDir)
      if (movedStat.isSymbolicLink() || !movedStat.isDirectory()) {
        movedIdentity = undefined
      } else {
        movedIdentity = await readIdentity(quarantineDir)
      }
    } catch {
      movedIdentity = undefined
    }
    if (movedIdentity === undefined || !sameIdentity(pre.identity, movedIdentity)) {
      const restored = await restore()
      skipped.push({
        dir,
        id: candidate.id,
        reason: 'remove-failed',
        detail: restored
          ? 'session directory changed during quarantine'
          : `session directory changed and restore failed; left at ${quarantineDir}`,
      })
      continue
    }

    const post = await inspect(quarantineDir, candidate, dir, workspaceQuarantine)
    if (!post.ok) {
      const restored = await restore()
      if (restored) {
        skipped.push(post.skip)
      } else {
        skipped.push({
          dir,
          id: candidate.id,
          reason: 'remove-failed',
          detail: `${post.skip.reason}${post.skip.detail === undefined ? '' : ` (${post.skip.detail})`}; left at ${quarantineDir}`,
        })
      }
      continue
    }
    if (!sameIdentity(pre.identity, post.identity)) {
      const restored = await restore()
      skipped.push({
        dir,
        id: candidate.id,
        reason: 'remove-failed',
        detail: restored
          ? 'session directory changed during quarantine'
          : `session directory changed and restore failed; left at ${quarantineDir}`,
      })
      continue
    }

    if (await originalPathPresent()) {
      skipped.push({
        dir,
        id: candidate.id,
        reason: 'remove-failed',
        detail: `original session path exists; left at ${quarantineDir}`,
      })
      continue
    }
    const locked = await probeLock(join(quarantineDir, SESSION_LOCK))
    if (locked !== false) {
      const reason = locked === true ? 'locked' : 'lock-unknown'
      const restored = await restore()
      if (restored) {
        skipped.push({ dir, id: candidate.id, reason })
      } else {
        skipped.push({
          dir,
          id: candidate.id,
          reason: 'remove-failed',
          detail: `${reason}; left at ${quarantineDir}`,
        })
      }
      continue
    }

    try {
      await removeDir(quarantineDir)
      await cleanupQuarantineWorkspace(workspaceQuarantine)
      removed.push(dir)
    } catch (error) {
      const restored = await restore()
      skipped.push({
        dir,
        id: candidate.id,
        reason: 'remove-failed',
        detail: restored ? errorMessage(error) : `${errorMessage(error)} (left at ${quarantineDir})`,
      })
    }
  }

  return { removed, skipped, recovered }
}

/** Read one JSONL session artifact, decompressing the current generation. */
export async function readSessionLog(path: string): Promise<PruneSessionLog> {
  const raw = await readFile(path)
  const text = path.endsWith('.zstd') ? (await decompressZstd(raw)).toString('utf8') : raw.toString('utf8')
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  const first = lines[0]
  if (first === undefined) throw new Error('session log is empty')
  const header = JSON.parse(first) as {
    type?: unknown
    id?: unknown
    cwd?: unknown
    origin?: unknown
    createdAt?: unknown
  }
  if (header.type !== 'session' || typeof header.id !== 'string') {
    throw new Error('session log has no header record')
  }
  const eventTypes = lines.slice(1).map((line) => {
    const event = JSON.parse(line) as { type?: unknown }
    if (typeof event.type !== 'string') throw new Error('session event has no type')
    return event.type
  })
  return {
    header: {
      id: header.id,
      ...(typeof header.cwd === 'string' ? { cwd: header.cwd } : {}),
      ...(typeof header.origin === 'string' ? { origin: header.origin } : {}),
      ...(typeof header.createdAt === 'number' ? { createdAt: header.createdAt } : {}),
    },
    eventTypes,
  }
}

/**
 * POSIX-only writer-lock probe. DSH holds an exclusive `flock(2)` on
 * `session.lock` for the life of a write handle; the kernel releases it when
 * the holder exits, so a crash never leaves a phantom owner. The lock file
 * itself survives a normal release, which is why its presence proves nothing.
 */
export async function probeWriterLock(lockPath: string): Promise<boolean | undefined> {
  if (process.platform === 'win32') return undefined
  // A missing lock file means no writer ever materialized this session, so
  // checking existence first keeps a dry-run from creating files inside
  // candidate directories.
  try {
    await stat(lockPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    return undefined
  }
  return probeFlock(lockPath)
}

function probeFlock(lockPath: string): Promise<boolean | undefined> {
  return new Promise((resolve) => {
    execFile('flock', ['-n', lockPath, 'true'], { timeout: 2_000, windowsHide: true }, (error) => {
      if (error === null) {
        resolve(false)
        return
      }
      const code = (error as { code?: unknown }).code
      if (code === 1) resolve(true)
      else resolve(undefined)
    })
  })
}

function decompressZstd(data: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zstdDecompress(data, (error, result) => {
      if (error !== null) reject(error)
      else resolve(result)
    })
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
