import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine, SessionRecord } from '@deepseek-ai/dsh-session-query'
import type {
  SessionProjectionCacheLike,
  WorkspaceEntityLike,
  WorkspaceRegistryLike,
} from '../src/core/ports/services.js'
import { dockWorkspaceName, loadWorkspaceBoard, workspaceKey, workspaceName } from '../src/adapters/dsh/workspace.js'

function header(id: string, cwd: string | undefined, createdAt: number, origin = 'root'): SessionHeader {
  return { id, createdAt, cwd, origin } as unknown as SessionHeader
}

function record(headerValue: SessionHeader): SessionRecord {
  return { header: headerValue, live: false, persisted: true } as SessionRecord
}

function titleCache(titles: Readonly<Record<string, string>>): SessionProjectionCacheLike {
  return {
    cachedSnapshot: (value) => {
      const title = titles[String(value.id)]
      return title === undefined ? undefined : { asOfSeq: 0, values: { title } }
    },
    cachedPredecessorTitle: () => undefined,
  }
}

function query(records: readonly SessionRecord[]): SessionQueryEngine {
  return {
    listSessions: async () => [...records],
  } as unknown as SessionQueryEngine
}

function entity(id: string, path: string, title: string, sessionIds: readonly string[]): WorkspaceEntityLike {
  return {
    id,
    path,
    title,
    sessionIds,
    setTitle: async () => {},
    attachSession: async () => {},
    detachSession: async () => {},
  }
}

function registry(
  workspaces: readonly WorkspaceEntityLike[],
  options: {
    archived?: readonly string[]
    pinned?: readonly string[]
    current?: ReadonlyMap<string, WorkspaceEntityLike>
    resolveThrows?: boolean
  } = {},
): WorkspaceRegistryLike {
  return {
    list: () => [...workspaces],
    create: async () => workspaces[0]!,
    delete: async () => true,
    resolveByPath: async (path) => {
      if (options.resolveThrows === true) throw new Error('realpath failed')
      return options.current?.get(path)
    },
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    archivedSessionIds: options.archived ?? [],
    pinSession: async () => {},
    unpinSession: async () => {},
    pinnedSessionIds: options.pinned ?? [],
  }
}

test('workspace names and keys stay stable across the registry and the fallback', () => {
  assert.equal(workspaceName('/home/me/project'), 'project')
  assert.equal(workspaceName('/'), '/')
  assert.equal(workspaceKey({ id: 'w1', path: '/a' }), 'id:w1')
  assert.equal(workspaceKey({ path: '/a' }), 'cwd:/a')
})

test('dock workspace names prefer the registry title, then the path tail, then --', () => {
  assert.equal(dockWorkspaceName('/home/me/project', 'Project A'), 'Project A')
  assert.equal(dockWorkspaceName('/home/me/project', '  Project A  '), 'Project A')
  assert.equal(dockWorkspaceName('/home/me/project', '   '), 'project')
  assert.equal(dockWorkspaceName('/home/me/project'), 'project')
  assert.equal(dockWorkspaceName('/'), '/')
  assert.equal(dockWorkspaceName(''), '--')
  assert.equal(dockWorkspaceName('   '), '--')
  assert.doesNotMatch(dockWorkspaceName('/home/me/project'), /^~/)
})

test('the board orders pinned, then recorded, then cwd-matched sessions', async () => {
  const records = [
    record(header('s1', '/a', 1)),
    record(header('s2', '/a', 2)),
    record(header('s3', '/a', 3)),
    record(header('s4', '/a', 4)),
    record(header('sub', '/a', 9, 'subagent')),
  ]
  const project = entity('w1', '/a', 'Project A', ['s2', 's1'])
  const board = await loadWorkspaceBoard({
    registry: registry([project], {
      archived: ['s4'],
      pinned: ['s3'],
      current: new Map([['/a', project]]),
    }),
    query: query(records),
    cache: titleCache({ s1: 'One', s2: 'Two', s3: 'Three', s4: 'Four', sub: 'Sub' }),
    currentSessionId: 's1',
    currentCwd: '/a',
  })

  assert.equal(board.managed, true)
  assert.deepEqual(board.workspaces, [
    { id: 'w1', path: '/a', title: 'Project A', sessionCount: 3, current: true, synthetic: false },
  ])
  const rows = board.sessions.get('id:w1') ?? []
  assert.deepEqual(
    rows.map((row) => row.id),
    ['s3', 's2', 's1', 's4'],
  )
  assert.deepEqual(
    rows.map((row) => row.title),
    ['Three', 'Two', 'One', 'Four'],
  )
  assert.deepEqual(
    rows.map((row) => row.pinned),
    [true, false, false, false],
  )
  assert.deepEqual(
    rows.map((row) => row.archived),
    [false, false, false, true],
  )
  assert.deepEqual(
    rows.map((row) => row.current),
    [false, false, true, false],
  )
})

