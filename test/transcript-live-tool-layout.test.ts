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

function activeUserState(text = 'still waiting for a reply'): TranscriptState {
  resetFixtureSeq()
  return applySessionEvent(emptyTranscriptState(), { ...userMessage(text), time: MESSAGE_AT })
}

function activeTurnStates(status: 'running' | 'ok'): { userOnly: TranscriptState; withTool: TranscriptState } {
  const userOnly = activeUserState('run the tests')
  let withTool = applySessionEvent(userOnly, turnStart(1_000))
  withTool = applySessionEvent(withTool, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  if (status === 'ok') withTool = applySessionEvent(withTool, toolResult('call-1', 'ok'))
  return { userOnly, withTool }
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

function textDraft(text: string, turn = 1, step = 1): StreamDraft {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, { type: 'start', attemptId: ATTEMPT, revision: 1, turn, step })
  draft = applyStreamFrame(draft, {
    type: 'chunk',
    attemptId: ATTEMPT,
    revision: 2,
    index: 0,
    time: 1,
    chunk: { type: 'text-delta', index: 0, text },
  })
  return draft
}

function reasoningAndTextDraft(thinking: string, text: string, turn = 1, step = 1): StreamDraft {
  let draft = reasoningDraft(thinking, turn, step)
  draft = applyStreamFrame(draft, {
    type: 'chunk',
    attemptId: ATTEMPT,
    revision: 3,
    index: 1,
    time: 2,
    chunk: { type: 'text-delta', index: 1, text },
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
  test(`always fold shows only the current live step and keeps streaming thinking collapsed (${status})`, () => {
    const state = activeToolState(status)
    const view = new TranscriptView(i18n, theme, () => NOW)
    view.setStepsView('fold')
    view.setThinkingExpanded(true)
    view.setState(state, undefined)

    const placeholder = view.render(80)
    assert.equal(trailingBlankCount(placeholder), 0, 'tool state ends at the live step with no trailing blanks')
    assert.match(plainText(placeholder.at(-1) ?? ''), /bash/u, 'the tool row is the last line')
    const placeholderCount = placeholder.length

    const draft = reasoningDraft('forced collapsed reasoning')
    view.setState(state, draft)
    const withDraft = view.render(80)
    const rendered = withDraft.map((line) => plainText(line)).join('\n')

    assert.equal(withDraft.length, placeholderCount, 'streaming thinking keeps the total line count')
    assert.doesNotMatch(rendered, /bash/u, 'the previous tool row is hidden while thinking streams')
    assert.equal(trailingBlankCount(withDraft), 0, 'the Thinking row is the last line')
    const thinkingRow = plainText(withDraft.at(-1) ?? '')
    assert.match(thinkingRow, /Thinking…/u)
    assert.doesNotMatch(rendered, /forced collapsed reasoning/u, 'always fold keeps the thinking body collapsed')
  })
}

test('fold mode hides the previous tool row while a draft with text is streaming', () => {
  for (const status of ['running', 'ok'] as const) {
    for (const draft of [
      textDraft('here is the answer'),
      reasoningAndTextDraft('thinking hard', 'here is the answer'),
    ]) {
      const view = new TranscriptView(i18n, theme, () => NOW)
      view.setStepsView('fold')
      view.setThinkingExpanded(true)
      view.setState(activeToolState(status), draft)
      const lines = view.render(80)
      const rendered = lines.map((line) => plainText(line)).join('\n')

      assert.doesNotMatch(rendered, /bash/u, `${status}: previous tool row is hidden while the text draft is visible`)
      assert.match(rendered, /Assistant/u, `${status}: the Assistant label is rendered`)
      assert.match(rendered, /here is the answer/u, `${status}: the draft text is rendered`)
      assert.match(plainText(lines.at(-1) ?? ''), /here is the answer/u, `${status}: the draft text is the last line`)
      assert.doesNotMatch(rendered, /thinking hard/u, `${status}: fold keeps the reasoning body collapsed`)
    }
  }
})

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

test('an active turn ending in a user message with folded thinking reserves four trailing blank rows', () => {
  const state = activeUserState()
  assert.equal(state.turnOpen, true)
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setState(state, undefined)
  const lines = view.render(80)
  assert.equal(trailingBlankCount(lines), 4, 'four trailing blank rows are reserved after send')
  assert.equal(lines.at(-1), '')
  assert.equal(lines.at(-2), '')
  assert.equal(lines.at(-3), '')
  assert.equal(lines.at(-4), '')
  assert.match(plainText(lines.at(-5) ?? ''), /still waiting for a reply/u, 'user row is the last non-blank line')
})

for (const status of ['running', 'ok'] as const) {
  test(`folded thinking keeps a stable live step area from send through tool streaming (afterTurn, ${status})`, () => {
    const { userOnly, withTool } = activeTurnStates(status)
    const view = new TranscriptView(i18n, theme, () => NOW)

    view.setState(userOnly, undefined)
    const baseline = view.render(80)
    assert.equal(trailingBlankCount(baseline), 4, 'user-only reserves four trailing blank rows')
    assert.equal(baseline.at(-1), '')
    assert.equal(baseline.at(-2), '')
    assert.equal(baseline.at(-3), '')
    assert.equal(baseline.at(-4), '')
    assert.match(plainText(baseline.at(-5) ?? ''), /run the tests/u, 'user row is the last non-blank line')
    const baselineCount = baseline.length

    const draft = reasoningDraft('thinking about the next step')
    view.setState(userOnly, draft)
    const thinking = view.render(80)
    assert.equal(thinking.length, baselineCount, 'reasoning-only draft keeps the user-only line count')
    assert.equal(trailingBlankCount(thinking), 2, 'Thinking row is followed by exactly two trailing blank rows')
    assert.match(plainText(thinking.at(-3) ?? ''), /Thinking…/u, 'Thinking row precedes the two blanks')
    assert.equal(thinking.at(-2), '')
    assert.equal(thinking.at(-1), '')

    view.setState(withTool, undefined)
    const tool = view.render(80)
    assert.equal(tool.length, baselineCount, 'tool state keeps the user-only line count')
    assert.equal(trailingBlankCount(tool), 2, 'tool row is followed by exactly two trailing blank rows')
    assert.match(plainText(tool.at(-3) ?? ''), /bash/u, 'tool row precedes the two blanks')
    assert.equal(tool.at(-2), '')
    assert.equal(tool.at(-1), '')

    view.setState(withTool, draft)
    const toolThinking = view.render(80)
    assert.equal(toolThinking.length, baselineCount, 'reasoning draft after the tool keeps the line count')
    assert.match(plainText(toolThinking.at(-3) ?? ''), /bash/u, 'tool row stays above the Thinking row')
    assert.equal(toolThinking.at(-2), '', 'one blank row separates tool and Thinking rows')
    assert.match(plainText(toolThinking.at(-1) ?? ''), /Thinking…/u, 'Thinking row is last with no extra blanks')
    assert.equal(trailingBlankCount(toolThinking), 0, 'no trailing blanks after the Thinking row')

    view.setState(withTool, undefined)
    const restoredTool = view.render(80)
    assert.equal(restoredTool.length, baselineCount, 'clearing the draft keeps the line count')
    assert.equal(trailingBlankCount(restoredTool), 2, 'tool state returns to two trailing blank rows')
    assert.match(plainText(restoredTool.at(-3) ?? ''), /bash/u)
    assert.equal(restoredTool.at(-2), '')
    assert.equal(restoredTool.at(-1), '')

    view.setState(userOnly, undefined)
    const restoredUser = view.render(80)
    assert.equal(restoredUser.length, baselineCount, 'returning to user-only keeps the line count')
    assert.equal(trailingBlankCount(restoredUser), 4, 'user-only returns to four trailing blank rows')
    assert.match(plainText(restoredUser.at(-5) ?? ''), /run the tests/u)
  })
}

for (const status of ['running', 'ok'] as const) {
  test(`fold mode shows only the current live step from send through tool streaming (always fold, ${status})`, () => {
    const { userOnly, withTool } = activeTurnStates(status)
    const view = new TranscriptView(i18n, theme, () => NOW)
    view.setStepsView('fold')
    view.setThinkingExpanded(true)

    view.setState(userOnly, undefined)
    const baseline = view.render(80)
    assert.equal(trailingBlankCount(baseline), 2, 'user-only reserves two trailing blank rows')
    assert.equal(baseline.at(-1), '')
    assert.equal(baseline.at(-2), '')
    assert.match(plainText(baseline.at(-3) ?? ''), /run the tests/u, 'user row is the last non-blank line')
    const baselineCount = baseline.length

    const draft = reasoningDraft('thinking about the next step')
    view.setState(userOnly, draft)
    const thinking = view.render(80)
    const thinkingText = thinking.map((line) => plainText(line)).join('\n')
    assert.equal(thinking.length, baselineCount, 'reasoning-only draft keeps the user-only line count')
    assert.equal(trailingBlankCount(thinking), 0, 'Thinking row is the last line with no trailing blanks')
    assert.equal(thinking.at(-2), '', 'one blank row separates the user row and Thinking row')
    assert.match(plainText(thinking.at(-1) ?? ''), /Thinking…/u, 'Thinking row is last')
    assert.doesNotMatch(thinkingText, /thinking about the next step/u, 'fold keeps the reasoning body collapsed')

    view.setState(withTool, undefined)
    const tool = view.render(80)
    assert.equal(tool.length, baselineCount, 'tool state keeps the user-only line count')
    assert.equal(trailingBlankCount(tool), 0, 'tool row is the last line with no trailing blanks')
    assert.match(plainText(tool.at(-1) ?? ''), /bash/u, 'tool row is visible as the last line')

    view.setState(withTool, draft)
    const toolThinking = view.render(80)
    const toolThinkingText = toolThinking.map((line) => plainText(line)).join('\n')
    assert.equal(toolThinking.length, baselineCount, 'reasoning draft after the tool keeps the line count')
    assert.doesNotMatch(toolThinkingText, /bash/u, 'the previous tool row is hidden while thinking streams')
    assert.equal(trailingBlankCount(toolThinking), 0, 'no trailing blanks after the Thinking row')
    assert.equal(toolThinking.at(-2), '', 'one blank row separates the user row and Thinking row')
    assert.match(plainText(toolThinking.at(-1) ?? ''), /Thinking…/u, 'Thinking row is last')
    assert.doesNotMatch(toolThinkingText, /thinking about the next step/u, 'fold keeps the reasoning body collapsed')

    view.setState(withTool, undefined)
    const restoredTool = view.render(80)
    assert.equal(restoredTool.length, baselineCount, 'clearing the draft keeps the line count')
    assert.equal(trailingBlankCount(restoredTool), 0, 'tool state has no trailing blank rows')
    assert.match(plainText(restoredTool.at(-1) ?? ''), /bash/u, 'clearing the draft restores the tool row')

    view.setState(userOnly, undefined)
    const restoredUser = view.render(80)
    assert.equal(restoredUser.length, baselineCount, 'returning to user-only keeps the line count')
    assert.equal(trailingBlankCount(restoredUser), 2, 'user-only returns to two trailing blank rows')
    assert.equal(restoredUser.at(-1), '')
    assert.equal(restoredUser.at(-2), '')
    assert.match(plainText(restoredUser.at(-3) ?? ''), /run the tests/u)
  })
}

for (const stepsView of ['afterTurn', 'expand'] as const) {
  test(`expanded thinking on an active user-only turn does not reserve trailing blanks (${stepsView})`, () => {
    const state = activeUserState()
    const view = new TranscriptView(i18n, theme, () => NOW)
    view.setStepsView(stepsView)
    view.setThinkingExpanded(true)
    view.setState(state, undefined)
    const lines = view.render(80)

    assert.equal(trailingBlankCount(lines), 0, 'expanded thinking reserves no trailing blank rows')
    assert.match(plainText(lines.at(-1) ?? ''), /still waiting for a reply/u, 'last line is the non-blank user row')
  })
}

test('forced collapse on an active user-only turn reserves two trailing blank rows', () => {
  const state = activeUserState()
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setStepsView('fold')
  view.setThinkingExpanded(true)
  view.setState(state, undefined)
  const lines = view.render(80)

  assert.equal(trailingBlankCount(lines), 2, 'forced collapse reserves two trailing blank rows')
  assert.equal(lines.at(-1), '')
  assert.equal(lines.at(-2), '')
  assert.match(plainText(lines.at(-3) ?? ''), /still waiting for a reply/u)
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
