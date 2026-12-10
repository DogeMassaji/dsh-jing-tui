import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, TuiAltScreen, type Component } from '@earendil-works/pi-tui'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { createLayout } from '../src/ui/layout.js'
import { renderJumpToLatestHint } from '../src/ui/transcript-scroll.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeTerminal } from './fake-terminal.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

function empty(): Component {
  return { render: () => [], invalidate: () => {} }
}

function lines(count: number): Component {
  return {
    render: () => Array.from({ length: count }, (_, index) => `row ${index + 1}`),
    invalidate: () => {},
  }
}

test('the real alt-screen layout shows the jump hint after scrolling up', () => {
  const terminal = new FakeTerminal()
  terminal.columns = 80
  terminal.rows = 24
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const layout = createLayout({
    transcript: lines(80),
    jumpToLatestHint: renderJumpToLatestHint(i18n, theme),
    working: empty(),
    editor: { render: () => ['EDITOR'], invalidate: () => {} },
    statusBar: { render: () => ['STATUS'], invalidate: () => {} },
  })
  tui.setLayoutRoot(layout)
  tui.start()
  tui.renderNow(true)
  assert.doesNotMatch(stripTerminalSequences(tui.getScreenLines().join('\n')), /Jump to latest/u)
  assert.equal(layout.isFollowingEnd, true)

  layout.scrollTranscriptToLine(20)
  tui.renderNow(true)
  const scrolled = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(scrolled, /↓ Jump to latest · Ctrl\+End/u)
  assert.equal(layout.isFollowingEnd, false)

  terminal.input('\u001b[8^')
  tui.renderNow(true)
  assert.doesNotMatch(stripTerminalSequences(tui.getScreenLines().join('\n')), /Jump to latest/u)
  assert.equal(layout.isFollowingEnd, true)
  tui.stop()
})
