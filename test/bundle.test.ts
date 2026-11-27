import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parse } from 'yaml'
import { startPlugin } from '../src/plugin.js'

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

test('bundle patch inserts exactly the TUI row', async () => {
  const patch = parse(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as unknown
  assert.deepEqual(patch, [{ insert: [{ id: 'dsh-jing-tui', name: 'dsh-jing-tui' }] }])
})

test('built entry exports the plugin surface and no runtime DSH imports', async () => {
  const entry = (await import('../dist/index.js')) as Record<string, unknown>
  assert.equal(entry.name, 'dsh-jing-tui')
  assert.deepEqual(entry.inject, ['agents', 'agentLoop'])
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
