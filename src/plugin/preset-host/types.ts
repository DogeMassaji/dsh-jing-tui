/**
 * Agent preset definition loading.
 *
 * A preset is a directory with display metadata (`preset.yml`) and a Cordis
 * entry list (`agent.cordis.yml`). Built-in presets ship with this package;
 * user presets live under `$DSH_HOME/.agent-presets`. Both use one format so a
 * user directory can override a built-in preset by using the same id.
 */

/** Where a definition was found. */
export type PresetSource = 'builtin' | 'user'

/** One parsed preset ready to register with the host registry. */
export interface PresetDefinitionRow {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly order?: number
  readonly source: PresetSource
  /** Absolute path of `agent.cordis.yml`. */
  readonly path: string
  /** Registration diagnostic; set when the host registry rejected the row. */
  readonly broken?: string
  /** Parsed Cordis entry list (`agent.cordis.yml`). */
  readonly plugins: readonly unknown[]
}

/** A directory or file that could not produce a preset. */
export interface PresetDiagnostic {
  readonly id: string
  readonly source: PresetSource
  readonly path: string
  readonly reason: string
}

/** All definitions plus the per-directory diagnostics. */
export interface PresetLoadResult {
  readonly presets: readonly PresetDefinitionRow[]
  readonly diagnostics: readonly PresetDiagnostic[]
}

/** File access used by the loader; injected so tests need no real filesystem. */
export interface PresetFileSystem {
  readFile(path: string): Promise<string>
  /** Directory names only, unsorted. */
  readdir(path: string): Promise<string[]>
  exists(path: string): Promise<boolean>
}

/** Parse one YAML document in the host Loader dialect (`!!js` preserved). */
export type PresetYamlParser = (text: string) => unknown
