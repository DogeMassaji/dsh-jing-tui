import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildDockGroups,
  countDockStates,
  groupDockSessions,
  groupDockSubagents,
  groupDockTasks,
} from '../src/dsh/dock-status.js'
import type { SubagentSummary, TaskSummary } from '../src/dsh/background.js'
import type { SessionRunState } from '../src/dsh/session-status.js'

function child(id: string, activity?: 'running' | 'inactive'): SubagentSummary {
  return { kind: 'child', id, ...(activity === undefined ? {} : { activity }) }
}

function task(id: string, status: string): TaskSummary {
  return { id, status, subject: id }
}

function statusSource(states: Record<string, SessionRunState>): { get(id: string): SessionRunState | undefined } {
  return { get: (id) => states[id] }
}

test('counts only the three colored buckets and sums them into total', () => {
  assert.deepEqual(countDockStates([]), { completed: 0, running: 0, failed: 0, total: 0 })
  assert.deepEqual(
    countDockStates(['completed', undefined, 'running', 'failed', 'completed']),
    { completed: 2, running: 1, failed: 1, total: 4 },
  )
})

test('sessions exclude the current session, subagent ids and unknown states', () => {
  const count = groupDockSessions({
    sessions: [
      { id: 'current', state: 'running' },
      { id: 'top-a', state: 'completed' },
      { id: 'top-b', state: 'failed' },
      { id: 'child', state: 'completed' },
      { id: 'unknown', state: undefined },
    ],
    currentSessionId: 'current',
    subagents: [child('child'), { kind: 'diagnostic', id: 'diagnostic' }],
  })
  assert.deepEqual(count, { completed: 1, running: 0, failed: 1, total: 2 })
})

test('a missing sessions source or an all-unknown snapshot hides the group', () => {
  assert.equal(groupDockSessions({}), undefined)
  assert.equal(
    groupDockSessions({ sessions: [{ id: 'a', state: undefined }], currentSessionId: 'b' }),
    undefined,
  )
})

test('subagents prefer the live status store and fall back to activity', () => {
  const count = groupDockSubagents({
    subagents: [
      child('finished-but-stale-roster', 'inactive'),
      child('running-but-store-says-done', 'running'),
      child('unknown-inactive', 'inactive'),
      child('running-only', 'running'),
      { kind: 'diagnostic', id: 'diagnostic', reason: 'unreadable' },
    ],
    status: statusSource({
      'finished-but-stale-roster': 'failed',
      'running-but-store-says-done': 'completed',
    }),
  })
  assert.deepEqual(count, { completed: 1, running: 1, failed: 1, total: 3 })
})

test('subagents stay hidden without a service or without any known child', () => {
  assert.equal(groupDockSubagents({}), undefined)
  assert.equal(
    groupDockSubagents({ subagents: [child('a', 'inactive')], status: statusSource({}) }),
    undefined,
  )
})

test('tasks map completed / pending / in_progress / failed and drop deleted / unknown', () => {
  const count = groupDockTasks([
    task('a', 'completed'),
    task('b', 'pending'),
    task('c', 'in_progress'),
    task('d', 'failed'),
    task('e', 'cancelled'),
    task('f', 'deleted'),
    task('g', 'future-status'),
  ])
  assert.deepEqual(count, { completed: 1, running: 2, failed: 2, total: 5 })
  assert.equal(groupDockTasks(undefined), undefined)
  assert.equal(groupDockTasks([task('x', 'deleted')]), undefined)
})

test('the built group map omits empty groups and stays empty when nothing is known', () => {
  assert.deepEqual(buildDockGroups({}), {})
  const groups = buildDockGroups({
    sessions: [{ id: 's1', state: 'completed' }],
    currentSessionId: 'current',
    subagents: [child('c1', 'running')],
    tasks: [task('t1', 'pending')],
  })
  assert.deepEqual(groups.sessions, { completed: 1, running: 0, failed: 0, total: 1 })
  assert.deepEqual(groups.subagents, { completed: 0, running: 1, failed: 0, total: 1 })
  assert.deepEqual(groups.tasks, { completed: 0, running: 1, failed: 0, total: 1 })
  assert.deepEqual(Object.keys(groups).sort(), ['sessions', 'subagents', 'tasks'])
})
