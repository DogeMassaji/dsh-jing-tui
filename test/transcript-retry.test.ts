import assert from 'node:assert/strict'
import test from 'node:test'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import type { TranscriptEntry } from '../src/core/transcript/types.js'
import {
  assistantMessage,
  event,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

function retry(turn: number, step: number, attempt = 1) {
  return event('llm/retry', {
    retryId: `retry-${attempt}`,
    turn,
    step,
    provider: 'fake',
    mode: 'normal',
    policyKey: 'policy',
    retry: attempt,
    maxRetries: 3,
    delayMs: 1,
    failure: { code: 'TRANSPORT', message: 'temporary failure' },
  })
}

function attempt(turn: number, step: number) {
  return event('assistant/attempt', { turn, step, stream: [] })
}

function notices(entries: readonly TranscriptEntry[], key: string): TranscriptEntry[] {
  return entries.filter((entry) => entry.kind === 'notice' && entry.messageKey === key)
}

test('an attempt followed by llm/retry emits no standalone warning', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, attempt(1, 1))
  assert.equal(notices(state.entries, 'notice.attempt').length, 1)
  state = applySessionEvent(state, retry(1, 1))
  assert.equal(notices(state.entries, 'notice.attempt').length, 0, 'the retry collapses the warning')
  state = applySessionEvent(state, assistantMessage('final answer'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  assert.equal(notices(state.entries, 'notice.attempt').length, 0)
  assert.equal(
    state.entries.some((entry) => entry.kind === 'assistant' && entry.text === 'final answer'),
    true,
  )
})

test('exhausted retries report the failure once through the turn error notice', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, attempt(1, 1))
  state = applySessionEvent(state, retry(1, 1, 1))
  state = applySessionEvent(state, attempt(1, 1))
  state = applySessionEvent(state, retry(1, 1, 2))
  state = applySessionEvent(state, attempt(1, 1))
  state = applySessionEvent(state, turnEnd('error', 2_000))
  assert.equal(notices(state.entries, 'notice.attempt').length, 0)
  assert.equal(notices(state.entries, 'notice.turnError').length, 1, 'only the turn-level error remains')
})

test('removing an attempt warning keeps tool indexes valid for later results', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, attempt(1, 1))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{}'))
  state = applySessionEvent(state, retry(1, 1))
  assert.equal(notices(state.entries, 'notice.attempt').length, 0)
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  const tool = state.entries.find((entry) => entry.kind === 'tool')
  assert.ok(tool !== undefined && tool.kind === 'tool')
  assert.equal(tool.tool.status, 'ok')
  assert.equal(tool.tool.resultText, 'ok')
})
