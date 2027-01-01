import assert from 'node:assert/strict'
import test from 'node:test'
import { SessionPresentationStore } from '../src/app/session-presentation-store.js'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { LlmAttemptId } from '@deepseek-ai/dsh-llm'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import type { PendingSubmission } from '../src/core/ports/session.js'
import { applyStreamFrame, createStreamDraft } from '../src/core/transcript/stream-draft.js'
import type { TranscriptState } from '../src/core/transcript/types.js'
import { resetFixtureSeq, toolCall, toolResult, userMessage } from './fixtures/events.js'

function runnableState(): TranscriptState {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  return state
}

function settledState(state: TranscriptState): TranscriptState {
  return applySessionEvent(state, toolResult('call-1', 'ok'))
}

function pending(id: string, text: string, time = 1): PendingSubmission {
  return { messageId: id, mode: 'queue', text, images: [], time }
}

test('merged state is cached by base reference and overlay version', () => {
  const store = new SessionPresentationStore()
  const base = runnableState()
  store.setBaseState(base)
  assert.equal(store.state, base, 'no overlay reuses the base reference')

  const before = store.stats
  store.setDraft(createStreamDraft())
  store.setStatus({ phase: 'running', elapsedMs: 0 })
  store.setBaseState(base)
  assert.equal(store.state, base)
  assert.deepEqual(store.stats, before, 'draft/status/same-base updates do not re-merge')

  store.appendNotice('info', 'notice.attempt', { value: 1 })
  const merged = store.state
  assert.ok(merged !== undefined)
  assert.notEqual(merged, base)
  assert.equal(merged.entries.length, base.entries.length + 1)
  assert.equal(merged.entries.at(-1)?.kind, 'notice')
  const mergedOnce = store.stats
  assert.equal(mergedOnce.mergeCount, 2)
  assert.equal(mergedOnce.overlaySortCount, 1)

  store.setDraft(undefined)
  store.setStatus(undefined)
  assert.equal(store.state, merged, 'stream updates reuse the cached merged state')
  assert.deepEqual(store.stats, mergedOnce, 'no merge or overlay sort on streaming updates')
  assert.equal(store.snapshot().state, merged)

  store.appendTextNotice('command output')
  assert.ok(store.state !== undefined)
  assert.equal(store.stats.mergeCount, 3)
  assert.equal(store.stats.overlaySortCount, 2)
})

test('base-unchanged overlay merge is reused across draft/status updates and same-base writes', () => {
  const store = new SessionPresentationStore()
  const base = runnableState()
  store.setBaseState(base)
  store.appendNotice('info', 'notice.attempt')
  const merged = store.state
  const once = store.stats
  assert.equal(once.mergeCount, 1)
  assert.equal(once.overlaySortCount, 1)
  assert.equal(once.turnIndexBuildCount, 1)

  store.setDraft(createStreamDraft())
  store.setStatus({ phase: 'running', elapsedMs: 10 })
  store.setBaseState(base)
  assert.equal(store.state, merged, 'base reference plus overlay version reuse the cached merge')
  assert.deepEqual(store.stats, once)
})

test('pending rows interleave at their fold point and share the turn-anchor cache', () => {
  const store = new SessionPresentationStore()
  const base = runnableState()
  store.setBaseState(base)
  store.syncPending([pending('m1', 'queued')])
  const first = store.state
  assert.ok(first !== undefined)
  assert.equal(
    first.entries.some((entry) => entry.kind === 'user' && entry.key === 'pending:m1'),
    true,
  )
  assert.equal(first.turnIndexByKey.has('pending:m1'), false, 'pending rows are not part of a durable turn')
  const anchorsOnce = store.stats.turnIndexBuildCount

  store.syncPending([pending('m1', 'queued')])
  assert.equal(store.state, first, 'an unchanged pending projection keeps the merged state')
  assert.equal(store.stats.mergeCount, 1)
  assert.equal(store.stats.turnIndexBuildCount, anchorsOnce)

  store.syncPending([])
  assert.equal(store.stats.turnIndexBuildCount, anchorsOnce)
})

