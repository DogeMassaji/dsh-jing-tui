import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionRecord } from '@deepseek-ai/dsh-session-query'
import {
  jobRunState,
  loadBackgroundData,
  summarizeJobs,
  summarizeSubagents,
  summarizeTasks,
  taskRunState,
} from '../src/dsh/background.js'
import type {
  AgentTeamsLike,
  JobsLike,
  SessionProjectionCacheLike,
  SubagentDescendantLike,
  SubagentsLike,
  WorkspaceEntityLike,
  WorkspaceRegistryLike,
} from '../src/dsh/services.js'
import type { SessionQueryEngine } from '../src/dsh/types.js'
import { FakeAgent } from './fake-dsh.js'

function header(
  id: string,
  cwd: string | undefined,
  createdAt: number,
  origin = 'root',
): SessionHeader {
  return { id, createdAt, cwd, origin } as unknown as SessionHeader
}

function record(headerValue: SessionHeader, live = false): SessionRecord {
  return { header: headerValue, live, persisted: true } as SessionRecord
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

function agent() {
  return new FakeAgent().asAgent()
}

function query(records: readonly SessionRecord[]): SessionQueryEngine {
  return {
    listSessions: async () => [...records],
  } as unknown as SessionQueryEngine
}

function workspaceEntity(
  id: string,
  path: string,
  title: string,
  sessionIds: readonly string[],
): WorkspaceEntityLike {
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
  } = {},
): WorkspaceRegistryLike {
  return {
    list: () => [...workspaces],
    create: async () => workspaces[0]!,
    delete: async () => true,
    resolveByPath: async (path) => options.current?.get(path),
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    archivedSessionIds: options.archived ?? [],
    pinSession: async () => {},
    unpinSession: async () => {},
    pinnedSessionIds: options.pinned ?? [],
  }
}

test('jobs keep id, kind, label, status and optional notes', () => {
  assert.deepEqual(
    summarizeJobs([
      { id: 'bash-1', label: 'npm test', status: 'running', progress: '3/10' },
      { id: 'bash-2', label: 'build', status: 'failed', detail: 'exit code: 1' },
    ]),
    [
      { id: 'bash-1', label: 'npm test', status: 'running', progress: '3/10' },
      { id: 'bash-2', label: 'build', status: 'failed', detail: 'exit code: 1' },
    ],
  )
  assert.deepEqual(summarizeJobs([]), [])
  assert.deepEqual(
    summarizeJobs([
      { id: 'bash-3', label: 'timed', status: 'failed', startedAt: 10, finishedAt: 20 },
    ]),
    [{ id: 'bash-3', label: 'timed', status: 'failed', startedAt: 10, finishedAt: 20 }],
  )
})

test('team tasks keep id, status and subject', () => {
  assert.deepEqual(
    summarizeTasks([
      { id: 'T1', status: 'in_progress', subject: 'Fix the flaky test' },
      { id: 'T2', status: 'pending', subject: 'Write docs' },
    ]),
    [
      { id: 'T1', status: 'in_progress', subject: 'Fix the flaky test' },
      { id: 'T2', status: 'pending', subject: 'Write docs' },
    ],
  )
  assert.deepEqual(summarizeTasks([]), [])
})

test('subagents keep child fields and diagnostic reasons', () => {
  assert.deepEqual(
    summarizeSubagents([
      { kind: 'child', id: 'c1', name: 'reviewer', path: 'reviewer', mode: 'continuable', activity: 'running' },
      { kind: 'diagnostic', id: 'c2', reason: 'corrupt' },
    ]),
    [
      { kind: 'child', id: 'c1', path: 'reviewer', name: 'reviewer', mode: 'continuable', activity: 'running' },
      { kind: 'diagnostic', id: 'c2', reason: 'corrupt' },
    ],
  )
})

