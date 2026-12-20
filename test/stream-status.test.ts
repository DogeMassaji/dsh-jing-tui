import assert from 'node:assert/strict'
import test from 'node:test'
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { LlmAttemptId } from '@deepseek-ai/dsh-llm'
import { applyStatusEvent } from '../src/adapters/dsh/status-projector.js'
import {
  createStatusState,
  markCancelling,
  markIdle,
  markModelPending,
  setContext,
  setModel,
  snapshotStatus,
} from '../src/core/transcript/status.js'
import {
  applyStreamFrame,
  createStreamDraft,
  draftSettled,
  hasVisibleDraft,
} from '../src/core/transcript/stream-draft.js'
import { noteTokenRate, startTokenRate, stopTokenRate, tokenRateAt } from '../src/core/transcript/token-rate.js'
import {
  assistantMessage,
  compactionEnd,
  compactionStart,
  event,
  resetFixtureSeq,
  turnEnd,
  turnStart,
} from './fixtures/events.js'

function start(revision = 1): AssistantStreamFrame {
  return { type: 'start', attemptId: 'a1' as LlmAttemptId, revision, turn: 1, step: 1 }
}

function chunk(
  index: number,
  text: string,
  revision = 1,
  kind: 'text-delta' | 'reasoning-delta' = 'text-delta',
): AssistantStreamFrame {
  return {
    type: 'chunk',
    attemptId: 'a1' as LlmAttemptId,
    revision,
    index,
    time: 1_000 + index,
    chunk: kind === 'text-delta' ? { type: 'text-delta', index, text } : { type: 'reasoning-delta', index, text },
  }
}

function end(outcome: 'committed' | 'abandoned', revision = 1): AssistantStreamFrame {
  if (outcome === 'abandoned') {
    return { type: 'end', attemptId: 'a1' as LlmAttemptId, revision, index: 0, outcome: { kind: 'abandoned' } }
  }
  return {
    type: 'end',
    attemptId: 'a1' as LlmAttemptId,
    revision,
    index: 0,
    outcome: { kind: 'committed', eventType: 'assistant/message', seq: 10 as never },
  }
}

test('stream draft appends text and thinking across increasing revisions', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, start(1))
  draft = applyStreamFrame(draft, chunk(0, 'hello', 2))
  draft = applyStreamFrame(draft, chunk(1, ' world', 3))
  draft = applyStreamFrame(draft, chunk(2, 'think', 4, 'reasoning-delta'))
  assert.equal(draft.text, 'hello world')
  assert.equal(draft.thinking, 'think')
  assert.equal(draft.revision, 4)
  assert.equal(hasVisibleDraft(draft), true)
})

test('stream draft drops stale revisions, duplicates and index gaps', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, start(1))
  draft = applyStreamFrame(draft, chunk(0, 'a', 2))
  draft = applyStreamFrame(draft, chunk(0, 'again', 2))
  draft = applyStreamFrame(draft, chunk(1, 'stale', 1))
  draft = applyStreamFrame(draft, chunk(2, 'gap', 3))
  draft = applyStreamFrame(draft, chunk(1, 'b', 4))
  draft = applyStreamFrame(draft, chunk(2, 'c', 5))
  assert.equal(draft.text, 'abc')
  assert.equal(draft.revision, 5)
})

test('stream draft handles abandoned and committed endings', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, start(1))
  draft = applyStreamFrame(draft, chunk(0, 'gone', 2))
  draft = applyStreamFrame(draft, end('abandoned', 3))
  assert.equal(hasVisibleDraft(draft), false)

  draft = applyStreamFrame(draft, start(4))
  draft = applyStreamFrame(draft, chunk(0, 'kept', 5))
  draft = applyStreamFrame(draft, end('committed', 6))
  assert.equal(draft.settled, true)
  assert.equal(draft.revision, 6)
  assert.equal(hasVisibleDraft(draft), true)
  draft = draftSettled(draft, 1, 1)
  assert.equal(hasVisibleDraft(draft), false)
})

test('status tracks turn duration, cancellation and context pressure', () => {
  resetFixtureSeq()
  let state = createStatusState()
  state = applyStatusEvent(state, turnStart(1_000))
  state = applyStatusEvent(state, turnEnd('completed', 4_000))
  assert.equal(state.phase, 'idle')
  assert.equal(state.lastDurationMs, 3_000)

  state = applyStatusEvent(state, assistantMessage('hi'))
  assert.equal(state.contextTokens, undefined)

  state = setContext(state, { pressureTokens: 12_000, contextWindow: 64_000 })
  state = setModel(state, 'deepseek-v3')
  const snapshot = snapshotStatus(state, 5_000)
  assert.equal(snapshot.contextPercent, 19)
  assert.equal(snapshot.model, 'deepseek-v3')
  assert.equal(snapshot.elapsedMs, 3_000)

  state = markCancelling({ ...state, phase: 'running', turnStartedAt: 5_000 })
  assert.equal(state.phase, 'cancelling')
})

