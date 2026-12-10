import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { JumpToLatestHintRow, renderJumpToLatestHint } from '../src/ui/transcript-scroll.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

test('jump hint is readable with colours disabled and stays width-bounded', () => {
  const plainTheme = createTheme('256color', false)
  const hint = renderJumpToLatestHint(i18n, plainTheme)
  assert.equal(hint, ' ↓ Jump to latest · Ctrl+End ')
  assert.doesNotMatch(hint, /\u001b/u)

  const row = new JumpToLatestHintRow(hint)
  const lines = row.render(80)
  assert.equal(lines.length, 1)
  assert.equal(stripTerminalSequences(lines[0] ?? ''), hint)
  for (const width of [3, 10, 30]) {
    for (const line of row.render(width)) assert.ok(visibleWidth(line) <= width)
  }
})

test('the coloured jump hint is reverse video only', () => {
  const hint = renderJumpToLatestHint(i18n, createTheme('truecolor'))
  assert.equal(stripTerminalSequences(hint), ' ↓ Jump to latest · Ctrl+End ')
  assert.match(hint, /^\u001b\[7m/u)
  assert.match(hint, /\u001b\[27m$/u)
  assert.doesNotMatch(hint, /\u001b\[(?:3[89]|4[89])[;m]/u)
})

test('jump hint row renders nothing when the label is empty', () => {
  assert.deepEqual(new JumpToLatestHintRow('').render(80), [])
  assert.deepEqual(renderJumpToLatestHint(i18n, theme).length > 0, true)
})
