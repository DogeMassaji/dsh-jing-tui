import assert from 'node:assert/strict'
import test from 'node:test'
import { type Component, stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createLayout } from '../src/ui/layout.js'
import { createTheme } from '../src/ui/theme.js'
import { installAltScreenOverlayBadges } from '../src/ui/runtime/pi-tui-compat.js'
import { layoutCenteredBadge, renderJumpToLatestHint } from '../src/ui/transcript-scroll.js'
import { FakeTerminal } from './fake-terminal.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const tick = (ms = 40): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const WHEEL_UP = '\u001b[<64;40;5M'
const WHEEL_DOWN = '\u001b[<65;40;5M'
const FULL = ' ↓ Jump to latest · ctrl+end '

function empty(): Component {
  return { render: () => [], invalidate: () => {} }
}

function lines(count: number): Component {
  return {
    render: () => Array.from({ length: count }, (_, index) => `row ${index + 1} · working · 4.8s · ok`),
    invalidate: () => {},
  }
}

function wideLines(count: number): Component {
  return {
    render: (width) =>
      Array.from({ length: count }, (_, index) => {
        const left = `L${index + 1}`
        const right = `R${index + 1}`
        return `${left}${'.'.repeat(Math.max(1, width - left.length - right.length))}${right}`
      }),
    invalidate: () => {},
  }
}

function screenText(tui: TuiAltScreen): string[] {
  return tui.getScreenLines().map(stripTerminalSequences)
}

function hintRowIndex(lines: readonly string[]): number {
  return lines.findIndex((line) => line.includes('Jump to latest'))
}

function makeTui(
  transcript: Component,
  layoutTheme: ReturnType<typeof createTheme> = theme,
  columns = 80,
  rows = 24,
): { tui: TuiAltScreen; layout: ReturnType<typeof createLayout>; terminal: FakeTerminal } {
  const terminal = new FakeTerminal()
  terminal.columns = columns
  terminal.rows = rows
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
  const jumpHint = renderJumpToLatestHint(i18n, layoutTheme)
  const layout = createLayout({
    transcript,
    working: empty(),
    editor: { render: () => ['EDITOR'], invalidate: () => {} },
    statusBar: { render: () => ['STATUS'], invalidate: () => {} },
    theme: layoutTheme,
  })
  installAltScreenOverlayBadges(tui, (width) => {
    if (layout.isFollowingEnd) return []
    const placed = layoutCenteredBadge(jumpHint, width)
    if (placed === undefined) return []
    return [{ row: Math.max(0, layout.transcriptViewportHeight - 1), col: placed.col, text: placed.text }]
  })
  tui.setLayoutRoot(layout)
  tui.start()
  return { tui, layout, terminal }
}

test('the real alt-screen layout shows the jump badge after scrolling up', () => {
  const { tui, layout, terminal } = makeTui(lines(80))
  tui.renderNow(true)
  assert.equal(hintRowIndex(screenText(tui)), -1)
  assert.equal(layout.isFollowingEnd, true)

  layout.scrollTranscriptToLine(20)
  tui.renderNow(true)
  const scrolled = screenText(tui)
  assert.equal(layout.isFollowingEnd, false)
  assert.match(scrolled.join('\n'), /↓ Jump to latest · ctrl\+end/u)

  terminal.input('\u001b[8^')
  tui.renderNow(true)
  assert.equal(hintRowIndex(screenText(tui)), -1)
  assert.equal(layout.isFollowingEnd, true)
  tui.stop()
})

test('the jump badge is a centered overlay and leaves the rest of the transcript row visible', () => {
  const { tui, layout } = makeTui(wideLines(80))
  tui.renderNow(true)
  layout.scrollTranscriptToLine(40)
  tui.renderNow(true)

  const screen = screenText(tui)
  const index = hintRowIndex(screen)
  const editorIndex = screen.findIndex((line) => line.includes('EDITOR'))
  assert.equal(index, editorIndex - 1, 'the badge sits on the transcript bottom row')
  const row = screen[index] ?? ''
  assert.match(row, /^L\d+/u, 'transcript content before the badge stays visible')
  assert.match(row, /R\d+/u, 'transcript content after the badge stays visible')
  assert.match(row, /↓ Jump to latest · ctrl\+end/u)
  assert.equal(hintRowIndex(screen.slice(0, index)), -1)
  assert.equal(hintRowIndex(screen.slice(index + 1)), -1)
  assert.equal(screen.at(-1), 'STATUS')
  assert.equal(screen.at(-2), '')
  tui.stop()
})

test('the jump badge is centered at 80 and 120 columns', () => {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    const { tui, layout } = makeTui(wideLines(120), createTheme('256color', false), columns, rows)
    tui.renderNow(true)
    layout.scrollTranscriptToLine(20)
    tui.renderNow(true)
    const row = screenText(tui).find((line) => line.includes('Jump to latest')) ?? ''
    const expectedCol = Math.floor((columns - visibleWidth(FULL)) / 2)
    assert.equal(row.indexOf('↓'), expectedCol + 1, `centered at ${columns}`)
    tui.stop()
  }
})