test('workspace data falls back to cwd aggregation without the registry', async () => {
  const records = [record(header('a1', '/a', 1))]
  assert.deepEqual(await loadBackgroundData({ tab: 'workspace' }), {
    kind: 'unavailable',
    reason: 'service',
  })
  const data = await loadBackgroundData({ tab: 'workspace', query: query(records), currentCwd: '/a' })
  assert.equal(data.kind, 'workspace')
  if (data.kind !== 'workspace') return
  assert.equal(data.board.managed, false)
  assert.deepEqual(data.board.workspaces, [
    { path: '/a', title: 'a', sessionCount: 1, current: true, synthetic: false },
  ])

  const failing = {
    listSessions: async () => {
      throw new Error('corpus offline')
    },
  } as unknown as SessionQueryEngine
  await assert.rejects(
    loadBackgroundData({ tab: 'workspace', query: failing }),
    /corpus offline/u,
  )
})

test('workspace data joins the registry and marks the live session', async () => {
  const records = [record(header('a1', '/a', 1)), record(header('a2', '/a', 2))]
  const entity = workspaceEntity('w1', '/a', 'Project A', ['a2', 'a1'])
  const data = await loadBackgroundData({
    tab: 'workspace',
    query: query(records),
    workspaceRegistry: registry([entity], { current: new Map([['/a', entity]]) }),
    currentSessionId: 'a1',
    currentCwd: '/a',
  })
  assert.equal(data.kind, 'workspace')
  if (data.kind !== 'workspace') return
  assert.equal(data.board.managed, true)
  assert.deepEqual(data.board.workspaces, [
    { id: 'w1', path: '/a', title: 'Project A', sessionCount: 2, current: true, synthetic: false },
  ])
  assert.deepEqual(data.board.sessions.get('id:w1')?.map((row) => row.id), ['a2', 'a1'])
  assert.equal(data.board.sessions.get('id:w1')?.[1]?.current, true)
})

test('workspace data fills activity from the injected resolver', async () => {
  const records = [
    record(header('a1', '/a', 1)),
    record(header('a2', '/a', 2)),
    record(header('child', '/a', 3, 'subagent')),
  ]
  const entity = workspaceEntity('w1', '/a', 'Project A', ['a2', 'a1'])
  const requested: string[][] = []
  const data = await loadBackgroundData({
    tab: 'workspace',
    query: query(records),
    workspaceRegistry: registry([entity], { current: new Map([['/a', entity]]) }),
    currentSessionId: 'a1',
    currentCwd: '/a',
    lastActivity: async (ids) => {
      requested.push([...ids])
      return new Map([['a2', 900], ['a1', 800]])
    },
  })
  assert.equal(data.kind, 'workspace')
  if (data.kind !== 'workspace') return
  const rows = data.board.sessions.get('id:w1') ?? []
  assert.deepEqual(rows.map((row) => [row.id, row.lastActivityAt]), [
    ['a2', 900],
    ['a1', 800],
  ])
  assert.deepEqual(requested, [['a1', 'a2']], 'subagent logs are never stat-ed')
})

test('a failing activity resolver still returns the workspace board', async () => {
  const records = [record(header('a1', '/a', 1))]
  const data = await loadBackgroundData({
    tab: 'workspace',
    query: query(records),
    currentCwd: '/a',
    lastActivity: async () => {
      throw new Error('persistence offline')
    },
  })
  assert.equal(data.kind, 'workspace')
  if (data.kind !== 'workspace') return
  assert.equal(data.board.sessions.get('cwd:/a')?.[0]?.lastActivityAt, undefined)
})

test('jobs read the session roster and fenced caller', async () => {
  const calls: Array<string | undefined> = []
  const jobs: JobsLike = {
    list: (caller) => {
      calls.push(caller)
      return [
        { id: 'bash-1', label: 'npm test', status: 'running' },
        { id: 'bash-2', label: 'build', status: 'completed' },
      ]
    },
  }
  assert.deepEqual(await loadBackgroundData({ tab: 'jobs' }), {
    kind: 'unavailable',
    reason: 'service',
  })
  assert.deepEqual(await loadBackgroundData({ tab: 'jobs', jobs }), {
    kind: 'unavailable',
    reason: 'noSession',
  })

  assert.deepEqual(await loadBackgroundData({ tab: 'jobs', jobs, sessionId: 's1' }), {
    kind: 'jobs',
    items: [
      { id: 'bash-1', label: 'npm test', status: 'running' },
      { id: 'bash-2', label: 'build', status: 'completed' },
    ],
  })
  assert.deepEqual(calls, ['s1'])

  const broken: JobsLike = {
    list: () => {
      throw new Error('jobs offline')
    },
  }
  await assert.rejects(
    loadBackgroundData({ tab: 'jobs', jobs: broken, sessionId: 's1' }),
    /jobs offline/u,
  )
})

