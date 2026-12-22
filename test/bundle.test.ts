import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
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
  assert.equal((manifest.engines as Record<string, string>).node, '>=24.9.0')
  assert.equal((manifest.dependencies as Record<string, string>)['@earendil-works/pi-tui'], '1.6.1')
  assert.equal((manifest.dependencies as Record<string, string>)['@deepseek-ai/dsh-api-workspace-files'], '0.2.2-rc.5')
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

test('bundle patch inserts workspace services, the preset host, then the TUI row', async () => {
  const patch = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), jsYaml) as Array<
    Record<string, unknown>
  >
  assert.deepEqual(patch[0], {
    insert: [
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
    ],
  })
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
