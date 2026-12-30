import assert from 'node:assert/strict'
import test from 'node:test'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { aggregateStatus, statusFromTurnEnd } from '../src/core/session/status.js'
import { event, resetFixtureSeq, turnEnd, turnStart } from './fixtures/events.js'

function reason(kind: string): { kind: string } {
  return { kind }
}

test('only completed is green; forked clears; every other reason is red', () => {
  assert.equal(statusFromTurnEnd(reason('completed') as never), 'completed')
  assert.equal(statusFromTurnEnd(reason('aborted') as never), 'failed')
  assert.equal(statusFromTurnEnd(reason('interrupted') as never), 'failed')
  assert.equal(statusFromTurnEnd(reason('error') as never), 'failed')
  assert.equal(statusFromTurnEnd(reason('blocked') as never), 'failed')
  assert.equal(statusFromTurnEnd(reason('max-tokens') as never), 'failed')
  assert.equal(statusFromTurnEnd(reason('future-plugin-reason') as never), 'failed')
  assert.equal(statusFromTurnEnd(reason('forked') as never), undefined)
})

test('the store follows turn events and never lets idle erase an outcome', () => {
  resetFixtureSeq()
  const store = new SessionStatusStore()
  const seen: string[] = []
  const unsubscribe = store.subscribe((sessionId) => seen.push(`${sessionId}:${store.get(sessionId) ?? 'none'}`))

  store.applySessionEvent('a', turnStart())
  assert.equal(store.get('a'), 'running')
  store.applyAgentStatus('a', 'idle')
  assert.equal(store.get('a'), 'running', 'idle alone does not claim an outcome')

  store.applySessionEvent('a', turnEnd('completed'))
  assert.equal(store.get('a'), 'completed')
  store.applyAgentStatus('a', 'idle')
  assert.equal(store.get('a'), 'completed', 'the turn outcome survives idle')

  store.applySessionEvent('a', turnStart())
  assert.equal(store.get('a'), 'running')
  store.applySessionEvent('a', turnEnd('aborted'))
  assert.equal(store.get('a'), 'failed')

  store.applySessionEvent('a', event('turn/end', { turn: 2, reason: { kind: 'forked' } }))
  assert.equal(store.get('a'), undefined)

  assert.deepEqual(seen, ['a:running', 'a:completed', 'a:running', 'a:failed', 'a:none'])
  unsubscribe()
  store.set('a', 'running')
  assert.deepEqual(seen.at(-1), 'a:none', 'unsubscribe stops notifications')
})

test('setting the same value does not notify while every real change does', () => {
  const store = new SessionStatusStore()
  const seen: Array<string | undefined> = []
  store.subscribe((sessionId) => seen.push(store.get(sessionId)))
  store.set('a', 'completed')
  store.set('a', 'completed')
  store.set('a', 'running')
  store.set('a', 'running')
  store.set('a', 'failed')
  store.set('a', undefined)
  store.set('a', undefined)
  assert.deepEqual(seen, ['completed', 'running', 'failed', undefined])
})

test('recording running clears an unread result and settling records the newest outcome', () => {
  const store = new SessionStatusStore()
  const seen: string[] = []
  store.subscribe((sessionId) => seen.push(`${sessionId}:${store.get(sessionId) ?? 'none'}`))

  store.set('a', 'completed')
  assert.equal(store.get('a'), 'completed')
  assert.deepEqual(store.topLevelSessions(), [{ id: 'a', state: 'completed' }])

  store.set('a', 'running')
  assert.equal(store.get('a'), 'running')
  assert.deepEqual(store.topLevelSessions(), [{ id: 'a', state: 'running' }])

  store.set('a', 'failed')
  assert.equal(store.get('a'), 'failed')
  assert.deepEqual(store.topLevelSessions(), [{ id: 'a', state: 'failed' }])

  assert.deepEqual(seen, ['a:completed', 'a:running', 'a:failed'])
})

test('explicit clear and forked turns clear the recorded state and unread result', () => {
  resetFixtureSeq()
  const store = new SessionStatusStore()
  store.set('a', 'completed')
  assert.equal(store.get('a'), 'completed')
  assert.deepEqual(store.topLevelSessions(), [{ id: 'a', state: 'completed' }])

  store.set('a', undefined)
  assert.equal(store.get('a'), undefined)
  assert.deepEqual(store.topLevelSessions(), [])

  store.set('a', 'failed')
  assert.equal(store.get('a'), 'failed')
  store.applySessionEvent('a', event('turn/end', { turn: 2, reason: { kind: 'forked' } }))
  assert.equal(store.get('a'), undefined)
  assert.deepEqual(store.topLevelSessions(), [])
})

test('workspace aggregation takes the worst child and ignores unmarked ones', () => {
  assert.equal(aggregateStatus([]), undefined)
  assert.equal(aggregateStatus([undefined, undefined]), undefined)
  assert.equal(aggregateStatus([undefined, 'completed']), 'completed')
  assert.equal(aggregateStatus(['completed', 'running']), 'running')
  assert.equal(aggregateStatus(['running', 'failed', 'completed']), 'failed')
  assert.equal(aggregateStatus(['failed', undefined]), 'failed')
  assert.equal(aggregateStatus(['completed', 'completed']), 'completed')
})

