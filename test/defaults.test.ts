import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_AGENT_PRESET,
  DEFAULT_PERMISSION_PRESET,
  DefaultsStore,
} from '../src/dsh/defaults.js'

function withStore(run: (store: DefaultsStore, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'jing-defaults-'))
  try {
    run(new DefaultsStore({ path: join(dir, 'defaults.json') }), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('missing defaults file falls back to the initial agent preset and permission', () => {
  withStore((store) => {
    assert.equal(store.preset(), DEFAULT_AGENT_PRESET)
    assert.equal(store.permission(), DEFAULT_PERMISSION_PRESET)
    assert.deepEqual(store.load(), { preset: 'standard', permission: 'workspace-write' })
  })
})

test('setting a default persists both fields and a new store reads them back', () => {
  withStore((store, dir) => {
    store.setPreset('ptc')
    store.setPermission('read-only')

    const reloaded = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.equal(reloaded.preset(), 'ptc')
    assert.equal(reloaded.permission(), 'read-only')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'defaults.json'), 'utf8')), {
      preset: 'ptc',
      permission: 'read-only',
    })
  })
})

test('malformed or partial files degrade per field instead of throwing', () => {
  withStore((store, dir) => {
    writeFileSync(store.path, '{not json', 'utf8')
    assert.equal(store.preset(), DEFAULT_AGENT_PRESET)
    assert.equal(store.permission(), DEFAULT_PERMISSION_PRESET)

    writeFileSync(store.path, JSON.stringify({ preset: 'minimal' }), 'utf8')
    const partial = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.equal(partial.preset(), 'minimal')
    assert.equal(partial.permission(), DEFAULT_PERMISSION_PRESET)
  })
})
