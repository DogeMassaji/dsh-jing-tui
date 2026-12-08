import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionRecord } from '@deepseek-ai/dsh-session-query'
import {
  loadBackgroundData,
  summarizeSubagents,
  summarizeTasks,
  summarizeWorkspaces,
} from '../src/dsh/background.js'
import type {
  AgentTeamsLike,
  SessionProjectionCacheLike,
  SubagentsLike,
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

test('workspaces dedupe by cwd, count sessions and keep the newest title', () => {
  const rows = summarizeWorkspaces(
    [
      record(header('a1', '/a', 1)),
      record(header('a2', '/a', 5)),
      record(header('b1', '/b', 3)),
      // A subagent session is not top-level history.
      record(header('s1', '/a', 9, 'subagent')),
      // No cwd cannot be attributed to a workspace.
      record(header('x1', undefined, 8)),
    ],
    titleCache({ a1: 'old', a2: 'new', b1: 'b', s1: 'sub' }),
  )
  assert.deepEqual(rows, [
    { cwd: '/a', count: 2, latestAt: 5, title: 'new' },
    { cwd: '/b', count: 1, latestAt: 3, title: 'b' },
  ])
})

test('workspaces fall back to no title, tie-break on cwd, and survive a broken cache', () => {
  const rows = summarizeWorkspaces(
    [
      record(header('a1', '/a', 1)),
      record(header('a2', '/a', 5)),
      record(header('b1', '/b', 5)),
    ],
    titleCache({ a1: 'older title' }),
  )
  assert.deepEqual(rows, [
    { cwd: '/a', count: 2, latestAt: 5, title: undefined },
    { cwd: '/b', count: 1, latestAt: 5 },
  ])

  const broken: SessionProjectionCacheLike = {
    cachedSnapshot: () => {
      throw new Error('cache offline')
    },
    cachedPredecessorTitle: () => undefined,
  }
  assert.deepEqual(summarizeWorkspaces([record(header('a1', '/a', 1))], broken), [
    { cwd: '/a', count: 1, latestAt: 1 },
  ])
  assert.deepEqual(summarizeWorkspaces([record(header('a1', '/a', 1))]), [
    { cwd: '/a', count: 1, latestAt: 1 },
  ])
})

test('tasks keep id, status and subject', () => {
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

test('workspace data reads one corpus listing and degrades without the service', async () => {
  const records = [record(header('a1', '/a', 1))]
  assert.deepEqual(await loadBackgroundData({ tab: 'workspace' }), {
    kind: 'unavailable',
    reason: 'service',
  })
  assert.deepEqual(await loadBackgroundData({ tab: 'workspace', query: query(records) }), {
    kind: 'workspace',
    items: [{ cwd: '/a', count: 1, latestAt: 1 }],
  })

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

test('tasks read the Team board for a live agent only', async () => {
  const calls: unknown[] = []
  const agentTeams: AgentTeamsLike = {
    listTasks: (caller) => {
      calls.push(caller)
      return [{ id: 'T1', status: 'pending', subject: 'Do it' }]
    },
  }
  assert.deepEqual(await loadBackgroundData({ tab: 'tasks' }), {
    kind: 'unavailable',
    reason: 'service',
  })
  assert.deepEqual(await loadBackgroundData({ tab: 'tasks', agentTeams }), {
    kind: 'unavailable',
    reason: 'noSession',
  })

  const live = agent()
  assert.deepEqual(await loadBackgroundData({ tab: 'tasks', agentTeams, agent: live }), {
    kind: 'tasks',
    items: [{ id: 'T1', status: 'pending', subject: 'Do it' }],
  })
  assert.deepEqual(calls, [live])

  const broken: AgentTeamsLike = {
    listTasks: () => {
      throw new Error('team offline')
    },
  }
  await assert.rejects(
    loadBackgroundData({ tab: 'tasks', agentTeams: broken, agent: live }),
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
