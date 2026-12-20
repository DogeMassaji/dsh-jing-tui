import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defaultDshHome } from './paths.js'
import {
  DEFAULT_AGENT_PRESET,
  DEFAULT_PERMISSION_PRESET,
  DEFAULT_SETTINGS,
  type GlobalDefaults,
  type GlobalSettings,
  isRecord,
  normalizeResumeHistory,
  normalizedBase,
  readId,
  readResumeHistory,
  readSettings,
  requireId,
  sameIds,
} from '../../core/preferences/settings.js'

export {
  DEFAULT_AGENT_PRESET,
  DEFAULT_PERMISSION_PRESET,
  DEFAULT_SETTINGS,
  RESUME_HISTORY_LIMIT,
  type GlobalDefaults,
  type GlobalSettings,
  type SendWhileRunning,
  type SettingsKey,
  type StepsViewSetting,
  type ToggleSetting,
  normalizeResumeHistory,
  readSettings,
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
  /** Age after which an abandoned lock is treated as stale and reclaimed. */
  staleLockMs?: number
  /** Injectable clock for lock staleness and timeouts. */
  now?: () => number
  /** Injectable process id for lock ownership metadata. */
  pid?: number
  /** Injectable synchronous wait used between lock attempts. */
  wait?: (ms: number) => void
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
 */
export class DefaultsStore {
  readonly path: string
  private readonly lockPath: string
  private readonly lockTimeoutMs: number
  private readonly staleLockMs: number
  private readonly now: () => number
  private readonly pid: number
  private readonly wait: (ms: number) => void

  constructor(options: DefaultsStoreOptions = {}) {
    this.path =
      options.path ?? join(defaultDshHome(options.env ?? process.env, options.home), 'dsh-jing-tui.defaults.json')
    this.lockPath = `${this.path}.lock`
    this.lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
    this.staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS
    this.now = options.now ?? Date.now
    this.pid = options.pid ?? process.pid
    this.wait = options.wait ?? defaultWait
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
      const token = `${this.pid}:${randomUUID()}`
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
            try {
              if (readFileSync(this.lockPath, 'utf8') === token) unlinkSync(this.lockPath)
            } catch {
              // A stale takeover or crash may already have removed the lock.
            }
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
    const deadline = Date.now() + Math.min(this.lockTimeoutMs, 200)
    for (;;) {
      try {
        const fd = openSync(guardPath, 'wx', 0o600)
        closeSync(fd)
      } catch (error) {
        if (!isEexist(error)) return false
        try {
          if (this.now() - statSync(guardPath).mtimeMs > this.staleLockMs) {
            try {
              unlinkSync(guardPath)
            } catch {
              // Another cleaner removed the stale guard.
            }
            continue
          }
        } catch (statError) {
          if (isEnoent(statError)) continue
          return false
        }
        if (Date.now() > deadline) return false
        this.wait(1)
        continue
      }
      try {
        action()
        return true
      } finally {
        try {
          unlinkSync(guardPath)
        } catch {
          // The guard is already gone.
        }
      }
    }
  }

  /** Remove an abandoned lock whose owner died; return true to retry at once. */
  private breakStaleLock(): boolean {
    const removed = this.withLockGuard(() => {
      try {
        if (this.now() - statSync(this.lockPath).mtimeMs <= this.staleLockMs) return
      } catch (error) {
        if (isEnoent(error)) return
        throw error
      }
      const stalePath = `${this.lockPath}.stale.${this.pid}.${randomUUID()}`
      try {
        renameSync(this.lockPath, stalePath)
      } catch (error) {
        if (isEnoent(error)) return
        throw error
      }
      try {
        unlinkSync(stalePath)
      } catch {
        // The stale copy is already removed.
      }
    })
    if (!removed) return false
    try {
      return statSync(this.lockPath) === undefined
    } catch (error) {
      return isEnoent(error)
    }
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