test('jobs merge live rows with durable history and mark orphaned running as interrupted', async () => {
  let reads = 0
  const jobs: JobsLike = {
    list: () => [
      { id: 'live-1', label: 'live work', status: 'running', startedAt: 200, owner: 's1' },
      { id: 'shared', label: 'live shared', status: 'stopping', startedAt: 100, owner: 's1' },
    ],
  }
  const data = await loadBackgroundData({
    tab: 'jobs',
    jobs,
    sessionId: 's1',
    jobHistory: () => {
      reads += 1
      return {
        hydrated: true,
        rows: [
          {
            id: 'shared',
            owner: 's1',
            label: 'history shared',
            status: 'running',
            startedAt: 90,
            detail: 'stale detail',
          },
          {
            id: 'done-1',
            owner: 's1',
            label: 'finished',
            status: 'completed',
            startedAt: 100,
            finishedAt: 400,
          },
          {
            id: 'orphan-1',
            owner: 's1',
            label: 'crashed',
            status: 'running',
            startedAt: 50,
          },
        ],
      }
    },
  })
  assert.equal(data.kind, 'jobs')
  if (data.kind !== 'jobs') return
  assert.deepEqual(data.items, [
    { id: 'shared', label: 'live shared', status: 'stopping', startedAt: 100 },
    { id: 'live-1', label: 'live work', status: 'running', startedAt: 200 },
    { id: 'done-1', label: 'finished', status: 'completed', startedAt: 100, finishedAt: 400 },
    { id: 'orphan-1', label: 'crashed', status: 'interrupted', startedAt: 50 },
  ])
  assert.equal(reads, 1, 'the history getter is read once per load')
})

test('jobs keep live-only behavior when no history source is supplied', async () => {
  const jobs: JobsLike = {
    list: () => [
      { id: 'bash-1', label: 'npm test', status: 'running', startedAt: 100 },
      { id: 'bash-2', label: 'build', status: 'completed', finishedAt: 200 },
    ],
  }
  assert.deepEqual(await loadBackgroundData({ tab: 'jobs', jobs, sessionId: 's1' }), {
    kind: 'jobs',
    items: [
      { id: 'bash-1', label: 'npm test', status: 'running', startedAt: 100 },
      { id: 'bash-2', label: 'build', status: 'completed', finishedAt: 200 },
    ],
  })
})

test('jobs hide live foreground bash rows through the visibility predicate', async () => {
  const jobs: JobsLike = {
    list: () => [
      { id: 'fg', label: 'echo', status: 'running', startedAt: 1 },
      { id: 'bg', label: 'sleep', status: 'running', startedAt: 2 },
    ],
  }
  const data = await loadBackgroundData({
    tab: 'jobs',
    jobs,
    sessionId: 's1',
    jobHistory: () => ({
      hydrated: true,
      rows: [],
      isVisible: (id) => id !== 'fg',
    }),
  })
  assert.deepEqual(data, {
    kind: 'jobs',
    items: [{ id: 'bg', label: 'sleep', status: 'running', startedAt: 2 }],
  })
})

test('jobs propagate a history getter failure as a tab error', async () => {
  const jobs: JobsLike = { list: () => [] }
  await assert.rejects(
    loadBackgroundData({
      tab: 'jobs',
      jobs,
      sessionId: 's1',
      jobHistory: () => {
        throw new Error('history offline')
      },
    }),
    /history offline/u,
  )
})

