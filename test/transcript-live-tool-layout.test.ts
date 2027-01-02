import assert from 'node:assert/strict'
import test from 'node:test'
import type { LlmAttemptId } from '@deepseek-ai/dsh-llm'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { applyStreamFrame, createStreamDraft, type StreamDraft } from '../src/core/transcript/stream-draft.js'
import type { TranscriptState } from '../src/core/transcript/types.js'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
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

const i18n = new I18n(en)
const theme = createTheme('256color')
const noColorTheme = createTheme('256color', false)
const MESSAGE_AT = new Date(2026, 11, 11, 20, 26, 1).getTime()
const NOW = new Date(2026, 11, 11, 21, 0, 0).getTime()
const ATTEMPT = 'attempt-1' as LlmAttemptId

const plainText = (line: string): string => stripTerminalSequences(line).trimEnd()

function trailingBlankCount(lines: readonly string[]): number {
  let count = 0
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (lines[index] !== '') break
    count += 1
  }
  return count
}

function activeToolState(status: 'running' | 'ok'): TranscriptState {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('run the tests'), time: MESSAGE_AT })
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  if (status === 'ok') state = applySessionEvent(state, toolResult('call-1', 'ok'))
  return state
}

function settledToolTurn(): TranscriptState {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('run the tests'), time: MESSAGE_AT })
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

function reasoningDraft(thinking: string, turn = 1, step = 1): StreamDraft {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, { type: 'start', attemptId: ATTEMPT, revision: 1, turn, step })
  draft = applyStreamFrame(draft, {
    type: 'chunk',
    attemptId: ATTEMPT,
    revision: 2,
    index: 0,
    time: 1,
    chunk: { type: 'reasoning-delta', index: 0, text: thinking },
  })
  return draft
}

for (const status of ['running', 'ok'] as const) {
  test(`an active turn ending in a ${status} tool reserves exactly two trailing blank rows`, () => {
    const view = new TranscriptView(i18n, theme, () => NOW)
    view.setState(activeToolState(status), undefined)
    const lines = view.render(80)

    assert.equal(trailingBlankCount(lines), 2, 'exactly two trailing blank rows, no third')
    assert.equal(lines.at(-1), '')
    assert.equal(lines.at(-2), '')
    const toolRow = plainText(lines.at(-3) ?? '')
    assert.notEqual(toolRow.trim(), '')
    assert.match(toolRow, /bash/u, 'the last non-empty line is the tool title row')
  })
}

for (const status of ['running', 'ok'] as const) {
  test(`streaming thinking replaces the ${status} tool placeholder without changing the line count`, () => {
    const state = activeToolState(status)

    const placeholderView = new TranscriptView(i18n, theme, () => NOW)
    placeholderView.setState(state, undefined)
    const placeholder = placeholderView.render(80)
    assert.equal(trailingBlankCount(placeholder), 2, 'placeholder state ends with two blank rows')
    const placeholderCount = placeholder.length

    const draft = reasoningDraft('checking the tool output')
    const draftView = new TranscriptView(i18n, theme, () => NOW)
    draftView.setState(state, draft)
    const withDraft = draftView.render(80)

    assert.equal(withDraft.length, placeholderCount, 'thinking line replaces the two blank rows exactly')
    assert.match(plainText(withDraft.at(-3) ?? ''), /bash/u, 'tool row stays last non-empty block')
    assert.equal(withDraft.at(-2), '', 'one blank row between the tool and thinking rows')
    assert.match(plainText(withDraft.at(-1) ?? ''), /Thinking…/u, 'the draft renders a Thinking line')

    // Same view: placeholder -> draft -> placeholder -> empty draft exercises incremental reuse.
    placeholderView.setState(state, draft)
    const transitioned = placeholderView.render(80)
    assert.equal(transitioned.length, placeholderCount)
    assert.match(plainText(transitioned.at(-3) ?? ''), /bash/u)
    assert.equal(transitioned.at(-2), '')
    assert.match(plainText(transitioned.at(-1) ?? ''), /Thinking…/u)

    placeholderView.setState(state, undefined)
    const restored = placeholderView.render(80)
    assert.equal(restored.length, withDraft.length, 'removing the draft keeps the total line count')
    assert.equal(trailingBlankCount(restored), 2)
    assert.match(plainText(restored.at(-3) ?? ''), /bash/u)

    placeholderView.setState(state, createStreamDraft())
    const restoredEmpty = placeholderView.render(80)
    assert.equal(restoredEmpty.length, withDraft.length, 'an empty draft restores the same line count')
    assert.equal(trailingBlankCount(restoredEmpty), 2)
    assert.match(plainText(restoredEmpty.at(-3) ?? ''), /bash/u)
  })
}

