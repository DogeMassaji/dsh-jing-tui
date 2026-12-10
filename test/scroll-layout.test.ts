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
const tick = (ms = 40): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const WHEEL_UP = '\u001b[<64;40;5M'
const WHEEL_DOWN = '\u001b[<65;40;5M'

function empty(): Component {
  return { render: () => [], invalidate: () => {} }
}

function lines(count: number): Component {
  return {
    render: () => Array.from({ length: count }, (_, index) => `row ${index + 1} · working · 4.8s · ok`),
    invalidate: () => {},
  }
}

function screenText(tui: TuiAltScreen): string[] {
  return tui.getScreenLines().map(stripTerminalSequences)
}

function hintRowIndex(lines: readonly string[]): number {
  return lines.findIndex((line) => line.includes('Jump to latest'))
}

function makeTui(transcript: Component): { tui: TuiAltScreen; layout: ReturnType<typeof createLayout>; terminal: FakeTerminal } {
  const terminal = new FakeTerminal()
  terminal.columns = 80
  terminal.rows = 24
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
  const layout = createLayout({
    transcript,
    jumpToLatestHint: renderJumpToLatestHint(i18n, theme),
    onFollowChange: () => tui.requestRender(),
    working: empty(),
    editor: { render: () => ['EDITOR'], invalidate: () => {} },
    statusBar: { render: () => ['STATUS'], invalidate: () => {} },
  })
  tui.setLayoutRoot(layout)
  tui.start()
  return { tui, layout, terminal }
}

test('the real alt-screen layout shows the jump hint after scrolling up', () => {
  const { tui, layout, terminal } = makeTui(lines(80))
  tui.renderNow(true)
  assert.equal(hintRowIndex(screenText(tui)), -1)
  assert.equal(layout.isFollowingEnd, true)

  layout.scrollTranscriptToLine(20)
  tui.renderNow(true)
  const scrolled = screenText(tui)
  assert.equal(layout.isFollowingEnd, false)
  assert.match(scrolled.join('\n'), /↓ Jump to latest · Ctrl\+End/u)

  terminal.input('\u001b[8^')
  tui.renderNow(true)
  assert.equal(hintRowIndex(screenText(tui)), -1)
  assert.equal(layout.isFollowingEnd, true)
  tui.stop()
})

test('the hint is its own row and never inherits transcript text', () => {
  const { tui, layout } = makeTui(lines(80))
  tui.renderNow(true)
  layout.scrollTranscriptToLine(40)
  tui.renderNow(true)

  const screen = screenText(tui)
  const index = hintRowIndex(screen)
  assert.equal(index, screen.findIndex((line) => line.includes('EDITOR')) - 1)
  assert.match(screen[index] ?? '', /^ ↓ Jump to latest · Ctrl\+End\s*$/u)
  assert.doesNotMatch(screen[index] ?? '', /row \d+|4\.8s|ok/u)
  assert.equal(hintRowIndex(screen.slice(0, index)), -1)
  assert.equal(hintRowIndex(screen.slice(index + 1)), -1)
  // The hint row takes one line from the transcript, never from the dock.
  assert.equal(screen.at(-1), 'STATUS')
  assert.equal(screen.at(-2), '')
  tui.stop()
})

test('cached wheel frames keep the hint pinned and hide it at the end', async () => {
  const { tui, layout, terminal } = makeTui(lines(120))
  tui.renderNow(true)

  // A wheel frame reuses the transcript output. The hint row must still appear
  // because its visibility is decided by the layout, not by composited lines.
  terminal.input(WHEEL_UP)
  await tick()
  const first = screenText(tui)
  const firstRow = hintRowIndex(first)
  assert.equal(layout.isFollowingEnd, false)
  assert.equal(firstRow, first.findIndex((line) => line.includes('EDITOR')) - 1)
  assert.equal(first.at(-1), 'STATUS')

  // Moving again must not shift the label through the transcript.
  terminal.input(WHEEL_UP)
  await tick()
  assert.equal(hintRowIndex(screenText(tui)), firstRow)

  // Scrolling back to the end hides it even though the transcript output was
  // reused from a frame that still had the hint.
  terminal.input(WHEEL_DOWN)
  await tick()
  terminal.input(WHEEL_DOWN)
  await tick()
  layout.scrollTranscriptToEnd()
  await tick()
  assert.equal(layout.isFollowingEnd, true)
  assert.equal(hintRowIndex(screenText(tui)), -1)
  tui.stop()
})
