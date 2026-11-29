import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { DockData } from '../src/dsh/dock-controller.js'
import type { SessionRow } from '../src/dsh/session-browser.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { DockOverlay, DockView } from '../src/ui/dock-view.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

function row(id: string, title: string, cwd: string, lastActiveAt: number): SessionRow {
  return { id, cwd, title, createdAt: lastActiveAt, lastActiveAt, turns: 2, live: false, enriched: true }
}

function data(): DockData {
  return {
    workspaces: [
      {
        cwd: '/w/a',
        label: '/w/a',
        current: true,
        sessions: [row('s1', 'fix tool border', '/w/a', 100), row('s2', 'stream revisions', '/w/a', 90)],
      },
      {
        cwd: '/w/b',
        label: '/w/b',
        current: false,
        sessions: [row('s3', 'review dock design', '/w/b', 80)],
      },
    ],
    subagents: [
      { id: 'sub-1', label: 'explore', depth: 1, status: 'running', startedAt: 1_000, durationMs: 3_000, lastEvent: 'tool · read' },
      { id: 'sub-2', label: 'reviewer', depth: 1, status: 'completed', startedAt: 1_000, durationMs: 5_000 },
    ],
    jobs: [
      { id: 'job-1', kind: 'bash', label: 'npm test', status: 'failed', startedAt: 1_000, durationMs: 2_000, detail: 'exit 1' },
    ],
    todos: [
      { content: 'write dock', status: 'in_progress' },
      { content: 'add tests', status: 'pending' },
      { content: 'ship', status: 'completed' },
    ],
    availability: { sessions: true, subagents: true, jobs: true, todo: true },
  }
}

function plain(lines: readonly string[]): string {
  return lines.map((line) => stripTerminalSequences(line).trimEnd()).join('\n')
}

function view(overrides: Partial<ConstructorParameters<typeof DockView>[0]> = {}): DockView {
  return new DockView({
    i18n,
    theme,
    data: data(),
    width: 32,
    height: () => 24,
    now: () => 10_000,
    currentSessionId: () => 's1',
    onSelectSession: () => {},
    onEscape: () => {},
    ...overrides,
  })
}

test('renders tabs and the workspace session tree, not a file tree', () => {
  const dock = view()
  const lines = dock.render(32)
  assert.equal(visibleWidth(lines[0] ?? ''), 32)
  assert.match(plain(lines), /ws/)
  assert.match(plain(lines), /fix tool border/)
  assert.match(plain(lines), /stream revisions/)
  assert.match(plain(lines), /\/w\/b/)
  // The other workspace is collapsed by default, so its session is hidden.
  assert.doesNotMatch(plain(lines), /review dock design/)
  assert.doesNotMatch(plain(lines), /\.ts\b/)
  for (const line of lines) assert.ok(visibleWidth(line) <= 32)
  dock.handleInput('\u001b[B')
  dock.handleInput('\u001b[B')
  dock.handleInput('\u001b[B')
  dock.handleInput('\u001b[C')
  assert.match(plain(dock.render(32)), /review dock design/)
})

test('moves selection, opens sessions and ignores the current session', () => {
  const opened: string[] = []
  const dock = view({ onSelectSession: (item) => opened.push(item.id) })
  // The first row is the current workspace group; the next rows are sessions.
  dock.handleInput('\u001b[B')
  dock.handleInput('\u001b[B')
  dock.handleInput('\r')
  assert.deepEqual(opened, ['s2'])
  // s1 is the current session: Enter must not reload it.
  dock.handleInput('\u001b[A')
  dock.handleInput('\r')
  assert.deepEqual(opened, ['s2'])
})

test('Tab and Shift+Tab cycle all four panels and preserve panel state', () => {
  const dock = view()
  assert.equal(dock.currentPanel, 'workspace')
  dock.handleInput('\t')
  assert.equal(dock.currentPanel, 'subagents')
  dock.handleInput('\t')
  assert.equal(dock.currentPanel, 'jobs')
  dock.handleInput('\t')
  assert.equal(dock.currentPanel, 'todo')
  dock.handleInput('\t')
  assert.equal(dock.currentPanel, 'workspace')
  dock.handleInput('\t')
  dock.handleInput('\u001b[Z')
  assert.equal(dock.currentPanel, 'workspace')
})

test('subagent and job panels open details in place and Esc closes the detail first', () => {
  const escaped: number[] = []
  const dock = view({ onEscape: () => escaped.push(1) })
  dock.setPanel('subagents')
  assert.match(plain(dock.render(32)), /explore/)
  dock.handleInput('\r')
  assert.equal(dock.detailsOpen, true)
  assert.match(plain(dock.render(32)), /sub-1/)
  dock.handleInput('\u001b')
  assert.equal(dock.detailsOpen, false)
  assert.equal(escaped.length, 0)
  dock.handleInput('\u001b')
  assert.equal(escaped.length, 1)

  dock.setPanel('jobs')
  assert.match(plain(dock.render(32)), /npm test/)
  dock.handleInput('\r')
  assert.match(plain(dock.render(32)), /exit 1/)
})

