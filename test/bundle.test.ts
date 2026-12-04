import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parse } from 'yaml'
import { diagnoseMissingServices, sanitizeLog, startPlugin } from '../src/plugin.js'

test('package exposes a DSH bundle and pi-tui runtime dependency', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as Record<string, unknown>
  assert.equal(manifest.name, 'dsh-jing-tui')
  assert.deepEqual(manifest.dsh, { bundle: { patch: './cordis.patch.yml' } })
  assert.deepEqual(manifest.exports, {
    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
  })
  assert.equal((manifest.engines as Record<string, string>).node, '>=22.19.0')
  assert.equal((manifest.dependencies as Record<string, string>)['@earendil-works/pi-tui'], '1.6.1')
})

test('bundle patch inserts the preset host then the TUI row', async () => {
  const patch = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as unknown
  assert.deepEqual(patch, [{
    insert: [
      { id: 'preset-host', name: './dist/presets/host.js', config: { default: 'standard' } },
      { id: 'dsh-jing-tui', name: 'dsh-jing-tui' },
    ],
  }])
})

test('built entry exports the plugin surface and no runtime DSH imports', async () => {
  const entry = (await import('../dist/index.js')) as Record<string, unknown>
  assert.equal(entry.name, 'dsh-jing-tui')
  assert.equal(entry.inject, undefined)
  assert.equal(typeof entry.apply, 'function')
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
  assert.equal(sanitizeLog('ordinary line'), 'ordinary line')
})
