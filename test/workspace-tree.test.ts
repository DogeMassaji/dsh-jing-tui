import assert from 'node:assert/strict'
import test from 'node:test'
import type { WorkspaceBoard, WorkspaceRow, WorkspaceSessionRow } from '../src/adapters/dsh/workspace.js'
import {
  buildWorkspaceTree,
  sessionTreeNodeId,
  type WorkspaceTreeRow,
  workspaceTreeNodeId,
} from '../src/ui/workspace-tree.js'

function workspace(
  path: string,
  title: string,
  options: Partial<Omit<WorkspaceRow, 'path' | 'title'>> = {},
): WorkspaceRow {
  return {
    path,
    title,
    sessionCount: 0,
    current: false,
    synthetic: false,
    ...options,
  }
}

function session(
  id: string,
  title: string | undefined,
  options: Partial<Omit<WorkspaceSessionRow, 'id' | 'title'>> = {},
): WorkspaceSessionRow {
  return {
    id,
    ...(title === undefined ? {} : { title }),
    createdAt: 1,
    current: false,
    archived: false,
    pinned: false,
    ...options,
  }
}

function board(
  workspaces: readonly WorkspaceRow[],
  sessions: Readonly<Record<string, readonly WorkspaceSessionRow[]>>,
  managed = true,
): WorkspaceBoard {
  const map = new Map<string, readonly WorkspaceSessionRow[]>()
  for (const [key, rows] of Object.entries(sessions)) map.set(key, rows)
  return { workspaces, sessions: map, managed }
}

function ids(rows: readonly WorkspaceTreeRow[]): string[] {
  return rows.map((row) => row.id)
}

const project = workspace('/home/me/project', 'project', { id: 'project', sessionCount: 2 })
const other = workspace('/srv/other', 'other', { id: 'other', sessionCount: 1, current: true })

test('normal view expands only the expanded workspace and keeps board order', () => {
  const value = board([project, other], {
    'id:project': [session('s1', 'Fix login', { current: true }), session('s2', 'Write docs')],
    'id:other': [session('s3', 'Other work')],
  })
  const rows = buildWorkspaceTree(value, {
    expanded: new Set(['id:other']),
    query: '',
    showArchived: false,
  })

  assert.deepEqual(ids(rows), [
    workspaceTreeNodeId('id:project'),
    workspaceTreeNodeId('id:other'),
    sessionTreeNodeId('s3'),
  ])
  assert.equal(rows[0]?.kind, 'workspace')
  assert.equal(rows[0]?.kind === 'workspace' ? rows[0].foldable : undefined, true)
  assert.equal(rows[0]?.kind === 'workspace' ? rows[0].expanded : undefined, false)
  assert.equal(rows[2]?.depth, 1)
  assert.equal(rows[2]?.kind === 'session' ? rows[2].workspace.title : undefined, 'other')
})

test('an empty workspace is never foldable even when its key is expanded', () => {
  const value = board([workspace('/empty', 'empty', { id: 'empty' })], { 'id:empty': [] })
  const rows = buildWorkspaceTree(value, {
    expanded: new Set(['id:empty']),
    query: '',
    showArchived: false,
  })
  assert.deepEqual(ids(rows), [workspaceTreeNodeId('id:empty')])
  assert.equal(rows[0]?.kind === 'workspace' ? rows[0].foldable : undefined, false)
})

test('archived sessions stay hidden until showArchived is on', () => {
  const value = board([project], {
    'id:project': [session('s1', 'Live'), session('s2', 'Old notes', { archived: true })],
  })
  const hidden = buildWorkspaceTree(value, {
    expanded: new Set(['id:project']),
    query: '',
    showArchived: false,
  })
  assert.deepEqual(ids(hidden), [workspaceTreeNodeId('id:project'), sessionTreeNodeId('s1')])

  const shown = buildWorkspaceTree(value, {
    expanded: new Set(['id:project']),
    query: '',
    showArchived: true,
  })
  assert.deepEqual(ids(shown), [workspaceTreeNodeId('id:project'), sessionTreeNodeId('s1'), sessionTreeNodeId('s2')])
})