for (const status of ['running', 'ok'] as const) {
  for (const stepsView of ['afterTurn', 'expand'] as const) {
    test(`expanded thinking does not reserve trailing blanks (${status}, ${stepsView})`, () => {
      const state = activeToolState(status)

      const foldedView = new TranscriptView(i18n, theme, () => NOW)
      foldedView.setStepsView(stepsView)
      foldedView.setState(state, undefined)
      const folded = foldedView.render(80)
      assert.equal(trailingBlankCount(folded), 2, 'collapsed thinking reserves two rows')

      const expandedView = new TranscriptView(i18n, theme, () => NOW)
      expandedView.setStepsView(stepsView)
      expandedView.setThinkingExpanded(true)
      expandedView.setState(state, undefined)
      const expanded = expandedView.render(80)

      assert.equal(trailingBlankCount(expanded), 0, 'expanded thinking adds no trailing blank rows')
      assert.match(plainText(expanded.at(-1) ?? ''), /bash/u, 'last line is the non-empty tool row')
      assert.equal(expanded.length, folded.length - 2, 'expanded mode is two lines shorter than folded mode')
    })
  }
}

for (const stepsView of ['afterTurn', 'expand'] as const) {
  test(`expanded thinking renders a streaming reasoning body without placeholder padding (${stepsView})`, () => {
    const state = activeToolState('running')

    const placeholderView = new TranscriptView(i18n, theme, () => NOW)
    placeholderView.setStepsView(stepsView)
    placeholderView.setState(state, undefined)
    const placeholder = placeholderView.render(80)
    assert.equal(trailingBlankCount(placeholder), 2)

    const view = new TranscriptView(i18n, theme, () => NOW)
    view.setStepsView(stepsView)
    view.setThinkingExpanded(true)
    view.setState(state, reasoningDraft('first reasoning line\nsecond reasoning line'))
    const lines = view.render(80)
    const text = lines.map((line) => plainText(line)).join('\n')

    assert.match(text, /first reasoning line/u)
    assert.match(text, /second reasoning line/u)
    assert.equal(trailingBlankCount(lines), 0, 'no placeholder padding with a visible draft')
    assert.ok(lines.length > placeholder.length, 'the expanded reasoning body is not clamped to placeholder height')
  })
}

for (const status of ['running', 'ok'] as const) {
  test(`always fold reserves trailing blanks and keeps streaming thinking collapsed (${status})`, () => {
    const state = activeToolState(status)
    const view = new TranscriptView(i18n, theme, () => NOW)
    view.setStepsView('fold')
    view.setThinkingExpanded(true)
    view.setState(state, undefined)

    const placeholder = view.render(80)
    assert.equal(trailingBlankCount(placeholder), 2, 'always fold still reserves two trailing blank rows')
    assert.match(plainText(placeholder.at(-3) ?? ''), /bash/u)

    const draft = reasoningDraft('forced collapsed reasoning')
    view.setState(state, draft)
    const withDraft = view.render(80)

    assert.equal(withDraft.length, placeholder.length, 'streaming thinking keeps the total line count')
    assert.match(plainText(withDraft.at(-3) ?? ''), /bash/u)
    assert.equal(withDraft.at(-2), '')
    const thinkingRow = plainText(withDraft.at(-1) ?? '')
    assert.match(thinkingRow, /Thinking…/u)
    assert.doesNotMatch(withDraft.map((line) => plainText(line)).join('\n'), /forced collapsed reasoning/u)
  })
}

