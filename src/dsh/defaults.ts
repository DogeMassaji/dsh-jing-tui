import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
  /**
   * Send a desktop notification when the terminal cannot report focus. Some
   * terminals (and multiplexers that do not forward focus events) never send
   * `\x1b[I` / `\x1b[O`; the default keeps silent because the terminal may be
   * focused, so the user is not spammed on every turn.
   */
  notifyWhenFocusUnknown: boolean
}

/** Defaults for a missing or malformed `settings` object. */
export const DEFAULT_SETTINGS: GlobalSettings = {
  stepsView: 'afterTurn',
  thinkingView: 'fold',
  toolsView: 'fold',
  sendWhileRunning: 'interject',
  notifyWhenFocusUnknown: false,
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
}

/**
 * Small JSON store for the two choices DSH does not expose a client write path
 * for. Model and effort persist through `agentDefaultModel`; agent preset and
 * permission preset defaults belong to this TUI profile.
 *
 * A missing, unreadable or malformed file degrades to the initial values
 * instead of failing startup, so a hand-edited file cannot brick the TUI.
 */
export class DefaultsStore {
  readonly path: string
  private cached: GlobalDefaults | undefined
  /** Last parsed object, so an unknown field written by another version survives. */
  private raw: Record<string, unknown> = {}

  constructor(options: DefaultsStoreOptions = {}) {
    this.path =
      options.path ??
      join(defaultDshHome(options.env ?? process.env, options.home), 'dsh-jing-tui.defaults.json')
  }

  load(): GlobalDefaults {
    if (this.cached !== undefined) return { ...this.cached }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch {
      this.cached = initialDefaults()
      return { ...this.cached }
    }
    this.raw = isRecord(parsed) ? { ...parsed } : {}
    this.cached = {
      preset: readId(parsed, 'preset') ?? DEFAULT_AGENT_PRESET,
      permission: readId(parsed, 'permission') ?? DEFAULT_PERMISSION_PRESET,
      ...this.readSettings(parsed),
      ...this.readResumeHistory(parsed),
    }
    return { ...this.cached }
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
    this.write({ ...this.load(), preset: requireId(id) })
  }

  setPermission(id: string): void {
    this.write({ ...this.load(), permission: requireId(id) })
  }

  /** Merge into the persisted settings; other file fields stay untouched. */
  setSettings(next: Partial<GlobalSettings>): void {
    const merged = { ...this.settings(), ...next }
    this.write({ ...this.load(), settings: merged })
  }

  /**
   * Recently visited session ids, newest first. A missing, malformed or
   * hand-edited value degrades to an empty list so a bad file cannot block
   * `/resume`.
   */
  resumeHistory(): string[] {
    return [...(this.load().resumeHistory ?? [])]
  }

  /** Replace the persisted history; deduped, trimmed and capped at 20 ids. */
  setResumeHistory(ids: readonly string[]): void {
    this.write({ ...this.load(), resumeHistory: normalizeResumeHistory(ids) })
  }

  private readResumeHistory(parsed: unknown): { resumeHistory?: string[] } {
    const raw = (parsed as Record<string, unknown> | null)?.['resumeHistory']
    if (!Array.isArray(raw)) return {}
    return { resumeHistory: normalizeResumeHistory(raw) }
  }

  private readSettings(parsed: unknown): { settings?: GlobalSettings } {
    const raw = (parsed as Record<string, unknown> | null)?.['settings']
    if (raw === null || typeof raw !== 'object') return {}
    const record = raw as Record<string, unknown>
    return {
      settings: {
        stepsView: readStepsView(record['stepsView']) ?? DEFAULT_SETTINGS.stepsView,
        thinkingView: readToggle(record['thinkingView']) ?? DEFAULT_SETTINGS.thinkingView,
        toolsView: readToggle(record['toolsView']) ?? DEFAULT_SETTINGS.toolsView,
        sendWhileRunning:
          readSendWhileRunning(record['sendWhileRunning']) ?? DEFAULT_SETTINGS.sendWhileRunning,
        notifyWhenFocusUnknown:
          readBoolean(record['notifyWhenFocusUnknown'])
          ?? DEFAULT_SETTINGS.notifyWhenFocusUnknown,
      },
    }
  }

  private write(next: GlobalDefaults): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const payload = { ...this.raw, ...next }
    const temporary = `${this.path}.tmp`
    writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    renameSync(temporary, this.path)
    this.raw = payload
    this.cached = { ...next }
  }
}

function initialDefaults(): GlobalDefaults {
  return { preset: DEFAULT_AGENT_PRESET, permission: DEFAULT_PERMISSION_PRESET }
}

function readId(value: unknown, key: keyof GlobalDefaults): string | undefined {
  const raw = (value as Record<string, unknown> | null)?.[key]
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

/** Strict booleans only: a hand-edited "true" string must not flip a setting. */
function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

function requireId(id: string): string {
  const trimmed = id.trim()
  if (trimmed === '') throw new TypeError('default id must not be empty')
  return trimmed
}