test('a workspace title or path hit no longer matches on its own', () => {
  const value = board([project, other], {
    'id:project': [session('s1', 'Fix login')],
    'id:other': [session('s3', 'Other work')],
  })
  for (const query of ['PROJ', '/HOME/ME', '/srv/other']) {
    const rows = buildWorkspaceTree(value, {
      expanded: new Set(['id:project']),
      query,
      showArchived: false,
    })
    assert.deepEqual(ids(rows), [], `workspace title/path should not match ${query}`)
  }
})

test('a session hit keeps its parent header and only the matching sessions', () => {
  const value = board([project, other], {
    'id:project': [session('s1', 'Fix login'), session('s2', 'Write docs')],
    'id:other': [session('s3', 'Other work')],
  })
  const rows = buildWorkspaceTree(value, {
    expanded: new Set(),
    query: 'docs',
    showArchived: false,
  })
  assert.deepEqual(ids(rows), [workspaceTreeNodeId('id:project'), sessionTreeNodeId('s2')])
  assert.equal(rows[0]?.kind === 'workspace' ? rows[0].expanded : undefined, false)
})

test('a session title matching the workspace name lists that session under its parent', () => {
  const value = board([project], {
    'id:project': [session('s1', 'project follow-up')],
  })
  const rows = buildWorkspaceTree(value, {
    expanded: new Set(['id:project']),
    query: 'project',
    showArchived: false,
  })
  assert.deepEqual(ids(rows), [workspaceTreeNodeId('id:project'), sessionTreeNodeId('s1')])
})

test('search matches session titles case-insensitively and ignores ids', () => {
  const value = board([project], {
    'id:project': [session('session-ABC', 'Fix login')],
  })
  const rows = buildWorkspaceTree(value, {
    expanded: new Set(),
    query: '  fix LOGIN  ',
    showArchived: false,
  })
  assert.deepEqual(ids(rows), [workspaceTreeNodeId('id:project'), sessionTreeNodeId('session-ABC')])
  const idHit = buildWorkspaceTree(value, {
    expanded: new Set(),
    query: 'session-abc',
    showArchived: false,
  })
  assert.deepEqual(idHit, [])
})

test('a query with no hit yields no rows', () => {
  const value = board([project], { 'id:project': [session('s1', 'Fix login')] })
  assert.deepEqual(
    buildWorkspaceTree(value, {
      expanded: new Set(['id:project']),
      query: 'missing',
      showArchived: false,
    }),
    [],
  )
})

test('a degraded board renders workspace rows only', () => {
  const current = workspace('/a', 'a', { current: true, sessionCount: 1 })
  const value = board(
    [current],
    {
      'cwd:/a': [session('s1', 'One', { current: true })],
    },
    false,
  )
  const rows = buildWorkspaceTree(value, {
    expanded: new Set(['cwd:/a']),
    query: '',
    showArchived: false,
  })
  assert.deepEqual(ids(rows), [workspaceTreeNodeId('cwd:/a')])
  assert.equal(rows[0]?.kind === 'workspace' ? rows[0].foldable : undefined, false)
})

test('a degraded board filters workspace rows by matching session titles only', () => {
  const alpha = workspace('/a', 'alpha', { sessionCount: 1 })
  const beta = workspace('/b', 'beta', { sessionCount: 1 })
  const value = board(
    [alpha, beta],
    {
      'cwd:/a': [session('s1', 'One')],
      'cwd:/b': [session('s2', 'Two')],
    },
    false,
  )
  assert.deepEqual(
    buildWorkspaceTree(value, {
      expanded: new Set(),
      query: 'TWO',
      showArchived: false,
    }).map((row) => row.id),
    [workspaceTreeNodeId('cwd:/b')],
  )
  assert.deepEqual(
    buildWorkspaceTree(value, {
      expanded: new Set(),
      query: 'beta',
      showArchived: false,
    }),
    [],
    'workspace names/paths no longer match on a degraded board',
  )
  assert.deepEqual(
    buildWorkspaceTree(value, {
      expanded: new Set(),
      query: 'zzz',
      showArchived: false,
    }),
    [],
  )
})

