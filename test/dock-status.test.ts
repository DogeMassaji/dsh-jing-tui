import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildDockGroups,
  countDockStates,
  groupDockSessions,
  groupDockSubagents,
  groupDockJobs,
} from '../src/dsh/dock-status.js'
import type { SubagentSummary } from '../src/dsh/background.js'
import type { SessionRunState } from '../src/dsh/session-status.js'
import type { JobLike } from '../src/dsh/services.js'

function child(id: string, activity?: 'running' | 'inactive'): SubagentSummary {
  return { kind: 'child', id, ...(activity === undefined ? {} : { activity }) }
}

function job(id: string, status: string): JobLike {
  return { id, status, label: id }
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

test('subagents count only live rows and ignore settled residents', () => {
  const count = groupDockSubagents({
    subagents: [
      child('finished-but-stale-roster', 'running'),
      child('running-but-store-says-done', 'running'),
      child('unknown-inactive', 'inactive'),
      child('running-only', 'running'),
      child('running-inactive', 'inactive'),
      child('settled-inactive', 'inactive'),
      { kind: 'diagnostic', id: 'diagnostic', reason: 'unreadable' },
    ],
    status: statusSource({
      'finished-but-stale-roster': 'failed',
      'running-but-store-says-done': 'completed',
      'running-inactive': 'running',
      'settled-inactive': 'failed',
    }),
  })
  assert.deepEqual(count, { completed: 0, running: 2, failed: 0, total: 2 })
})

test('subagents stay hidden without a service or without any live child', () => {
  assert.equal(groupDockSubagents({}), undefined)
  assert.equal(
    groupDockSubagents({ subagents: [child('a', 'inactive')], status: statusSource({}) }),
    undefined,
  )
  assert.equal(
    groupDockSubagents({ subagents: [child('a', 'running')], status: statusSource({ a: 'completed' }) }),
    undefined,
    'a settled resident child is history, not live',
  )
})

test('jobs count only running / stopping and ignore every settled state', () => {
  const count = groupDockJobs([
    job('a', 'completed'),
    job('b', 'running'),
    job('c', 'stopping'),
    job('d', 'failed'),
    job('e', 'killed'),
    job('f', 'interrupted'),
    job('g', 'future-status'),
  ])
  assert.deepEqual(count, { completed: 0, running: 2, failed: 0, total: 2 })
  assert.equal(groupDockJobs([]), undefined)
  assert.equal(groupDockJobs(undefined), undefined)
  assert.equal(groupDockJobs([job('x', 'completed')]), undefined)
  assert.equal(groupDockJobs([job('x', 'future-status')]), undefined)
})

test('the built group map omits empty groups and stays empty when nothing is known', () => {
  assert.deepEqual(buildDockGroups({}), {})
  const groups = buildDockGroups({
    sessions: [{ id: 's1', state: 'completed' }],
    currentSessionId: 'current',
    subagents: [child('c1', 'running')],
    jobs: [job('j1', 'running')],
  })
  assert.deepEqual(groups.sessions, { completed: 1, running: 0, failed: 0, total: 1 })
  assert.deepEqual(groups.subagents, { completed: 0, running: 1, failed: 0, total: 1 })
  assert.deepEqual(groups.jobs, { completed: 0, running: 1, failed: 0, total: 1 })
  assert.deepEqual(Object.keys(groups).sort(), ['jobs', 'sessions', 'subagents'])
})
