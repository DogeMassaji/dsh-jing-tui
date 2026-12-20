import assert from 'node:assert/strict'
import test from 'node:test'
import { decidePark, type ParkFacts } from '../src/core/session/park-decision.js'
import type { JobLike, SubagentDescendantLike } from '../src/core/ports/services.js'

function facts(overrides: Partial<ParkFacts> = {}): ParkFacts {
  return {
    agentStatus: 'idle',
    openTurn: 'closed',
    queuedNextTurn: 0,
    queuedNextStep: 0,
    jobs: { kind: 'ok', sessionId: 's1', jobs: [] },
    subagents: { kind: 'ok', sessionId: 's1', rows: [] },
    ...overrides,
  }
}

function job(status: string, owner: string | null = 's1'): JobLike {
  return {
    id: `job-${status}`,
    label: 'background task',
    status,
    ...(owner === null ? {} : { owner }),
  }
}

function child(activity: 'running' | 'inactive'): SubagentDescendantLike {
  return { kind: 'child', id: 'child-1', activity }
}

test('park decision keeps running turns, open turns and queued input resident', () => {
  assert.deepEqual(decidePark(facts()), { park: false, diagnostics: [] })
  assert.equal(decidePark(facts({ agentStatus: 'running' })).park, true)
  assert.equal(decidePark(facts({ openTurn: 'open' })).park, true)
  assert.equal(decidePark(facts({ openTurn: 'unknown' })).park, false)
  const broken = decidePark(facts({ openTurn: 'error' }))
  assert.equal(broken.park, true)
  assert.equal(broken.diagnostics.length, 1)
  assert.equal(decidePark(facts({ queuedNextTurn: 1 })).park, true)
  assert.equal(decidePark(facts({ queuedNextStep: 1 })).park, true)
})

test('park decision evaluates normal and unowned job rosters', () => {
  assert.equal(decidePark(facts({ jobs: { kind: 'ok', sessionId: 's1', jobs: [job('running')] } })).park, true)
  assert.equal(decidePark(facts({ jobs: { kind: 'ok', sessionId: 's1', jobs: [job('stopping')] } })).park, true)
  for (const status of ['completed', 'killed', 'failed', 'interrupted']) {
    assert.equal(
      decidePark(facts({ jobs: { kind: 'ok', sessionId: 's1', jobs: [job(status)] } })).park,
      false,
      `${status} is settled`,
    )
  }
  assert.equal(
    decidePark(facts({ jobs: { kind: 'ok', sessionId: 's1', jobs: [job('running', 'other')] } })).park,
    false,
  )
  assert.equal(decidePark(facts({ jobs: { kind: 'ok', sessionId: 's1', jobs: [job('running', null)] } })).park, false)
  assert.equal(decidePark(facts({ jobs: { kind: 'missing' } })).park, false)
})

test('park decision conservatively parks when the job roster throws', () => {
  const decision = decidePark(facts({ jobs: { kind: 'error', sessionId: 's1', message: 'roster offline' } }))
  assert.equal(decision.park, true)
  assert.equal(decision.diagnostics.length, 1)
  assert.match(decision.diagnostics[0] ?? '', /could not list jobs for session s1/u)
  assert.match(decision.diagnostics[0] ?? '', /roster offline/u)
})

test('park decision follows subagent liveness, diagnostics and read errors', () => {
  assert.equal(decidePark(facts({ subagents: { kind: 'ok', sessionId: 's1', rows: [child('running')] } })).park, true)
  assert.equal(decidePark(facts({ subagents: { kind: 'ok', sessionId: 's1', rows: [child('inactive')] } })).park, false)
  const diagnostic = decidePark(
    facts({
      subagents: {
        kind: 'ok',
        sessionId: 's1',
        rows: [{ kind: 'diagnostic', id: 'branch-1', reason: 'unreadable' }],
      },
    }),
  )
  assert.equal(diagnostic.park, true)
  assert.match(diagnostic.diagnostics[0] ?? '', /unreadable subagent branch branch-1/u)

  const error = decidePark(facts({ subagents: { kind: 'error', sessionId: 's1', message: 'catalog offline' } }))
  assert.equal(error.park, true)
  assert.match(error.diagnostics[0] ?? '', /could not list subagents for session s1/u)
  assert.match(error.diagnostics[0] ?? '', /catalog offline/u)
  assert.equal(decidePark(facts({ subagents: { kind: 'missing' } })).park, false)
})

test('park decision uses the live status store ahead of a stale catalog activity', () => {
  const decision = decidePark(
    facts({
      subagents: {
        kind: 'ok',
        sessionId: 's1',
        rows: [child('running')],
        status: { get: () => undefined },
      },
    }),
  )
  assert.equal(decision.park, true)
})
