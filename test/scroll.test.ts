import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { JumpToLatestHintRow, renderJumpToLatestHint } from '../src/ui/transcript-scroll.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

const plainHint = (hint: { badge: string; key: string }): string => `${hint.badge}${hint.key}`

test('jump hint is readable with colours disabled and stays width-bounded', () => {
  const plainTheme = createTheme('256color', false)
  const hint = renderJumpToLatestHint(i18n, plainTheme)
  assert.equal(plainHint(hint), ' ↓ Jump to latest · Ctrl+End')
  assert.doesNotMatch(plainHint(hint), /\u001b/u)

  const row = new JumpToLatestHintRow(hint)
  const lines = row.render(80)
  assert.equal(lines.length, 1)
  assert.equal(stripTerminalSequences(lines[0] ?? ''), plainHint(hint))
  for (const width of [3, 10, 30]) {
    for (const line of row.render(width)) assert.ok(visibleWidth(line) <= width)
  }
})

test('the coloured jump hint uses the YOU badge style with a muted key hint and no inverse SGR', () => {
  const colored = createTheme('truecolor')
  const hint = renderJumpToLatestHint(i18n, colored)
  assert.equal(stripTerminalSequences(plainHint(hint)), ' ↓ Jump to latest · Ctrl+End')
  assert.ok(hint.badge.includes(colored.userLabel(' ↓ Jump to latest ')), 'badge matches the YOU label style')
  assert.ok(hint.key.includes(colored.muted('· Ctrl+End')), 'key hint is muted')
  assert.doesNotMatch(plainHint(hint), /\u001b\[7m/u)
  assert.match(hint.badge, /\u001b\[48;/u, 'badge carries the user blue background')
})

test('narrow jump hint truncates the key hint before the badge text', () => {
  const row = new JumpToLatestHintRow(renderJumpToLatestHint(i18n, createTheme('256color', false)))
  const at = (width: number): string => stripTerminalSequences(row.render(width)[0] ?? '')
  assert.equal(at(18), ' ↓ Jump to latest ', 'the full badge fits at its exact width')
  assert.equal(at(19), ' ↓ Jump to latest …')
  const width20 = at(20)
  assert.match(width20, /↓ Jump to latest/u)
  assert.doesNotMatch(width20, /Ctrl/u)
  const width24 = at(24)
  assert.match(width24, /Jump to latest/u)
  assert.doesNotMatch(width24, /Ctrl\+End/u)
  for (const width of [3, 10, 18, 19, 20, 24, 30, 80]) {
    const line = row.render(width)[0] ?? ''
    assert.ok(visibleWidth(line) <= width, `${width}: ${visibleWidth(line)}`)
  }
})

test('jump hint row renders nothing when the label is empty', () => {
  assert.deepEqual(new JumpToLatestHintRow({ badge: '', key: '' }).render(80), [])
  const hint = renderJumpToLatestHint(i18n, theme)
  assert.ok(hint.badge.length > 0 && hint.key.length > 0)
})
