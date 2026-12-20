import assert from 'node:assert/strict'
import test from 'node:test'
import type { LlmAttemptId } from '@deepseek-ai/dsh-llm'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { applyStreamFrame, createStreamDraft } from '../src/core/transcript/stream-draft.js'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { buildStepPlan } from '../src/core/transcript/step-view.js'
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

const i18n = new I18n(en)
const theme = createTheme('256color')
const plain = (lines: readonly string[]): string => lines.map((line) => stripTerminalSequences(line)).join('\n')

function settledTurn() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('', 'reasoning'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

function runningTurn() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"one"}'))
  state = applySessionEvent(state, toolResult('call-1', 'done one'))
  state = applySessionEvent(state, toolCall('call-2', 'grep', '{"pattern":"two"}'))
  return state
}

test('builds afterTurn, fold and expand step plans', () => {
  const settled = settledTurn()
  const closed = buildStepPlan(settled, 'afterTurn', new Set())
  assert.equal(closed.hiddenTools.size, 1)
  assert.equal(closed.hiddenThinking.size, 1)
  assert.deepEqual(closed.summaries.get(1), { turn: 1, count: 2, expanded: false, latest: true })

  const opened = buildStepPlan(settled, 'afterTurn', new Set([1]))
  assert.equal(opened.hiddenTools.size, 0)
  assert.equal(opened.hiddenThinking.size, 0)
  assert.equal(opened.summaries.get(1)?.expanded, true)

  const always = buildStepPlan(settled, 'expand', new Set())
  assert.equal(always.hiddenTools.size, 0)
  assert.equal(always.summaries.size, 0)

  const running = runningTurn()
  const fold = buildStepPlan(running, 'fold', new Set())
  assert.equal(fold.hiddenTools.size, 1, 'older tool is hidden in fold')
  assert.equal(fold.hiddenTools.has('tool:call-2'), false, 'the newest tool stays visible')
})

test('afterTurn keeps running steps and collapses them at turn end', () => {
  const running = runningTurn()
  const view = new TranscriptView(i18n, theme)
  view.setState(running, undefined)
  const during = plain(view.render(80))
  assert.match(during, /one/)
  assert.match(during, /grep/)
  assert.doesNotMatch(during, /Show steps/)

  const settled = settledTurn()
  view.setState(settled, undefined)
  const after = plain(view.render(80))
  assert.doesNotMatch(after, /npm test/)
  assert.doesNotMatch(after, /reasoning/)
  assert.match(after, /Show steps \(2\) · Ctrl\+E/)
  assert.match(after, /Completed in 2\.0s/)
  assert.ok(
    after.indexOf('Show steps') < after.indexOf('done'),
    'the turn summary sits under the prompt, before the assistant answer',
  )
  assert.match(after, /\n\n ▸ Show steps/u, 'one blank row separates the prompt from the summary')
  assert.match(
    after,
    /▸ Show steps[^\n]*\n\n  Assistant [^\n]*\[copy\]\n\n done/u,
    'one blank row separates the summary from the badge and the badge from the answer',
  )
})

test('puts a turn summary under the first user prompt of that turn', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('first prompt'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, userMessage('same turn follow-up'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const text = plain(view.render(80))
  const summary = text.indexOf('Show steps')
  assert.ok(summary > text.indexOf('first prompt'))
  assert.ok(summary < text.indexOf('same turn follow-up'), 'only the first prompt of the turn owns the summary')
  assert.ok(summary < text.indexOf('done'))
})

test('fold shows only the live step and expand keeps every step', () => {
  const running = runningTurn()
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('fold')
  view.setState(running, undefined)
  const folded = plain(view.render(80))
  assert.doesNotMatch(folded, /one/)
  assert.match(folded, /grep/)

  const settled = settledTurn()
  view.setStepsView('expand')
  view.setState(settled, undefined)
  const expanded = plain(view.render(80))
  assert.match(expanded, /npm test/)
  assert.match(expanded, /Thinking\.\.\./)
  assert.doesNotMatch(expanded, /Show steps/)
})

test('reports when a spinner or streaming thinking needs a repaint', () => {
  const running = new TranscriptView(i18n, theme)
  running.setState(runningTurn(), undefined)
  assert.equal(running.needsAnimationTick, true)

  const settled = new TranscriptView(i18n, theme)
  settled.setState(settledTurn(), undefined)
  assert.equal(settled.needsAnimationTick, false)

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
  const streaming = new TranscriptView(i18n, theme)
  streaming.setState(settledTurn(), draft)
  assert.equal(streaming.needsAnimationTick, true)
})

test('toggleLatestSteps opens and closes the newest settled turn', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(settledTurn(), undefined)
  assert.match(plain(view.render(80)), /Show steps \(2\)/)
  assert.equal(view.toggleLatestSteps(), true)
  const opened = plain(view.render(80))
  assert.match(opened, /Hide steps \(2\)/)
  assert.match(opened, /npm test/)
  assert.equal(view.toggleLatestSteps(), true)
  assert.match(plain(view.render(80)), /Show steps \(2\)/)
})

