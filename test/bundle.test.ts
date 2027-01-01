import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from 'yaml'
import { diagnoseMissingServices, sanitizeLog, startPlugin } from '../src/plugin/index.js'
import { jsYaml } from './fixtures/yaml.js'

test('package exposes a DSH bundle and pi-tui runtime dependency', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as Record<
    string,
    unknown
  >
  assert.equal(manifest.name, 'dsh-jing-tui')
  assert.deepEqual(manifest.bin, { 'jing-tui': './dist/cli/jing-tui.js' })
  assert.deepEqual(manifest.dsh, { bundle: { patch: './cordis.patch.yml' } })
  assert.deepEqual(manifest.exports, {
    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    './locale/*.json': './locale/*.json',
    './icon': './icon.png',
  })
  assert.deepEqual(manifest.files, [
    'dist',
    'cordis.patch.yml',
    'README.md',
    'README.zh-CN.md',
    'presets',
    'locale',
    'icon.png',
  ])
  assert.equal((manifest.engines as Record<string, string>).node, '^24.22.3 || >=26.13.1')
  assert.equal((manifest.dependencies as Record<string, string>)['@earendil-works/pi-tui'], '1.6.1')
  assert.equal(
    (manifest.dependencies as Record<string, string>)['@deepseek-ai/dsh-api-workspace-files'],
    '0.2.3-alpha.3',
  )
  assert.equal(
    (manifest.dependencies as Record<string, string>)['@deepseek-ai/dsh-cordis-host-runner'],
    '0.2.3-alpha.3',
  )
  assert.equal(Object.hasOwn(manifest.dependencies as Record<string, string>, '@deepseek-ai/dsh-tool-cordis'), false)
})

const DSH_VERSION = '0.2.3-alpha.3'
const CORDIS_VERSION = '4.2.1'
const NODE_RANGE = '^24.22.3 || >=26.13.1'

test('DSH, Cordis and Node baselines are exact in the manifest and lockfile', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    engines?: Record<string, string>
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const dependencies = manifest.dependencies ?? {}
  const devDependencies = manifest.devDependencies ?? {}
  assert.equal(manifest.engines?.node, NODE_RANGE)
  const runtimeDsh = Object.keys(dependencies).filter((name) => name.startsWith('@deepseek-ai/dsh-'))
  const devDsh = Object.keys(devDependencies).filter((name) => name.startsWith('@deepseek-ai/dsh-'))
  assert.ok(runtimeDsh.length > 0, 'runtime DSH dependencies are declared')
  assert.ok(devDsh.length > 0, 'development DSH dependencies are declared')
  for (const name of runtimeDsh) assert.equal(dependencies[name], DSH_VERSION, `${name} runtime version`)
  for (const name of devDsh) assert.equal(devDependencies[name], DSH_VERSION, `${name} dev version`)
  assert.equal(devDependencies['@deepseek-ai/cordis'], CORDIS_VERSION)
  assert.equal(dependencies['@deepseek-ai/dsh-cordis-host-runner'], DSH_VERSION)

  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
    packages?: Record<
      string,
      {
        version?: string
        engines?: Record<string, string>
        dependencies?: Record<string, string>
        devDependencies?: Record<string, string>
      }
    >
  }
  const packages = lock.packages ?? {}
  const root = packages[''] ?? {}
  assert.equal(root.engines?.node, NODE_RANGE)
  for (const name of runtimeDsh) {
    assert.equal(root.dependencies?.[name], DSH_VERSION, `lock root declares ${name}`)
    assert.equal(packages[`node_modules/${name}`]?.version, DSH_VERSION, `lock resolves ${name}`)
  }
  for (const name of devDsh) {
    assert.equal(root.devDependencies?.[name], DSH_VERSION, `lock root declares ${name}`)
    assert.equal(packages[`node_modules/${name}`]?.version, DSH_VERSION, `lock resolves ${name}`)
  }
  assert.equal(root.devDependencies?.['@deepseek-ai/cordis'], CORDIS_VERSION)
  assert.equal(packages['node_modules/@deepseek-ai/cordis']?.version, CORDIS_VERSION)
  for (const [path, entry] of Object.entries(packages)) {
    if (/(?:^|\/)node_modules\/@deepseek-ai\/dsh-[^/]+$/u.test(path)) {
      assert.equal(entry.version, DSH_VERSION, `${path} resolves to the target DSH version`)
    }
  }
})