test('a settled turn ending in a tool has no trailing placeholder blanks', () => {
  for (const stepsView of ['afterTurn', 'expand'] as const) {
    const view = new TranscriptView(i18n, theme, () => NOW)
    view.setStepsView(stepsView)
    view.setState(settledToolTurn(), undefined)
    const lines = view.render(80)
    assert.equal(trailingBlankCount(lines), 0)
    assert.match(plainText(lines.at(-1) ?? ''), /Completed/u, 'last line is the completed footer')
  }
})

test('an active turn ending in a user message has no trailing placeholder blanks', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('still waiting for a reply'), time: MESSAGE_AT })
  assert.equal(state.turnOpen, true)
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setState(state, undefined)
  const lines = view.render(80)
  assert.equal(trailingBlankCount(lines), 0)
  assert.match(plainText(lines.at(-1) ?? ''), /still waiting for a reply/u)
})

test('an active turn ending in assistant text has no trailing placeholder blanks', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('answer me'), time: MESSAGE_AT })
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('assistant body answer'))
  assert.equal(state.turnOpen, true)
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setState(state, undefined)
  const lines = view.render(80)
  assert.equal(trailingBlankCount(lines), 0)
  assert.match(plainText(lines.at(-1) ?? ''), /assistant body answer/u)
})

test('an active turn ending in a notice has no trailing placeholder blanks', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('retry the request'), time: MESSAGE_AT })
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, event('assistant/attempt', { turn: 1, step: 1, stream: [] }))
  assert.equal(state.turnOpen, true)
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setState(state, undefined)
  const lines = view.render(80)
  assert.equal(trailingBlankCount(lines), 0)
  assert.match(plainText(lines.at(-1) ?? ''), /Assistant attempt ended/u)
})

test('running tool placement is stable across spinner animation buckets', () => {
  const state = activeToolState('running')
  let now = NOW
  const view = new TranscriptView(i18n, theme, () => now)
  view.setState(state, undefined)

  const first = view.render(80)
  assert.equal(trailingBlankCount(first), 2)
  const firstToolRow = plainText(first.at(-3) ?? '')
  assert.match(firstToolRow, /bash/u)

  now += 240
  const second = view.render(80)
  assert.equal(second.length, first.length, 'animation frame keeps the total line count')
  assert.equal(trailingBlankCount(second), 2)
  const secondToolRow = plainText(second.at(-3) ?? '')
  assert.match(secondToolRow, /bash/u)
  assert.notEqual(secondToolRow, firstToolRow, 'the spinner frame is painted on the tool row')
})

test('reserved tool layout stays width-bounded and colourless at 80, 120 and 30 columns', () => {
  const widths = [80, 120, 30]
  for (const width of widths) {
    for (const draft of [undefined, reasoningDraft('checking the tool layout')]) {
      const view = new TranscriptView(i18n, theme, () => NOW)
      view.setState(activeToolState('running'), draft)
      const lines = view.render(width)
      for (const line of lines) {
        assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
      }
      if (draft === undefined) {
        assert.equal(trailingBlankCount(lines), 2)
      } else {
        assert.match(plainText(lines.at(-1) ?? ''), /Thinking…/u)
        assert.equal(lines.at(-2), '')
        assert.match(plainText(lines.at(-3) ?? ''), /bash/u)
      }
    }

    for (const draft of [undefined, reasoningDraft('checking the tool layout')]) {
      const view = new TranscriptView(i18n, noColorTheme, () => NOW)
      view.setThinkingExpanded(draft !== undefined)
      view.setState(activeToolState('running'), draft)
      const lines = view.render(width)
      for (const line of lines) {
        assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
        assert.equal(line.includes('\u001b'), false, `colourless output has no ANSI escape at ${width}`)
      }
    }
  }
})
