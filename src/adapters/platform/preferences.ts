import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  DEFAULT_AGENT_PRESET,
  DEFAULT_PERMISSION_PRESET,
  DEFAULT_SETTINGS,
  type GlobalDefaults,
  type GlobalSettings,
  isRecord,
  normalizedBase,
  normalizeResumeHistory,
  readId,
  readResumeHistory,
  readSettings,
  requireId,
  sameIds,
} from '../../core/preferences/settings.js'
import { defaultDshHome } from './paths.js'

export {
  DEFAULT_AGENT_PRESET,
  DEFAULT_PERMISSION_PRESET,
  DEFAULT_SETTINGS,
  type GlobalDefaults,
  type GlobalSettings,
  normalizeResumeHistory,
  RESUME_HISTORY_LIMIT,
  readSettings,
  type SendWhileRunning,
  type SettingsKey,
  type StepsViewSetting,
  type ToggleSetting,
} from '../../core/preferences/settings.js'

export interface DefaultsStoreOptions {
  /** Override the JSON path; tests use a temporary file. */
  path?: string
  /** Environment used to resolve `$DSH_HOME`. */
  env?: Readonly<Record<string, string | undefined>>
  /** Home directory used when `$DSH_HOME` is unset. */
  home?: string
  /** Maximum time to wait for another process's lock before failing. */
  lockTimeoutMs?: number
  /** Age after which an abandoned lock with no verifiable owner is reclaimed. */
  staleLockMs?: number
  /** Injectable clock for lock staleness and timeouts. */
  now?: () => number
  /** Injectable process id for lock ownership metadata. */
  pid?: number
  /** Injectable synchronous wait used between lock attempts. */
  wait?: (ms: number) => void
  /**
   * Injectable process liveness probe. `true` means the owner is alive,
   * `false` means it is gone, and `undefined` means liveness cannot be proven.
   */
  processAlive?: (pid: number) => boolean | undefined
}

const DEFAULT_LOCK_TIMEOUT_MS = 2_000
const DEFAULT_STALE_LOCK_MS = 10_000
const LOCK_RETRY_MS = 5
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4))

function defaultWait(ms: number): void {
  if (ms <= 0) return
  Atomics.wait(sleepBuffer, 0, 0, ms)
}

/**
 * Probe whether `pid` still exists. Unlike mtime checks, this distinguishes a
 * stopped or busy holder from a crashed one. On platforms where the probe is
 * unavailable or inconclusive we return `undefined` and callers must not steal
 * the lock.
 */
export function probeProcessAlive(pid: number): boolean | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ESRCH') return false
    if (code === 'EPERM') return true
    return undefined
  }
}

/** Lock owner metadata: pid, random nonce and issue timestamp, separated by `:`. */
function createLockToken(pid: number, issuedAt: number): string {
  return `${pid}:${randomUUID()}:${issuedAt}`
}

function parseLockOwner(token: string): { pid: number } | undefined {
  const parts = token.trim().split(':')
  if (parts.length !== 3) return undefined
  const [pidText, nonce, issuedText] = parts
  if (pidText === undefined || nonce === undefined || issuedText === undefined || nonce === '') return undefined
  const pid = Number(pidText)
  const issuedAt = Number(issuedText)
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(issuedAt)) return undefined
  return { pid }
}

/**
 * Small JSON store for the two choices DSH does not expose a client write path
 * for. Model and effort persist through `agentDefaultModel`; agent preset and
 * permission preset defaults belong to this TUI profile.
 *
 * A missing, unreadable or malformed file degrades to the initial values
 * instead of failing startup, so a hand-edited file cannot brick the TUI.
 *
 * Multiple TUI processes share one file. Writes always take a cross-process
 * lock file, re-read the latest JSON inside the lock and merge only the target
 * field before atomically replacing the file with a unique temp name, so two
 * processes updating different fields never overwrite each other. Concurrent
 * writes to the same field are serialized; the later writer wins.
 *
 * Lock files record the owner pid, a random nonce and a timestamp. A stale
 * lock is only reclaimed when the owner process is proven gone; a live owner
 * (including one stopped or delayed by GC) is never preempted by mtime. When
 * liveness cannot be probed, the writer waits and eventually fails instead of
 * guessing. The short-lived guard lock uses the same ownership protocol.
 */
export class DefaultsStore {
  readonly path: string
  private readonly lockPath: string
  private readonly lockTimeoutMs: number
  private readonly staleLockMs: number
  private readonly now: () => number
  private readonly pid: number
  private readonly wait: (ms: number) => void
  private readonly processAlive: (pid: number) => boolean | undefined

  constructor(options: DefaultsStoreOptions = {}) {
    this.path =
      options.path ?? join(defaultDshHome(options.env ?? process.env, options.home), 'dsh-jing-tui.defaults.json')
    this.lockPath = `${this.path}.lock`
    this.lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
    this.staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS
    this.now = options.now ?? Date.now
    this.pid = options.pid ?? process.pid
    this.wait = options.wait ?? defaultWait
    this.processAlive = options.processAlive ?? probeProcessAlive
  }