test('team reads the Team board for a live agent only', async () => {
  const calls: unknown[] = []
  const agentTeams: AgentTeamsLike = {
    listTasks: (caller) => {
      calls.push(caller)
      return [{ id: 'T1', status: 'pending', subject: 'Do it' }]
    },
  }
  assert.deepEqual(await loadBackgroundData({ tab: 'team' }), {
    kind: 'unavailable',
    reason: 'service',
  })
  assert.deepEqual(await loadBackgroundData({ tab: 'team', agentTeams }), {
    kind: 'unavailable',
    reason: 'noSession',
  })

  const live = agent()
  assert.deepEqual(await loadBackgroundData({ tab: 'team', agentTeams, agent: live }), {
    kind: 'team',
    items: [{ id: 'T1', status: 'pending', subject: 'Do it' }],
  })
  assert.deepEqual(calls, [live])

  const broken: AgentTeamsLike = {
    listTasks: () => {
      throw new Error('team offline')
    },
  }
  await assert.rejects(
    loadBackgroundData({ tab: 'team', agentTeams: broken, agent: live }),
    /team offline/u,
  )
})

test('subagents walk the catalog from the live session id', async () => {
  const calls: Array<{ root: string; signal?: AbortSignal }> = []
  const subagents: SubagentsLike = {
    listDescendants: async (root, signal) => {
      calls.push({ root, ...(signal === undefined ? {} : { signal }) })
      return [{ kind: 'child', id: 'c1', path: 'reviewer', mode: 'one-shot', activity: 'inactive' }]
    },
  }
  assert.deepEqual(await loadBackgroundData({ tab: 'subagents' }), {
    kind: 'unavailable',
    reason: 'service',
  })
  assert.deepEqual(await loadBackgroundData({ tab: 'subagents', subagents }), {
    kind: 'unavailable',
    reason: 'noSession',
  })

  const signal = new AbortController().signal
  assert.deepEqual(await loadBackgroundData({ tab: 'subagents', subagents, sessionId: 's1', signal }), {
    kind: 'subagents',
    items: [{ kind: 'child', id: 'c1', path: 'reviewer', mode: 'one-shot', activity: 'inactive' }],
  })
  assert.deepEqual(calls, [{ root: 's1', signal }])

  const broken: SubagentsLike = {
    listDescendants: async () => {
      throw new Error('roster offline')
    },
  }
  await assert.rejects(
    loadBackgroundData({ tab: 'subagents', subagents: broken, sessionId: 's1' }),
    /roster offline/u,
  )
})