test('setContext prefers projected tokens and falls back to the pressure sample', () => {
  const projected = setContext(createStatusState(), {
    pressureTokens: 543_466,
    projectedTokens: 135_317,
    contextWindow: 1_048_576,
  })
  const snapshot = snapshotStatus(projected, 1_000)
  assert.equal(snapshot.contextTokens, 135_317)
  assert.equal(snapshot.contextPercent, 13)

  const fallback = snapshotStatus(
    setContext(createStatusState(), { pressureTokens: 12_000, contextWindow: 64_000 }),
    1_000,
  )
  assert.equal(fallback.contextTokens, 12_000)
  assert.equal(fallback.contextPercent, 19)

  // A projected zero is valid and must not fall back to the stale sample.
  const zero = snapshotStatus(
    setContext(createStatusState(), {
      pressureTokens: 12_000,
      projectedTokens: 0,
      contextWindow: 64_000,
    }),
    1_000,
  )
  assert.equal(zero.contextTokens, 0)
  assert.equal(zero.contextPercent, 0)
})

test('request/context supplies the context window before a turn ends', () => {
  let state = createStatusState()
  state = applyStatusEvent(
    state,
    event('request/context', {
      provider: 'p',
      model: 'm',
      contextWindow: 64_000,
    }),
  )
  state = applyStatusEvent(
    state,
    event('assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'assistant-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'model' },
      },
      stream: [],
      usage: {
        inputTokens: 1_000,
        outputTokens: 12,
        cacheReadTokens: 2_000,
        cacheWriteTokens: 500,
        totalTokens: 3_512,
      },
    }),
  )
  const snapshot = snapshotStatus(state, 1_000)
  assert.equal(snapshot.contextTokens, 3_500)
  assert.equal(snapshot.contextWindow, 64_000)
  assert.equal(snapshot.contextPercent, 5)

  // A context record without a window clears the stale one.
  state = applyStatusEvent(state, event('request/context', { provider: 'p', model: 'm' }))
  assert.equal(snapshotStatus(state, 1_000).contextWindow, undefined)
  assert.equal(snapshotStatus(state, 1_000).contextPercent, undefined)

  // An unchanged window keeps the state reference.
  state = applyStatusEvent(state, event('request/context', { provider: 'p', model: 'm', contextWindow: 32_000 }))
  assert.equal(
    applyStatusEvent(state, event('request/context', { provider: 'p', model: 'm', contextWindow: 32_000 })),
    state,
  )
})

test('a late old start frame cannot clear a newer draft', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, start(3))
  draft = applyStreamFrame(draft, chunk(0, 'new', 4))
  draft = applyStreamFrame(draft, start(1))
  assert.equal(draft.revision, 4)
  assert.equal(draft.text, 'new')
})

test('a pending model selection survives the current turn and clears on the matching request', () => {
  let state = createStatusState()
  state = applyStatusEvent(state, turnStart(1_000))
  state = markModelPending(state, 'm2')
  state = applyStatusEvent(state, assistantMessage('current turn answer'))
  assert.equal(state.modelPending, true)

  state = applyStatusEvent(state, event('request/header', { header: { config: { model: 'm1' } } }))
  assert.equal(state.modelPending, true)

  state = applyStatusEvent(state, event('request/header', { header: { config: { model: 'm2' } } }))
  assert.equal(state.modelPending, undefined)
  assert.equal(snapshotStatus(state, 2_000).model, 'm2')
})

test('compaction start and end toggle the compacting snapshot field', () => {
  let state = createStatusState()
  state = applyStatusEvent(state, compactionStart('c1'))
  assert.equal(snapshotStatus(state, 1_000).compacting, true)

  state = applyStatusEvent(state, compactionEnd('c1'))
  assert.equal(snapshotStatus(state, 1_000).compacting, undefined)

  // A failed attempt still releases the durable lock, so the row clears too.
  state = applyStatusEvent(state, compactionStart('c2'))
  state = applyStatusEvent(state, compactionEnd('c2', 'summary failed'))
  assert.equal(state.compacting, undefined)
})

test('session end-seed discards a compaction left by the previous lifecycle', () => {
  let state = applyStatusEvent(createStatusState(), compactionStart('c1'))
  state = applyStatusEvent(state, turnStart(1_000))
  state = applyStatusEvent(state, turnEnd('aborted', 2_000))
  state = applyStatusEvent(state, event('session/end-seed', {}))
  const boundary = snapshotStatus(state, 3_000)
  assert.equal(boundary.compacting, undefined, 'an old start is stale evidence, not a live lock')
  assert.equal(boundary.interrupted, true, 'the seed boundary does not clear the turn outcome')

  // A start after the boundary is live again.
  state = applyStatusEvent(state, compactionStart('c2'))
  assert.equal(state.compacting, true)
})

