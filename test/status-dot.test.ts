import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { statusDot } from '../src/ui/status-dot.js'
import { createTheme } from '../src/ui/theme.js'

const theme = createTheme('256color')

test('statusDot maps every state to one colored cell', () => {
  assert.equal(statusDot('completed', theme), theme.success('●'))
  assert.equal(statusDot('running', theme), theme.warning('●'))
  assert.equal(statusDot('pending', theme), theme.warning('●'))
  assert.equal(statusDot('failed', theme), theme.error('●'))
  assert.equal(statusDot(undefined, theme), ' ')

  for (const state of ['completed', 'running', 'pending', 'failed', undefined] as const) {
    assert.equal(visibleWidth(statusDot(state, theme)), 1, `${state} keeps one column`)
  }
})

test('running and pending are both static yellow', () => {
  assert.equal(statusDot('running', theme), statusDot('pending', theme))
  assert.doesNotMatch(statusDot('running', theme), /\u001b\[5m/u, 'no SGR blink')
})

test('a color-free theme leaks no ANSI sequences', () => {
  const plain = createTheme('256color', false)
  for (const state of ['completed', 'running', 'pending', 'failed'] as const) {
    const cell = statusDot(state, plain)
    assert.equal(cell.includes('\u001b'), false, `${state} has no escape`)
    assert.equal(stripTerminalSequences(cell), '●')
  }
})
