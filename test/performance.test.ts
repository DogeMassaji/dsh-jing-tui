import assert from 'node:assert/strict'
import test from 'node:test'
import type { LlmAttemptId } from '@deepseek-ai/dsh-llm'
import { visibleWidth } from '@earendil-works/pi-tui'
import { SessionPresentationStore } from '../src/app/session-presentation-store.js'
import { applyStreamFrame, createStreamDraft } from '../src/core/transcript/stream-draft.js'
import { applySessionEvent, applySessionEvents, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { TranscriptView } from '../src/ui/transcript-view.js'
import {
  assistantMessage,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

function userEvent(index: number): SessionEvent {
  return {
    type: 'user/message',
    seq: index + 1,
    time: 1_000 + index,
    data: {
      id: `user-${index}`,
      role: 'user',
      content: [{ type: 'text', text: `message ${index}` }],
      source: { kind: 'user' },
    },
  } as unknown as SessionEvent
}

function assistantEvent(index: number): SessionEvent {
  return {
    type: 'assistant/message',
    seq: index + 1,
    time: 1_000 + index,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: `assistant-${index}`,
        role: 'assistant',
        content: [{ type: 'text', text: `answer ${index}` }],
        source: { kind: 'model' },
      },
      stream: [],
    },
  } as unknown as SessionEvent
}

function stateWith(count: number) {
  const events = Array.from({ length: count }, (_, index) =>
    index % 100 === 99 ? assistantEvent(index) : userEvent(index),
  )
  return applySessionEvents(emptyTranscriptState(), events)
}

test('10,000-event transcript reuses rendered blocks and only appends the tail', () => {
  const state = stateWith(10_000)
  assert.equal(state.entries.length, 10_000)
  assert.equal(state.seenSeq.size, 10_000)
  assert.equal(state.turnIndexByKey.size, 10_000)
  assert.equal(state.runningToolCount, 0)
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)

  const first = view.render(120)
  assert.equal(view.renderStats.renderedBlocks, 10_000)
  assert.ok(first.length >= 10_000)

  const second = view.render(120)
  assert.equal(second, first)
  assert.equal(view.renderStats.renderedBlocks, 0)
  assert.equal(view.renderStats.reusedBlocks, 10_000)

  const withOneMore = applySessionEvent(state, userEvent(10_000))
  view.setState(withOneMore, undefined)
  const third = view.render(120)
  assert.equal(view.renderStats.renderedBlocks, 1)
  assert.equal(view.renderStats.reusedBlocks, 10_000)
  // A user message is a padded band, so the new text is not necessarily the very last line.
  assert.match(third.join('\n'), /message 10000/)

  // Streaming appends stay one tail block per event with every prior block reused.
  let streaming = withOneMore
  for (let index = 10_001; index < 10_101; index += 1) {
    streaming = applySessionEvent(streaming, index % 100 === 99 ? assistantEvent(index) : userEvent(index))
    view.setState(streaming, undefined)
    view.render(120)
    assert.equal(view.renderStats.renderedBlocks, 1)
    assert.equal(view.renderStats.reusedBlocks, streaming.entries.length - 1)
  }
  assert.equal(streaming.entries.length, 10_101)
})

test('resize re-renders once and keeps every line within the new width', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(stateWith(300), undefined)
  view.render(120)
  const resized = view.render(80)
  assert.equal(view.renderStats.renderedBlocks, 300)
  for (const line of resized) assert.ok(visibleWidth(line) <= 80)
  const cached = view.render(80)
  assert.equal(cached, resized)
})

test('thinking toggles invalidate assistant blocks without changing message content', () => {
  const view = new TranscriptView(i18n, theme)
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantEvent(0))
  view.setState(state, undefined)
  view.render(100)
  view.setThinkingExpanded(true)
  const expanded = view.render(100)
  assert.equal(view.renderStats.renderedBlocks, 1)
  assert.match(expanded.join('\n'), /answer 0/)
})

test('a tool result update only re-renders from the changed card', () => {
  let state = emptyTranscriptState()
  for (let index = 0; index < 300; index += 1) state = applySessionEvent(state, userEvent(index))
  state = applySessionEvent(state, {
    type: 'tool/call',
    seq: 1_000,
    time: 1_000,
    data: { turn: 1, step: 1, callId: 'call-1', name: 'bash', arguments: '{"command":"npm test"}' },
  } as unknown as SessionEvent)
  for (let index = 0; index < 300; index += 1) state = applySessionEvent(state, userEvent(1_000 + index))

  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  view.render(100)
  const updated = applySessionEvent(state, {
    type: 'tool/result',
    seq: 2_000,
    time: 2_000,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: 'tool-1',
        role: 'tool',
        toolCallId: 'call-1',
        content: [{ type: 'text', text: 'ok' }],
        source: { kind: 'tool' },
        isError: false,
      },
    },
  } as unknown as SessionEvent)
  view.setState(updated, undefined)
  view.render(100)
  // The changed card is mid-transcript; only it renders fresh and both sides reuse cache.
  assert.equal(view.renderStats.renderedBlocks, 1)
  assert.equal(view.renderStats.reusedBlocks, 600)
})

