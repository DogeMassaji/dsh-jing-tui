import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { SessionRow } from '../src/adapters/dsh/session-browser.js'
import type { SessionRunState, SessionStatusSource } from '../src/adapters/dsh/session-status.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { ResumeModal } from '../src/ui/resume-modal.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plain = (lines: readonly string[]): string => lines.map((line) => stripTerminalSequences(line)).join('\n')
const plainLines = (lines: readonly string[]): string[] => plain(lines).split('\n')
const hasAnsi = (lines: readonly string[]): boolean => lines.some((line) => line.includes('\u001b'))

function row(id: string, title: string | undefined, cwd = '/w/a', createdAt = 1, lastActivityAt?: number): SessionRow {
  return {
    id,
    cwd,
    createdAt,
    ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
    live: false,
    ...(title === undefined ? {} : { title }),
  }
}

function statusSource(
  initial: Record<string, SessionRunState> = {},
  times: Record<string, number> = {},
): SessionStatusSource & {
  emit(id: string): void
  setTime(id: string, time: number): void
  readonly listeners: number
} {
  const states = new Map(Object.entries(initial))
  const activity = new Map(Object.entries(times))
  const listeners = new Set<(sessionId: string) => void>()
  return {
    get: (id) => states.get(id),
    lastActivityAt: (id) => activity.get(id),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit: (id: string) => {
      for (const listener of listeners) listener(id)
    },
    setTime: (id, time) => {
      activity.set(id, time)
    },
    get listeners() {
      return listeners.size
    },
  }
}

test('shows loading, then empty, then grouped cross-workspace rows without a search box', () => {
  const selected: string[] = []
  const modal = new ResumeModal({
    rows: [],
    now: 10_000,
    i18n,
    theme,
    home: '/home/me',
    onSelect: (item) => selected.push(item.id),
    onCancel: () => {},
  })
  assert.match(plain(modal.render(80)), /Loading sessions/)
  modal.setRows([])
  assert.match(plain(modal.render(80)), /No recently visited sessions/)

  modal.setRows([row('a1', 'Alpha parser', '/w/a', 3), row('a2', 'Beta resume', '/w/b', 2)])
  const lines = plainLines(modal.render(80))
  const text = lines.join('\n')
  assert.ok(lines.includes('   a · /w/a'), `workspace heading: ${text}`)
  assert.ok(lines.includes('   b · /w/b'), `workspace heading: ${text}`)
  const alpha = lines.find((line) => line.includes('Alpha parser'))
  const beta = lines.find((line) => line.includes('Beta resume'))
  assert.ok(alpha !== undefined && beta !== undefined)
  assert.match(alpha, /❯\s+Alpha parser\s+· just now$/u)
  assert.match(beta, /^\s+Beta resume\s+· just now$/u)
  assert.doesNotMatch(alpha, /\/w\/a/u, 'the session row does not repeat its workspace path')
  assert.doesNotMatch(beta, /\/w\/b/u)
  assert.ok(lines.indexOf(alpha) < lines.indexOf(beta))

  assert.doesNotMatch(text, /Search title/)
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.deepEqual(selected, ['a2'])
})

test('Tab is a no-op and does not change the list', () => {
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
  const text = plain(modal.render(80))
  assert.match(text, /❯\s+\(untitled\)/u)
  assert.doesNotMatch(text, /Untitled session/u)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['bare'])
})

