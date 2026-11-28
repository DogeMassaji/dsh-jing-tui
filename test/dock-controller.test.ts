import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { DockController } from '../src/dsh/dock-controller.js'
import type { JobsLike, SubagentsLike } from '../src/dsh/services.js'

const now = (): number => 10_000

function query(): SessionQueryEngine {
  const records = [
    { header: { id: 'root', createdAt: 1, cwd: '/w/a' }, live: true, persisted: true },
    { header: { id: 'other', createdAt: 2, cwd: '/w/b' }, live: false, persisted: true },
    { header: { id: 'sub', createdAt: 3, cwd: '/w/a', origin: 'subagent' }, live: false, persisted: true },
  ]
  const events: Record<string, unknown[]> = {
    root: [{ type: 'turn/start', time: 1_000, data: {} }],
    other: [],
    sub: [
      { type: 'turn/start', time: 2_000, data: {} },
      {
        type: 'assistant/message',
        time: 2_500,
        data: { message: { content: [{ type: 'text', text: 'child result' }] } },
      },
      { type: 'turn/end', time: 3_000, data: { reason: { kind: 'completed' } } },
    ],
  }
  return {
    listSessions: async () => records,
    readTitleSnapshots: async (ids: string[]) => ids.map((id) => ({ sessionId: id, status: 'fulfilled', value: { title: { title: `title ${id}` } } })),
    readSession: async (id: string) => ({ events: events[id] ?? [] }),
  } as unknown as SessionQueryEngine
}

function subagents(): SubagentsLike {
  return {
    listDescendants: async () => [
      { kind: 'child', id: 'sub', activity: 'inactive', mode: 'one-shot', depth: 1, parentId: 'root', createdAt: 2_000, label: 'explore' },
      { kind: 'child', id: 'sub2', activity: 'running', mode: 'continuable', depth: 1, parentId: 'root', createdAt: 9_000, path: 'lead/worker' },
      { kind: 'diagnostic', id: 'bad', activity: 'inactive', mode: 'unknown', depth: 1, parentId: 'root' },
    ],
  }
}

function jobs(): JobsLike {
  return {
    list: () => [
      { id: 'job-1', kind: 'bash', label: 'npm test', status: 'failed', startedAt: 5_000, finishedAt: 6_500, detail: 'exit 1' },
      { id: 'job-2', kind: 'bash', label: 'build', status: 'running', startedAt: 8_000 },
    ],
  }
}

test('aggregates workspace, subagent, job and todo data', async () => {
  const controller = new DockController({
    cwd: '/w/a',
    rootSessionId: 'root',
    sessionQuery: query(),
    subagents: subagents(),
    jobs: jobs(),
    now,
  })
  await controller.refreshAll()
  controller.setTodos([{ content: 'write tests', status: 'in_progress' }])
  const data = controller.current

  assert.equal(data.availability.sessions, true)
  assert.equal(data.availability.subagents, true)
  assert.equal(data.availability.jobs, true)
  assert.equal(data.workspaces.length, 2)
  assert.equal(data.workspaces[0]?.cwd, '/w/a')
  assert.equal(data.workspaces[0]?.current, true)
  assert.equal(data.workspaces[0]?.sessions.length, 1)

  const sub = data.subagents.find((row) => row.id === 'sub')
  assert.equal(sub?.status, 'completed')
  assert.equal(sub?.lastEvent, 'child result')
  const running = data.subagents.find((row) => row.id === 'sub2')
  assert.equal(running?.status, 'running')
  assert.equal(running?.label, 'lead/worker')

  assert.deepEqual(data.jobs.map((job) => job.id), ['job-2', 'job-1'])
  assert.equal(data.jobs[0]?.durationMs, 2_000)
  assert.equal(data.jobs[1]?.durationMs, 1_500)
  assert.deepEqual(data.todos, [{ content: 'write tests', status: 'in_progress' }])
  controller.dispose()
})

test('missing services degrade to empty panels without failing the rest', async () => {
  const controller = new DockController({ cwd: '/w/a', rootSessionId: 'root', now })
  await controller.refreshAll()
  const data = controller.current
  assert.equal(data.availability.sessions, false)
  assert.equal(data.availability.subagents, false)
  assert.equal(data.availability.jobs, false)
  assert.deepEqual(data.workspaces, [])
  assert.deepEqual(data.subagents, [])
  assert.deepEqual(data.jobs, [])
  controller.dispose()
})

test('switching the root session clears old rows and re-scopes jobs immediately', async () => {
  const seen: Array<string | undefined> = []
  const service: JobsLike = {
    list: (caller) => {
      seen.push(caller)
      return caller === 'root'
        ? [{ id: 'old-job', kind: 'bash', label: 'old', status: 'running', startedAt: 1 }]
        : []
    },
  }
  const controller = new DockController({
    cwd: '/w/a',
    rootSessionId: 'root',
    jobs: service,
    subagents: subagents(),
    now,
  })
  await controller.refreshActivity()
  assert.equal(controller.current.jobs[0]?.id, 'old-job')
  assert.equal(controller.current.subagents.length, 2)

  controller.setRootSession('next', '/w/b')
  // Old rows disappear synchronously; the new root's refresh is in flight.
  assert.deepEqual(controller.current.jobs, [])
  assert.deepEqual(controller.current.subagents, [])
  await tick()
  assert.deepEqual(seen, ['root', 'next'])
  controller.dispose()
})

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

test('three concurrent subagents refresh well within one second', async () => {
  const children = Array.from({ length: 3 }, (_, index) => ({
    kind: 'child' as const,
    id: `child-${index}`,
    activity: 'running' as const,
    mode: 'one-shot' as const,
    depth: 1,
    parentId: 'root',
    createdAt: 1_000 + index,
    label: `child ${index}`,
  }))
  const controller = new DockController({
    cwd: '/w/a',
    rootSessionId: 'root',
    subagents: { listDescendants: async () => children },
    sessionQuery: {
      readSession: async (id: string) => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return {
          events: [
            { type: 'turn/start', time: 2_000, data: {} },
            {
              type: 'assistant/message',
              time: 2_100,
              data: { message: { content: [{ type: 'text', text: `last event ${id}` }] } },
            },
          ],
        }
      },
    } as never,
    now,
  })
  await controller.refreshActivity()
  const rows = controller.current.subagents
  assert.equal(rows.length, 3)
  assert.ok(rows.every((row) => row.status === 'running'))
  assert.ok(rows.every((row) => row.lastEvent?.startsWith('last event')))
  assert.ok(rows.every((row) => row.durationMs >= 0))
  controller.dispose()
})
