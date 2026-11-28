import assert from 'node:assert/strict'
import test from 'node:test'
import { visibleWidth } from '@earendil-works/pi-tui'
import type { DockData } from '../src/dsh/dock-controller.js'
import type { SessionRow } from '../src/dsh/session-browser.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { DockView } from '../src/ui/dock-view.js'
import { DockDivider } from '../src/ui/layout.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

function row(id: string, cwd: string): SessionRow {
  return { id, cwd, title: id, createdAt: 1, lastActiveAt: 1, turns: 1, live: false, enriched: true }
}

function data(current: string, rows: SessionRow[]): DockData {
  const workspaces = [
    { cwd: '/w/a', label: '/w/a', current: current === '/w/a', sessions: rows.filter((item) => item.cwd === '/w/a') },
    { cwd: '/w/b', label: '/w/b', current: current === '/w/b', sessions: rows.filter((item) => item.cwd === '/w/b') },
  ]
  workspaces.sort((a, b) => Number(b.current) - Number(a.current))
  return {
    workspaces,
    subagents: [],
    jobs: [],
    todos: [],
    availability: { sessions: true, subagents: true, jobs: true, todo: true },
  }
}

test('focus changes notify the App so the hint bar can switch modes', () => {
  const changes: boolean[] = []
  const dock = new DockView({
    i18n,
    theme,
    data: data('/w/a', [row('a1', '/w/a'), row('b1', '/w/b')]),
    width: 32,
    currentSessionId: () => 'a1',
    onSelectSession: () => {},
    onEscape: () => {},
    onFocusChange: (focused) => changes.push(focused),
  })
  dock.focused = true
  dock.focused = false
  assert.deepEqual(changes, [true, false])
})

test('the current workspace expands when the active cwd changes, unless the user collapsed it', () => {
  const dock = new DockView({
    i18n,
    theme,
    data: data('/w/a', [row('a1', '/w/a'), row('b1', '/w/b')]),
    width: 32,
    currentSessionId: () => 'a1',
    onSelectSession: () => {},
    onEscape: () => {},
  })
  assert.doesNotMatch(dock.render(32).map((line) => line.replace(/\u001b\[[0-9;]*m/gu, '')).join('\n'), /b1/)
  dock.setData(data('/w/b', [row('a1', '/w/a'), row('b1', '/w/b')]))
  const text = dock.render(32).map((line) => line.replace(/\u001b\[[0-9;]*m/gu, '')).join('\n')
  assert.match(text, /b1/)

  // Explicitly collapse /w/b and confirm a later data refresh does not reopen it.
  dock.setPanel('workspace')
  dock.handleInput('\u001b[B')
  dock.handleInput('\u001b[D')
  dock.setData(data('/w/b', [row('a1', '/w/a'), row('b1', '/w/b')]))
  assert.doesNotMatch(dock.render(32).map((line) => line.replace(/\u001b\[[0-9;]*m/gu, '')).join('\n'), /b1/)
})

test('the divider renders full height and reports drag positions', () => {
  const resized: number[] = []
  const divider = new DockDivider({ height: () => 5, paint: (value) => value, onResize: (x) => resized.push(x) })
  const lines = divider.render(1)
  assert.equal(lines.length, 5)
  for (const line of lines) assert.equal(visibleWidth(line), 1)

  const event = {
    type: 'press' as const,
    button: 'left' as const,
    x: 0,
    y: 2,
    screenX: 87,
    screenY: 2,
    width: 1,
    height: 5,
    shift: false,
    alt: false,
    ctrl: false,
  }
  assert.equal(divider.handleMouse(event)?.capture, true)
  assert.equal(divider.handleMouse({ ...event, type: 'drag', screenX: 85 })?.capture, true)
  assert.deepEqual(resized, [85])
  divider.handleMouse({ ...event, type: 'release' })
})
