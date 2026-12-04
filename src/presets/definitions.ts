import { access, readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  PresetDefinitionRow,
  PresetDiagnostic,
  PresetFileSystem,
  PresetLoadResult,
  PresetSource,
  PresetYamlParser,
} from './types.js'

export const PRESET_METADATA_FILE = 'preset.yml'
export const PRESET_COMPOSITION_FILE = 'agent.cordis.yml'
export const BUILTIN_PRESETS_DIR = 'presets'
export const USER_PRESETS_DIR = '.agent-presets'
export const PRESET_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/u

/** `$DSH_HOME`, falling back to `~/.dsh`. */
export function defaultDshHome(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  return env.DSH_HOME ?? join(home, '.dsh')
}

/** Node-backed file access; the loader only needs reads. */
export function createNodePresetFileSystem(): PresetFileSystem {
  return {
    readFile: (path) => readFile(path, 'utf8'),
    readdir: async (path) => {
      const entries = await readdir(path, { withFileTypes: true })
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    },
    exists: async (path) => {
      try {
        await access(path)
        return true
      } catch {
        return false
      }
    },
  }
}

export interface LoadPresetDefinitionsOptions {
  /** Package root that contains `presets/`. */
  packageRoot: string
  /** Harness home; defaults to `$DSH_HOME` or `~/.dsh`. */
  home?: string
  /** Defaults to real filesystem access. */
  fs?: PresetFileSystem
  /** Host Loader YAML dialect parser (`!!js` preserved). */
  parseYaml: PresetYamlParser
}

interface Metadata {
  name?: string
  description?: string
  order?: number
}

/**
 * Read every built-in and user preset under their roots.
 *
 * Directories that cannot produce a usable definition are skipped and
 * reported in `diagnostics` instead of failing the whole load. A user preset
 * with the same id as a built-in replaces the built-in.
 */
export async function loadPresetDefinitions(
  options: LoadPresetDefinitionsOptions,
): Promise<PresetLoadResult> {
  const pkgFs = options.fs ?? createNodePresetFileSystem()
  const home = options.home ?? defaultDshHome()
  const presets = new Map<string, PresetDefinitionRow>()
  const diagnostics: PresetDiagnostic[] = []

  const roots: ReadonlyArray<{ source: PresetSource; root: string }> = [
    { source: 'builtin', root: join(options.packageRoot, BUILTIN_PRESETS_DIR) },
    { source: 'user', root: join(home, USER_PRESETS_DIR) },
  ]

  for (const { source, root } of roots) {
    let names: string[]
    try {
      names = await pkgFs.readdir(root)
    } catch (error) {
      if (isMissing(error)) {
        if (source === 'builtin') {
          diagnostics.push({
            id: BUILTIN_PRESETS_DIR,
            source,
            path: root,
            reason: 'built-in presets directory is missing',
          })
        }
        continue
      }
      diagnostics.push({
        id: source,
        source,
        path: root,
        reason: `could not read presets directory: ${errorMessage(error)}`,
      })
      continue
    }

    for (const id of [...names].sort()) {
      const directory = join(root, id)
      const path = join(directory, PRESET_COMPOSITION_FILE)
      const preset = await readPreset({ id, source, directory, path, fs: pkgFs, parseYaml: options.parseYaml })
      if ('reason' in preset) diagnostics.push(preset)
      else presets.set(id, preset)
    }
  }

  return { presets: [...presets.values()], diagnostics }
}

interface ReadPresetOptions {
  id: string
  source: PresetSource
  directory: string
  path: string
  fs: PresetFileSystem
  parseYaml: PresetYamlParser
}

async function readPreset(options: ReadPresetOptions): Promise<PresetDefinitionRow | PresetDiagnostic> {
  const { id, source, directory, path, fs, parseYaml } = options
  const diagnostic = (reason: string): PresetDiagnostic => ({ id, source, path, reason })

  if (!PRESET_ID_PATTERN.test(id)) {
    return diagnostic('invalid preset id (use lowercase letters, digits and dashes)')
  }

  const metadataPath = join(directory, PRESET_METADATA_FILE)
  if (!(await fs.exists(metadataPath))) return diagnostic(`missing ${PRESET_METADATA_FILE}`)

  let metadata: unknown
  try {
    metadata = parseYaml(await fs.readFile(metadataPath))
  } catch (error) {
    return diagnostic(`invalid ${PRESET_METADATA_FILE}: ${errorMessage(error)}`)
  }
  const parsed = parseMetadata(metadata)
  if ('reason' in parsed) return diagnostic(`${PRESET_METADATA_FILE} ${parsed.reason}`)

  if (!(await fs.exists(path))) return diagnostic(`missing ${PRESET_COMPOSITION_FILE}`)

  let plugins: unknown
  try {
    plugins = parseYaml(await fs.readFile(path))
  } catch (error) {
    return diagnostic(`invalid ${PRESET_COMPOSITION_FILE}: ${errorMessage(error)}`)
  }
  if (!Array.isArray(plugins)) {
    return diagnostic(`${PRESET_COMPOSITION_FILE} must be a top-level entry list`)
  }

  return { id, source, path, ...parsed.metadata, plugins }
}

function parseMetadata(value: unknown): { metadata: Metadata } | { reason: string } {
  if (!isRecord(value)) return { reason: 'must be a mapping' }
  const metadata: Metadata = {}
  if (value.name !== undefined) {
    if (typeof value.name !== 'string') return { reason: 'name must be a string' }
    metadata.name = value.name
  }
  if (value.description !== undefined) {
    if (typeof value.description !== 'string') return { reason: 'description must be a string' }
    metadata.description = value.description
  }
  if (value.order !== undefined) {
    if (typeof value.order !== 'number' || !Number.isFinite(value.order)) {
      return { reason: 'order must be a finite number' }
    }
    metadata.order = value.order
  }
  return { metadata }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
