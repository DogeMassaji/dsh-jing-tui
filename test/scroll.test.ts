import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { layoutCenteredBadge, renderJumpToLatestHint } from '../src/ui/transcript-scroll.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const FULL = ' ↓ Jump to latest · ctrl+end '

const plainHint = (hint: { text: string; paint: (value: string) => string }): string => hint.paint(hint.text)

test('jump badge is readable with colours disabled, width-bounded, and centered', () => {
  const plainTheme = createTheme('256color', false)
  const hint = renderJumpToLatestHint(i18n, plainTheme)
  assert.equal(hint.text, FULL)
  assert.equal(plainHint(hint), FULL)
  assert.doesNotMatch(plainHint(hint), /\u001b/u)

  const placed = layoutCenteredBadge(hint, 80)
  assert.ok(placed !== undefined)
  assert.equal(stripTerminalSequences(placed.text), FULL)
  assert.equal(placed.col, Math.floor((80 - visibleWidth(FULL)) / 2))
  for (const width of [3, 10, 18, 19, 28, 29, 30]) {
    const fitted = layoutCenteredBadge(hint, width)
    if (fitted === undefined) continue
    assert.ok(visibleWidth(fitted.text) <= width)
    assert.equal(fitted.col, Math.floor((width - visibleWidth(fitted.text)) / 2))
  }
})

test('the coloured jump badge paints the whole label with the You badge and no inverse SGR', () => {
  const colored = createTheme('truecolor')
  const hint = renderJumpToLatestHint(i18n, colored)
  assert.equal(hint.text, FULL)
  const painted = plainHint(hint)
  assert.equal(stripTerminalSequences(painted), FULL)
  assert.ok(painted.includes(colored.userLabel(FULL)), 'the whole label uses the You badge style')
  assert.doesNotMatch(painted, /\u001b\[7m/u)
  assert.match(painted, /\u001b\[48;/u, 'the whole label carries the user blue background')
})

test('narrow jump badge truncates inside the badge and keeps the ellipsis painted', () => {
  const hint = renderJumpToLatestHint(i18n, createTheme('256color', false))
  const at = (width: number): string => {
    const placed = layoutCenteredBadge(hint, width)
    return stripTerminalSequences(placed?.text ?? '')
  }
  assert.equal(at(29), FULL, 'the full label fits at its exact width')
  assert.equal(at(18), ' ↓ Jump to latest…')
  assert.equal(at(19), ' ↓ Jump to latest …')
  const width20 = at(20)
  assert.match(width20, /↓ Jump to latest/u)
  assert.doesNotMatch(width20, /ctrl/u)
  const width24 = at(24)
  assert.match(width24, /Jump to latest/u)
  assert.doesNotMatch(width24, /ctrl\+End/u)
  for (const width of [3, 10, 18, 19, 20, 24, 29, 30, 80]) {
    const placed = layoutCenteredBadge(hint, width)
    assert.ok(placed !== undefined)
    assert.ok(visibleWidth(placed.text) <= width, `${width}: ${visibleWidth(placed.text)}`)
  }

  const colored = layoutCenteredBadge(renderJumpToLatestHint(i18n, createTheme('truecolor')), 24)
  assert.ok(colored !== undefined)
  assert.match(colored.text, /…/u)
  assert.match(colored.text, /\u001b\[48;/u, 'the truncated badge keeps its background')
  assert.ok(colored.text.endsWith('\u001b[49m'), 'the truncation reset closes the badge after the ellipsis')
})

test('empty or zero-width badges produce no overlay placement', () => {
  const empty = { text: '', paint: (value: string) => value }
  assert.equal(layoutCenteredBadge(empty, 80), undefined)
  const hint = renderJumpToLatestHint(i18n, theme)
  assert.ok(hint.text.length > 0)
  assert.equal(layoutCenteredBadge(hint, 0), undefined)
})