test('subagent sessions never join a workspace pane', async () => {
  const project = entity('w1', '/a', 'Project A', ['s1', 'sub'])
  const board = await loadWorkspaceBoard({
    registry: registry([project], { current: new Map([['/a', project]]) }),
    query: query([record(header('s1', '/a', 1)), record(header('sub', '/a', 2, 'subagent'))]),
    currentSessionId: 's1',
    currentCwd: '/a',
  })
  assert.deepEqual(
    board.sessions.get('id:w1')?.map((row) => row.id),
    ['s1'],
  )
  assert.equal(board.workspaces[0]?.sessionCount, 1)
})

test('the live session is kept visible even when it is not indexed yet', async () => {
  const project = entity('w1', '/a', 'Project A', [])
  const board = await loadWorkspaceBoard({
    registry: registry([project], { current: new Map([['/a', project]]) }),
    query: query([record(header('s1', '/a', 1))]),
    currentSessionId: 's1',
    currentCwd: '/a',
  })
  assert.deepEqual(
    board.sessions.get('id:w1')?.map((row) => row.id),
    ['s1'],
  )
  assert.equal(board.workspaces[0]?.sessionCount, 1)
})

test('an unregistered current cwd becomes a marked synthetic row', async () => {
  const project = entity('w1', '/a', 'Project A', ['s1'])
  const board = await loadWorkspaceBoard({
    registry: registry([project]),
    query: query([record(header('s1', '/a', 1)), record(header('s2', '/b', 2))]),
    currentSessionId: 's2',
    currentCwd: '/b',
  })
  assert.deepEqual(board.workspaces, [
    { id: 'w1', path: '/a', title: 'Project A', sessionCount: 1, current: false, synthetic: false },
    { path: '/b', title: 'b', sessionCount: 1, current: true, synthetic: true },
  ])
  assert.deepEqual(
    board.sessions.get('cwd:/b')?.map((row) => row.id),
    ['s2'],
  )
  assert.equal(board.sessions.get('cwd:/b')?.[0]?.current, true)
})

test('a resolveByPath failure degrades to the synthetic row instead of throwing', async () => {
  const board = await loadWorkspaceBoard({
    registry: registry([entity('w1', '/a', 'Project A', [])], { resolveThrows: true }),
    query: query([record(header('s1', '/a', 1))]),
    currentSessionId: 's1',
    currentCwd: '/a',
  })
  const synthetic = board.workspaces.find((row) => row.synthetic === true)
  assert.equal(synthetic?.current, true)
  assert.equal(synthetic?.path, '/a')
})

test('without a registry the board groups cwds and stays read-only', async () => {
  const board = await loadWorkspaceBoard({
    query: query([
      record(header('a1', '/a', 1)),
      record(header('a2', '/a', 5)),
      record(header('b1', '/b', 3)),
      record(header('sub', '/a', 9, 'subagent')),
      record(header('x1', undefined, 8)),
    ]),
    cache: titleCache({ a1: 'old', a2: 'new', b1: 'b' }),
    currentCwd: '/a',
  })
  assert.equal(board.managed, false)
  assert.deepEqual(board.workspaces, [
    { path: '/a', title: 'a', sessionCount: 2, current: true, synthetic: false },
    { path: '/b', title: 'b', sessionCount: 1, current: false, synthetic: false },
  ])
  const rows = board.sessions.get('cwd:/a') ?? []
  assert.deepEqual(
    rows.map((row) => row.id),
    ['a1', 'a2'],
  )
  assert.equal(rows[0]?.current, false)
  assert.equal(board.sessions.get('cwd:/b')?.[0]?.title, 'b')
})

test('an empty corpus still renders the synthetic current row', async () => {
  const board = await loadWorkspaceBoard({
    registry: registry([]),
    query: query([]),
    currentCwd: '/draft',
  })
  assert.deepEqual(board.workspaces, [
    { path: '/draft', title: 'draft', sessionCount: 0, current: true, synthetic: true },
  ])
  assert.deepEqual(board.sessions.get('cwd:/draft'), [])
})

test('a broken title cache costs titles, never the board', async () => {
  const broken: SessionProjectionCacheLike = {
    cachedSnapshot: () => {
      throw new Error('cache offline')
    },
    cachedPredecessorTitle: () => undefined,
  }
  const board = await loadWorkspaceBoard({
    registry: registry([entity('w1', '/a', 'Project A', ['s1'])]),
    query: query([record(header('s1', '/a', 1))]),
    cache: broken,
    currentCwd: '/a',
  })
  assert.equal(board.sessions.get('id:w1')?.[0]?.title, undefined)
})
