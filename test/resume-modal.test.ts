import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { SessionRow } from '../src/dsh/session-browser.js'
import type { SessionRunState, SessionStatusSource } from '../src/dsh/session-status.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { ResumeModal } from '../src/ui/resume-modal.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plain = (lines: readonly string[]): string => lines.map((line) => stripTerminalSequences(line)).join('\n')

function row(id: string, title: string | undefined, cwd = '/w/a', createdAt = 1): SessionRow {
  return {
    id,
    cwd,
    createdAt,
    live: false,
    ...(title === undefined ? {} : { title }),
  }
}

function statusSource(initial: Record<string, SessionRunState> = {}): SessionStatusSource & {
  emit(id: string): void
  readonly listeners: number
} {
  const states = new Map(Object.entries(initial))
  const listeners = new Set<() => void>()
  return {
    get: (id) => states.get(id),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit: () => {
      for (const listener of listeners) listener()
    },
    get listeners() {
      return listeners.size
    },
  }
}

test('shows loading, then empty, then searchable cross-workspace rows', () => {
  const selected: string[] = []
  const modal = new ResumeModal({
    rows: [],
    now: 10_000,
    i18n,
    theme,
    onSelect: (item) => selected.push(item.id),
    onCancel: () => {},
  })
  assert.match(plain(modal.render(80)), /Loading sessions/)
  modal.setRows([])
  assert.match(plain(modal.render(80)), /No recently visited sessions/)

  modal.setRows([
    row('a1', 'Alpha parser', '/w/a', 3),
    row('a2', 'Beta resume', '/w/b', 2),
  ])
  const text = plain(modal.render(80))
  assert.match(text, /Alpha parser/)
  // One row per session: status slot, title, relative time and workspace path.
  assert.match(text, /❯\s+Alpha parser · just now · \/w\/a/)
  assert.match(text, /Beta resume · just now · \/w\/b/)

  for (const char of 'beta') modal.handleInput(char)
  assert.match(plain(modal.render(80)), /Beta resume/)
  assert.doesNotMatch(plain(modal.render(80)), /Alpha parser/)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['a2'])
})

test('Tab neither switches scope nor edits the search', () => {
  const selected: string[] = []
  const modal = new ResumeModal({
    rows: [row('a1', 'Alpha'), row('a2', 'Beta')],
    now: 0,
    i18n,
    theme,
    onSelect: (item) => selected.push(item.id),
    onCancel: () => {},
  })
  const before = plain(modal.render(80))
  modal.handleInput('\t')
  assert.equal(plain(modal.render(80)), before)
  assert.doesNotMatch(plain(modal.render(80)), /This workspace|All workspaces/)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['a1'])
})

test('an untitled session still renders and selects', () => {
  const selected: string[] = []
  const modal = new ResumeModal({
    rows: [row('bare', undefined)],
    now: 0,
    i18n,
    theme,
    onSelect: (item) => selected.push(item.id),
    onCancel: () => {},
  })
  assert.match(plain(modal.render(80)), /❯\s+Untitled session/)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['bare'])
})

test('the session search box draws a single prompt glyph', () => {
  const modal = new ResumeModal({
    rows: [row('a1', 'Alpha')],
    now: 10_000,
    i18n,
    theme,
    onSelect: () => {},
    onCancel: () => {},
  })
  const text = plain(modal.render(80))
  const line = text.split('\n').find((entry) => entry.includes('Search title'))
  assert.ok(line !== undefined)
  assert.match(line, /^ > Search title/u)
  assert.equal((line.match(/>/gu) ?? []).length, 1)
})

test('renders a corpus error instead of the empty-state message', () => {
  const modal = new ResumeModal({
    rows: [],
    now: 0,
    i18n,
    theme,
    onSelect: () => {},
    onCancel: () => {},
  })
  modal.setRows([])
  modal.setError('Could not load sessions: storage offline')
  const text = plain(modal.render(80))
  assert.match(text, /Could not load sessions/)
  assert.doesNotMatch(text, /No recently visited sessions/)
})

test('colored dots follow the live status and keep the title column fixed', () => {
  const status = statusSource({ done: 'completed', live: 'running', bad: 'failed' })
  const modal = new ResumeModal({
    rows: [row('done', 'Done'), row('live', 'Live'), row('bad', 'Bad'), row('cold', 'Cold')],
    now: 0,
    i18n,
    theme,
    status,
    onSelect: () => {},
    onCancel: () => {},
  })
  const raw = modal.render(80).join('\n')
  assert.ok(raw.includes(theme.success('●')), 'completed is green')
  assert.ok(raw.includes(theme.warning('●')), 'running is yellow')
  assert.ok(raw.includes(theme.error('●')), 'failed is red')
  const lines = plain(modal.render(80)).split('\n').filter((line) => line.includes('· just now'))
  assert.deepEqual(
    lines.map((line) => line.replace(/^.*?([A-Za-z]+) · just now.*$/u, '$1')),
    ['Done', 'Live', 'Bad', 'Cold'],
  )
  const columns = lines.map((line) => line.search(/Done|Live|Bad|Cold/u))
  assert.equal(new Set(columns).size, 1, `the status slot keeps one title column: ${columns.join(',')}`)
  modal.dispose()
})

