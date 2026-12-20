import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { zstdDecompress } from 'node:zlib'

/** Artifact names owned by the JSONL session store. */
export const SESSION_LOG_ZSTD = 'session.v4.jsonl.zstd'
export const SESSION_LOG_PLAIN = 'session.v4.jsonl'
export const SESSION_LOCK = 'session.lock'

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
}

import { emptinessOf } from '../../core/session/empty-session.js'

export { emptinessOf } from '../../core/session/empty-session.js'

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

  let workspaces: Dirent[]
  try {
    workspaces = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { candidates, skipped }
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
  return { candidates, skipped }
}

/**
 * Delete candidates after re-checking identity, emptiness and the writer lock.
 * A candidate is only removed while the probe reports the lock as free; an
 * unknown state (no `flock` support) refuses deletion instead of guessing.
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

  const inspect = async (
    targetDir: string,
    candidate: PruneCandidate,
    reportDir: string,
    allowedParent: string | undefined,
  ): Promise<PruneSkip | undefined> => {
    let realDir: string
    try {
      realDir = await realpath(targetDir)
    } catch {
      return { dir: reportDir, id: candidate.id, reason: 'outside-root' }
    }
    const insideRoot =
      allowedParent === undefined
        ? dirname(dirname(realDir)) === rootReal && basename(realDir) === candidate.id
        : dirname(realDir) === allowedParent
    if (!insideRoot) return { dir: reportDir, id: candidate.id, reason: 'outside-root' }

    let files: string[]
    try {
      files = await readdir(realDir)
    } catch (error) {
      return { dir: reportDir, id: candidate.id, reason: 'unreadable', detail: errorMessage(error) }
    }
    const logName = files.find((name) => name === SESSION_LOG_ZSTD || name === SESSION_LOG_PLAIN)
    if (logName === undefined) return { dir: reportDir, id: candidate.id, reason: 'no-log' }
    const extras = files.filter((name) => name !== logName && name !== SESSION_LOCK)
    if (extras.length > 0) {
      return { dir: reportDir, id: candidate.id, reason: 'extra-files', detail: extras.join(', ') }
    }

    let log: PruneSessionLog
    try {
      log = await readLog(join(realDir, logName))
    } catch (error) {
      return { dir: reportDir, id: candidate.id, reason: 'unreadable', detail: errorMessage(error) }
    }
    if (log.header.origin === 'subagent') return { dir: reportDir, id: candidate.id, reason: 'subagent' }
    if (log.header.id !== candidate.id) {
      return { dir: reportDir, id: candidate.id, reason: 'id-mismatch', detail: log.header.id }
    }
    const reason = emptinessOf(log.eventTypes)
    if (reason !== undefined) return { dir: reportDir, id: candidate.id, reason }

    const locked = await probeLock(join(realDir, SESSION_LOCK))
    if (locked !== false) {
      return { dir: reportDir, id: candidate.id, reason: locked === true ? 'locked' : 'lock-unknown' }
    }
    return undefined
  }

  const quarantineRoot = join(rootReal, '.prune-quarantine')
  let quarantineRootReal: string | undefined

  for (const candidate of candidates) {
    const dir = resolve(candidate.dir)
    const skip = await inspect(dir, candidate, dir, undefined)
    if (skip !== undefined) {
      skipped.push(skip)
      continue
    }

    try {
      if (quarantineRootReal === undefined) {
        let existing: Awaited<ReturnType<typeof lstat>> | undefined
        try {
          existing = await lstat(quarantineRoot)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        if (existing !== undefined && (existing.isSymbolicLink() || !existing.isDirectory())) {
          skipped.push({
            dir,
            id: candidate.id,
            reason: 'remove-failed',
            detail: 'quarantine root is not a safe directory',
          })
          continue
        }
        await mkdir(quarantineRoot, { recursive: true })
        const resolvedQuarantine = await realpath(quarantineRoot)
        if (dirname(resolvedQuarantine) !== rootReal || basename(resolvedQuarantine) !== '.prune-quarantine') {
          skipped.push({
            dir,
            id: candidate.id,
            reason: 'remove-failed',
            detail: 'quarantine root is outside the session root',
          })
          continue
        }
        quarantineRootReal = resolvedQuarantine
      }
    } catch (error) {
      skipped.push({ dir, id: candidate.id, reason: 'remove-failed', detail: errorMessage(error) })
      continue
    }

    const quarantineDir = join(quarantineRootReal, `${candidate.id}-${randomUUID()}`)
    const restore = async (): Promise<boolean> => {
      try {
        await rename(quarantineDir, dir)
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

    const quarantinedSkip = await inspect(quarantineDir, candidate, dir, quarantineRootReal)
    if (quarantinedSkip !== undefined) {
      if (!(await restore())) {
        skipped.push({
          dir,
          id: candidate.id,
          reason: 'remove-failed',
          detail: `quarantine check failed and restore failed; left at ${quarantineDir}`,
        })
      } else {
        skipped.push(quarantinedSkip)
      }
      continue
    }

    try {
      await removeDir(quarantineDir)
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

  return { removed, skipped }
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