test('inactive subagents read the timing projection and dispose every lease', async () => {
  const rows: SubagentDescendantLike[] = [
    { kind: 'child', id: 'c1', path: 'reviewer', mode: 'one-shot', activity: 'inactive' },
    { kind: 'child', id: 'c2', path: 'builder', mode: 'one-shot', activity: 'inactive' },
    { kind: 'child', id: 'c3', path: 'runner', mode: 'continuable', activity: 'running' },
    { kind: 'child', id: 'c5', path: 'cold', mode: 'one-shot', activity: 'inactive' },
    { kind: 'diagnostic', id: 'c4', reason: 'corrupt' },
  ]
  const calls: Array<{ id: string; projectionMode?: string }> = []
  const disposed: string[] = []
  const sessionQuery = {
    observeSession: async (
      id: string,
      options: { projectionMode?: string },
    ): Promise<unknown> => {
      calls.push({ id, ...(options.projectionMode === undefined ? {} : { projectionMode: options.projectionMode }) })
      if (id === 'c5') {
        throw Object.assign(new Error('cold session unavailable'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      }
      return {
        projections: {
          values: {
            subagentTiming: { lastTurnCompleted: id === 'c1' },
          },
        },
        [Symbol.dispose]: () => { disposed.push(id) },
      }
    },
  } as unknown as SessionQueryEngine

  const data = await loadBackgroundData({
    tab: 'subagents',
    subagents: { listDescendants: async () => rows },
    sessionId: 's1',
    query: sessionQuery,
  })
  assert.equal(data.kind, 'subagents')
  if (data.kind !== 'subagents') return
  assert.deepEqual(data.items, [
    { kind: 'child', id: 'c1', path: 'reviewer', mode: 'one-shot', activity: 'inactive', outcome: 'completed' },
    { kind: 'child', id: 'c2', path: 'builder', mode: 'one-shot', activity: 'inactive', outcome: 'failed' },
    { kind: 'child', id: 'c3', path: 'runner', mode: 'continuable', activity: 'running' },
    { kind: 'child', id: 'c5', path: 'cold', mode: 'one-shot', activity: 'inactive' },
    { kind: 'diagnostic', id: 'c4', reason: 'corrupt' },
  ])
  assert.deepEqual(calls, [
    { id: 'c1', projectionMode: 'all' },
    { id: 'c2', projectionMode: 'all' },
    { id: 'c5', projectionMode: 'all' },
  ], 'only inactive children are observed, with projections on')
  assert.deepEqual(disposed, ['c1', 'c2'], 'every successful observation lease is disposed')
})

test('a missing timing projection keeps the subagent unmarked', async () => {
  const rows: SubagentDescendantLike[] = [
    { kind: 'child', id: 'c1', mode: 'one-shot', activity: 'inactive' },
  ]
  const disposed: string[] = []
  const sessionQuery = {
    observeSession: async (id: string): Promise<unknown> => ({
      projections: { values: {} },
      [Symbol.dispose]: () => { disposed.push(id) },
    }),
  } as unknown as SessionQueryEngine
  const data = await loadBackgroundData({
    tab: 'subagents',
    subagents: { listDescendants: async () => rows },
    sessionId: 's1',
    query: sessionQuery,
  })
  assert.equal(data.kind, 'subagents')
  if (data.kind !== 'subagents') return
  assert.equal(data.items[0]?.outcome, undefined)
  assert.deepEqual(disposed, ['c1'])
})

test('an unexpected or aborted observation failure escapes instead of looking empty', async () => {
  const rows: SubagentDescendantLike[] = [
    { kind: 'child', id: 'c1', mode: 'one-shot', activity: 'inactive' },
  ]
  const unexpected = {
    observeSession: async () => {
      throw new TypeError('projection bug')
    },
  } as unknown as SessionQueryEngine
  await assert.rejects(
    loadBackgroundData({
      tab: 'subagents',
      subagents: { listDescendants: async () => rows },
      sessionId: 's1',
      query: unexpected,
    }),
    /projection bug/u,
  )

  const controller = new AbortController()
  controller.abort()
  const aborted = {
    observeSession: async () => {
      throw Object.assign(new Error('observation aborted'), { code: 'SESSION_QUERY_ABORTED' })
    },
  } as unknown as SessionQueryEngine
  await assert.rejects(
    loadBackgroundData({
      tab: 'subagents',
      subagents: { listDescendants: async () => rows },
      sessionId: 's1',
      query: aborted,
      signal: controller.signal,
    }),
    /observation aborted/u,
  )
})

test('a refresh reuses inactive outcomes and invalidates a child that ran again', async () => {
  const rows: SubagentDescendantLike[] = [
    { kind: 'child', id: 'c1', mode: 'one-shot', activity: 'inactive' },
  ]
  const cache = new Map<string, 'completed' | 'failed'>()
  let observations = 0
  const sessionQuery = {
    observeSession: async (): Promise<unknown> => {
      observations += 1
      return {
        projections: { values: { subagentTiming: { lastTurnCompleted: true } } },
        [Symbol.dispose]: () => {},
      }
    },
  } as unknown as SessionQueryEngine
  const load = (activity: 'running' | 'inactive') => loadBackgroundData({
    tab: 'subagents',
    subagents: {
      listDescendants: async () => [{ ...rows[0]!, activity }],
    },
    sessionId: 's1',
    query: sessionQuery,
    subagentOutcomeCache: cache,
  })

  const first = await load('inactive')
  assert.equal(first.kind, 'subagents')
  if (first.kind !== 'subagents') return
  assert.equal(first.items[0]?.outcome, 'completed')
  assert.equal(observations, 1)
  assert.equal(cache.get('c1'), 'completed')

  const second = await load('inactive')
  assert.equal(second.kind, 'subagents')
  if (second.kind !== 'subagents') return
  assert.equal(second.items[0]?.outcome, 'completed', 'a cached outcome still renders')
  assert.equal(observations, 1, 'an unchanged inactive child is not read again')

  const running = await load('running')
  assert.equal(running.kind, 'subagents')
  if (running.kind !== 'subagents') return
  assert.equal(running.items[0]?.outcome, undefined, 'a running child drops the cached outcome')
  assert.equal(cache.has('c1'), false, 'the cache is invalidated when the child runs again')

  const again = await load('inactive')
  assert.equal(again.kind, 'subagents')
  if (again.kind !== 'subagents') return
  assert.equal(again.items[0]?.outcome, 'completed')
  assert.equal(observations, 2, 'the new turn is read once')
})

test('a child with no closed turn caches the empty result instead of re-reading', async () => {
  const cache = new Map<string, 'completed' | 'failed' | 'none'>()
  let observations = 0
  const sessionQuery = {
    observeSession: async (): Promise<unknown> => {
      observations += 1
      return {
        projections: { values: {} },
        [Symbol.dispose]: () => {},
      }
    },
  } as unknown as SessionQueryEngine
  const load = () => loadBackgroundData({
    tab: 'subagents',
    subagents: {
      listDescendants: async () => [
        { kind: 'child', id: 'never', mode: 'one-shot', activity: 'inactive' },
      ],
    },
    sessionId: 's1',
    query: sessionQuery,
    subagentOutcomeCache: cache,
  })

  const first = await load()
  assert.equal(first.kind, 'subagents')
  if (first.kind !== 'subagents') return
  assert.equal(first.items[0]?.outcome, undefined)
  assert.equal(observations, 1)
  assert.equal(cache.get('never'), 'none')

  const second = await load()
  assert.equal(second.kind, 'subagents')
  if (second.kind !== 'subagents') return
  assert.equal(second.items[0]?.outcome, undefined)
  assert.equal(observations, 1, 'the empty result is cached until the child runs')
})

test('a continuable child is re-read because a new turn can settle unobserved', async () => {
  const cache = new Map<string, 'completed' | 'failed' | 'none'>()
  let lastTurnCompleted: boolean | undefined
  let observations = 0
  const sessionQuery = {
    observeSession: async (): Promise<unknown> => {
      observations += 1
      return {
        projections: {
          values: {
            subagentTiming: lastTurnCompleted === undefined
              ? {}
              : { lastTurnCompleted },
          },
        },
        [Symbol.dispose]: () => {},
      }
    },
  } as unknown as SessionQueryEngine
  const load = () => loadBackgroundData({
    tab: 'subagents',
    subagents: {
      listDescendants: async () => [
        { kind: 'child', id: 'c1', mode: 'continuable', activity: 'inactive' },
      ],
    },
    sessionId: 's1',
    query: sessionQuery,
    subagentOutcomeCache: cache,
  })

  const never = await load()
  assert.equal(never.kind, 'subagents')
  if (never.kind !== 'subagents') return
  assert.equal(never.items[0]?.outcome, undefined)

  lastTurnCompleted = true
  const completed = await load()
  assert.equal(completed.kind, 'subagents')
  if (completed.kind !== 'subagents') return
  assert.equal(completed.items[0]?.outcome, 'completed')

  lastTurnCompleted = false
  const failed = await load()
  assert.equal(failed.kind, 'subagents')
  if (failed.kind !== 'subagents') return
  assert.equal(failed.items[0]?.outcome, 'failed', 'the new turn is not hidden by a stale cache')

  assert.equal(observations, 3, 'a continuable child is never cached')
  assert.equal(cache.size, 0)
})

test('team task states share one dot mapping between the background tab and the dock', () => {
  assert.equal(taskRunState('completed'), 'completed')
  assert.equal(taskRunState('pending'), 'pending')
  assert.equal(taskRunState('in_progress'), 'running')
  assert.equal(taskRunState('failed'), 'failed')
  assert.equal(taskRunState('cancelled'), 'failed')
  assert.equal(taskRunState('deleted'), undefined)
  assert.equal(taskRunState('future-status'), undefined)
})

test('job states share one dot mapping between the background tab and the dock', () => {
  assert.equal(jobRunState('completed'), 'completed')
  assert.equal(jobRunState('running'), 'running')
  assert.equal(jobRunState('stopping'), 'running')
  assert.equal(jobRunState('failed'), 'failed')
  assert.equal(jobRunState('killed'), 'failed')
  assert.equal(jobRunState('interrupted'), 'failed')
  assert.equal(jobRunState('future-status'), undefined)
})
