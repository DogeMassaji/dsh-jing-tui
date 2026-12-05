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

function row(id: string, title: string, cwd = '/w/a', createdAt = 1): SessionRow {
  return { id, cwd, title, createdAt, lastActiveAt: createdAt, turns: 2, live: false, enriched: true }
}

test('shows loading, then empty, then searchable rows with cwd scope', () => {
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
  assert.match(plain(modal.render(80)), /Alpha parser/)
  // One row per session: the title and its metadata are on the same line.
  assert.match(plain(modal.render(80)), /❯ Alpha parser · 2 turns · just now · \/w\/a/)
  assert.doesNotMatch(plain(modal.render(80)), /Gamma elsewhere/)

  for (const char of 'beta') modal.handleInput(char)
  assert.match(plain(modal.render(80)), /Beta resume/)
  assert.doesNotMatch(plain(modal.render(80)), /Alpha parser/)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['a2'])

  const all: string[] = []
  const scoped = new ResumeModal({
    rows: [row('a1', 'Alpha', '/w/a'), row('b1', 'Gamma', '/w/b', 2)],
    cwd: '/w/a',
    now: 0,
    i18n,
    theme,
    onSelect: (item) => all.push(item.id),
    onCancel: () => {},
  })
  scoped.handleInput('\t')
  assert.match(plain(scoped.render(80)), /All workspaces/)
  scoped.handleInput('\u001b[B')
  scoped.handleInput('\r')
  assert.deepEqual(all, ['b1'])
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
  // Every row is one line: the window plus picker chrome (search, scope, pager,
  // hint, title and separator; mirrors App.dockWindowSize's `chromeRows`).
  const PICKER_CHROME_ROWS = 9
  assert.ok(modal.render(80).length <= 4 + PICKER_CHROME_ROWS)

  // A wide terminal keeps the title and metadata on the same row.
  const wide = plain(modal.render(120)).split('\n')
  const item = wide.find((line) => line.includes('Session 1 '))
  assert.ok(item !== undefined)
  assert.match(item, /❯ Session 1 · 2 turns · just now · \/w\/a/u)
  for (const line of modal.render(120)) assert.ok(stripTerminalSequences(line).length <= 120)
})
