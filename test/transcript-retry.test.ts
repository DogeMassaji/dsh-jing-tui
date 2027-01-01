import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import type { TranscriptEntry } from '../src/core/transcript/types.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { TranscriptView } from '../src/ui/transcript-view.js'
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

function retryStarted(turn: number, step: number, retry: number) {
  return event('llm/retry-started', {
    retryId: `retry-${retry}`,
    turn,
    step,
    retry,
  })
}

type NoticeEntry = Extract<TranscriptEntry, { kind: 'notice' }>

function notices(entries: readonly TranscriptEntry[], key: string): NoticeEntry[] {
  return entries.filter((entry): entry is NoticeEntry => entry.kind === 'notice' && entry.messageKey === key)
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

test('an open-turn llm/retry-started folds into one info notice', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, retryStarted(1, 1, 1))

  assert.equal(state.entries.filter((entry) => entry.kind === 'notice').length, 1)
  const retryNotices = notices(state.entries, 'notice.retryStarted')
  assert.equal(retryNotices.length, 1)
  const notice = retryNotices[0]
  assert.ok(notice !== undefined)
  assert.equal(notice.level, 'info')
  assert.equal(notice.messageKey, 'notice.retryStarted')
  assert.equal(notice.params?.retry, 1)
  assert.equal(state.turnCount, 1)
  assert.equal(state.turnIndexByKey.get(notice.key), state.turnCount)
})

test('successive llm/retry-started events keep their retry order and distinct notices', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, retryStarted(1, 1, 1))
  state = applySessionEvent(state, retryStarted(1, 1, 2))

  const retryNotices = notices(state.entries, 'notice.retryStarted')
  assert.equal(retryNotices.length, 2)
  assert.deepEqual(
    retryNotices.map((entry) => entry.params?.retry),
    [1, 2],
  )
  assert.equal(new Set(retryNotices.map((entry) => entry.key)).size, 2)
  for (const notice of retryNotices) {
    assert.equal(notice.level, 'info')
    assert.equal(notice.messageKey, 'notice.retryStarted')
    assert.equal(state.turnIndexByKey.get(notice.key), 1)
  }
})

test('llm/retry-started applies standalone and ignores a repeated seq', () => {
  resetFixtureSeq()
  const started = retryStarted(1, 1, 1)
  const initial = emptyTranscriptState()
  const first = applySessionEvent(initial, started)
  assert.notEqual(first, initial, 'a standalone event returns an updated state')
  assert.equal(first.entries.length, 1)
  const firstNotices = notices(first.entries, 'notice.retryStarted')
  assert.equal(firstNotices.length, 1)
  assert.equal(firstNotices[0]?.params?.retry, 1)

  const repeated = applySessionEvent(first, started)
  assert.equal(repeated.entries.length, 1)
  assert.equal(notices(repeated.entries, 'notice.retryStarted').length, 1)
})

test('malformed llm/retry-started payloads produce no notice and do not throw', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))

  const malformed: readonly { label: string; data: Record<string, unknown> }[] = [
    { label: 'missing retry', data: { retryId: 'retry-1', turn: 1, step: 1 } },
    { label: 'zero retry', data: { retryId: 'retry-1', turn: 1, step: 1, retry: 0 } },
    { label: 'negative retry', data: { retryId: 'retry-1', turn: 1, step: 1, retry: -1 } },
    { label: 'fractional retry', data: { retryId: 'retry-1', turn: 1, step: 1, retry: 1.5 } },
    { label: 'string retry', data: { retryId: 'retry-1', turn: 1, step: 1, retry: '1' } },
  ]
  for (const { data } of malformed) {
    let next = state
    assert.doesNotThrow(() => {
      next = applySessionEvent(state, event('llm/retry-started', data))
    })
    assert.equal(notices(next.entries, 'notice.retryStarted').length, 0)
    assert.equal(next.entries.filter((entry) => entry.kind === 'notice').length, 0)
  }

  const valid = applySessionEvent(state, retryStarted(1, 1, 2))
  const validNotices = notices(valid.entries, 'notice.retryStarted')
  assert.equal(validNotices.length, 1, 'a valid event still folds after malformed ones')
  assert.equal(validNotices[0]?.params?.retry, 2)
})

test('retry-started does not disturb attempt collapse and survives success', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, attempt(1, 1))
  state = applySessionEvent(state, retry(1, 1))
  assert.equal(notices(state.entries, 'notice.attempt').length, 0)
  assert.equal(notices(state.entries, 'notice.retryStarted').length, 0)

  state = applySessionEvent(state, retryStarted(1, 1, 1))
  assert.equal(notices(state.entries, 'notice.attempt').length, 0)
  assert.equal(notices(state.entries, 'notice.retryStarted').length, 1)

  state = applySessionEvent(state, assistantMessage('final answer'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const remaining = notices(state.entries, 'notice.retryStarted')
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0]?.params?.retry, 1)
})

test('retry-started renders its localized info notice within the width', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, retryStarted(1, 1, 1))

  const view = new TranscriptView(new I18n(en), createTheme('256color'))
  view.setState(state, undefined)
  const lines = view.render(80)
  const plainLines = lines.map((line) => stripTerminalSequences(line).trimEnd())
  assert.match(plainLines.join('\n'), /Retrying model request \(attempt 1\)…/u)
  const noticeRow = lines.find((line) => stripTerminalSequences(line).includes('Retrying model request (attempt 1)…'))
  assert.ok(noticeRow !== undefined, 'the retry notice row is rendered')
  assert.ok(visibleWidth(noticeRow) <= 80, `${visibleWidth(noticeRow)} > 80`)
  for (const line of lines) assert.ok(visibleWidth(line) <= 80, `${visibleWidth(line)} > 80`)
})