const RUNTIME_DSH_DEPENDENCIES = [
  '@deepseek-ai/dsh-api-workspace-files',
  '@deepseek-ai/dsh-cordis-host-runner',
  '@deepseek-ai/dsh-office-kit',
  '@deepseek-ai/dsh-skill-office',
  '@deepseek-ai/dsh-workspace',
] as const

test('runtime DSH dependencies are exactly the five allowlisted bundle rows', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  const dependencies = manifest.dependencies ?? {}
  const runtimeDsh = Object.keys(dependencies)
    .filter((name) => name.startsWith('@deepseek-ai/'))
    .sort()
  assert.deepEqual(runtimeDsh, [...RUNTIME_DSH_DEPENDENCIES].sort())
  for (const name of RUNTIME_DSH_DEPENDENCIES) {
    assert.equal(dependencies[name], DSH_VERSION, `${name} runtime version`)
  }
  assert.equal(Object.hasOwn(dependencies, '@deepseek-ai/dsh-tool-cordis'), false)
})

const HOST_OWNED_ROWS = [
  'tool-plugin-manager',
  'tool-bash',
  'tool-pwsh',
  'tool-jobs',
  'tool-fs',
  'tool-fs-search',
  'skill-filesystem',
  'tool-skill',
  'command-goal',
  'tool-goal',
  'plan-mode',
  'compaction-basic',
  'command-compact',
  'tool-result-pruner',
  'tool-subagent-control',
  'tool-subagent',
  'tool-subagent-fork',
  'workflow-ptc',
  'tool-workflow',
  'agent-instructions',
  'tool-todo',
  'tool-web',
]

interface LoaderEntry {
  options: { id: string; name: string }
  disabled?: boolean
}

function jsExpression(value: unknown, label: string): string {
  const expression = (value as { __jsExpr?: unknown } | undefined)?.__jsExpr
  assert.equal(typeof expression, 'string', `${label} carries a !!js expression`)
  assert.ok(typeof expression === 'string')
  return expression
}

function assertHostRowDisabledExpr(row: Record<string, unknown>, officialId: string, packageName: string): void {
  const expression = jsExpression(row.disabled, `${String(row.id)} disabled`)
  const isDisabled = (entries: readonly LoaderEntry[]): unknown =>
    runInNewContext(expression, { ctx: { loader: { entries: () => entries } } })
  const activeHostRow = {
    options: { id: officialId, name: packageName },
    disabled: false,
  }
  assert.equal(
    isDisabled([activeHostRow]),
    true,
    `${packageName}: disabled when the host already has an active official row`,
  )
  assert.equal(
    isDisabled([{ ...activeHostRow, disabled: true }]),
    false,
    `${packageName}: an inactive host row does not disable the row`,
  )
  assert.equal(
    isDisabled([{ options: { id: 'some-other-id', name: packageName }, disabled: false }]),
    false,
    `${packageName}: the host row id must match the official row`,
  )
  assert.equal(
    isDisabled([{ options: { id: officialId, name: '@deepseek-ai/other-package' }, disabled: false }]),
    false,
    `${packageName}: the host row package name must match`,
  )
  assert.equal(isDisabled([]), false, `${packageName}: an empty loader does not disable the row`)
}