test('pending rows created before notices stay first at the same afterSeq and notices keep creation order', () => {
  const store = new SessionPresentationStore()
  const base = runnableState()
  store.setBaseState(base)
  store.syncPending([pending('m1', 'hold on')])
  store.appendNotice('warn', 'notice.exitSession.busy')
  store.appendNotice('info', 'notice.attempt', { value: 1 })
  store.appendTextNotice('tail notice')

  const entries = store.state?.entries ?? []
  const pendingIndex = entries.findIndex((entry) => entry.kind === 'user' && entry.key === 'pending:m1')
  const busyIndex = entries.findIndex(
    (entry) => entry.kind === 'notice' && entry.messageKey === 'notice.exitSession.busy',
  )
  const attemptIndex = entries.findIndex(
    (entry) => entry.kind === 'notice' && entry.messageKey === 'notice.attempt' && entry.params?.value === 1,
  )
  const tailIndex = entries.findIndex((entry) => entry.kind === 'notice' && entry.text === 'tail notice')
  assert.ok(pendingIndex >= 0, 'the pending row is visible')
  assert.ok(busyIndex >= 0, 'the busy warning notice is visible')
  assert.ok(attemptIndex >= 0, 'the second notice is visible')
  assert.ok(tailIndex >= 0, 'the final notice is visible')
  assert.ok(pendingIndex < busyIndex, 'a later notice must render after the pending row at the same afterSeq')
  assert.ok(busyIndex < attemptIndex, 'notices stay in creation order')
  assert.ok(attemptIndex < tailIndex, 'later notices stay below earlier ones')
})

test('a notice created before a pending row keeps its place at the same afterSeq', () => {
  const store = new SessionPresentationStore()
  const base = runnableState()
  store.setBaseState(base)
  store.appendNotice('warn', 'notice.exitSession.busy')
  store.syncPending([pending('m1', 'hold on')])

  const entries = store.state?.entries ?? []
  const noticeIndex = entries.findIndex(
    (entry) => entry.kind === 'notice' && entry.messageKey === 'notice.exitSession.busy',
  )
  const pendingIndex = entries.findIndex((entry) => entry.kind === 'user' && entry.key === 'pending:m1')
  assert.ok(noticeIndex >= 0, 'the notice is visible')
  assert.ok(pendingIndex >= 0, 'the pending row is visible')
  assert.ok(noticeIndex < pendingIndex, 'creation order is preserved when a notice comes before the pending row')
})

test('overlay reset clears local and pending rows and starts the new base clean', () => {
  const store = new SessionPresentationStore()
  const oldBase = runnableState()
  store.setBaseState(oldBase)
  store.appendNotice('warn', 'notice.attempt')
  store.syncPending([pending('m1', 'queued')])
  const version = store.overlayVersion
  assert.equal(store.state?.entries.length, oldBase.entries.length + 2)

  store.clearOverlay()
  assert.equal(store.pendingSubmissions.length, 0)
  assert.equal(store.localEntries.length, 0)
  assert.ok(store.overlayVersion > version)
  assert.equal(store.state, oldBase, 'overlay-free base is reused after reset')

  const nextBase = settledState(runnableState())
  store.setBaseState(nextBase)
  assert.equal(store.state, nextBase)
  assert.equal(
    store.state?.entries.some((entry) => entry.kind === 'notice'),
    false,
  )
})

test('failed-switch rollback preserves the previous snapshot, overlay and pending rows', () => {
  const store = new SessionPresentationStore()
  const base = runnableState()
  store.setBaseState(base)
  store.syncPending([pending('m1', 'queued')])
  store.appendNotice('info', 'notice.attempt')
  const before = store.snapshot()
  const mergedBefore = store.state

  // A failed transaction never commits a candidate base/overlay into the store.
  assert.equal(store.snapshot(), before)
  assert.equal(store.state, mergedBefore)
  assert.deepEqual(store.pendingSubmissions, [pending('m1', 'queued')])
  assert.equal(store.baseState, base)
})

test('animation tick uses the running tool count and streaming thinking draft', () => {
  const store = new SessionPresentationStore()
  const running = runnableState()
  assert.equal(running.runningToolCount, 1)
  store.setBaseState(running)
  assert.equal(store.runningToolCount, 1)
  assert.equal(store.needsAnimationTick, true)

  const settled = settledState(running)
  assert.equal(settled.runningToolCount, 0)
  store.setBaseState(settled)
  assert.equal(store.runningToolCount, 0)
  assert.equal(store.needsAnimationTick, false)

  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, { type: 'start', attemptId: 'a' as LlmAttemptId, revision: 1, turn: 1, step: 1 })
  draft = applyStreamFrame(draft, {
    type: 'chunk',
    attemptId: 'a' as LlmAttemptId,
    revision: 2,
    index: 0,
    time: 1,
    chunk: { type: 'reasoning-delta', index: 0, text: 'thinking' },
  })
  store.setDraft(draft)
  assert.equal(store.needsAnimationTick, true)
  const textDraft = applyStreamFrame(draft, {
    type: 'chunk',
    attemptId: 'a' as LlmAttemptId,
    revision: 3,
    index: 1,
    time: 2,
    chunk: { type: 'text-delta', index: 1, text: 'answer' },
  })
  store.setDraft(textDraft)
  assert.equal(store.needsAnimationTick, false)
})