test('streaming draft appends only the tail block', () => {
  let state = emptyTranscriptState()
  for (let index = 0; index < 1_000; index += 1) state = applySessionEvent(state, userEvent(index))
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, { type: 'start', attemptId: 'a' as LlmAttemptId, revision: 1, turn: 1, step: 1 })
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  view.render(100)

  for (let index = 0; index < 100; index += 1) {
    draft = applyStreamFrame(draft, {
      type: 'chunk',
      attemptId: 'a' as LlmAttemptId,
      revision: index + 2,
      index,
      time: index,
      chunk: { type: 'text-delta', index, text: `tok${index} ` },
    })
    view.setState(state, draft)
    view.render(100)
    assert.equal(view.renderStats.renderedBlocks, 1)
  }
})

test('turn end rebuilds only the affected tail, not the whole transcript', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  for (let turn = 0; turn < 10; turn += 1) {
    state = applySessionEvent(state, userMessage(`task ${turn}`))
    state = applySessionEvent(state, turnStart(1_000 + turn * 10))
    state = applySessionEvent(state, toolCall(`call-${turn}`, 'bash', '{"command":"true"}'))
    state = applySessionEvent(state, toolResult(`call-${turn}`, 'ok'))
    state = applySessionEvent(state, assistantMessage(`answer ${turn}`))
    if (turn < 9) state = applySessionEvent(state, turnEnd('completed', 1_010 + turn * 10))
  }

  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  view.render(120)
  const afterEnd = applySessionEvent(state, turnEnd('completed', 20_000))
  view.setState(afterEnd, undefined)
  view.render(120)
  assert.ok(view.renderStats.reusedBlocks > 0, `reused ${view.renderStats.reusedBlocks}`)
  assert.ok(view.renderStats.renderedBlocks < 30, `rendered ${view.renderStats.renderedBlocks}`)
})

test('chunked folding keeps prior entry references for progressive cache reuse', () => {
  const events = Array.from({ length: 2_000 }, (_, index) =>
    index % 2 === 1 ? assistantEvent(index) : userEvent(index),
  )
  let state = emptyTranscriptState()
  for (let offset = 0; offset < events.length; offset += 200) {
    const previous = state.entries
    state = applySessionEvents(state, events.slice(offset, offset + 200))
    for (let index = 0; index < previous.length; index += 1) {
      assert.equal(state.entries[index], previous[index], `entry ${index} kept its identity`)
    }
    assert.ok(state.entries.length >= previous.length)
  }
  assert.equal(state.entries.length, 2_000)
})

test('base-unchanged overlay cache avoids re-merge on draft and status updates', () => {
  const store = new SessionPresentationStore()
  const base = stateWith(1_000)
  store.setBaseState(base)
  store.appendNotice('info', 'notice.attempt')
  const merged = store.state
  assert.ok(merged !== undefined)
  const once = store.stats
  assert.equal(once.mergeCount, 1)
  assert.equal(once.overlaySortCount, 1)
  assert.equal(once.turnIndexBuildCount, 1)

  for (let index = 0; index < 100; index += 1) {
    store.setDraft(createStreamDraft())
    store.setStatus({ phase: 'running', elapsedMs: index })
  }
  store.setBaseState(base)
  assert.equal(store.state, merged, 'base reference plus overlay version reuse the merged state')
  assert.deepEqual(store.stats, once, 'streaming status/draft changes rebuild nothing')
  assert.equal(store.snapshot().state, merged)
})

test('animation checks read the folded running-tool count without scanning entries', () => {
  let state = stateWith(200)
  state = applySessionEvent(state, {
    type: 'tool/call',
    seq: 10_000,
    time: 10_000,
    data: { turn: 1, step: 1, callId: 'call-anim', name: 'bash', arguments: '{}' },
  } as unknown as SessionEvent)
  const entries = state.entries
  let scans = 0
  Object.defineProperty(state, 'entries', {
    get() {
      scans += 1
      return entries
    },
  })

  const store = new SessionPresentationStore()
  store.setBaseState(state)
  assert.equal(store.runningToolCount, 1)
  assert.equal(store.needsAnimationTick, true)
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  assert.equal(view.needsAnimationTick, true)
  assert.equal(scans, 0, 'animation checks never read entries')

  store.setDraft(undefined)
  store.setStatus({ phase: 'idle', elapsedMs: 0 })
  assert.equal(scans, 0, 'status and draft updates do not scan entries for animation')
})
