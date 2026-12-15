import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { JumpToLatestHintRow, renderJumpToLatestHint } from '../src/ui/transcript-scroll.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const FULL = ' ↓ Jump to latest · Ctrl+End '

const plainHint = (hint: { text: string; paint: (value: string) => string }): string => hint.paint(hint.text)

test('jump hint is readable with colours disabled and stays width-bounded', () => {
  const plainTheme = createTheme('256color', false)
  const hint = renderJumpToLatestHint(i18n, plainTheme)
  assert.equal(hint.text, FULL)
  assert.equal(plainHint(hint), FULL)
  assert.doesNotMatch(plainHint(hint), /\u001b/u)

  const row = new JumpToLatestHintRow(hint)
  const lines = row.render(80)
  assert.equal(lines.length, 1)
  assert.equal(stripTerminalSequences(lines[0] ?? ''), FULL)
  for (const width of [3, 10, 18, 19, 28, 29, 30]) {
    for (const line of row.render(width)) assert.ok(visibleWidth(line) <= width)
  }
})

test('the coloured jump hint paints the whole label with the You badge and no inverse SGR', () => {
  const colored = createTheme('truecolor')
  const hint = renderJumpToLatestHint(i18n, colored)
  assert.equal(hint.text, FULL)
  const painted = plainHint(hint)
  assert.equal(stripTerminalSequences(painted), FULL)
  assert.ok(painted.includes(colored.userLabel(FULL)), 'the whole label uses the You badge style')
  assert.doesNotMatch(painted, /\u001b\[7m/u)
  assert.match(painted, /\u001b\[48;/u, 'the whole label carries the user blue background')
})

test('narrow jump hint truncates inside the badge and keeps the ellipsis painted', () => {
  const plain = new JumpToLatestHintRow(renderJumpToLatestHint(i18n, createTheme('256color', false)))
  const at = (width: number): string => stripTerminalSequences(plain.render(width)[0] ?? '')
  assert.equal(at(29), FULL, 'the full label fits at its exact width')
  assert.equal(at(18), ' ↓ Jump to latest…')
  assert.equal(at(19), ' ↓ Jump to latest …')
  const width20 = at(20)
  assert.match(width20, /↓ Jump to latest/u)
  assert.doesNotMatch(width20, /Ctrl/u)
  const width24 = at(24)
  assert.match(width24, /Jump to latest/u)
  assert.doesNotMatch(width24, /Ctrl\+End/u)
  for (const width of [3, 10, 18, 19, 20, 24, 29, 30, 80]) {
    const line = plain.render(width)[0] ?? ''
    assert.ok(visibleWidth(line) <= width, `${width}: ${visibleWidth(line)}`)
  }

  const colored = new JumpToLatestHintRow(renderJumpToLatestHint(i18n, createTheme('truecolor')))
  const truncated = colored.render(24)[0] ?? ''
  assert.match(truncated, /…/u)
  assert.match(truncated, /\u001b\[48;/u, 'the truncated badge keeps its background')
  assert.ok(truncated.endsWith('\u001b[49m'), 'the truncation reset closes the badge after the ellipsis')
})

test('jump hint row renders nothing when the label is empty', () => {
  const empty = { text: '', paint: (value: string) => value }
  assert.deepEqual(new JumpToLatestHintRow(empty).render(80), [])
  const hint = renderJumpToLatestHint(i18n, theme)
  assert.ok(hint.text.length > 0)
})
