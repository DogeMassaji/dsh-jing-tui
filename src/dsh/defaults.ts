import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { defaultDshHome } from '../presets/definitions.js'

/** Initial agent preset; also the fallback when the file is missing or malformed. */
export const DEFAULT_AGENT_PRESET = 'standard'
/** Initial permission preset ('write'); also the fallback for a missing file. */
export const DEFAULT_PERMISSION_PRESET = 'workspace-write'

/** jing-tui's persisted choices for future sessions (model/effort live in DSH). */
export interface GlobalDefaults {
  /** Agent preset for newly created sessions. */
  preset: string
  /** Permission preset for newly created sessions. */
  permission: string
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
    this.cached = {
      preset: readId(parsed, 'preset') ?? DEFAULT_AGENT_PRESET,
      permission: readId(parsed, 'permission') ?? DEFAULT_PERMISSION_PRESET,
    }
    return { ...this.cached }
  }

  preset(): string {
    return this.load().preset
  }

  permission(): string {
    return this.load().permission
  }

  setPreset(id: string): void {
    this.write({ ...this.load(), preset: requireId(id) })
  }

  setPermission(id: string): void {
    this.write({ ...this.load(), permission: requireId(id) })
  }

  private write(next: GlobalDefaults): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.tmp`
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    renameSync(temporary, this.path)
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

function requireId(id: string): string {
  const trimmed = id.trim()
  if (trimmed === '') throw new TypeError('default id must not be empty')
  return trimmed
}