test('bundle patch inserts workspace services, host runner, Office/skill rows, the preset host, then the TUI row', async () => {
  const patch = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), jsYaml) as Array<
    Record<string, unknown>
  >
  const insert = patch[0]?.insert
  assert.ok(Array.isArray(insert), 'the first patch entry inserts rows')
  const rows = insert as Array<Record<string, unknown>>
  const expectedExisting = [
    {
      id: 'dsh-jing-tui-workspace',
      name: '@deepseek-ai/dsh-workspace',
      // The `!!js` tag is evaluated by the host loader; the tag keeps the expression.
      disabled: {
        __jsExpr:
          "[...ctx.loader.entries()].some(entry => entry.options.id === 'workspace' && entry.options.name === '@deepseek-ai/dsh-workspace' && !entry.disabled)",
      },
    },
    {
      id: 'dsh-jing-tui-workspace-files',
      name: '@deepseek-ai/dsh-api-workspace-files',
      disabled: {
        __jsExpr:
          "[...ctx.loader.entries()].some(entry => entry.options.id === 'workspace-files' && entry.options.name === '@deepseek-ai/dsh-api-workspace-files' && !entry.disabled)",
      },
    },
    { id: 'preset-host', name: './dist/plugin/preset-host/host.js', config: { default: 'standard' } },
    { id: 'dsh-jing-tui', name: 'dsh-jing-tui' },
  ]
  for (const expected of expectedExisting) {
    assert.deepEqual(
      rows.find((row) => row.id === expected.id),
      expected,
      `${expected.id} row`,
    )
  }
  const indexOfId = (id: string): number => rows.findIndex((row) => row.id === id)
  const rowByName = (name: string): Record<string, unknown> => {
    const matching = rows.filter((row) => row.name === name)
    assert.equal(matching.length, 1, `${name} row is inserted exactly once`)
    const [row] = matching
    assert.ok(row !== undefined)
    return row
  }

  const insertedPackages: ReadonlyArray<{
    readonly name: string
    readonly officialId: string
    readonly existingId?: string
  }> = [
    { name: '@deepseek-ai/dsh-workspace', officialId: 'workspace', existingId: 'dsh-jing-tui-workspace' },
    {
      name: '@deepseek-ai/dsh-api-workspace-files',
      officialId: 'workspace-files',
      existingId: 'dsh-jing-tui-workspace-files',
    },
    {
      name: '@deepseek-ai/dsh-cordis-host-runner',
      officialId: 'cordis-host-runner',
      existingId: 'dsh-jing-tui-cordis-host-runner',
    },
    { name: '@deepseek-ai/dsh-office-kit', officialId: 'office-kit' },
    { name: '@deepseek-ai/dsh-skill-office', officialId: 'skill-office' },
  ]

  const presetHostIndex = indexOfId('preset-host')
  assert.ok(presetHostIndex >= 0, 'the preset host row exists')
  for (const expected of insertedPackages) {
    const row = rowByName(expected.name)
    assert.equal(typeof row.id, 'string', `${expected.name} row has an id`)
    if (expected.existingId !== undefined) {
      assert.equal(row.id, expected.existingId)
    } else {
      assert.ok(String(row.id).startsWith('dsh-jing-tui-'), `${expected.name} row has a TUI-specific id`)
    }
    assertHostRowDisabledExpr(row, expected.officialId, expected.name)
    assert.ok(indexOfId(String(row.id)) < presetHostIndex, `${expected.name} row is inserted before preset-host`)
  }

  const subagentSettingsName = '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
  const subagentSettings = rowByName(subagentSettingsName)
  assert.equal(subagentSettings.id, 'dsh-jing-tui-subagent-model-selection-settings')
  assert.ok(
    indexOfId(String(subagentSettings.id)) < presetHostIndex,
    `${subagentSettingsName} row is inserted before preset-host`,
  )
  const subagentSettingsDisabled = jsExpression(subagentSettings.disabled, `${subagentSettingsName} disabled`)
  const isSubagentSettingsDisabled = (entries: readonly LoaderEntry[], resolvable: boolean): unknown =>
    runInNewContext(subagentSettingsDisabled, {
      ctx: { baseUrl: 'file:///profile/', loader: { entries: () => entries } },
      process: {
        getBuiltinModule: (id: string) => {
          assert.equal(id, 'node:module')
          return {
            createRequire: (baseUrl: unknown) => {
              assert.equal(baseUrl, 'file:///profile/')
              return {
                resolve: (specifier: string) => {
                  assert.equal(specifier, subagentSettingsName)
                  if (!resolvable) throw new Error('subpath missing')
                  return '/host/model-selection-settings.js'
                },
              }
            },
          }
        },
      },
    })
  assert.equal(isSubagentSettingsDisabled([], false), true, 'a host without the subpath disables the row')
  assert.equal(isSubagentSettingsDisabled([], true), false, 'a TUI-only host with the subpath enables the row')
  const activeOfficialRow = {
    options: { id: 'subagent-model-selection-settings', name: subagentSettingsName },
    disabled: false,
  }
  assert.equal(
    isSubagentSettingsDisabled([activeOfficialRow], true),
    true,
    'an active official row disables the TUI duplicate',
  )
  assert.equal(
    isSubagentSettingsDisabled([{ ...activeOfficialRow, disabled: true }], true),
    false,
    'an inactive official row keeps the TUI row enabled',
  )

  const workspaceIndex = indexOfId('dsh-jing-tui-workspace')
  const workspaceFilesIndex = indexOfId('dsh-jing-tui-workspace-files')
  const runnerIndex = indexOfId('dsh-jing-tui-cordis-host-runner')
  const tuiIndex = indexOfId('dsh-jing-tui')
  assert.ok(workspaceIndex < workspaceFilesIndex, 'workspace is inserted before workspace-files')
  assert.ok(workspaceFilesIndex < presetHostIndex, 'workspace-files is inserted before preset-host')
  assert.ok(runnerIndex < presetHostIndex, 'cordis-host-runner is inserted before preset-host')
  assert.ok(presetHostIndex < tuiIndex, 'preset-host is inserted before dsh-jing-tui')

  const officeConfig = rowByName('@deepseek-ai/dsh-office-kit').config as Record<string, unknown> | undefined
  assert.ok(officeConfig !== undefined, 'office-kit carries config')
  const officeOutputExpr = jsExpression(officeConfig.outputDirectory, 'office-kit outputDirectory')
  const officeOutput = runInNewContext(officeOutputExpr, {
    dshHomePath: (...segments: string[]) => ['/stub-dsh-home', ...segments].join('/'),
  })
  assert.equal(officeOutput, '/stub-dsh-home/office-kit/outputs', 'office-kit writes under the DSH home')

  const skillConfig = rowByName('@deepseek-ai/dsh-skill-office').config as Record<string, unknown> | undefined
  assert.ok(skillConfig !== undefined, 'skill-office carries config')
  const pythonEnvExpr = jsExpression(skillConfig.pythonEnvironment, 'skill-office pythonEnvironment')
  const evaluatePythonEnvironment = (profile: string, primaryRuntime: string | undefined): unknown =>
    runInNewContext(pythonEnvExpr, {
      ctx: {
        get: (service: string) => (service === 'profileContext' ? { name: profile } : undefined),
      },
      process: { env: primaryRuntime === undefined ? {} : { DSH_PRIMARY_RUNTIME: primaryRuntime } },
    })
  assert.equal(
    evaluatePythonEnvironment('desktop', 'dsh-primary-runtime'),
    'workspace-dependencies',
    'desktop profiles with a primary runtime use workspace dependencies',
  )
  assert.equal(
    evaluatePythonEnvironment('desktop', undefined),
    'user',
    'desktop without a primary runtime uses user Python',
  )
  assert.equal(
    evaluatePythonEnvironment('web', 'dsh-primary-runtime'),
    'user',
    'non-desktop profiles use the user Python environment',
  )

  const mcpRows = rows.filter(
    (row) => typeof row.name === 'string' && row.name.startsWith('@deepseek-ai/dsh-mcp-manager'),
  )
  assert.deepEqual(mcpRows, [], 'the removed mcp-manager host row is absent')

  const toolCordisRows = rows.filter(
    (row) =>
      typeof row.name === 'string' &&
      (row.name === '@deepseek-ai/dsh-tool-cordis' || row.name.startsWith('@deepseek-ai/dsh-tool-cordis/')),
  )
  assert.deepEqual(toolCordisRows, [], 'the removed tool-cordis host row is absent')
})

