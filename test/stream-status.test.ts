import assert from 'node:assert/strict'
import test from 'node:test'
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import {
  applyStreamFrame,
  createStreamDraft,
  draftSettled,
  hasVisibleDraft,
} from '../src/dsh/stream-draft.js'
import {
  applyStatusEvent,
  createStatusState,
  markCancelling,
  setContext,
  setModel,
  snapshotStatus,
} from '../src/dsh/status-projector.js'
import { assistantMessage, resetFixtureSeq, turnEnd, turnStart } from './fixtures/events.js'

function start(revision = 1): AssistantStreamFrame {
  return { type: 'start', attemptId: 'a1', revision, turn: 1, step: 1 }
}

function chunk(index: number, text: string, revision = 1, kind: 'text-delta' | 'reasoning-delta' = 'text-delta'): AssistantStreamFrame {
  return {
    type: 'chunk',
    attemptId: 'a1',
    revision,
    index,
    time: 1_000 + index,
    chunk: kind === 'text-delta'
      ? { type: 'text-delta', index, text }
      : { type: 'reasoning-delta', index, text },
  }
}

function end(outcome: 'committed' | 'abandoned', revision = 1): AssistantStreamFrame {
  return {
    type: 'end',
    attemptId: 'a1',
    revision,
    outcome: outcome === 'committed' ? { kind: 'committed', eventType: 'assistant/message', seq: 10 as never } : { kind: 'abandoned' },
  }
}

test('stream draft appends text and thinking in dense index order', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, start())
  draft = applyStreamFrame(draft, chunk(0, 'hello'))
  draft = applyStreamFrame(draft, chunk(1, ' world'))
  draft = applyStreamFrame(draft, chunk(2, 'think', 1, 'reasoning-delta'))
  assert.equal(draft.text, 'hello world')
  assert.equal(draft.thinking, 'think')
  assert.equal(hasVisibleDraft(draft), true)
})

test('stream draft drops stale, duplicate and out-of-order frames', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, start())
  draft = applyStreamFrame(draft, chunk(0, 'a'))
  draft = applyStreamFrame(draft, chunk(0, 'again'))
  draft = applyStreamFrame(draft, chunk(2, 'gap'))
  draft = applyStreamFrame(draft, chunk(1, 'b', 2))
  assert.equal(draft.text, 'a')
})

test('stream draft handles abandoned and committed endings', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, start())
  draft = applyStreamFrame(draft, chunk(0, 'gone'))
  draft = applyStreamFrame(draft, end('abandoned'))
  assert.equal(hasVisibleDraft(draft), false)

  draft = applyStreamFrame(draft, start(2))
  draft = applyStreamFrame(draft, chunk(0, 'kept', 2))
  draft = applyStreamFrame(draft, end('committed', 2))
  assert.equal(draft.settled, true)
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

test('a late old start frame cannot clear a newer draft', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, start(3))
  draft = applyStreamFrame(draft, chunk(0, 'new', 3))
  draft = applyStreamFrame(draft, start(1))
  assert.equal(draft.revision, 3)
  assert.equal(draft.text, 'new')
})