test('cached wheel frames keep the badge pinned and hide it at the end', async () => {
  const { tui, layout, terminal } = makeTui(lines(120))
  tui.renderNow(true)

  terminal.input(WHEEL_UP)
  await tick()
  const first = screenText(tui)
  const firstRow = hintRowIndex(first)
  assert.equal(layout.isFollowingEnd, false)
  assert.equal(firstRow, first.findIndex((line) => line.includes('EDITOR')) - 1)
  assert.equal(first.at(-1), 'STATUS')

  terminal.input(WHEEL_UP)
  await tick()
  assert.equal(hintRowIndex(screenText(tui)), firstRow)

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

test('the transcript scrollbar appears only while content overflows', () => {
  const shortTheme = createTheme('256color', false)
  const shortWidths: number[] = []
  const shortContent: Component = {
    render: (width) => {
      shortWidths.push(width)
      return Array.from({ length: 5 }, (_, index) => `row ${index + 1}`)
    },
    invalidate: () => {},
  }
  const short = makeTui(shortContent, shortTheme)
  short.tui.renderNow(true)
  assert.equal(short.layout.isTranscriptScrollbarVisible, false)
  assert.equal(
    screenText(short.tui).some((line) => /[│┃]$/u.test(line)),
    false,
  )
  short.tui.renderNow(true)
  assert.equal(shortWidths.at(-1), 80, 'fitted content gets the full width after layout settles')
  short.tui.stop()

  const long = makeTui(lines(120), shortTheme)
  long.tui.renderNow(true)
  assert.equal(long.layout.isTranscriptScrollbarVisible, true)
  assert.equal(
    screenText(long.tui).some((line) => /[│┃]$/u.test(line)),
    true,
  )
  const bookkeeping = /\u001b\[0m|\u001b\]8;;\u0007/gu
  for (const line of long.tui.getScreenLines()) {
    assert.doesNotMatch(line, /\u001b\[(?:3[0-9]|4[0-9]|9[0-7]|10[0-7])m/u)
    assert.doesNotMatch(line.replace(bookkeeping, ''), /\u001b/u, 'only reset/OSC8 bookkeeping may remain')
  }
  long.tui.stop()
})

test('the transcript scrollbar uses the border track and muted thumb from the theme', () => {
  const colored = createTheme('truecolor')
  const { tui, layout } = makeTui(lines(120), colored)
  tui.renderNow(true)
  const raw = tui.getScreenLines().join('\n')
  assert.equal(layout.isTranscriptScrollbarVisible, true)
  assert.ok(raw.includes(colored.border('│')), 'track uses theme.border')
  assert.ok(raw.includes(colored.muted('┃')), 'thumb uses theme.muted')
  tui.stop()
})

test('the scrollbar reserves one content column and coexists with jump badge, follow and target jumps', () => {
  const widths: number[] = []
  const long: Component = {
    render: (width) => {
      widths.push(width)
      return Array.from({ length: 80 }, () => 'x'.repeat(width))
    },
    invalidate: () => {},
  }
  const { tui, layout } = makeTui(long, createTheme('256color', false))
  tui.renderNow(true)
  assert.equal(layout.isTranscriptScrollbarVisible, true)
  assert.equal(widths.at(-1), 79, 'auto scrollbar reserves the rightmost column on the first frame')
  for (const line of tui.getScreenLines()) assert.ok(visibleWidth(line) <= 80)

  layout.scrollTranscriptToLine(30)
  tui.renderNow(true)
  assert.equal(layout.isFollowingEnd, false)
  assert.equal(layout.isTranscriptScrollbarVisible, true)
  assert.match(screenText(tui).join('\n'), /↓ Jump to latest · ctrl\+end/u)

  layout.scrollTranscriptToEnd()
  tui.renderNow(true)
  assert.equal(layout.isFollowingEnd, true)
  assert.equal(layout.isTranscriptScrollbarVisible, true)
  assert.doesNotMatch(screenText(tui).join('\n'), /Jump to latest/u)
  tui.stop()
})

test('the scrollbar stays inside 80x24 and 120x40 without breaking the jump badge', () => {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    const { tui, layout } = makeTui(lines(120), createTheme('256color', false), columns, rows)
    tui.renderNow(true)
    assert.equal(layout.isTranscriptScrollbarVisible, true)
    for (const line of tui.getScreenLines()) assert.ok(visibleWidth(line) <= columns)
    layout.scrollTranscriptToLine(20)
    tui.renderNow(true)
    const screen = screenText(tui)
    const hint = screen.findIndex((line) => line.includes('Jump to latest'))
    assert.ok(hint >= 0)
    assert.equal(screen.at(-1), 'STATUS')
    tui.stop()
  }
})