test('host-layer tool rows the presets own are disabled', async () => {
  const patch = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), jsYaml) as Array<
    Record<string, unknown>
  >
  const disabled = patch.filter((row) => row.disabled === true).map((row) => String(row.id))
  assert.deepEqual(disabled, HOST_OWNED_ROWS)
  // A disabled row must be composed again by at least the standard preset,
  // otherwise turning it off would remove the capability for every mode.
  const standard = parse(
    await readFile(new URL('../presets/standard/agent.cordis.yml', import.meta.url), 'utf8'),
    jsYaml,
  ) as unknown
  const declared = new Set<string>()
  JSON.stringify(standard, (_key, value) => {
    if (value !== null && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
      declared.add((value as { id: string }).id)
    }
    return value
  })
  for (const id of HOST_OWNED_ROWS) assert.ok(declared.has(id), `standard re-declares ${id}`)
})

test('built entry exports the plugin surface, Config schema and no runtime DSH imports', async () => {
  // Use a URL so typechecking works before `dist/` has been built.
  const entry = (await import(new URL('../dist/index.js', import.meta.url).href)) as Record<string, unknown>
  assert.equal(entry.name, 'dsh-jing-tui')
  assert.equal(entry.inject, undefined)
  assert.equal(typeof entry.apply, 'function')
  const schema = entry.Config as {
    '~standard'?: { version?: number; vendor?: string; validate?: (value: unknown) => unknown }
  }
  assert.equal(schema['~standard']?.version, 1)
  assert.equal(schema['~standard']?.vendor, 'dsh-jing-tui')
  assert.deepEqual(schema['~standard']?.validate?.({ cwd: '/tmp/project' }), { value: { cwd: '/tmp/project' } })
})