test('a finished compaction clears the interrupted marker', () => {
  let state = applyStatusEvent(createStatusState(), turnStart(1_000))
  state = applyStatusEvent(state, turnEnd('error', 2_000))
  assert.equal(snapshotStatus(state, 2_000).interrupted, true)

  // While compaction runs the row shows Compacting; the marker settles at end.
  state = applyStatusEvent(state, compactionStart('c1'))
  assert.equal(snapshotStatus(state, 2_000).interrupted, true)

  state = applyStatusEvent(state, compactionEnd('c1'))
  const settled = snapshotStatus(state, 3_000)
  assert.equal(settled.compacting, undefined)
  assert.equal(settled.interrupted, undefined)

  // A failed attempt closes the compaction too, so it settles the row as well.
  state = applyStatusEvent(state, turnEnd('aborted', 4_000))
  state = applyStatusEvent(state, compactionStart('c2'))
  state = applyStatusEvent(state, compactionEnd('c2', 'summary failed'))
  assert.equal(snapshotStatus(state, 4_000).interrupted, undefined)
})

test('replaying a finished compaction drops the interrupted marker', () => {
  resetFixtureSeq()
  let state = createStatusState()
  for (const historical of [turnStart(1_000), turnEnd('aborted', 2_000), compactionStart('c1'), compactionEnd('c1')]) {
    state = applyStatusEvent(state, historical)
  }
  const snapshot = snapshotStatus(state, 3_000)
  assert.equal(snapshot.interrupted, undefined, 'a later finished compaction settles the old turn')
  assert.equal(snapshot.compacting, undefined)
})

test('every non-completed turn end marks the turn interrupted', () => {
  for (const kind of ['aborted', 'interrupted', 'error'] as const) {
    let state = applyStatusEvent(createStatusState(), turnStart(1_000))
    state = applyStatusEvent(state, turnEnd(kind, 2_000))
    assert.equal(state.interrupted, true, `${kind} marks interrupted`)
    assert.equal(snapshotStatus(state, 2_000).interrupted, true)
  }

  // First-class unusual reasons and plugin-extended kinds are abnormal too.
  for (const kind of ['blocked', 'plugin-extended'] as const) {
    let state = applyStatusEvent(createStatusState(), turnStart(1_000))
    state = applyStatusEvent(state, event('turn/end', { turn: 1, reason: { kind } }, { time: 2_000 }))
    assert.equal(state.interrupted, true, `${kind} is not a normal completion`)
  }

  for (const kind of ['completed', 'forked'] as const) {
    let state = applyStatusEvent(createStatusState(), turnStart(1_000))
    state = applyStatusEvent(state, event('turn/end', { turn: 1, reason: { kind } }, { time: 2_000 }))
    assert.equal(state.interrupted, undefined, `${kind} leaves no interrupted marker`)
  }
})

test('a new turn clears interrupted without clearing an open compaction', () => {
  let state = applyStatusEvent(createStatusState(), turnStart(1_000))
  state = applyStatusEvent(state, turnEnd('aborted', 2_000))
  state = applyStatusEvent(state, compactionStart('c1'))
  assert.equal(snapshotStatus(state, 2_000).interrupted, true)

  state = applyStatusEvent(state, turnStart(3_000))
  const snapshot = snapshotStatus(state, 3_000)
  assert.equal(snapshot.interrupted, undefined)
  assert.equal(snapshot.compacting, true)
})

test('replaying a session history restores the interrupted marker', () => {
  resetFixtureSeq()
  let state = createStatusState()
  for (const historical of [turnStart(1_000), turnEnd('aborted', 2_000)]) {
    state = applyStatusEvent(state, historical)
  }
  assert.equal(snapshotStatus(state, 3_000).interrupted, true, 'reopen keeps the last abnormal outcome')

  state = applyStatusEvent(state, turnStart(4_000))
  assert.equal(snapshotStatus(state, 4_000).interrupted, undefined)
})

test('snapshot exposes the live token rate and keeps it across same-session boundaries', () => {
  let state = createStatusState()
  state = { ...state, streamRate: noteTokenRate(startTokenRate(1_000), 1_500, 100) }
  assert.equal(snapshotStatus(state, 2_000).tokenRate, 100)
  const stopped = state.streamRate === undefined ? undefined : stopTokenRate(state.streamRate, 2_000)
  assert.equal(tokenRateAt(stopped, 9_999), 100)

  let started = { ...state, streamRate: startTokenRate(2_000, state.streamRate?.lastRate) }
  assert.equal(snapshotStatus(started, 2_500).tokenRate, 100, 'carries the last positive rate before new output')
  started = { ...started, streamRate: noteTokenRate(started.streamRate, 2_500, 100) }
  assert.equal(snapshotStatus(started, 4_000).tokenRate, 50)

  const nextTurn = applyStatusEvent(started, turnStart(4_000))
  assert.equal(snapshotStatus(nextTurn, 5_000).tokenRate, 50, 'turn/start keeps the rate')
  const ended = applyStatusEvent(started, turnEnd('completed', 4_000))
  assert.equal(snapshotStatus(ended, 5_000).tokenRate, 50, 'turn/end keeps the rate')
  const idle = markIdle(started, 4_000)
  assert.equal(snapshotStatus(idle, 5_000).tokenRate, 50, 'agent idle keeps the rate')
  const reset = applyStatusEvent(started, event('session/end-seed', {}))
  assert.equal(snapshotStatus(reset, 5_000).tokenRate, undefined, 're-entering clears the session rate')
})
