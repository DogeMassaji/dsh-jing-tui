import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_AGENT_PRESET,
  DEFAULT_PERMISSION_PRESET,
  DEFAULT_SETTINGS,
  DefaultsStore,
  type GlobalSettings,
  PreferencesStore,
  probeProcessAlive,
  RESUME_HISTORY_LIMIT,
} from '../src/adapters/platform/preferences.js'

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

    writeFileSync(store.path, JSON.stringify({ settings: { stepsView: 'bogus', toolsView: 'expand' } }), 'utf8')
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

    writeFileSync(store.path, JSON.stringify({ settings: { sendWhileRunning: 'bogus', toolsView: 'expand' } }), 'utf8')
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
    writeFileSync(store.path, JSON.stringify({ preset: 'minimal', permission: 'read-only', futureFlag: true }), 'utf8')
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

test('resume history round-trips trimmed ids in visit order', () => {
  withStore((store, dir) => {
    store.setSettings({ toolsView: 'expand' })
    store.setResumeHistory([' beta ', 'alpha', 'beta', '   ', 'gamma'])

    assert.deepEqual(store.resumeHistory(), ['beta', 'alpha', 'gamma'])
    const reloaded = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.deepEqual(reloaded.resumeHistory(), ['beta', 'alpha', 'gamma'])
    assert.equal(reloaded.settings().toolsView, 'expand', 'the history write keeps settings')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'defaults.json'), 'utf8')).resumeHistory, [
      'beta',
      'alpha',
      'gamma',
    ])
  })
})

test('unchanged preset, permission and settings skip lock, temp files and directory touches', () => {
  withStore((store, dir) => {
    assert.equal(PreferencesStore, DefaultsStore)
    store.setPreset('ptc')
    store.setPermission('read-only')
    store.setSettings({ thinkingView: 'expand' })
    const lockPath = `${store.path}.lock`
    writeFileSync(lockPath, 'other:token', 'utf8')
    const old = new Date(Date.now() - 60_000)
    utimesSync(store.path, old, old)
    const blocked = new DefaultsStore({ path: store.path, lockTimeoutMs: 5, staleLockMs: 60_000 })

    blocked.setPreset(' ptc ')
    blocked.setPermission('read-only')
    blocked.setSettings({ thinkingView: 'expand' })

    assert.equal(statSync(store.path).mtimeMs, old.getTime())
    assert.equal(statSync(lockPath).size, 'other:token'.length)
    assert.deepEqual(
      readdirSync(dir).filter((name) => name !== 'defaults.json' && name !== 'defaults.json.lock'),
      [],
    )
  })
})

