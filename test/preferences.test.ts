import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { validateSessionTitle } from '../src/dsh/session-title.js'
import {
  DEFAULT_DOCK_PREFERENCES,
  FilePreferencesStore,
  MemoryPreferencesStore,
  sanitizePreferences,
} from '../src/ui/dock-preferences.js'

test('title validation trims, rejects empty/control/oversized titles', () => {
  assert.deepEqual(validateSessionTitle('  New title  '), { ok: true, title: 'New title' })
  assert.deepEqual(validateSessionTitle('   '), { ok: false, messageKey: 'command.rename.empty' })
  assert.deepEqual(validateSessionTitle('bad\u0001title'), { ok: false, messageKey: 'command.rename.control' })
  assert.deepEqual(validateSessionTitle('line\nbreak'), { ok: false, messageKey: 'command.rename.control' })
  assert.equal(validateSessionTitle('x'.repeat(401)).ok, false)
  assert.equal(validateSessionTitle('中'.repeat(133)).ok, true)
  assert.equal(validateSessionTitle('中'.repeat(134)).ok, false)
})

test('dock preferences clamp width and fall back to safe defaults', () => {
  assert.deepEqual(sanitizePreferences(undefined), DEFAULT_DOCK_PREFERENCES)
  assert.deepEqual(sanitizePreferences({ expanded: false, width: 999, panel: 'todo' }), {
    expanded: false,
    width: 60,
    panel: 'todo',
  })
  assert.deepEqual(sanitizePreferences({ expanded: 'yes', width: -1, panel: 'bogus' }), {
    expanded: false,
    width: 24,
    panel: 'workspace',
  })
  assert.equal(DEFAULT_DOCK_PREFERENCES.expanded, false)
})

test('memory preferences store round-trips a sanitized value', () => {
  const store = new MemoryPreferencesStore({ expanded: false, width: 40, panel: 'jobs' })
  assert.deepEqual(store.load(), { expanded: false, width: 40, panel: 'jobs' })
  store.save({ expanded: true, width: 20, panel: 'subagents' })
  assert.deepEqual(store.load(), { expanded: true, width: 24, panel: 'subagents' })
})

test('file preferences store round-trips and tolerates corrupt or unwritable paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-jing-tui-prefs-'))
  const path = join(dir, 'nested', 'ui.json')
  const store = new FilePreferencesStore(path)
  assert.deepEqual(store.load(), DEFAULT_DOCK_PREFERENCES)
  store.save({ expanded: false, width: 48, panel: 'todo' })
  assert.deepEqual(store.load(), { expanded: false, width: 48, panel: 'todo' })
  assert.match(await readFile(path, 'utf8'), /"width": 48/)

  await writeFile(path, '{not json', 'utf8')
  assert.deepEqual(store.load(), DEFAULT_DOCK_PREFERENCES)

  const broken = new FilePreferencesStore(join(path, 'child', 'ui.json'))
  broken.save({ expanded: true, width: 32, panel: 'workspace' })
  assert.deepEqual(broken.load(), DEFAULT_DOCK_PREFERENCES)
})
