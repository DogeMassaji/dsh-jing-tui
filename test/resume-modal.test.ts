import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import type { SessionRow } from '../src/dsh/session-browser.js'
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
    lastActiveAt: createdAt,
    live: false,
    ...(title === undefined ? {} : { title }),
  }
}

test('shows loading, then empty, then searchable rows', () => {
  const selected: string[] = []
  const modal = new ResumeModal({
    rows: [],
    cwd: '/w/a',
    now: 10_000,
    i18n,
    theme,
    onSelect: (item) => selected.push(item.id),
    onCancel: () => {},
  })
  assert.match(plain(modal.render(80)), /Loading sessions/)
  modal.setRows([])
  assert.match(plain(modal.render(80)), /No sessions in this workspace/)

  modal.setRows([
    row('a1', 'Alpha parser', '/w/a', 3),
    row('a2', 'Beta resume', '/w/a', 2),
    row('b1', 'Gamma elsewhere', '/w/b', 1),
  ])
  const text = plain(modal.render(80))
  assert.match(text, /Alpha parser/)
  // One row per session: title and relative time share the line; the workspace
  // is the same for every row, so it is not repeated.
  assert.match(text, /❯ Alpha parser · just now/)
  assert.doesNotMatch(text, /turns|model |\/w\/a/)
  assert.doesNotMatch(text, /Gamma elsewhere/)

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
    cwd: '/w/a',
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
    cwd: '/w/a',
    now: 0,
    i18n,
    theme,
    onSelect: (item) => selected.push(item.id),
    onCancel: () => {},
  })
  assert.match(plain(modal.render(80)), /❯ Untitled session/)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['bare'])
})

test('the session search box draws a single prompt glyph', () => {
  const modal = new ResumeModal({
    rows: [row('a1', 'Alpha')],
    cwd: '/w/a',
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
    cwd: '/w/a',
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
  assert.doesNotMatch(text, /No sessions in this workspace/)
})

test('long session lists page inside the single-row window', () => {
  const rows = Array.from({ length: 30 }, (_, index) => row(`s${index}`, `Session ${index + 1}`))
  const modal = new ResumeModal({
    rows,
    cwd: '/w/a',
    now: 10_000,
    i18n,
    theme,
    maxVisible: 4,
    onSelect: () => {},
    onCancel: () => {},
  })
  const first = plain(modal.render(80))
  assert.match(first, /❯ Session 1 /)
  assert.doesNotMatch(first, /Session 5 /)
  assert.match(first, /\(1\/30\)/)

  modal.handleInput('\u001b[6~') // PageDown
  const paged = plain(modal.render(80))
  assert.match(paged, /❯ Session 5 /)
  assert.doesNotMatch(paged, /Session 1 /)

  modal.handleInput('\u001b[5~') // PageUp
  assert.match(plain(modal.render(80)), /❯ Session 1 /)
  // Every row is one line: the window plus picker chrome (search, pager, hint,
  // title and separator; mirrors App.dockWindowSize's `chromeRows`).
  const PICKER_CHROME_ROWS = 8
  assert.ok(modal.render(80).length <= 4 + PICKER_CHROME_ROWS)

  // A wide terminal keeps the title and timestamp on the same row.
  const wide = plain(modal.render(120)).split('\n')
  const item = wide.find((line) => line.includes('Session 1 '))
  assert.ok(item !== undefined)
  assert.match(item, /❯ Session 1 · just now/u)
  for (const line of modal.render(120)) assert.ok(stripTerminalSequences(line).length <= 120)
})
