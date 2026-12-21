import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionRow } from '../src/adapters/dsh/session-browser.js'
import { orderResumeRows } from '../src/core/session/catalog.js'
import { flattenResumeGroups, groupResumeRows, resumeActivityAt, resumeSessionRows } from '../src/ui/resume-view.js'

function row(id: string, cwd: string): SessionRow {
  return { id, cwd, createdAt: 1, live: false }
}

test('groups follow the first session of each workspace and keep inner order', () => {
  const rows = [row('a1', '/w/a'), row('b1', '/w/b'), row('a2', '/w/a'), row('c1', '/w/c'), row('b2', '/w/b')]
  const groups = groupResumeRows(rows)
  assert.deepEqual(
    groups.map((group) => [group.cwd, group.sessions.map((session) => session.id)]),
    [
      ['/w/a', ['a1', 'a2']],
      ['/w/b', ['b1', 'b2']],
      ['/w/c', ['c1']],
    ],
  )
  assert.deepEqual(
    resumeSessionRows(groups).map((session) => session.id),
    ['a1', 'a2', 'b1', 'b2', 'c1'],
  )
})

test('same directory names at different paths stay separate groups', () => {
  const groups = groupResumeRows([
    row('one', '/work/project'),
    row('two', '/other/project'),
    row('three', '/work/project'),
  ])
  assert.deepEqual(
    groups.map((group) => [group.cwd, group.sessions.map((session) => session.id)]),
    [
      ['/work/project', ['one', 'three']],
      ['/other/project', ['two']],
    ],
  )
})

test('an empty list has no groups or display rows', () => {
  assert.deepEqual(groupResumeRows([]), [])
  assert.deepEqual(flattenResumeGroups([]), [])
  assert.deepEqual(resumeSessionRows([]), [])
})

test('flattening emits a group heading before each workspace and numbers sessions globally', () => {
  const groups = groupResumeRows([row('a1', '/w/a'), row('b1', '/w/b'), row('a2', '/w/a')])
  const display = flattenResumeGroups(groups)
  assert.deepEqual(
    display.map((entry) =>
      entry.kind === 'group' ? ['group', entry.cwd] : ['session', entry.row.id, entry.sessionIndex],
    ),
    [
      ['group', '/w/a'],
      ['session', 'a1', 0],
      ['session', 'a2', 1],
      ['group', '/w/b'],
      ['session', 'b1', 2],
    ],
  )
})

test('activity falls back from observed time to persisted time to createdAt', () => {
  assert.equal(resumeActivityAt(900, 800, 1), 900)
  assert.equal(resumeActivityAt(undefined, 800, 1), 800)
  assert.equal(resumeActivityAt(undefined, undefined, 1), 1)
  assert.equal(resumeActivityAt(Number.NaN, 800, 1), 800)
  assert.equal(resumeActivityAt(Infinity, Number.NaN, 1), 1)
  assert.equal(resumeActivityAt(Number.NaN, Infinity, 1), 1)
  assert.equal(resumeActivityAt(Number.NaN, Infinity, Number.NaN), undefined)
  assert.equal(resumeActivityAt(0, 800, 1), 0, 'a finite epoch is a real clock')
})

test('fixed resume row order flattens to a stable group and tab cycle order', () => {
  const rows: SessionRow[] = [
    { id: 'z-old', cwd: '/w/zeta', createdAt: 1, live: false },
    { id: 'a-new', cwd: '/w/alpha', createdAt: 9, live: false },
    { id: 'z-new', cwd: '/w/zeta', createdAt: 8, live: false },
    { id: 'a-old', cwd: '/w/alpha', createdAt: 2, live: false },
  ]
  const ordered = orderResumeRows(rows, ['z-old', 'a-new', 'z-new', 'a-old'], 'a-old', {
    workspaceTitleOf: (cwd) => (cwd === '/w/alpha' ? 'Alpha' : 'Zeta'),
  })
  const groups = groupResumeRows(ordered)
  assert.deepEqual(
    groups.map((group) => [group.cwd, group.sessions.map((session) => session.id)]),
    [
      ['/w/alpha', ['a-new', 'a-old']],
      ['/w/zeta', ['z-new', 'z-old']],
    ],
  )
  assert.deepEqual(
    resumeSessionRows(groups).map((session) => session.id),
    ['a-new', 'a-old', 'z-new', 'z-old'],
  )
  assert.deepEqual(
    flattenResumeGroups(groups).map((entry) => (entry.kind === 'group' ? entry.cwd : entry.row.id)),
    ['/w/alpha', 'a-new', 'a-old', '/w/zeta', 'z-new', 'z-old'],
  )
})