test('top-level observations exclude subagent sessions and unknown states', () => {
  const store = new SessionStatusStore()
  store.observe('top', {})
  store.set('top', 'completed')
  store.observe('child', { origin: 'subagent' })
  store.set('child', 'running')
  store.observe('never-ran', {})
  store.observe('diagnostic-only', { origin: 'subagent' })

  assert.deepEqual(store.topLevelSessions(), [{ id: 'top', state: 'completed' }])

  // A header without the subagent origin re-admits the session.
  store.observe('child', {})
  assert.deepEqual(store.topLevelSessions(), [
    { id: 'top', state: 'completed' },
    { id: 'child', state: 'running' },
  ])

  store.dispose()
  assert.deepEqual(store.topLevelSessions(), [])
})

test('subagent sessions keep their raw result and stay out of top-level state', () => {
  const store = new SessionStatusStore()
  store.observe('child', { origin: 'subagent' })
  store.set('child', 'failed')
  assert.equal(store.get('child'), 'failed')
  assert.deepEqual(store.topLevelSessions(), [])

  store.set('child', 'running')
  assert.equal(store.get('child'), 'running')
  assert.deepEqual(store.topLevelSessions(), [])

  store.set('child', 'completed')
  assert.equal(store.get('child'), 'completed')
  assert.deepEqual(store.topLevelSessions(), [])
})

test('reclassifying a session updates visibility without discarding its raw result', () => {
  const store = new SessionStatusStore()
  store.observe('x', { origin: 'subagent' })
  store.set('x', 'failed')
  assert.equal(store.get('x'), 'failed')
  assert.deepEqual(store.topLevelSessions(), [])

  store.observe('x', {})
  assert.equal(store.get('x'), 'failed')
  assert.deepEqual(store.topLevelSessions(), [{ id: 'x', state: 'failed' }])

  store.observe('x', { origin: 'subagent' })
  assert.equal(store.get('x'), 'failed')
  assert.deepEqual(store.topLevelSessions(), [])
})

test('dispose clears states, unread results, classification and activity', () => {
  const store = new SessionStatusStore()
  store.observe('top', {})
  store.set('top', 'completed')
  store.observe('child', { origin: 'subagent' })
  store.set('child', 'failed')
  store.applySessionEvent('top', event('tool/result', {}, { time: 5_000 }))
  assert.equal(store.trackedSessionCount, 2)
  assert.equal(store.activityCount, 1)

  store.dispose()
  assert.equal(store.get('top'), undefined)
  assert.equal(store.get('child'), undefined)
  assert.deepEqual(store.topLevelSessions(), [])
  assert.equal(store.trackedSessionCount, 0)
  assert.equal(store.activityCount, 0)
  assert.equal(store.lastActivityAt('top'), undefined)

  // A disposed session is observed from scratch, including its classification.
  store.observe('child', {})
  store.set('child', 'completed')
  assert.equal(store.get('child'), 'completed')
  assert.deepEqual(store.topLevelSessions(), [{ id: 'child', state: 'completed' }])
})

test('bounds tracked sessions and activity rows and clears them on dispose', () => {
  const store = new SessionStatusStore({ maxSessions: 2 })
  store.set('a', 'running')
  store.set('b', 'completed')
  store.set('c', 'failed')
  assert.equal(store.trackedSessionCount, 2)
  assert.deepEqual(store.topLevelSessions(), [
    { id: 'b', state: 'completed' },
    { id: 'c', state: 'failed' },
  ])
  assert.equal(store.get('a'), undefined)

  store.applySessionEvent('a', event('tool/result', {}, { time: 1 }))
  store.applySessionEvent('b', event('tool/result', {}, { time: 2 }))
  store.applySessionEvent('c', event('tool/result', {}, { time: 3 }))
  assert.equal(store.activityCount, 2)
  assert.equal(store.lastActivityAt('a'), undefined)
  assert.equal(store.lastActivityAt('b'), 2)
  assert.equal(store.lastActivityAt('c'), 3)
  store.dispose()
  assert.equal(store.trackedSessionCount, 0)
  assert.equal(store.activityCount, 0)
  assert.equal(store.topLevelSessions().length, 0)
})

test('capacity trimming keeps the active session current and readable', () => {
  const store = new SessionStatusStore({ maxSessions: 2 })
  store.activate('a')
  store.set('a', 'running')
  store.set('b', 'completed')
  store.set('c', 'completed')

  assert.equal(store.get('a'), 'running', 'the active session survives capacity trimming')
  const top = store.topLevelSessions()
  assert.ok(
    top.some((row) => row.id === 'a' && row.state === 'running'),
    `the active running session stays in topLevelSessions: ${JSON.stringify(top)}`,
  )

  store.set('a', 'completed')
  assert.equal(store.get('a'), undefined, 'settling the active session is read, not an unread marker')
})

test('the store keeps the newest event time independently of the dot', () => {
  const store = new SessionStatusStore()
  assert.equal(store.lastActivityAt('a'), undefined)

  store.applySessionEvent('a', event('turn/start', { turn: 1 }, { time: 5_000 }))
  assert.equal(store.lastActivityAt('a'), 5_000)
  assert.equal(store.get('a'), 'running')

  store.applySessionEvent('a', event('turn/end', { turn: 1, reason: { kind: 'completed' } }, { time: 6_000 }))
  assert.equal(store.lastActivityAt('a'), 6_000)
  assert.equal(store.get('a'), 'completed')

  // A delayed older event must not move the clock backwards.
  store.applySessionEvent('a', event('tool/result', {}, { time: 4_000 }))
  assert.equal(store.lastActivityAt('a'), 6_000)

  store.applyAgentStatus('a', 'idle')
  assert.equal(store.lastActivityAt('a'), 6_000, 'idle alone is not a timestamped event')

  store.dispose()
  assert.equal(store.lastActivityAt('a'), undefined)
})