test('renders no search box and ignores plain text keys', () => {
  const modal = new ResumeModal({
    rows: [row('a1', 'Alpha'), row('a2', 'Beta')],
    now: 10_000,
    i18n,
    theme,
    onSelect: () => {},
    onCancel: () => {},
  })
  const before = plain(modal.render(80))
  assert.doesNotMatch(before, /Search title/)
  for (const char of 'beta') modal.handleInput(char)
  assert.equal(plain(modal.render(80)), before)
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

test('groups sessions under workspace headings in first-visit order and skips headings when moving', () => {
  const selected: string[] = []
  const modal = new ResumeModal({
    rows: [
      row('a1', 'Alpha', '/home/me/a', 3),
      row('b1', 'Beta', '/home/me/b', 2),
      row('a2', 'Gamma', '/home/me/a', 1),
    ],
    now: 0,
    i18n,
    theme,
    home: '/home/me',
    workspaceNameOf: (cwd) => (cwd === '/home/me/a' ? 'Project A' : undefined),
    onSelect: (item) => selected.push(item.id),
    onCancel: () => {},
  })
  const lines = plainLines(modal.render(80))
  const text = lines.join('\n')
  const headingA = lines.findIndex((line) => line.includes('Project A · ~/a'))
  const headingB = lines.findIndex((line) => line.includes('b · ~/b'))
  const alpha = lines.findIndex((line) => line.includes('Alpha'))
  const gamma = lines.findIndex((line) => line.includes('Gamma'))
  const beta = lines.findIndex((line) => line.includes('Beta'))
  assert.ok(headingA >= 0 && headingB >= 0, `headings: ${text}`)
  assert.ok(headingA < alpha && alpha < gamma && gamma < headingB && headingB < beta, text)

  for (const heading of [lines[headingA] ?? '', lines[headingB] ?? '']) {
    assert.doesNotMatch(heading, /●/u)
    assert.doesNotMatch(heading, /sessions?$/u)
    assert.doesNotMatch(heading, /❯/u)
    assert.doesNotMatch(heading, /▾|▸/u)
    assert.doesNotMatch(heading, /just now/u)
  }

  modal.handleInput('\u001b[B') // a1 -> a2
  modal.handleInput('\r')
  assert.deepEqual(selected, ['a2'])
  modal.handleInput('\u001b[B') // a2 -> b1, skipping heading B
  modal.handleInput('\r')
  assert.deepEqual(selected, ['a2', 'b1'])
  modal.handleInput('\u001b[A') // b1 -> a2, skipping heading B
  modal.handleInput('\r')
  assert.deepEqual(selected, ['a2', 'b1', 'a2'])
})

test('parent headings truncate the path before the name and fit narrow widths', () => {
  const modal = new ResumeModal({
    rows: [row('a1', 'Alpha', '/very/long/path/to/a/workspace', 3)],
    now: 0,
    i18n,
    theme,
    home: '/home/me',
    workspaceNameOf: () => 'project',
    onSelect: () => {},
    onCancel: () => {},
  })
  const lines = modal.render(40)
  const heading = plainLines(lines).find((line) => line.includes('project'))
  assert.ok(heading !== undefined)
  assert.match(heading, /^\s+project · \/very/u)
  assert.match(heading, /…$/u)
  assert.equal(heading, heading.replace(/\s+$/u, ''))
  for (const line of lines) assert.ok(visibleWidth(line) <= 40)
})

test('colored dots follow the live status and keep the title column fixed', () => {
  const status = statusSource({ done: 'completed', live: 'running', bad: 'failed' })
  const modal = new ResumeModal({
    rows: [row('cold', 'Cold'), row('done', 'Done'), row('live', 'Live'), row('bad', 'Bad')],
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
  const lines = plainLines(modal.render(80)).filter((line) => line.includes('· just now'))
  assert.deepEqual(
    lines.map((line) => line.replace(/^.*?([A-Za-z]+)\s+· just now.*$/u, '$1')),
    ['Cold', 'Done', 'Live', 'Bad'],
  )
  const columns = lines.map((line) => line.search(/Cold|Done|Live|Bad/u))
  assert.equal(new Set(columns).size, 1, `the status slot keeps one title column: ${columns.join(',')}`)
  modal.dispose()
})

test('the current tag follows the title and status changes repaint', () => {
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
  assert.match(text, /●\s+Alpha \[current\]\s+· just now/u)
  assert.equal((text.match(/●/gu) ?? []).length, 1, 'the status dot is the only dot on the row')
  status.emit('a1')
  assert.equal(repaints, 1)
  modal.dispose()
  status.emit('a1')
  assert.equal(repaints, 1, 'dispose releases the subscription')
})

test('selected styling covers the whole row while unselected rows and headings keep their roles', () => {
  const status = statusSource({ a1: 'completed', a2: 'running' })
  const modal = new ResumeModal({
    rows: [row('a1', 'Alpha'), row('a2', 'Beta')],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'a1',
    workspaceNameOf: () => 'Workspace',
    status,
    onSelect: () => {},
    onCancel: () => {},
  })
  const rawLines = modal.render(80)
  const selectedLine = rawLines.find((line) => stripTerminalSequences(line).includes('Alpha'))
  const otherLine = rawLines.find((line) => stripTerminalSequences(line).includes('Beta'))
  assert.ok(selectedLine !== undefined && otherLine !== undefined)
  const selectedPlain = stripTerminalSequences(selectedLine).slice(1)
  const dotTail = selectedPlain.slice(selectedPlain.indexOf('●') + 1)
  const selectedPrefix = selectedPlain.slice(0, selectedPlain.indexOf('●'))
  assert.equal(
    selectedLine.slice(1),
    `${theme.selected(selectedPrefix)}${theme.success('●')}${theme.selected(dotTail)}`,
    'selected row selects everything except the status dot, which keeps its semantic colour',
  )
  assert.match(selectedPlain, /❯\s+● Alpha \[current\] \s+· just now$/u)
  assert.equal(selectedLine.includes(theme.selected('●')), false, 'the dot never becomes accent blue')
  assert.equal(selectedLine.includes(theme.muted(' [current]')), false, 'the tag enters selected with the row')
  assert.equal(selectedLine.includes(theme.muted('just now')), false, 'the time enters selected with the row')
  assert.equal(selectedLine.includes('\u001b[7m'), false)
  assert.equal(selectedLine.includes('\u001b[48;'), false)

  assert.ok(otherLine.includes(theme.warning('●')), 'unselected status dot keeps its semantic colour')
  assert.ok(otherLine.includes(theme.text('Beta')), 'unselected title uses theme.text')
  assert.ok(otherLine.includes(theme.muted('just now')), 'unselected time stays muted')
  assert.equal(otherLine.includes('\u001b[1m'), false, 'unselected row is not bold')

  const headingLine = rawLines.find((line) => stripTerminalSequences(line).includes('Workspace · /w/a'))
  assert.ok(headingLine !== undefined)
  assert.ok(headingLine.includes(theme.text('Workspace')))
  assert.ok(headingLine.includes(theme.muted('/w/a')))
  modal.dispose()
})

test('resume selected rows truncate before painting and stay bounded with colour off', () => {
  const status = statusSource({ long: 'completed' })
  const modal = new ResumeModal({
    rows: [
      row('long', 'A very long session title that must be truncated safely', '/w/a', 1),
      row('short', 'Short', '/w/a', 2),
    ],
    now: 0,
    i18n,
    theme,
    currentSessionId: 'long',
    status,
    onSelect: () => {},
    onCancel: () => {},
  })
  const narrowRows = modal.render(24)
  const selectedRow = narrowRows.find((line) => stripTerminalSequences(line).includes('❯')) ?? ''
  const selectedPlain = stripTerminalSequences(selectedRow).slice(1)
  assert.match(selectedPlain, /❯.*…/u)
  const dotTail = selectedPlain.slice(selectedPlain.indexOf('●') + 1)
  const selectedPrefix = selectedPlain.slice(0, selectedPlain.indexOf('●'))
  assert.equal(
    selectedRow.slice(1),
    `${theme.selected(selectedPrefix)}${theme.success('●')}${theme.selected(dotTail)}`,
    'the truncated ellipsis stays selected while the dot keeps its colour',
  )
  assert.match(dotTail, /…/u)
  assert.equal(selectedRow.includes('\u001b[7m'), false)
  assert.equal(selectedRow.includes('\u001b[48;'), false)

  for (const width of [20, 80, 120]) {
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `resume width ${width}: ${visibleWidth(line)}`)
    }
  }
  const plainTheme = createTheme('256color', false)
  const plainModal = new ResumeModal({
    rows: [row('a', 'Alpha'), row('b', 'Beta')],
    now: 0,
    i18n,
    theme: plainTheme,
    currentSessionId: 'a',
    status: statusSource({ a: 'completed' }),
    onSelect: () => {},
    onCancel: () => {},
  })
  for (const width of [20, 80, 120]) {
    for (const line of plainModal.render(width)) {
      assert.equal(line.includes('\u001b'), false, `resume colourless at ${width}`)
      assert.ok(visibleWidth(line) <= width)
    }
  }
  modal.dispose()
})

test('the current tag and time survive an 80-column long title and path', () => {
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
  const lines = plainLines(modal.render(80))
  const currentLine = lines.find((line) => line.includes('A very long'))
  assert.ok(currentLine !== undefined)
  assert.match(currentLine, /\[current\]\s+· just now$/u)
  assert.match(currentLine, /…/u)
  assert.match(currentLine, /●/u)
  const headingA = lines.find((line) => line.includes('/very/long/path/to/a/workspace'))
  assert.ok(headingA !== undefined, 'the workspace heading keeps the path')
  for (const line of modal.render(80)) {
    assert.ok(visibleWidth(line) <= 80)
    if (line !== ' ') assert.equal(line, line.replace(/\s+$/u, ''), 'no trailing whitespace')
  }
  modal.dispose()
})

test('long session lists page inside the single-row window without selecting headings', () => {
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
  const firstLines = plainLines(modal.render(80))
  const first = firstLines.join('\n')
  assert.match(first, /❯\s+Session 1 /)
  assert.match(first, /a · \/w\/a/, 'the workspace heading is part of the window')
  assert.doesNotMatch(first, /Session 4 /)
  assert.match(first, /\(1\/30\)/)

  modal.handleInput('\u001b[6~') // PageDown: three visible sessions in the four-row window
  const paged = plain(modal.render(80))
  assert.match(paged, /❯\s+Session 4 /)
  assert.doesNotMatch(paged, /Session 1 /)

  modal.handleInput('\u001b[5~') // PageUp
  assert.match(plain(modal.render(80)), /❯\s+Session 1 /)
  // Every row is one line: the window plus picker chrome (pager, hint, title,
  // separator and its blank; mirrors App.dockWindowSize's `chromeRows`).
  const PICKER_CHROME_ROWS = 6
  assert.ok(modal.render(80).length <= 4 + PICKER_CHROME_ROWS)

  // A wide terminal keeps the title and timestamp on the same row.
  const wide = plainLines(modal.render(120))
  const item = wide.find((line) => line.includes('Session 1 '))
  assert.ok(item !== undefined)
  assert.match(item, /Session 1\s+· just now/u)
  for (const line of modal.render(120)) assert.ok(stripTerminalSequences(line).length <= 120)
})

test('activity time prefers the store, then the row, then createdAt, and refreshes on change', () => {
  const now = 1_000_000
  const status = statusSource({}, { live: now - 5 * 60_000 })
  let repaints = 0
  const modal = new ResumeModal({
    rows: [
      row('live', 'Live', '/w/a', now - 20 * 60_000, now - 10 * 60_000),
      row('cold', 'Cold', '/w/a', 1, now - 3 * 60_000),
      row('fallback', 'Fallback', '/w/a', now - 2 * 60_000),
      row('broken', 'Broken', '/w/a', Number.NaN, Number.NaN),
    ],
    now,
    i18n,
    theme,
    status,
    onSelect: () => {},
    onCancel: () => {},
    onChange: () => {
      repaints += 1
    },
  })
  const text = plain(modal.render(80))
  assert.match(text, /Live\s+· 5m ago/u)
  assert.match(text, /Cold\s+· 3m ago/u)
  assert.match(text, /Fallback\s+· 2m ago/u)
  assert.doesNotMatch(text, /Broken ·/u)
  assert.doesNotMatch(text, /NaN/u)

  status.setTime('live', now - 60_000)
  status.emit('live')
  assert.equal(repaints, 1)
  const updated = plain(modal.render(80))
  assert.match(updated, /Live\s+· 1m ago/u)
  assert.match(updated, /Cold\s+· 3m ago/u, 'the injected now stays fixed while the modal is open')
  modal.dispose()
})

test('Ctrl+D removes the selected history row and lands on a neighbour', () => {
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
  modal.handleInput('\u0004') // Ctrl+D
  const text = plain(modal.render(80))
  assert.doesNotMatch(text, /Beta/)
  assert.match(text, /❯\s+Gamma/, 'the cursor falls to the following row')
  assert.deepEqual(removed, ['b'])

  modal.handleInput('\u0004') // Ctrl+D deletes the last row
  assert.doesNotMatch(plain(modal.render(80)), /Gamma/)
  assert.match(plain(modal.render(80)), /❯\s+Alpha/, 'the cursor clamps to the new last row')
  assert.deepEqual(removed, ['b', 'c'])
})

test('d and Delete do not remove the selected row or call onRemove', () => {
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
  const before = plain(modal.render(80))
  for (const key of ['d', '\u001b[3~']) {
    modal.handleInput(key)
    assert.deepEqual(removed, [], `key ${JSON.stringify(key)} must not remove anything`)
    assert.equal(plain(modal.render(80)), before, `key ${JSON.stringify(key)} must leave the list unchanged`)
  }

  // Ctrl+D is the only removal key.
  modal.handleInput('\u0004')
  assert.deepEqual(removed, ['b'])
  assert.doesNotMatch(plain(modal.render(80)), /Beta/)
})

test('deleting the first session of a multi-session group keeps the cursor on its neighbour after regroup', () => {
  const removed: string[] = []
  const modal = new ResumeModal({
    rows: [row('a1', 'Alpha', '/w/a'), row('b1', 'Beta', '/w/b'), row('a2', 'Gamma', '/w/a')],
    now: 0,
    i18n,
    theme,
    onSelect: () => {},
    onCancel: () => {},
    onRemove: (id) => removed.push(id),
  })
  modal.handleInput('\u0004') // Ctrl+D
  assert.deepEqual(removed, ['a1'])
  const lines = plainLines(modal.render(80))
  const betaHeading = lines.findIndex((line) => line.includes('b · /w/b'))
  const beta = lines.findIndex((line) => line.includes('Beta'))
  const alphaHeading = lines.findIndex((line) => line.includes('a · /w/a'))
  const gamma = lines.findIndex((line) => line.includes('Gamma'))
  assert.ok(betaHeading >= 0 && beta > betaHeading && alphaHeading > beta && gamma > alphaHeading, lines.join('\n'))
  assert.match(lines[gamma] ?? '', /❯\s+Gamma/u, 'the cursor follows the neighbour across the regroup')
})

test('deleting the last session of a workspace removes its heading', () => {
  const modal = new ResumeModal({
    rows: [row('a1', 'Alpha', '/w/a'), row('b1', 'Beta', '/w/b')],
    now: 0,
    i18n,
    theme,
    onSelect: () => {},
    onCancel: () => {},
  })
  modal.handleInput('\u001b[B') // Beta, skipping heading b
  modal.handleInput('\u0004') // Ctrl+D
  const text = plain(modal.render(80))
  assert.match(text, /a · \/w\/a/u)
  assert.match(text, /Alpha/u)
  assert.doesNotMatch(text, /Beta/u)
  assert.doesNotMatch(text, /b · \/w\/b/u)
})

test('Ctrl+D on the current row is a no-op with a light hint', () => {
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
  modal.handleInput('\u0004') // Ctrl+D
  const text = plain(modal.render(80))
  assert.match(text, /The current session stays in the list/)
  assert.match(text, /Alpha/)
  assert.match(text, /Beta/)
  assert.deepEqual(removed, [])
  assert.doesNotMatch(text, /ctrl\+d remove/, 'the hint line is temporarily replaced')

  modal.handleInput('\u001b[B')
  const hint = plain(modal.render(80))
  assert.match(hint, /ctrl\+d remove · ctrl\+x clear/)
  assert.doesNotMatch(hint, /d\/delete remove/)
  modal.handleInput('\u001b')
  assert.equal(cancelled, 1)
})

test('Ctrl+X clears every non-current row and removes other workspace headings', () => {
  let clears = 0
  const modal = new ResumeModal({
    rows: [row('a', 'Alpha', '/w/a'), row('b', 'Beta', '/w/b'), row('c', 'Gamma', '/w/b')],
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
  modal.handleInput('\u0018') // Ctrl+X
  assert.equal(clears, 1)
  const text = plain(modal.render(80))
  assert.match(text, /❯\s+Alpha \[current\]/u)
  assert.match(text, /a · \/w\/a/u)
  assert.doesNotMatch(text, /Beta|Gamma/u)
  assert.doesNotMatch(text, /b · \/w\/b/u)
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
  const plainTheme = createTheme('256color', false)
  const modal = new ResumeModal({
    rows: [row('a', 'Alpha'), row('b', 'Beta')],
    now: 0,
    i18n,
    theme: plainTheme,
    currentSessionId: 'a',
    onSelect: () => {},
    onCancel: () => {},
  })
  const lines = modal.render(80)
  const text = plain(lines)
  assert.match(text, /ctrl\+d remove · ctrl\+x clear/)
  assert.doesNotMatch(text, /d\/delete remove/)
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 80)
    assert.doesNotMatch(line, /\u001b\[[0-9;]*m/u, 'no color SGR without color')
  }
  assert.equal(hasAnsi(lines), false)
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
