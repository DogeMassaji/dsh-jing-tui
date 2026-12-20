import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { defaultDshHome } from '../src/adapters/platform/paths.js'
import {
  BUILTIN_PRESETS_DIR,
  type LoadPresetDefinitionsOptions,
  loadPresetDefinitions,
} from '../src/plugin/preset-host/definitions.js'
import type { PresetFileSystem } from '../src/plugin/preset-host/types.js'

/** In-memory file tree: path -> contents; directories exist when a file is below them. */
function fakeFs(files: Readonly<Record<string, string>>): PresetFileSystem & { dirs: Set<string> } {
  return {
    dirs: new Set(),
    readFile: async (path) => {
      const text = files[path]
      if (text === undefined) {
        const error = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException
        error.code = 'ENOENT'
        throw error
      }
      return text
    },
    readdir: async (path) => {
      const names = new Set<string>()
      for (const file of Object.keys(files)) {
        if (!file.startsWith(`${path}/`)) continue
        const rest = file.slice(path.length + 1)
        const first = rest.split('/')[0]
        if (first !== undefined && rest.includes('/')) names.add(first)
      }
      if (names.size === 0) {
        const error = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException
        error.code = 'ENOENT'
        throw error
      }
      return [...names]
    },
    exists: async (path) => path in files || Object.keys(files).some((file) => file.startsWith(`${path}/`)),
  }
}

function parseJson(text: string): unknown {
  return JSON.parse(text)
}

function options(
  files: Readonly<Record<string, string>>,
  extra: Partial<LoadPresetDefinitionsOptions> = {},
): LoadPresetDefinitionsOptions {
  return {
    packageRoot: '/pkg',
    home: '/home/user/.dsh',
    fs: fakeFs(files),
    parseYaml: parseJson,
    ...extra,
  }
}

test('reads built-in presets with metadata and composition', async () => {
  const result = await loadPresetDefinitions(
    options({
      '/pkg/presets/standard/preset.yml': JSON.stringify({
        name: 'Standard mode',
        description: 'Work with code.',
        order: 1,
      }),
      '/pkg/presets/standard/agent.cordis.yml': JSON.stringify([{ id: 'persona', name: '@deepseek-ai/dsh-persona' }]),
      '/pkg/presets/minimal/preset.yml': JSON.stringify({ order: 3 }),
      '/pkg/presets/minimal/agent.cordis.yml': JSON.stringify([]),
    }),
  )

  assert.deepEqual(result.diagnostics, [])
  assert.deepEqual(
    result.presets.map((preset) => ({ id: preset.id, source: preset.source, name: preset.name, order: preset.order })),
    [
      { id: 'minimal', source: 'builtin', name: undefined, order: 3 },
      { id: 'standard', source: 'builtin', name: 'Standard mode', order: 1 },
    ],
  )
  assert.equal(result.presets[1]?.description, 'Work with code.')
  assert.equal(result.presets[1]?.path, '/pkg/presets/standard/agent.cordis.yml')
  assert.deepEqual(result.presets[1]?.plugins, [{ id: 'persona', name: '@deepseek-ai/dsh-persona' }])
})

test('a user preset with the same id overrides the built-in definition', async () => {
  const result = await loadPresetDefinitions(
    options({
      '/pkg/presets/standard/preset.yml': JSON.stringify({ name: 'Built-in' }),
      '/pkg/presets/standard/agent.cordis.yml': JSON.stringify([{ id: 'builtin', name: 'builtin' }]),
      '/home/user/.dsh/.agent-presets/standard/preset.yml': JSON.stringify({ name: 'Mine' }),
      '/home/user/.dsh/.agent-presets/standard/agent.cordis.yml': JSON.stringify([{ id: 'mine', name: 'mine' }]),
      '/home/user/.dsh/.agent-presets/extra/preset.yml': JSON.stringify({ name: 'Extra' }),
      '/home/user/.dsh/.agent-presets/extra/agent.cordis.yml': JSON.stringify([]),
    }),
  )

  assert.deepEqual(result.diagnostics, [])
  const byId = new Map(result.presets.map((preset) => [preset.id, preset]))
  assert.equal(byId.get('standard')?.source, 'user')
  assert.equal(byId.get('standard')?.name, 'Mine')
  assert.deepEqual(byId.get('standard')?.plugins, [{ id: 'mine', name: 'mine' }])
  assert.equal(byId.get('extra')?.source, 'user')
})

test('skips unusable directories and reports one diagnostic each', async () => {
  const result = await loadPresetDefinitions(
    options({
      '/pkg/presets/no-metadata/agent.cordis.yml': '[]',
      '/pkg/presets/broken-metadata/preset.yml': 'not json',
      '/pkg/presets/broken-metadata/agent.cordis.yml': '[]',
      '/pkg/presets/no-composition/preset.yml': '{}',
      '/pkg/presets/broken-composition/preset.yml': '{}',
      '/pkg/presets/broken-composition/agent.cordis.yml': 'not json',
      '/pkg/presets/not-a-list/preset.yml': '{}',
      '/pkg/presets/not-a-list/agent.cordis.yml': '{"id":"x"}',
      '/pkg/presets/Bad_Id/preset.yml': '{}',
      '/pkg/presets/Bad_Id/agent.cordis.yml': '[]',
      '/pkg/presets/bad-order/preset.yml': JSON.stringify({ order: 'first' }),
      '/pkg/presets/bad-order/agent.cordis.yml': '[]',
    }),
  )

  assert.deepEqual(result.diagnostics.map((diagnostic) => diagnostic.id).sort(), [
    'Bad_Id',
    'bad-order',
    'broken-composition',
    'broken-metadata',
    'no-composition',
    'no-metadata',
    'not-a-list',
  ])
  const reasons = new Map(result.diagnostics.map((diagnostic) => [diagnostic.id, diagnostic.reason]))
  assert.match(String(reasons.get('no-metadata')), /missing preset\.yml/u)
  assert.match(String(reasons.get('broken-metadata')), /invalid preset\.yml/u)
  assert.match(String(reasons.get('no-composition')), /missing agent\.cordis\.yml/u)
  assert.match(String(reasons.get('broken-composition')), /invalid agent\.cordis\.yml/u)
  assert.match(String(reasons.get('not-a-list')), /top-level entry list/u)
  assert.match(String(reasons.get('Bad_Id')), /invalid preset id/u)
  assert.match(String(reasons.get('bad-order')), /order must be a finite number/u)
  assert.equal(result.presets.length, 0)
})

test('an empty user directory is normal, a missing built-in directory is diagnosed', async () => {
  const empty = await loadPresetDefinitions(options({}))
  assert.deepEqual(
    empty.diagnostics.map((diagnostic) => diagnostic.id),
    [BUILTIN_PRESETS_DIR],
  )

  const builtinsOnly = await loadPresetDefinitions(
    options({
      '/pkg/presets/standard/preset.yml': '{}',
      '/pkg/presets/standard/agent.cordis.yml': '[]',
    }),
  )
  assert.deepEqual(builtinsOnly.diagnostics, [])
})

test('defaultDshHome honours DSH_HOME and falls back to ~/.dsh', () => {
  assert.equal(defaultDshHome({ DSH_HOME: '/custom/dsh' }, '/home/user'), '/custom/dsh')
  assert.equal(defaultDshHome({}, '/home/user'), join('/home/user', '.dsh'))
})
