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

export function normalizedBase(raw: Record<string, unknown>): Pick<GlobalDefaults, 'preset' | 'permission'> {
  return {
    preset: readId(raw, 'preset') ?? DEFAULT_AGENT_PRESET,
    permission: readId(raw, 'permission') ?? DEFAULT_PERMISSION_PRESET,
  }
}

export function readId(value: unknown, key: 'preset' | 'permission'): string | undefined {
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

export function readSettings(parsed: Record<string, unknown>): { settings?: GlobalSettings } {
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

export function readResumeHistory(parsed: Record<string, unknown>): { resumeHistory?: string[] } {
  const raw = parsed.resumeHistory
  if (!Array.isArray(raw)) return {}
  return { resumeHistory: normalizeResumeHistory(raw) }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A resume entry is a non-empty session id. Foreign values are dropped instead
 * of rejecting the whole list, so one hand-edited row only costs that row.
 */
export function normalizeResumeHistory(ids: readonly unknown[]): string[] {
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

export function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

export function requireId(id: string): string {
  const trimmed = id.trim()
  if (trimmed === '') throw new TypeError('default id must not be empty')
  return trimmed
}
