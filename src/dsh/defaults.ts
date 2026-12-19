import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defaultDshHome } from '../presets/definitions.js'

/** Initial agent preset; also the fallback when the file is missing or malformed. */
export const DEFAULT_AGENT_PRESET = 'standard'
/** Initial permission preset ('write'); also the fallback for a missing file. */
export const DEFAULT_PERMISSION_PRESET = 'workspace-write'

/** Resume entries kept on disk, the current session included. */
export const RESUME_HISTORY_LIMIT = 20

/** A fold/expand preference; any other stored value falls back to the default. */
export type ToggleSetting = 'fold' | 'expand'

/** How work steps (tool cards + thinking blocks) are shown across turns. */
export type StepsViewSetting = 'afterTurn' | 'fold' | 'expand'

/** How a prompt submitted while the agent is running is delivered. */
export type SendWhileRunning = 'interject' | 'queue'

/** Rendering and submission preferences persisted by `/settings`. */
export interface GlobalSettings {
  /** afterTurn collapses a turn's steps when it ends; fold keeps one live line. */
  stepsView: StepsViewSetting
  thinkingView: ToggleSetting
  toolsView: ToggleSetting
  /** Interject steers at the next step; queue waits for the next turn. */
  sendWhileRunning: SendWhileRunning
}

/** Defaults for a missing or malformed `settings` object. */
export const DEFAULT_SETTINGS: GlobalSettings = {
  stepsView: 'afterTurn',
  thinkingView: 'fold',
  toolsView: 'fold',
  sendWhileRunning: 'interject',
}

/** A persisted setting key; values are validated per key by the store. */
export type SettingsKey = keyof GlobalSettings

/** jing-tui's persisted choices for future sessions (model/effort live in DSH). */
export interface GlobalDefaults {
  /** Agent preset for newly created sessions. */
  preset: string
  /** Permission preset for newly created sessions. */
  permission: string
  /** Written only after the user changes a setting. */
  settings?: GlobalSettings
  /**
   * Recently visited session ids, newest first. Only ids are stored: titles and
   * workspace paths are re-read from the session services so they cannot go
   * stale, and a deleted entry is never a tombstone.
   */
  resumeHistory?: string[]
}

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
    this.mutate((raw) => ({ ...raw, ...normalizedBase(raw), preset }))
  }

  setPermission(id: string): void {
    const permission = requireId(id)
    this.mutate((raw) => ({ ...raw, ...normalizedBase(raw), permission }))
  }

  /** Merge into the persisted settings; other file fields stay untouched. */
  setSettings(next: Partial<GlobalSettings>): void {
    this.mutate((raw) => {
      const previousRaw = isRecord(raw.settings) ? raw.settings : {}
      const previous = readSettings(raw).settings ?? DEFAULT_SETTINGS
      const merged = { ...previousRaw, ...previous, ...next }
      return { ...raw, ...normalizedBase(raw), settings: merged }
    })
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

function normalizedBase(raw: Record<string, unknown>): Pick<GlobalDefaults, 'preset' | 'permission'> {
  return {
    preset: readId(raw, 'preset') ?? DEFAULT_AGENT_PRESET,
    permission: readId(raw, 'permission') ?? DEFAULT_PERMISSION_PRESET,
  }
}

function readId(value: unknown, key: 'preset' | 'permission'): string | undefined {
  const raw = isRecord(value) ? value[key] : undefined
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined
}

function readToggle(value: unknown): ToggleSetting | undefined {
  return value === 'fold' || value === 'expand' ? value : undefined
}

function readStepsView(value: unknown): StepsViewSetting | undefined {
  return value === 'afterTurn' || value === 'fold' || value === 'expand' ? value : undefined
}

function readSendWhileRunning(value: unknown): SendWhileRunning | undefined {
  return value === 'interject' || value === 'queue' ? value : undefined
}

function readSettings(parsed: Record<string, unknown>): { settings?: GlobalSettings } {
  const raw = parsed.settings
  if (!isRecord(raw)) return {}
  return {
    settings: {
      stepsView: readStepsView(raw.stepsView) ?? DEFAULT_SETTINGS.stepsView,
      thinkingView: readToggle(raw.thinkingView) ?? DEFAULT_SETTINGS.thinkingView,
      toolsView: readToggle(raw.toolsView) ?? DEFAULT_SETTINGS.toolsView,
      sendWhileRunning: readSendWhileRunning(raw.sendWhileRunning) ?? DEFAULT_SETTINGS.sendWhileRunning,
    },
  }
}

function readResumeHistory(parsed: Record<string, unknown>): { resumeHistory?: string[] } {
  const raw = parsed.resumeHistory
  if (!Array.isArray(raw)) return {}
  return { resumeHistory: normalizeResumeHistory(raw) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEexist(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === 'EEXIST'
}

function isEnoent(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === 'ENOENT'
}

/**
 * A resume entry is a non-empty session id. Foreign values are dropped instead
 * of rejecting the whole list, so one hand-edited row only costs that row.
 */
function normalizeResumeHistory(ids: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const kept: string[] = []
  for (const id of ids) {
    if (typeof id !== 'string') continue
    const trimmed = id.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    kept.push(trimmed)
    if (kept.length >= RESUME_HISTORY_LIMIT) break
  }
  return kept
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function requireId(id: string): string {
  const trimmed = id.trim()
  if (trimmed === '') throw new TypeError('default id must not be empty')
  return trimmed
}