function multiStepAssistantTurn() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('do it'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('step one'))
  state = applySessionEvent(state, toolCall('call-a', 'bash', '{"command":"one"}'))
  state = applySessionEvent(state, toolResult('call-a', 'one'))
  state = applySessionEvent(state, assistantMessage('step two'))
  state = applySessionEvent(state, toolCall('call-b', 'bash', '{"command":"two"}'))
  state = applySessionEvent(state, toolResult('call-b', 'two'))
  state = applySessionEvent(state, assistantMessage('step three'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

test('assistant outputs share a label only for adjacent blocks in a collapsed turn', () => {
  const state = multiStepAssistantTurn()
  const keys = state.entries.filter((entry) => entry.kind === 'assistant').map((entry) => entry.key)
  const closed = buildStepPlan(state, 'afterTurn', new Set())
  assert.equal(closed.assistantContinuations.has(keys[0]!), false)
  assert.equal(closed.assistantContinuations.has(keys[1]!), true)
  assert.equal(closed.assistantContinuations.has(keys[2]!), true)

  const opened = buildStepPlan(state, 'afterTurn', new Set([1]))
  assert.equal(opened.assistantContinuations.size, 0, 'expanded steps give each output its own label')
  const always = buildStepPlan(state, 'expand', new Set())
  assert.equal(always.assistantContinuations.size, 0)
})

test('thinking-only assistant entries are not treated as labeled outputs', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('do it'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('first'))
  state = applySessionEvent(state, toolCall('call-a', 'bash', '{"command":"one"}'))
  state = applySessionEvent(state, toolResult('call-a', 'one'))
  state = applySessionEvent(state, assistantMessage('', 'thinking only'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  const thinkingOnly = state.entries.find((entry) => entry.kind === 'assistant' && entry.text.trim() === '')
  assert.ok(thinkingOnly !== undefined)
  for (const view of ['afterTurn', 'expand'] as const) {
    const plan = buildStepPlan(state, view, new Set())
    assert.equal(plan.assistantContinuations.has(thinkingOnly.key), false)
  }
})

test('a visible non-assistant row breaks the shared assistant label group', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('do it'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('first'))
  state = applySessionEvent(state, toolCall('call-a', 'bash', '{"command":"one"}'))
  state = applySessionEvent(state, toolResult('call-a', 'one'))
  state = applySessionEvent(state, assistantMessage('second'))
  state = applySessionEvent(state, event('assistant/attempt', { turn: 1, step: 2, stream: [] }))
  state = applySessionEvent(state, toolCall('call-b', 'bash', '{"command":"two"}'))
  state = applySessionEvent(state, toolResult('call-b', 'two'))
  state = applySessionEvent(state, assistantMessage('third'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  const keys = state.entries.filter((entry) => entry.kind === 'assistant').map((entry) => entry.key)
  const plan = buildStepPlan(state, 'afterTurn', new Set())
  assert.deepEqual(plan.assistantContinuations.has(keys[0]!), false)
  assert.deepEqual(plan.assistantContinuations.has(keys[1]!), true)
  assert.deepEqual(plan.assistantContinuations.has(keys[2]!), false, 'the notice breaks the group')
})
