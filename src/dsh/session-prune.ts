import { spawnSync } from 'node:child_process'
import type { Dirent } from 'node:fs'
import { readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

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

/** Events a brand-new session records without any user content. */
const INERT_EVENTS: ReadonlySet<string> = new Set([
  'permission/preset',
  'sandbox/mode',
  'approval/policy',
  'agent-preset/selected',
  'model/selection',
])

/**
 * Whether a session with these event types is empty enough to delete.
 *
 * A named session is kept on purpose: `/rename` in the draft creates exactly
 * such a session, and the user asked for it. Anything outside the inert set
 * (messages, turns, tools, commands, goals, …) also blocks deletion, so a new
 * event type can never turn this into a data-loss tool by default.
 */
export function emptinessOf(eventTypes: readonly string[]): PruneSkipReason | undefined {
  if (eventTypes.some((type) => type === 'user/message' || type === 'assistant/message')) {
    return 'has-messages'
  }
  if (eventTypes.some((type) => type.startsWith('turn/'))) return 'has-turns'
  if (eventTypes.includes('session/title')) return 'named'
  if (eventTypes.some((type) => !INERT_EVENTS.has(type))) return 'has-events'
  return undefined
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

  let workspaces: Dirent[]
  try {
    workspaces = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { candidates, skipped }
    throw error
  }

  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue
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

  for (const candidate of candidates) {
    const dir = resolve(candidate.dir)
    // Resolve symlinks before trusting the layout: a replaced workspace or a
    // symlinked session directory must not widen the deletion target.
    let realDir: string
    try {
      realDir = await realpath(dir)
    } catch {
      skipped.push({ dir, id: candidate.id, reason: 'outside-root' })
      continue
    }
    if (dirname(dirname(realDir)) !== rootReal || basename(realDir) !== candidate.id) {
      skipped.push({ dir, id: candidate.id, reason: 'outside-root' })
      continue
    }

    let files: string[]
    try {
      files = await readdir(dir)
    } catch (error) {
      skipped.push({ dir, id: candidate.id, reason: 'unreadable', detail: errorMessage(error) })
      continue
    }
    const logName = files.find((name) => name === SESSION_LOG_ZSTD || name === SESSION_LOG_PLAIN)
    if (logName === undefined) {
      skipped.push({ dir, id: candidate.id, reason: 'no-log' })
      continue
    }
    const extras = files.filter((name) => name !== logName && name !== SESSION_LOCK)
    if (extras.length > 0) {
      skipped.push({ dir, id: candidate.id, reason: 'extra-files', detail: extras.join(', ') })
      continue
    }

    let log: PruneSessionLog
    try {
      log = await readLog(join(dir, logName))
    } catch (error) {
      skipped.push({ dir, id: candidate.id, reason: 'unreadable', detail: errorMessage(error) })
      continue
    }
    if (log.header.origin === 'subagent') {
      skipped.push({ dir, id: candidate.id, reason: 'subagent' })
      continue
    }
    if (log.header.id !== candidate.id) {
      skipped.push({ dir, id: candidate.id, reason: 'id-mismatch', detail: log.header.id })
      continue
    }
    const reason = emptinessOf(log.eventTypes)
    if (reason !== undefined) {
      skipped.push({ dir, id: candidate.id, reason })
      continue
    }

    const locked = await probeLock(join(dir, SESSION_LOCK))
    if (locked !== false) {
      skipped.push({ dir, id: candidate.id, reason: locked === true ? 'locked' : 'lock-unknown' })
      continue
    }

    try {
      await removeDir(dir)
      removed.push(dir)
    } catch (error) {
      skipped.push({ dir, id: candidate.id, reason: 'remove-failed', detail: errorMessage(error) })
    }
  }

  return { removed, skipped }
}

/** Read one JSONL session artifact, decompressing the current generation. */
export async function readSessionLog(path: string): Promise<PruneSessionLog> {
  const raw = await readFile(path)
  const text = path.endsWith('.zstd') ? zstdDecompressSync(raw).toString('utf8') : raw.toString('utf8')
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
  // `flock` opens the path with O_CREAT. A missing lock file means no writer
  // ever materialized this session, so checking existence first keeps a
  // dry-run from creating files inside candidate directories.
  try {
    await stat(lockPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    return undefined
  }
  const result = spawnSync('flock', ['-n', lockPath, 'true'], { stdio: 'ignore' })
  if (result.error !== undefined) return undefined
  if (result.status === 0) return false
  if (result.status === 1) return true
  return undefined
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