test('sessions keep board order and row ids stay stable across rebuilds', () => {
  const value = board([project], {
    'id:project': [session('s2', 'Second'), session('s1', 'First'), session('s3', 'Third')],
  })
  const options = {
    expanded: new Set(['id:project']),
    query: '',
    showArchived: false,
  }
  const first = buildWorkspaceTree(value, options)
  assert.deepEqual(ids(first), [
    workspaceTreeNodeId('id:project'),
    sessionTreeNodeId('s2'),
    sessionTreeNodeId('s1'),
    sessionTreeNodeId('s3'),
  ])
  const second = buildWorkspaceTree(value, options)
  assert.deepEqual(
    second.map((row) => row.id),
    first.map((row) => row.id),
  )
})

test('an undefined board yields no rows', () => {
  assert.deepEqual(
    buildWorkspaceTree(undefined, {
      expanded: new Set(),
      query: '',
      showArchived: false,
    }),
    [],
  )
})

test('normal view caps an expanded workspace at twenty sessions with one paging row', () => {
  const sessions = Array.from({ length: 25 }, (_, index) => session(`s${index + 1}`, `Session ${index + 1}`))
  const value = board([{ ...project, sessionCount: 25 }], { 'id:project': sessions })
  const options = {
    expanded: new Set(['id:project']),
    query: '',
    showArchived: false,
  }
  const rows = buildWorkspaceTree(value, options)
  assert.equal(rows.filter((row) => row.kind === 'session').length, 20, 'only the first twenty sessions are projected')
  assert.equal(rows.length, 22, 'the workspace header, twenty sessions and one paging row')
  assert.deepEqual(
    rows.slice(0, 21).map((row) => row.id),
    [workspaceTreeNodeId('id:project'), ...sessions.slice(0, 20).map((entry) => sessionTreeNodeId(entry.id))],
  )
  const paging = rows[21]
  assert.ok(paging !== undefined, 'the paging row follows the twentieth session')
  assert.equal(
    sessions.some((entry) => sessionTreeNodeId(entry.id) === paging.id),
    false,
    'the paging row is distinct from a session row',
  )
  assert.equal(paging.kind === 'session', false, 'the paging row is not a session')
  const rebuilt = buildWorkspaceTree(value, options)
  assert.equal(rebuilt[21]?.id, paging.id, 'the paging row id stays stable across rebuilds')
})

test('search view keeps every hit beyond twenty without a paging row', () => {
  const sessions = Array.from({ length: 25 }, (_, index) => session(`s${index + 1}`, `Match ${index + 1}`))
  const value = board([{ ...project, sessionCount: 25 }], { 'id:project': sessions })
  const rows = buildWorkspaceTree(value, {
    expanded: new Set(['id:project']),
    query: 'match',
    showArchived: false,
  })
  assert.equal(rows.length, 26, 'the workspace header plus all twenty-five hits')
  assert.equal(rows.filter((row) => row.kind === 'session').length, 25)
  assert.deepEqual(
    rows.slice(1).map((row) => row.id),
    sessions.map((entry) => sessionTreeNodeId(entry.id)),
  )
})

test('archived sessions stay outside the paging count until shown', () => {
  const visible = Array.from({ length: 25 }, (_, index) => session(`s${index + 1}`, `Live ${index + 1}`))
  const archived = Array.from({ length: 2 }, (_, index) =>
    session(`a${index + 1}`, `Archived ${index + 1}`, { archived: true }),
  )
  const value = board([{ ...project, sessionCount: 25 }], { 'id:project': [...visible, ...archived] })
  const hidden = buildWorkspaceTree(value, {
    expanded: new Set(['id:project']),
    query: '',
    showArchived: false,
  })
  assert.equal(hidden.filter((row) => row.kind === 'session').length, 20)
  assert.equal(hidden.length, 22)
  const shown = buildWorkspaceTree(value, {
    expanded: new Set(['id:project']),
    query: '',
    showArchived: true,
  })
  assert.equal(shown.filter((row) => row.kind === 'session').length, 20, 'a larger visible list still starts at twenty')
  assert.equal(shown.length, 22, 'the paging row counts the newly visible archived sessions')
})
