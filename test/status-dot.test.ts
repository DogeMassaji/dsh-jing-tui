import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { BLINK_INTERVAL_MS, blinkLit, statusDot } from '../src/ui/status-dot.js'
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

test('running blinks on the 500 ms phase while pending stays static', () => {
  assert.equal(blinkLit(0), true)
  assert.equal(blinkLit(BLINK_INTERVAL_MS - 1), true)
  assert.equal(blinkLit(BLINK_INTERVAL_MS), false)
  assert.equal(blinkLit(BLINK_INTERVAL_MS * 2), true)

  assert.equal(statusDot('running', theme, 0), theme.warning('●'))
  assert.equal(statusDot('running', theme, BLINK_INTERVAL_MS), ' ')
  assert.equal(statusDot('running', theme, BLINK_INTERVAL_MS * 2), theme.warning('●'))

  assert.equal(statusDot('pending', theme, 0), theme.warning('●'))
  assert.equal(statusDot('pending', theme, BLINK_INTERVAL_MS), theme.warning('●'))
})

test('omitting the clock keeps running static for non-animated callers', () => {
  assert.equal(statusDot('running', theme), theme.warning('●'))
  assert.equal(statusDot('running', theme, undefined), theme.warning('●'))
})

test('a color-free theme leaks no ANSI sequences', () => {
  const plain = createTheme('256color', false)
  for (const state of ['completed', 'running', 'pending', 'failed'] as const) {
    const cell = statusDot(state, plain, 0)
    assert.equal(cell.includes('\u001b'), false, `${state} has no escape`)
    assert.equal(stripTerminalSequences(cell), '●')
  }
})