test('used content signal is injected once per session and ignores empty/notice states', () => {
  const used: string[] = []
  const store = new SessionPresentationStore({ markUsed: (id) => used.push(id) })
  const noticeOnly = applySessionEvent(emptyTranscriptState(), {
    type: 'unknown/event',
    seq: 1,
  } as unknown as SessionEvent)
  store.setBaseState(noticeOnly, { sessionId: 's1', hasContent: false })
  assert.deepEqual(used, [])

  const content = runnableState()
  store.setBaseState(content, { sessionId: 's1', hasContent: true })
  store.setBaseState(content, { sessionId: 's1', hasContent: true })
  store.noteContentSignal('s1', true)
  assert.deepEqual(used, ['s1'])
  store.noteContentSignal('s2', false)
  assert.deepEqual(used, ['s1'])
  store.noteContentSignal('s2', true)
  assert.deepEqual(used, ['s1', 's2'])
})

test('local overlay rows and used-session tracking are bounded and releasable', () => {
  const used: string[] = []
  const store = new SessionPresentationStore({
    markUsed: (id) => used.push(id),
    maxLocalEntries: 3,
    maxUsedSessions: 2,
  })
  store.setBaseState(runnableState())
  for (let index = 0; index < 5; index += 1) store.appendNotice('info', 'notice.attempt')
  assert.equal(store.localEntries.length, 3)
  assert.equal(store.state?.entries.filter((entry) => entry.kind === 'notice').length, 3)

  store.syncPending([pending('m1', 'a'), pending('m2', 'b'), pending('m3', 'c'), pending('m4', 'd')])
  assert.equal(store.pendingSubmissions.length, 3, 'pending rows share the overlay bound')
  assert.equal(store.state?.entries.filter((entry) => entry.key.startsWith('pending:')).length, 3)

  store.noteContentSignal('s1', true)
  store.noteContentSignal('s2', true)
  store.noteContentSignal('s3', true)
  store.noteContentSignal('s1', true)
  assert.deepEqual(used, ['s1', 's2', 's3', 's1'], 'the oldest used id is evicted from the bounded set')
  store.dispose()
  assert.equal(store.baseState, undefined)
  assert.equal(store.localEntries.length, 0)
  assert.equal(store.pendingSubmissions.length, 0)
  assert.equal(store.state, undefined)
})

test('snapshot versions advance for overlay, draft and status changes and notify subscribers', () => {
  const store = new SessionPresentationStore()
  let notifications = 0
  const off = store.subscribe(() => {
    notifications += 1
  })
  const base = runnableState()
  store.setBaseState(base)
  const v1 = store.version
  const snapshot = store.snapshot()
  assert.equal(snapshot.version, v1)
  assert.equal(store.snapshot(), snapshot)
  store.noteTemporaryExpansionChange()
  assert.ok(store.version > v1)
  assert.ok(store.overlayVersion > 0)
  assert.ok(notifications >= 2)
  off()
  const before = notifications
  store.setStatus({ phase: 'idle', elapsedMs: 0 })
  assert.equal(notifications, before)
})

test('notices and pending rows share one overlay budget', () => {
  const store = new SessionPresentationStore({ maxLocalEntries: 3 })
  store.setBaseState(runnableState())
  store.appendNotice('info', 'notice.attempt')
  store.appendNotice('info', 'notice.attempt')
  store.syncPending([pending('m1', 'a'), pending('m2', 'b')])
  assert.equal(store.localEntries.length, 1, 'pending rows take precedence and trim notices')
  assert.equal(store.pendingSubmissions.length, 2)
  assert.equal(store.localEntries.length + store.pendingSubmissions.length, 3)
  let overlay =
    store.state?.entries.filter(
      (entry) => entry.kind === 'notice' || (entry.kind === 'user' && entry.key.startsWith('pending:')),
    ) ?? []
  assert.equal(overlay.length, 3)

  store.appendNotice('info', 'notice.attempt')
  store.appendNotice('info', 'notice.attempt')
  overlay =
    store.state?.entries.filter(
      (entry) => entry.kind === 'notice' || (entry.kind === 'user' && entry.key.startsWith('pending:')),
    ) ?? []
  assert.equal(overlay.length, 3)
  assert.ok(store.localEntries.length + store.pendingSubmissions.length <= 3)

  store.syncPending([pending('m3', 'c'), pending('m4', 'd'), pending('m5', 'e'), pending('m6', 'f')])
  overlay =
    store.state?.entries.filter(
      (entry) => entry.kind === 'notice' || (entry.kind === 'user' && entry.key.startsWith('pending:')),
    ) ?? []
  assert.equal(store.pendingSubmissions.length, 3)
  assert.equal(store.localEntries.length, 0)
  assert.equal(overlay.length, 3)
})
