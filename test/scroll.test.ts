import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth, type Component } from '@earendil-works/pi-tui'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { markImageLine } from '../src/ui/sanitize.js'
import { TranscriptScrollView, renderJumpToLatestHint } from '../src/ui/transcript-scroll.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

function child(count: number): Component {
  return {
    render: () => Array.from({ length: count }, (_, index) => `row ${index + 1}`),
    invalidate: () => {},
  }
}

test('shows the jump hint only when the transcript leaves the end', () => {
  const view = new TranscriptScrollView(child(30), { follow: 'end', primary: true }, renderJumpToLatestHint(i18n, theme))
  view.updateLayout(30, 10, () => {})
  const bottom = view.render(40)
  assert.doesNotMatch(stripTerminalSequences(bottom.join('\n')), /Jump to latest/u)
  assert.equal(view.isFollowingEnd, true)

  view.scrollTo(0)
  const top = view.render(40)
  assert.equal(view.isFollowingEnd, false)
  const hintRow = top[9] ?? ''
  assert.match(stripTerminalSequences(hintRow), /↓ Jump to latest · Ctrl\+End/u)
  assert.match(stripTerminalSequences(hintRow), /^ ↓/u)
  assert.equal(visibleWidth(hintRow), 40)

  view.scrollToEnd()
  assert.doesNotMatch(stripTerminalSequences(view.render(40).join('\n')), /Jump to latest/u)
})

test('jump hint is readable with colours disabled and stays width-bounded', () => {
  const plainTheme = createTheme('256color', false)
  const hint = renderJumpToLatestHint(i18n, plainTheme)
  assert.equal(hint, ' ↓ Jump to latest · Ctrl+End ')
  assert.doesNotMatch(hint, /\u001b/u)

  const view = new TranscriptScrollView(child(20), { follow: 'end', primary: true }, hint)
  view.updateLayout(20, 5, () => {})
  view.scrollTo(0)
  for (const line of view.render(30)) assert.ok(visibleWidth(line) <= 30)
  assert.match(stripTerminalSequences(view.render(30).join('\n')), /Jump to latest/u)
})

test('does not composite over a terminal image row', () => {
  const image = {
    render: () => Array.from({ length: 12 }, (_, index) =>
      index === 10 ? markImageLine('\u001b_Ga=T,f=100,q=2;AAAA\u001b\\') : `row ${index + 1}`,
    ),
    invalidate: () => {},
  }
  const view = new TranscriptScrollView(image, { follow: 'end', primary: true }, renderJumpToLatestHint(i18n, theme))
  view.updateLayout(12, 5, () => {})
  view.scrollTo(6)
  const lines = view.render(30)
  assert.doesNotMatch(stripTerminalSequences(lines[10] ?? ''), /Jump to latest/u)
})