test('the current row is marked before the title and status changes repaint', () => {
  const status = statusSource({ a1: 'running' })
  let repaints = 0
  const modal = new ResumeModal({
    rows: [row('a1', 'Alpha'), row('a2', 'Beta')],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'a1',
    status,
    onSelect: () => {},
    onCancel: () => {},
    onChange: () => {
      repaints += 1
    },
  })
  const text = plain(modal.render(80))
  assert.match(text, /\[current\] Alpha · just now · \/w\/a/)
  assert.equal((text.match(/●/gu) ?? []).length, 1, 'the status dot is the only dot on the row')
  status.emit('a1')
  assert.equal(repaints, 1)
  modal.dispose()
  status.emit('a1')
  assert.equal(repaints, 1, 'dispose releases the subscription')
})

test('the current marker survives an 80-column long title and path', () => {
  const status = statusSource({ a1: 'failed' })
  const modal = new ResumeModal({
    rows: [
      row('a1', 'A very long session title that would otherwise push the tag off', '/very/long/path/to/a/workspace', 1),
      row('a2', 'Short', '/w/b', 2),
    ],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'a1',
    status,
    onSelect: () => {},
    onCancel: () => {},
  })
  const text = plain(modal.render(80))
  assert.match(text, /\[current\] A very long/u)
  assert.match(text, /● \[current\]/u, 'the status dot and current tag stay visible')
  for (const line of modal.render(80)) assert.ok(visibleWidth(line) <= 80)
  modal.dispose()
})

test('long session lists page inside the single-row window', () => {
  const rows = Array.from({ length: 30 }, (_, index) => row(`s${index}`, `Session ${index + 1}`))
  const modal = new ResumeModal({
    rows,
    now: 10_000,
    i18n,
    theme,
    maxVisible: 4,
    onSelect: () => {},
    onCancel: () => {},
  })
  const first = plain(modal.render(80))
  assert.match(first, /❯\s+Session 1 /)
  assert.doesNotMatch(first, /Session 5 /)
  assert.match(first, /\(1\/30\)/)

  modal.handleInput('\u001b[6~') // PageDown
  const paged = plain(modal.render(80))
  assert.match(paged, /❯\s+Session 5 /)
  assert.doesNotMatch(paged, /Session 1 /)

  modal.handleInput('\u001b[5~') // PageUp
  assert.match(plain(modal.render(80)), /❯\s+Session 1 /)
  // Every row is one line: the window plus picker chrome (search, pager, hint,
  // title and separator; mirrors App.dockWindowSize's `chromeRows`).
  const PICKER_CHROME_ROWS = 8
  assert.ok(modal.render(80).length <= 4 + PICKER_CHROME_ROWS)

  // A wide terminal keeps the title and timestamp on the same row.
  const wide = plain(modal.render(120)).split('\n')
  const item = wide.find((line) => line.includes('Session 1 '))
  assert.ok(item !== undefined)
  assert.match(item, /❯\s+Session 1 · just now/u)
  for (const line of modal.render(120)) assert.ok(stripTerminalSequences(line).length <= 120)
})

test('Delete removes the selected history row and lands on a neighbour', () => {
  const removed: string[] = []
  const modal = new ResumeModal({
    rows: [row('a', 'Alpha'), row('b', 'Beta'), row('c', 'Gamma')],
    now: 0,
    i18n,
    theme,
    onSelect: () => {},
    onCancel: () => {},
    onRemove: (id) => removed.push(id),
  })
  modal.handleInput('\u001b[B') // Beta
  modal.handleInput('\u001b[3~') // Delete
  const text = plain(modal.render(80))
  assert.doesNotMatch(text, /Beta/)
  assert.match(text, /❯\s+Gamma/, 'the cursor falls to the following row')
  assert.deepEqual(removed, ['b'])

  modal.handleInput('\u001b[3~') // delete the last row
  assert.doesNotMatch(plain(modal.render(80)), /Gamma/)
  assert.match(plain(modal.render(80)), /❯\s+Alpha/, 'the cursor clamps to the new last row')
  assert.deepEqual(removed, ['b', 'c'])
})

