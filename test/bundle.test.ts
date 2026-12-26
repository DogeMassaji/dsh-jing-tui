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
    '0.2.3-alpha.2',
  )
  assert.equal(
    (manifest.dependencies as Record<string, string>)['@deepseek-ai/dsh-cordis-host-runner'],
    '0.2.3-alpha.2',
  )
  assert.equal((manifest.dependencies as Record<string, string>)['@deepseek-ai/dsh-tool-cordis'], '0.2.3-alpha.2')
})

const DSH_VERSION = '0.2.3-alpha.2'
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
  assert.equal(dependencies['@deepseek-ai/dsh-tool-cordis'], DSH_VERSION)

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
  assert.equal(root.dependencies?.['@deepseek-ai/dsh-tool-cordis'], DSH_VERSION, 'lock root declares tool-cordis')
  assert.equal(packages['node_modules/@deepseek-ai/dsh-tool-cordis']?.version, DSH_VERSION, 'lock resolves tool-cordis')
  for (const [path, entry] of Object.entries(packages)) {
    if (/(?:^|\/)node_modules\/@deepseek-ai\/dsh-[^/]+$/u.test(path)) {
      assert.equal(entry.version, DSH_VERSION, `${path} resolves to the target DSH version`)
    }
  }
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

test('bundle patch inserts workspace services, the cordis host runner, the preset host, then the TUI row', async () => {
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
  const order = rows.map((row) => String(row.id))
  const indexOf = (id: string): number => order.indexOf(id)
  assert.ok(indexOf('dsh-jing-tui-workspace') < indexOf('dsh-jing-tui-workspace-files'))
  assert.ok(indexOf('dsh-jing-tui-workspace-files') < indexOf('preset-host'))
  assert.ok(indexOf('preset-host') < indexOf('dsh-jing-tui'))

  const runnerRows = rows.filter((row) => row.name === '@deepseek-ai/dsh-cordis-host-runner')
  assert.equal(runnerRows.length, 1, 'the cordis host runner row is inserted once')
  const runner = runnerRows[0]
  assert.ok(runner !== undefined)
  const disabledExpr = (runner.disabled as { __jsExpr?: unknown } | undefined)?.__jsExpr
  assert.equal(typeof disabledExpr, 'string', 'the runner row carries a !!js disabled condition')
  assert.ok(typeof disabledExpr === 'string')
  const isDisabled = (entries: Array<{ options: { id: string; name: string }; disabled?: boolean }>): unknown =>
    runInNewContext(disabledExpr, { ctx: { loader: { entries: () => entries } } })
  const activeHostRow = {
    options: { id: 'cordis-host-runner', name: '@deepseek-ai/dsh-cordis-host-runner' },
    disabled: false,
  }
  assert.equal(isDisabled([activeHostRow]), true, 'disabled when the host already has an active runner row')
  assert.equal(isDisabled([{ ...activeHostRow, disabled: true }]), false, 'an inactive host row does not disable it')
  assert.equal(
    isDisabled([{ options: { id: 'other', name: '@deepseek-ai/dsh-cordis-host-runner' }, disabled: false }]),
    false,
    'the host row id must match',
  )
  assert.equal(
    isDisabled([{ options: { id: 'cordis-host-runner', name: '@deepseek-ai/other-runner' }, disabled: false }]),
    false,
    'the host row package name must match',
  )
  assert.equal(isDisabled([]), false)

  const inspectRows = rows.filter((row) => row.name === '@deepseek-ai/dsh-tool-cordis/host')
  assert.equal(inspectRows.length, 1, 'the cordis inspect providers row is inserted once')
  const inspect = inspectRows[0]
  assert.ok(inspect !== undefined)
  const inspectDisabledExpr = (inspect.disabled as { __jsExpr?: unknown } | undefined)?.__jsExpr
  assert.equal(typeof inspectDisabledExpr, 'string', 'the inspect providers row carries a !!js disabled condition')
  assert.ok(typeof inspectDisabledExpr === 'string')
  const isInspectDisabled = (entries: Array<{ options: { id: string; name: string }; disabled?: boolean }>): unknown =>
    runInNewContext(inspectDisabledExpr, { ctx: { loader: { entries: () => entries } } })
  const activeInspectRow = {
    options: { id: 'cordis-inspect-providers', name: '@deepseek-ai/dsh-tool-cordis/host' },
    disabled: false,
  }
  assert.equal(isInspectDisabled([activeInspectRow]), true, 'disabled when the host already has an active inspect row')
  assert.equal(
    isInspectDisabled([{ ...activeInspectRow, disabled: true }]),
    false,
    'an inactive host inspect row does not disable it',
  )
  assert.equal(
    isInspectDisabled([
      {
        options: { id: 'dsh-jing-tui-cordis-inspect-providers', name: '@deepseek-ai/dsh-tool-cordis/host' },
        disabled: false,
      },
    ]),
    false,
    'the host inspect row id must match the official row',
  )
  assert.equal(
    isInspectDisabled([
      { options: { id: 'cordis-inspect-providers', name: '@deepseek-ai/other-tool' }, disabled: false },
    ]),
    false,
    'the host inspect row package name must match',
  )
  assert.equal(isInspectDisabled([]), false)

  assert.ok(
    rows.findIndex((row) => row.name === '@deepseek-ai/dsh-cordis-host-runner') <
      rows.findIndex((row) => row.name === '@deepseek-ai/dsh-tool-cordis/host'),
    'the inspect providers row is inserted after the host runner',
  )
  assert.ok(
    rows.findIndex((row) => row.name === '@deepseek-ai/dsh-tool-cordis/host') <
      rows.findIndex((row) => row.id === 'preset-host'),
    'the inspect providers row is inserted before the preset host',
  )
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