  load(): GlobalDefaults {
    const raw = this.readRaw()
    return {
      preset: readId(raw, 'preset') ?? DEFAULT_AGENT_PRESET,
      permission: readId(raw, 'permission') ?? DEFAULT_PERMISSION_PRESET,
      ...readSettings(raw),
      ...readResumeHistory(raw),
    }
  }

  preset(): string {
    return this.load().preset
  }

  permission(): string {
    return this.load().permission
  }

  /**
   * Rendering preferences, field by field: an unknown or missing value falls
   * back to the default instead of dropping the whole object.
   */
  settings(): GlobalSettings {
    return { ...(this.load().settings ?? DEFAULT_SETTINGS) }
  }

  setPreset(id: string): void {
    const preset = requireId(id)
    const raw = this.readRaw()
    if ((readId(raw, 'preset') ?? DEFAULT_AGENT_PRESET) === preset) return
    this.mutate((current) => ({ ...current, ...normalizedBase(current), preset }))
  }

  setPermission(id: string): void {
    const permission = requireId(id)
    const raw = this.readRaw()
    if ((readId(raw, 'permission') ?? DEFAULT_PERMISSION_PRESET) === permission) return
    this.mutate((current) => ({ ...current, ...normalizedBase(current), permission }))
  }

  /** Merge into the persisted settings; other file fields stay untouched. */
  setSettings(next: Partial<GlobalSettings>): void {
    const raw = this.readRaw()
    const current = readSettings(raw).settings ?? DEFAULT_SETTINGS
    if (sameJson(current, { ...current, ...next })) return
    this.mutate((currentRaw) => mergeSettingsPayload(currentRaw, next))
  }

  /**
   * Recently visited session ids, newest first. A missing, malformed or
   * hand-edited value degrades to an empty list so a bad file cannot block
   * `/resume`.
   */
  resumeHistory(): string[] {
    return [...(this.load().resumeHistory ?? [])]
  }

  /**
   * Replace the persisted history; deduped, trimmed and capped at 20 ids.
   *
   * A write with the already-stored order is a no-op: the quit path flushes
   * history on every exit, and an unchanged file must not touch `$DSH_HOME`,
   * where host watchers (credentials, skills, hmr) would rescan the directory
   * during their own teardown.
   */
  setResumeHistory(ids: readonly string[]): void {
    const resumeHistory = normalizeResumeHistory(ids)
    const current = this.readRaw()
    const stored = readResumeHistory(current).resumeHistory ?? []
    if (sameIds(stored, resumeHistory)) return
    this.mutate((raw) => ({ ...raw, ...normalizedBase(raw), resumeHistory }))
  }