test('Delete on the current row is a no-op with a light hint', () => {
  let cancelled = 0
  const removed: string[] = []
  const modal = new ResumeModal({
    rows: [row('a', 'Alpha'), row('b', 'Beta')],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'a',
    onSelect: () => {},
    onCancel: () => {
      cancelled += 1
    },
    onRemove: (id) => removed.push(id),
  })
  modal.handleInput('\u001b[3~')
  const text = plain(modal.render(80))
  assert.match(text, /The current session stays in the list/)
  assert.match(text, /Alpha/)
  assert.match(text, /Beta/)
  assert.deepEqual(removed, [])
  assert.doesNotMatch(text, /Delete remove/, 'the hint line is temporarily replaced')

  modal.handleInput('\u001b[B')
  assert.match(plain(modal.render(80)), /Delete remove · Ctrl\+X clear/)
  modal.handleInput('\u001b')
  assert.equal(cancelled, 1)
})

test('Ctrl+X clears every non-current row and ignores the search filter', () => {
  let clears = 0
  const modal = new ResumeModal({
    rows: [row('a', 'Alpha'), row('b', 'Beta'), row('c', 'Gamma')],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'a',
    onSelect: () => {},
    onCancel: () => {},
    onClear: () => {
      clears += 1
    },
  })
  for (const char of 'beta') modal.handleInput(char)
  assert.match(plain(modal.render(80)), /Beta/)
  modal.handleInput('\u0018') // Ctrl+X
  assert.equal(clears, 1)
  const text = plain(modal.render(80))
  assert.match(text, /❯\s+\[current\] Alpha/, 'the search is cleared so the survivor is visible')
  assert.doesNotMatch(text, /Beta|Gamma|No matching sessions/)
})

test('clearing with no listed current session shows the empty state', () => {
  let clears = 0
  const modal = new ResumeModal({
    rows: [row('b', 'Beta')],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'missing',
    onSelect: () => {},
    onCancel: () => {},
    onClear: () => {
      clears += 1
    },
  })
  modal.handleInput('\u0018')
  assert.equal(clears, 1)
  assert.match(plain(modal.render(80)), /No recently visited sessions/)
})

test('filtered Delete removes only the selected id, not hidden rows', () => {
  const removed: string[] = []
  const modal = new ResumeModal({
    rows: [row('a', 'Alpha'), row('b', 'Beta'), row('g', 'Gamma')],
    now: 0,
    i18n,
    theme,
    onSelect: () => {},
    onCancel: () => {},
    onRemove: (id) => removed.push(id),
  })
  for (const char of 'mm') modal.handleInput(char)
  assert.match(plain(modal.render(80)), /Gamma/)
  modal.handleInput('\u001b[3~')
  assert.deepEqual(removed, ['g'])
  for (let index = 0; index < 2; index += 1) modal.handleInput('\u007f')
  const text = plain(modal.render(80))
  assert.match(text, /Alpha/)
  assert.match(text, /Beta/)
  assert.doesNotMatch(text, /Gamma/)
})

test('Enter on the current session cancels like Esc; other rows still select', () => {
  const selected: string[] = []
  let cancelled = 0
  const modal = new ResumeModal({
    rows: [row('a', 'Alpha'), row('b', 'Beta')],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'a',
    onSelect: (item) => selected.push(item.id),
    onCancel: () => {
      cancelled += 1
    },
  })
  modal.handleInput('\r')
  assert.equal(cancelled, 1)
  assert.deepEqual(selected, [])
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.deepEqual(selected, ['b'])
  assert.equal(cancelled, 1)
})

test('the cleanup hint fits 80 columns and leaks no ANSI without color', () => {
  const modal = new ResumeModal({
    rows: [row('a', 'Alpha'), row('b', 'Beta')],
    now: 0,
    i18n,
    theme: createTheme('none', false),
    currentSessionId: 'a',
    onSelect: () => {},
    onCancel: () => {},
  })
  const lines = modal.render(80)
  assert.match(plain(lines), /Delete remove · Ctrl\+X clear/)
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 80)
    assert.doesNotMatch(line, /\u001b\[[0-9;]*m/u, 'no color SGR without color')
  }
})

test('Ctrl+X is inert while loading or after a corpus error', () => {
  let clears = 0
  const loading = new ResumeModal({
    rows: [],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'a',
    onSelect: () => {},
    onCancel: () => {},
    onClear: () => {
      clears += 1
    },
  })
  assert.match(plain(loading.render(80)), /Loading sessions/)
  loading.handleInput('\u0018')
  assert.equal(clears, 0, 'an unseen history must not be cleared while loading')
  loading.dispose()

  const failed = new ResumeModal({
    rows: [],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'a',
    onSelect: () => {},
    onCancel: () => {},
    onClear: () => {
      clears += 1
    },
  })
  failed.setRows([])
  failed.setError('session service offline')
  assert.match(plain(failed.render(80)), /session service offline/)
  failed.handleInput('\u0018')
  assert.equal(clears, 0, 'an unseen history must not be cleared after a load error')
  failed.dispose()
})
