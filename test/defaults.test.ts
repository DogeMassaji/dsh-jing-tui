import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_AGENT_PRESET,
  DEFAULT_PERMISSION_PRESET,
  DEFAULT_SETTINGS,
  DefaultsStore,
  type GlobalSettings,
} from '../src/dsh/defaults.js'

function withStore(run: (store: DefaultsStore, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'jing-defaults-'))
  try {
    run(new DefaultsStore({ path: join(dir, 'defaults.json') }), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function settings(overrides: Partial<GlobalSettings> = {}): GlobalSettings {
  return { ...DEFAULT_SETTINGS, ...overrides }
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

test('settings default to fold/fold with interjection when the file has none', () => {
  withStore((store) => {
    assert.deepEqual(store.settings(), DEFAULT_SETTINGS)
    assert.equal(store.settings().sendWhileRunning, 'interject')
    assert.deepEqual(store.load(), { preset: 'standard', permission: 'workspace-write' })
  })
})

test('steps view persists three states and invalid values fall back', () => {
  withStore((store, dir) => {
    store.setSettings({ stepsView: 'fold' })
    assert.deepEqual(store.settings(), settings({ stepsView: 'fold' }))
    const reloaded = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.equal(reloaded.settings().stepsView, 'fold')

    writeFileSync(
      store.path,
      JSON.stringify({ settings: { stepsView: 'bogus', toolsView: 'expand' } }),
      'utf8',
    )
    const partial = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.deepEqual(partial.settings(), settings({ toolsView: 'expand' }))
  })
})

test('send while running persists both modes and invalid values fall back', () => {
  withStore((store, dir) => {
    store.setSettings({ sendWhileRunning: 'queue' })
    assert.equal(store.settings().sendWhileRunning, 'queue')

    const reloaded = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.equal(reloaded.settings().sendWhileRunning, 'queue')

    writeFileSync(
      store.path,
      JSON.stringify({ settings: { sendWhileRunning: 'bogus', toolsView: 'expand' } }),
      'utf8',
    )
    const partial = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.deepEqual(partial.settings(), settings({ toolsView: 'expand' }))
  })
})

test('setting one view persists both settings and a new store reads them back', () => {
  withStore((store, dir) => {
    store.setSettings({ thinkingView: 'expand' })
    assert.deepEqual(store.settings(), settings({ thinkingView: 'expand' }))

    const reloaded = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.deepEqual(reloaded.settings(), settings({ thinkingView: 'expand' }))
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'defaults.json'), 'utf8')), {
      preset: 'standard',
      permission: 'workspace-write',
      settings: settings({ thinkingView: 'expand' }),
    })
  })
})

test('settings writes keep preset and permission intact, and vice versa', () => {
  withStore((store, dir) => {
    store.setPreset('ptc')
    store.setSettings({ toolsView: 'expand' })
    store.setPermission('read-only')

    const reloaded = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.equal(reloaded.preset(), 'ptc')
    assert.equal(reloaded.permission(), 'read-only')
    assert.deepEqual(reloaded.settings(), settings({ toolsView: 'expand' }))
  })
})

test('unknown or partial settings degrade field by field', () => {
  withStore((store, dir) => {
    writeFileSync(
      store.path,
      JSON.stringify({ preset: 'minimal', settings: { thinkingView: 'bogus', toolsView: 'expand' } }),
      'utf8',
    )
    const partial = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.deepEqual(partial.settings(), settings({ toolsView: 'expand' }))
    assert.equal(partial.preset(), 'minimal')
  })
})

test('writes preserve unknown top-level fields from other versions', () => {
  withStore((store, dir) => {
    writeFileSync(
      store.path,
      JSON.stringify({ preset: 'minimal', permission: 'read-only', futureFlag: true }),
      'utf8',
    )
    const loaded = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.equal(loaded.preset(), 'minimal')
    loaded.setSettings({ thinkingView: 'expand' })
    const written = JSON.parse(readFileSync(join(dir, 'defaults.json'), 'utf8'))
    assert.equal(written.futureFlag, true)
    assert.equal(written.preset, 'minimal')
    assert.equal(written.permission, 'read-only')
    assert.deepEqual(written.settings, settings({ thinkingView: 'expand' }))
  })
})