test('non-TTY startup reports a diagnostic and calls appExit', () => {
  const codes: number[] = []
  let effectDisposer: (() => Promise<void>) | undefined
  const originalWrite = process.stderr.write
  let stderr = ''
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof process.stderr.write
  try {
    const ctx = {
      agents: {},
      effect: (callback: () => (() => Promise<void>) | undefined) => {
        effectDisposer = callback()
        return () => {}
      },
      get: () => undefined,
      appExit: (code: number) => codes.push(code),
    }
    startPlugin(ctx as never)
  } finally {
    process.stderr.write = originalWrite
  }
  assert.deepEqual(codes, [1])
  assert.match(stderr, /needs an interactive terminal/)
  assert.equal(typeof effectDisposer, 'function')
})

test('missing service diagnostic writes stderr and exits', () => {
  const codes: number[] = []
  const originalWrite = process.stderr.write
  let stderr = ''
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof process.stderr.write
  try {
    diagnoseMissingServices({ appExit: (code: number) => codes.push(code) } as never)
  } finally {
    process.stderr.write = originalWrite
  }
  assert.deepEqual(codes, [1])
  assert.match(stderr, /requires the DSH agents service/)
})

test('host log redaction removes common credential fields', () => {
  assert.equal(sanitizeLog('api_key: sk-secret'), 'api_key: [redacted]')
  assert.equal(sanitizeLog('Authorization=Bearer abc.def'), 'Authorization=[redacted]')
  assert.equal(sanitizeLog('failed with sk-live-1234567890'), 'failed with [redacted]')
  assert.equal(sanitizeLog('Bearer abc.def rejected'), 'Bearer [redacted] rejected')
  assert.equal(sanitizeLog('api_key=plain-secret'), 'api_key=[redacted]')
  assert.equal(sanitizeLog('ordinary line'), 'ordinary line')
})