test('unchanged writes on a fresh directory do not create the directory', () => {
  const parent = mkdtempSync(join(tmpdir(), 'jing-defaults-parent-'))
  try {
    const path = join(parent, 'missing', 'defaults.json')
    const store = new DefaultsStore({ path })
    store.setPreset(DEFAULT_AGENT_PRESET)
    store.setPermission(DEFAULT_PERMISSION_PRESET)
    store.setSettings(DEFAULT_SETTINGS)
    store.setResumeHistory([])
    assert.deepEqual(readdirSync(parent), [])
    assert.equal(existsSync(path), false)
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('unchanged resume history skips the lock and file rewrite', () => {
  withStore((store, dir) => {
    store.setResumeHistory(['a', 'b'])
    const lockPath = `${store.path}.lock`
    writeFileSync(lockPath, 'other:token', 'utf8')
    const old = new Date(Date.now() - 60_000)
    utimesSync(store.path, old, old)
    const blocked = new DefaultsStore({ path: store.path, lockTimeoutMs: 5, staleLockMs: 60_000 })

    blocked.setResumeHistory([' a ', 'b', 'a'])

    assert.equal(statSync(store.path).mtimeMs, old.getTime())
    assert.equal(statSync(lockPath).size, 'other:token'.length)
    assert.deepEqual(store.resumeHistory(), ['a', 'b'])

    rmSync(lockPath)
    store.setResumeHistory(['b', 'a'])
    assert.deepEqual(store.resumeHistory(), ['b', 'a'])
    assert.ok(statSync(store.path).mtimeMs > old.getTime())
    assert.deepEqual(
      readdirSync(dir).filter((name) => name !== 'defaults.json'),
      [],
    )
  })
})

test('resume history keeps at most the newest 20 ids', () => {
  withStore((store) => {
    const ids = Array.from({ length: RESUME_HISTORY_LIMIT + 5 }, (_, index) => `s${index}`)
    store.setResumeHistory(ids)
    assert.deepEqual(store.resumeHistory(), ids.slice(0, RESUME_HISTORY_LIMIT))
  })
})

test('missing or malformed resume history degrades to an empty list', () => {
  withStore((store, dir) => {
    assert.deepEqual(store.resumeHistory(), [])

    writeFileSync(store.path, JSON.stringify({ preset: 'minimal', resumeHistory: 'oops' }), 'utf8')
    const malformed = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.deepEqual(malformed.resumeHistory(), [])
    assert.equal(malformed.preset(), 'minimal')

    writeFileSync(store.path, JSON.stringify({ resumeHistory: [' a ', 7, '', 'a', 'b', null] }), 'utf8')
    assert.deepEqual(new DefaultsStore({ path: join(dir, 'defaults.json') }).resumeHistory(), ['a', 'b'])

    writeFileSync(store.path, JSON.stringify({ resumeHistory: [1, 2, 3] }), 'utf8')
    assert.deepEqual(new DefaultsStore({ path: join(dir, 'defaults.json') }).resumeHistory(), [])
  })
})

test('resume history writes preserve unknown fields and vice versa', () => {
  withStore((store, dir) => {
    writeFileSync(store.path, JSON.stringify({ preset: 'minimal', permission: 'read-only', futureFlag: true }), 'utf8')
    const loaded = new DefaultsStore({ path: join(dir, 'defaults.json') })
    loaded.setResumeHistory(['a', 'b'])
    loaded.setPreset('ptc')

    const written = JSON.parse(readFileSync(join(dir, 'defaults.json'), 'utf8'))
    assert.equal(written.futureFlag, true)
    assert.equal(written.preset, 'ptc')
    assert.equal(written.permission, 'read-only')
    assert.deepEqual(written.resumeHistory, ['a', 'b'])
    assert.deepEqual(new DefaultsStore({ path: join(dir, 'defaults.json') }).resumeHistory(), ['a', 'b'])
  })
})

test('resumeHistory returns a copy and invalid JSON degrades to empty', () => {
  withStore((store, dir) => {
    store.setResumeHistory(['a', 'b'])
    const copy = store.resumeHistory()
    copy.push('c')
    copy[0] = 'changed'
    assert.deepEqual(store.resumeHistory(), ['a', 'b'], 'the caller cannot mutate the cache')

    writeFileSync(store.path, '{not json', 'utf8')
    const broken = new DefaultsStore({ path: join(dir, 'defaults.json') })
    assert.deepEqual(broken.resumeHistory(), [])
    assert.equal(broken.preset(), DEFAULT_AGENT_PRESET)
    assert.equal(broken.permission(), DEFAULT_PERMISSION_PRESET)
  })
})

test('settings writes preserve unknown nested fields', () => {
  withStore((store, dir) => {
    writeFileSync(
      store.path,
      JSON.stringify({
        preset: 'standard',
        permission: 'workspace-write',
        settings: { thinkingView: 'fold', toolsView: 'fold', futureKey: 1, nested: { keep: true } },
        futureFlag: true,
      }),
      'utf8',
    )
    const loaded = new DefaultsStore({ path: join(dir, 'defaults.json') })
    loaded.setSettings({ thinkingView: 'expand' })
    const written = JSON.parse(readFileSync(join(dir, 'defaults.json'), 'utf8'))
    assert.equal(written.futureFlag, true)
    assert.equal(written.settings.futureKey, 1)
    assert.deepEqual(written.settings.nested, { keep: true })
    assert.equal(written.settings.thinkingView, 'expand')
    assert.equal(written.settings.toolsView, 'fold')
  })
})

test('reads observe changes written by another store without reloading the process cache', () => {
  withStore((store, dir) => {
    store.setPreset('minimal')
    const other = new DefaultsStore({ path: join(dir, 'defaults.json') })
    other.setPermission('read-only')
    assert.equal(store.permission(), 'read-only')
    assert.equal(store.preset(), 'minimal')
  })
})

test('a held lock times out without corrupting the existing file', () => {
  withStore((store, dir) => {
    store.setPreset('minimal')
    const lockPath = `${store.path}.lock`
    writeFileSync(lockPath, 'other:token', 'utf8')
    const blocked = new DefaultsStore({ path: store.path, lockTimeoutMs: 12, staleLockMs: 60_000 })
    assert.throws(() => blocked.setSettings({ thinkingView: 'expand' }), /could not acquire defaults lock/u)
    assert.equal(new DefaultsStore({ path: store.path }).preset(), 'minimal')
    assert.equal(readdirSync(dir).filter((name) => name.endsWith('.tmp')).length, 0)
    rmSync(lockPath)
  })
})

test('a stale lock from a crashed process is reclaimed and cleaned', () => {
  withStore((store, dir) => {
    store.setPreset('minimal')
    const lockPath = `${store.path}.lock`
    writeFileSync(lockPath, 'dead:token', 'utf8')
    const old = new Date(Date.now() - 60_000)
    utimesSync(lockPath, old, old)
    const recovered = new DefaultsStore({ path: store.path, lockTimeoutMs: 200, staleLockMs: 1_000 })
    recovered.setPreset('ptc')
    assert.equal(new DefaultsStore({ path: store.path }).preset(), 'ptc')
    assert.equal(
      readdirSync(dir).some((name) => name.includes('.lock')),
      false,
    )
  })
})

test('writes use unique temporary files and leave no temp residue', () => {
  withStore((store, dir) => {
    store.setPreset('ptc')
    store.setPermission('read-only')
    store.setSettings({ toolsView: 'expand' })
    store.setResumeHistory(['a'])
    const leftovers = readdirSync(dir).filter((name) => name !== 'defaults.json')
    assert.deepEqual(leftovers, [])
  })
})

test('a read error while mutating throws without replacing the existing path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-defaults-dir-'))
  try {
    const path = join(dir, 'defaults.json')
    mkdirSync(path)
    const store = new DefaultsStore({ path })
    assert.deepEqual(store.load(), { preset: 'standard', permission: 'workspace-write' })
    assert.throws(() => store.setPreset('minimal'))
    assert.equal(statSync(path).isDirectory(), true)
    assert.equal(
      readdirSync(dir).some((name) => name.endsWith('.tmp') || name.endsWith('.lock')),
      false,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a stale lock guard from a crashed process is cleaned up', () => {
  withStore((store, dir) => {
    store.setPreset('minimal')
    const guardPath = `${store.path}.lock.guard`
    writeFileSync(guardPath, '', 'utf8')
    const old = new Date(Date.now() - 60_000)
    utimesSync(guardPath, old, old)
    const recovered = new DefaultsStore({ path: store.path, lockTimeoutMs: 200, staleLockMs: 1_000 })
    recovered.setPreset('ptc')
    assert.equal(new DefaultsStore({ path: store.path }).preset(), 'ptc')
    assert.equal(readdirSync(dir).includes('defaults.json.lock.guard'), false)
  })
})

test('probeProcessAlive recognizes the current process and a reaped child', () => {
  assert.equal(probeProcessAlive(process.pid), true)
  const child = spawnSync(process.execPath, ['-e', ''])
  assert.ok(child.pid !== undefined)
  assert.equal(probeProcessAlive(child.pid), false)
})

test('a live lock owner is not preempted by an old lock mtime', () => {
  withStore((store, dir) => {
    store.setPreset('minimal')
    const lockPath = `${store.path}.lock`
    const token = `${process.pid}:live-owner:${Date.now()}`
    writeFileSync(lockPath, token, 'utf8')
    const old = new Date(Date.now() - 60_000)
    utimesSync(lockPath, old, old)
    const blocked = new DefaultsStore({ path: join(dir, 'defaults.json'), lockTimeoutMs: 25, staleLockMs: 1_000 })
    assert.throws(() => blocked.setPreset('ptc'), /could not acquire defaults lock/u)
    assert.equal(new DefaultsStore({ path: store.path }).preset(), 'minimal')
    assert.equal(readFileSync(lockPath, 'utf8'), token)
    rmSync(lockPath)
  })
})

test('an indeterminate liveness probe waits instead of stealing a stale lock', () => {
  withStore((store, dir) => {
    store.setPreset('minimal')
    const lockPath = `${store.path}.lock`
    const token = `${process.pid}:unknown-owner:${Date.now()}`
    writeFileSync(lockPath, token, 'utf8')
    const old = new Date(Date.now() - 60_000)
    utimesSync(lockPath, old, old)
    const blocked = new DefaultsStore({
      path: join(dir, 'defaults.json'),
      lockTimeoutMs: 25,
      staleLockMs: 1_000,
      processAlive: () => undefined,
    })
    assert.throws(() => blocked.setPreset('ptc'), /could not acquire defaults lock/u)
    assert.equal(new DefaultsStore({ path: store.path }).preset(), 'minimal')
    assert.equal(readFileSync(lockPath, 'utf8'), token)
    rmSync(lockPath)
  })
})

test('a dead lock owner is reclaimed even when the lock file is fresh', () => {
  withStore((store, dir) => {
    store.setPreset('minimal')
    const lockPath = `${store.path}.lock`
    writeFileSync(lockPath, `424242:dead-owner:${Date.now()}`, 'utf8')
    const recovered = new DefaultsStore({
      path: join(dir, 'defaults.json'),
      lockTimeoutMs: 200,
      staleLockMs: 60_000,
      processAlive: (pid) => pid !== 424242,
    })
    recovered.setPreset('ptc')
    assert.equal(new DefaultsStore({ path: store.path }).preset(), 'ptc')
    assert.equal(existsSync(lockPath), false)
  })
})

test('a live guard owner is not preempted by an old guard mtime', () => {
  withStore((store, dir) => {
    store.setPreset('minimal')
    const lockPath = `${store.path}.lock`
    const guardPath = `${lockPath}.guard`
    const guardToken = `${process.pid}:live-guard:${Date.now()}`
    const lockToken = `424242:dead-owner:${Date.now()}`
    writeFileSync(lockPath, lockToken, 'utf8')
    writeFileSync(guardPath, guardToken, 'utf8')
    const old = new Date(Date.now() - 60_000)
    utimesSync(lockPath, old, old)
    utimesSync(guardPath, old, old)
    const blocked = new DefaultsStore({
      path: join(dir, 'defaults.json'),
      lockTimeoutMs: 25,
      staleLockMs: 1_000,
      processAlive: (pid) => pid !== 424242,
    })
    assert.throws(() => blocked.setPreset('ptc'), /could not acquire defaults lock/u)
    assert.equal(new DefaultsStore({ path: store.path }).preset(), 'minimal')
    assert.equal(readFileSync(lockPath, 'utf8'), lockToken)
    assert.equal(readFileSync(guardPath, 'utf8'), guardToken)
    rmSync(lockPath)
    rmSync(guardPath)
  })
})