  /** Read and merge under the cross-process lock, then replace atomically. */
  private mutate(update: (raw: Record<string, unknown>) => Record<string, unknown>): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const release = this.acquireLock()
    try {
      // Re-read inside the lock: another process may have written other fields
      // after this store last loaded, and a stale in-memory copy would drop them.
      const raw = this.readRaw(true)
      const payload = update(raw)
      if (sameJson(raw, payload)) return
      const temporary = `${this.path}.${this.pid}.${randomUUID()}.tmp`
      try {
        writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
        renameSync(temporary, this.path)
      } catch (error) {
        try {
          unlinkSync(temporary)
        } catch {
          // The temp file may not have been created or is already gone.
        }
        throw error
      }
    } finally {
      release()
    }
  }

  private readRaw(strict = false): Record<string, unknown> {
    let text: string
    try {
      text = readFileSync(this.path, 'utf8')
    } catch (error) {
      if (isEnoent(error)) return {}
      if (strict) throw error
      return {}
    }
    try {
      const parsed: unknown = JSON.parse(text)
      return isRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  private acquireLock(): () => void {
    const deadline = this.now() + this.lockTimeoutMs
    for (;;) {
      const token = createLockToken(this.pid, this.now())
      let fd: number | undefined
      try {
        fd = openSync(this.lockPath, 'wx', 0o600)
      } catch (error) {
        if (!isEexist(error)) throw error
      }
      if (fd !== undefined) {
        try {
          try {
            writeFileSync(fd, token, 'utf8')
          } finally {
            closeSync(fd)
          }
        } catch (error) {
          // A partial lock file would block writers until it goes stale.
          try {
            unlinkSync(this.lockPath)
          } catch {
            // Best effort cleanup of the just-created lock.
          }
          throw error
        }
        return () => {
          this.withLockGuard(() => {
            this.removeIfOwned(this.lockPath, token)
          })
        }
      }
      if (this.breakStaleLock()) continue
      const remaining = deadline - this.now()
      if (remaining <= 0) {
        throw new Error(`could not acquire defaults lock ${this.lockPath} within ${this.lockTimeoutMs}ms`)
      }
      this.wait(Math.min(LOCK_RETRY_MS, remaining))
    }
  }

  /**
   * Serialize every mutation of `<path>.lock` (release / stale takeover) with a
   * short-lived guard lock, so verifying a lock's token and removing or
   * replacing it is atomic relative to other processes' lock maintenance.
   */
  private withLockGuard(action: () => void): boolean {
    const guardPath = `${this.lockPath}.guard`
    const deadline = this.now() + Math.min(this.lockTimeoutMs, 200)
    for (;;) {
      const token = createLockToken(this.pid, this.now())
      let fd: number | undefined
      try {
        fd = openSync(guardPath, 'wx', 0o600)
      } catch (error) {
        if (!isEexist(error)) return false
        if (this.reclaimStaleLockFile(guardPath)) continue
        if (this.now() > deadline) return false
        this.wait(1)
        continue
      }
      try {
        try {
          writeFileSync(fd, token, 'utf8')
        } finally {
          closeSync(fd)
        }
      } catch {
        try {
          unlinkSync(guardPath)
        } catch {
          // Best effort cleanup of the just-created guard.
        }
        return false
      }
      try {
        action()
        return true
      } finally {
        try {
          this.removeIfOwned(guardPath, token)
        } catch {
          // The guard is already gone.
        }
      }
    }
  }

  /** Remove a lock/guard file only while it still carries our token. */
  private removeIfOwned(path: string, token: string): void {
    try {
      if (readFileSync(path, 'utf8') === token) unlinkSync(path)
    } catch {
      // A stale takeover or crash may already have removed the file.
    }
  }

  /** Remove an abandoned lock whose owner died; return true to retry at once. */
  private breakStaleLock(): boolean {
    let reclaimed = false
    const guarded = this.withLockGuard(() => {
      if (this.reclaimStaleLockFile(this.lockPath)) reclaimed = true
    })
    return guarded && reclaimed
  }

  /**
   * Reclaim `path` only when its recorded owner is proven gone. Legacy or
   * partial files without an owner token fall back to the stale age. If the
   * owner is alive or liveness is unknown, the file is left untouched.
   */
  private reclaimStaleLockFile(path: string): boolean {
    let content: string
    let mtimeMs: number
    try {
      content = readFileSync(path, 'utf8')
      mtimeMs = statSync(path).mtimeMs
    } catch {
      return false
    }
    if (!this.isStaleLockContent(content, mtimeMs)) return false
    // Guard files have no outer guard, so re-check the token just before the
    // rename to avoid moving a lock that a concurrent writer just replaced.
    try {
      if (readFileSync(path, 'utf8') !== content) return false
    } catch {
      return false
    }
    const stalePath = `${path}.stale.${this.pid}.${randomUUID()}`
    try {
      renameSync(path, stalePath)
    } catch (error) {
      if (isEnoent(error)) return false
      throw error
    }
    let moved: string | undefined
    try {
      moved = readFileSync(stalePath, 'utf8')
    } catch {
      moved = undefined
    }
    if (moved !== content) {
      // A concurrent writer replaced the file between inspection and rename;
      // restore it when the path is still free instead of discarding a live lock.
      try {
        statSync(path)
      } catch (error) {
        if (isEnoent(error)) {
          try {
            renameSync(stalePath, path)
          } catch {
            // Another writer already took the path; leave the raced copy inert.
          }
        }
      }
      try {
        if (moved !== undefined) unlinkSync(stalePath)
      } catch {
        // Best effort cleanup of the raced copy.
      }
      return false
    }
    try {
      unlinkSync(stalePath)
    } catch {
      // The stale copy is already removed.
    }
    return true
  }

  private isStaleLockContent(content: string, mtimeMs: number): boolean {
    const owner = parseLockOwner(content)
    if (owner !== undefined) {
      let alive: boolean | undefined
      try {
        alive = this.processAlive(owner.pid)
      } catch {
        alive = undefined
      }
      // Only a proven-dead owner makes the lock stale; live and indeterminate
      // owners must never be preempted, regardless of file age.
      return alive === false
    }
    // Legacy lock files or partial creation leftovers have no owner to probe.
    return this.now() - mtimeMs > this.staleLockMs
  }
}

function mergeSettingsPayload(raw: Record<string, unknown>, next: Partial<GlobalSettings>): Record<string, unknown> {
  const previousRaw = isRecord(raw.settings) ? raw.settings : {}
  const previous = readSettings(raw).settings ?? DEFAULT_SETTINGS
  const merged = { ...previousRaw, ...previous, ...next }
  return { ...raw, ...normalizedBase(raw), settings: merged }
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => sameJson(value, right[index]))
  }
  if (!isRecord(left) || !isRecord(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
}

function isEexist(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === 'EEXIST'
}

function isEnoent(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === 'ENOENT'
}

export { DefaultsStore as PreferencesStore }
