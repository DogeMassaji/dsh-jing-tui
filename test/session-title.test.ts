import assert from 'node:assert/strict'
import test from 'node:test'
import { FORK_TITLE_PREFIX, forkSessionTitle } from '../src/core/session/title.js'

test('a fork title prefixes the parent title once', () => {
  assert.equal(forkSessionTitle('Fix login page'), 'Fork: Fix login page')
  assert.equal(forkSessionTitle('  Fix login page  '), 'Fork: Fix login page')
  assert.equal(forkSessionTitle('Fork: Fix login page'), 'Fork: Fix login page')
  assert.equal(forkSessionTitle('Fork:   nested'), 'Fork: nested')
  assert.equal(forkSessionTitle(undefined), undefined)
  assert.equal(forkSessionTitle('   '), undefined)
  assert.equal(forkSessionTitle('Fork:   '), undefined)
})

test('a fork title stays inside the rename byte budget', () => {
  const title = forkSessionTitle('x'.repeat(500))
  assert.ok(title !== undefined)
  assert.ok(title.startsWith(FORK_TITLE_PREFIX))
  assert.ok(Buffer.byteLength(title, 'utf8') <= 400)
})
