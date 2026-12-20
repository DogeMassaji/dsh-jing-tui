import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveNewSessionContext } from '../src/core/session/new-session-context.js'

test('startup prefers the configured cwd and falls back to the startup cwd', () => {
  assert.equal(
    resolveNewSessionContext({ entry: 'startup', configCwd: '/configured', startupCwd: '/startup' }),
    '/configured',
  )
  assert.equal(resolveNewSessionContext({ entry: 'startup', startupCwd: '/startup' }), '/startup')
  assert.equal(resolveNewSessionContext({ entry: 'startup', configCwd: '   ', startupCwd: '/startup' }), '/startup')
  assert.throws(
    () => resolveNewSessionContext({ entry: 'startup', configCwd: ' ', startupCwd: ' ' }),
    /startup cwd is required/u,
  )
})

test('/new inherits the current session cwd and only falls back when it is blank', () => {
  assert.equal(
    resolveNewSessionContext({ entry: 'new', currentSessionCwd: '/current', fallbackCwd: '/startup' }),
    '/current',
  )
  assert.equal(resolveNewSessionContext({ entry: 'new', currentSessionCwd: ' ', fallbackCwd: '/startup' }), '/startup')
  assert.throws(
    () => resolveNewSessionContext({ entry: 'new', currentSessionCwd: '', fallbackCwd: '' }),
    /current session cwd is required/u,
  )
})

test('/bg Ctrl+N requires the explicitly selected workspace cwd', () => {
  assert.equal(resolveNewSessionContext({ entry: 'workspace', workspaceCwd: '/tmp/other' }), '/tmp/other')
  assert.throws(
    () => resolveNewSessionContext({ entry: 'workspace', workspaceCwd: '   ' }),
    /workspace cwd is required/u,
  )
})

test('fork inherits the parent session cwd with the runtime startup cwd as fallback', () => {
  assert.equal(
    resolveNewSessionContext({ entry: 'fork', parentSessionCwd: '/parent', fallbackCwd: '/startup' }),
    '/parent',
  )
  assert.equal(resolveNewSessionContext({ entry: 'fork', fallbackCwd: '/startup' }), '/startup')
  assert.equal(resolveNewSessionContext({ entry: 'fork', parentSessionCwd: ' ', fallbackCwd: '/startup' }), '/startup')
  assert.throws(
    () => resolveNewSessionContext({ entry: 'fork', parentSessionCwd: '', fallbackCwd: '' }),
    /fork cwd is required/u,
  )
})

test('resume uses the recorded session cwd with the runtime startup cwd as fallback', () => {
  assert.equal(
    resolveNewSessionContext({ entry: 'resume', sessionCwd: '/recorded', fallbackCwd: '/startup' }),
    '/recorded',
  )
  assert.equal(resolveNewSessionContext({ entry: 'resume', fallbackCwd: '/startup' }), '/startup')
  assert.equal(resolveNewSessionContext({ entry: 'resume', sessionCwd: '', fallbackCwd: '/startup' }), '/startup')
  assert.throws(
    () => resolveNewSessionContext({ entry: 'resume', sessionCwd: ' ', fallbackCwd: ' ' }),
    /resume cwd is required/u,
  )
})