test('todo panel renders status boxes and empty states explain missing services', () => {
  const dock = view()
  dock.setPanel('todo')
  const text = plain(dock.render(32))
  assert.match(text, /\[~\] write dock/)
  assert.match(text, /\[ \] add tests/)
  assert.match(text, /\[x\] ship/)

  dock.setData({
    ...data(),
    availability: { sessions: false, subagents: false, jobs: false, todo: false },
  })
  dock.setPanel('workspace')
  assert.match(plain(dock.render(32)), /Session history is unavailable/)
  dock.setPanel('subagents')
  assert.match(plain(dock.render(32)), /Subagent discovery is unavaila/)
  dock.setPanel('jobs')
  assert.match(plain(dock.render(32)), /Background jobs are unavailabl/)
})

test('workspace selection is marked with a cursor and highlighted', () => {
  const dock = view()
  const initial = dock.render(32)
  // The first workspace group is selected initially.
  assert.match(initial[1] ?? '', /❯/)
  assert.match(initial[1] ?? '', /\x1b\[7m/)
  assert.equal(visibleWidth(initial[1] ?? ''), 32)

  dock.handleInput('\u001b[B')
  const session = dock.render(32)
  assert.doesNotMatch(session[1] ?? '', /\x1b\[7m/)
  assert.match(session[2] ?? '', /❯/)
  assert.match(session[2] ?? '', /\x1b\[7m/)
  assert.match(plain(session), /❯ .*fix tool border/)
  assert.equal(visibleWidth(session[2] ?? ''), 32)

  // Inverse is a no-op without color, but the cursor marker still identifies
  // the selection.
  const monochrome = view({ theme: createTheme('256color', false) })
  const monochromeLine = monochrome.render(32)[1] ?? ''
  assert.match(monochromeLine, /❯/)
  assert.doesNotMatch(monochromeLine, /\x1b\[7m/)
})

test('a truncated selected row still highlights its text, not just the padding', () => {
  const long = data()
  const first = long.workspaces[0]?.sessions[0]
  assert.ok(first !== undefined)
  first.title = 'a very long session title that must be truncated at the dock edge'.repeat(2)
  const dock = view({ data: long })
  dock.handleInput('\u001b[B')
  const line = dock.render(32)[2] ?? ''
  assert.ok(line.startsWith('\x1b[7m'))
  assert.match(line, /\x1b\[27m$/)
  assert.doesNotMatch(line, /\x1b\[0m/)
  assert.equal(visibleWidth(line), 32)
  assert.match(plain([line]), /❯ .*a very long sessi/)
})

test('width is clamped to 24-60 and every line stays bounded at 80/120 columns', () => {
  const dock = view({ width: 10 })
  assert.equal(dock.width, 24)
  dock.setWidth(100)
  assert.equal(dock.width, 60)
  dock.setWidth(32)
  for (const width of [80, 120]) {
    for (const line of dock.render(width)) assert.ok(visibleWidth(line) <= 32)
  }
})

test('mouse clicks focus the Dock and select a tab', () => {
  const dock = view()
  dock.render(32)
  const result = dock.handleMouse({
    type: 'press',
    button: 'left',
    x: 6,
    y: 0,
    screenX: 6,
    screenY: 0,
    width: 32,
    height: 24,
    shift: false,
    alt: false,
    ctrl: false,
  })
  assert.equal(result?.focus, true)
  assert.equal(dock.currentPanel, 'subagents')
})

test('mouse clicks select a workspace row so the highlight follows the pointer', () => {
  const opened: string[] = []
  const dock = view({ onSelectSession: (row) => opened.push(row.id) })
  dock.render(32)
  const click = {
    type: 'click' as const,
    button: 'left' as const,
    x: 4,
    y: 3,
    screenX: 4,
    screenY: 3,
    width: 32,
    height: 24,
    shift: false,
    alt: false,
    ctrl: false,
  }
  assert.equal(dock.handleMouse(click)?.handled, true)
  // Body row 3 is the second session (group, s1, s2).
  dock.handleInput('\r')
  assert.deepEqual(opened, ['s2'])
  assert.match(plain(dock.render(32)), /❯ .*stream revisions/)
})

test('overlay wrapper forwards focus and input to the same Dock state', () => {
  const dock = view()
  const overlay = new DockOverlay(dock)
  overlay.focused = true
  assert.equal(dock.focused, true)
  overlay.handleInput('\t')
  assert.equal(dock.currentPanel, 'subagents')
  assert.match(plain(overlay.render(32)), /reviewer/)
})

test('Dock captures viewport keys and wheel events instead of chaining to the transcript', () => {
  const dock = view()
  assert.equal(dock.capturesViewportInput, true)
  dock.setPanel('subagents')
  const wheel = {
    type: 'wheel' as const,
    button: 'none' as const,
    x: 1,
    y: 2,
    screenX: 1,
    screenY: 2,
    width: 32,
    height: 24,
    shift: false,
    alt: false,
    ctrl: false,
    wheelDelta: 1,
  }
  assert.equal(dock.handleMouse(wheel)?.handled, true)
  assert.equal(dock.handleMouse({ ...wheel, wheelDelta: -1 })?.handled, true)
})
