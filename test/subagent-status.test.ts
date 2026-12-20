import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionRunState } from '../src/core/session/status.js'
import { subagentIsLive } from '../src/core/session/subagent.js'

function source(state: SessionRunState | undefined): { get(id: string): SessionRunState | undefined } {
  return { get: () => state }
}

test('a running turn is live regardless of catalog activity', () => {
  assert.equal(subagentIsLive({ id: 'child', activity: 'inactive' }, source('running')), true)
  assert.equal(subagentIsLive({ id: 'child', activity: 'running' }, source('running')), true)
})

test('settled turns are never live even when the child session stays resident', () => {
  assert.equal(subagentIsLive({ id: 'child', activity: 'running' }, source('completed')), false)
  assert.equal(subagentIsLive({ id: 'child', activity: 'running' }, source('failed')), false)
})

test('without an observed status only a resident session counts', () => {
  assert.equal(subagentIsLive({ id: 'child', activity: 'running' }, source(undefined)), true)
  assert.equal(subagentIsLive({ id: 'child', activity: 'inactive' }, source(undefined)), false)
  assert.equal(subagentIsLive({ id: 'child' }, source(undefined)), false)
})

test('a missing status source falls back to catalog activity', () => {
  assert.equal(subagentIsLive({ id: 'child', activity: 'running' }, undefined), true)
  assert.equal(subagentIsLive({ id: 'child', activity: 'inactive' }, undefined), false)
})
