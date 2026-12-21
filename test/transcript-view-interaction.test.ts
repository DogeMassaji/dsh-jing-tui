import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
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
const plain = (lines: readonly string[]): string => stripTerminalSequences(lines.join('\n'))

function twoSettledTurns() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('first task'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('', 'first reasoning'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"echo one"}'))
  state = applySessionEvent(state, toolResult('call-1', 'output one'))
  state = applySessionEvent(state, assistantMessage('answer one'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  state = applySessionEvent(state, userMessage('second task'))
  state = applySessionEvent(state, turnStart(3_000))
  state = applySessionEvent(state, assistantMessage('', 'second reasoning'))
  state = applySessionEvent(state, toolCall('call-2', 'bash', '{"command":"echo two"}'))
  state = applySessionEvent(state, toolResult('call-2', 'output two'))
  state = applySessionEvent(state, assistantMessage('answer two'))
  state = applySessionEvent(state, turnEnd('completed', 4_000))
  return state
}

function firstKeys(state: ReturnType<typeof twoSettledTurns>) {
  const assistant = state.entries.find((entry) => entry.kind === 'assistant' && entry.thinking.trim() !== '')
  const tool = state.entries.find((entry) => entry.kind === 'tool' && entry.key === 'tool:call-1')
  assert.ok(assistant !== undefined && tool !== undefined)
  return { assistantKey: assistant.key, toolKey: tool.key }
}

test('single-entry overrides beat the global setting and only re-render the affected block', () => {
  const state = twoSettledTurns()
  const { assistantKey, toolKey } = firstKeys(state)
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('expand')
  view.setState(state, undefined)
  let lines = view.render(100)
  assert.doesNotMatch(plain(lines), /first reasoning/)
  assert.doesNotMatch(plain(lines), /output one/)

  assert.equal(view.toggleThinkingEntry(assistantKey), true)
  lines = view.render(100)
  assert.match(plain(lines), /first reasoning/)
  assert.doesNotMatch(plain(lines), /output one/)
  assert.equal(view.renderStats.renderedBlocks, 1)
  assert.equal(view.renderStats.reusedBlocks, view.renderStats.blocks - 1)

  assert.equal(view.toggleToolEntry(toolKey), true)
  lines = view.render(100)
  assert.match(plain(lines), /output one/)
  assert.doesNotMatch(plain(lines), /output two/)
  assert.equal(view.renderStats.renderedBlocks, 1)

  // Global expand makes every tool visible; clicking one turns its override off.
  view.setToolsExpanded(true)
  lines = view.render(100)
  assert.match(plain(lines), /output one/)
  assert.match(plain(lines), /output two/)
  assert.equal(view.toggleToolEntry(toolKey), true)
  lines = view.render(100)
  assert.doesNotMatch(plain(lines), /output one/)
  assert.match(plain(lines), /output two/)
  assert.equal(view.renderStats.renderedBlocks, 1)

  // Clicking again overrides the global setting back to expanded.
  assert.equal(view.toggleToolEntry(toolKey), true)
  assert.match(plain(view.render(100)), /output one/)
})

test('global setting changes and reset clear temporary overrides', () => {
  const state = twoSettledTurns()
  const { toolKey } = firstKeys(state)
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('expand')
  view.setState(state, undefined)
  view.render(100)
  view.toggleToolEntry(toolKey)
  assert.match(plain(view.render(100)), /output one/)

  view.setToolsExpanded(true)
  assert.match(plain(view.render(100)), /output one/)
  view.setToolsExpanded(false)
  assert.doesNotMatch(plain(view.render(100)), /output one/)

  view.toggleToolEntry(toolKey)
  assert.match(plain(view.render(100)), /output one/)
  view.reset()
  view.setState(state, undefined)
  assert.doesNotMatch(plain(view.render(100)), /output one/)
})

test('revealing a collapsed step group for a content toggle targets the newest settled turn', () => {
  const state = twoSettledTurns()
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const initial = plain(view.render(100))
  assert.doesNotMatch(initial, /second reasoning|output two/u)
  assert.match(initial, /Show steps \(2\)/u)

  assert.equal(view.revealLatestCollapsedSteps('thinking'), true)
  const revealed = plain(view.render(100))
  assert.match(revealed, /Hide steps \(2\)/u)
  assert.match(revealed, /Thinking… · ctrl\+t/u)
  assert.match(revealed, /Show steps \(2\)/u, 'earlier collapsed turns stay folded')
  assert.doesNotMatch(revealed, /first reasoning|output two/u)
  assert.equal(view.revealLatestCollapsedSteps('thinking'), false, 'already-expanded latest turn is a no-op')

  const toolOnlyState = (() => {
    resetFixtureSeq()
    let value = emptyTranscriptState()
    value = applySessionEvent(value, userMessage('do it'))
    value = applySessionEvent(value, turnStart(1_000))
    value = applySessionEvent(value, toolCall('call-only', 'bash', '{"command":"echo only"}'))
    value = applySessionEvent(value, toolResult('call-only', 'only output'))
    value = applySessionEvent(value, turnEnd('completed', 2_000))
    return value
  })()
  const toolOnly = new TranscriptView(i18n, theme)
  toolOnly.setState(toolOnlyState, undefined)
  assert.equal(toolOnly.revealLatestCollapsedSteps('thinking'), false, 'no thinking step to reveal')
  assert.match(plain(toolOnly.render(100)), /Show steps \(1\)/u)
  assert.equal(toolOnly.revealLatestCollapsedSteps('tool'), true)
  assert.match(plain(toolOnly.render(100)), /Hide steps \(1\)/u)
})

test('any settled turn step group can be toggled and the cache reuses unaffected turns', () => {
  const state = twoSettledTurns()
  const view = new TranscriptView(i18n, theme)
  view.setToolsExpanded(true)
  view.setThinkingExpanded(true)
  view.setState(state, undefined)
  let lines = view.render(100)
  assert.match(plain(lines), /Show steps \(2\)/u)
  assert.doesNotMatch(plain(lines), /output one/)
  assert.doesNotMatch(plain(lines), /output two/)

  assert.equal(view.toggleTurnSteps(1), true)
  lines = view.render(100)
  assert.match(plain(lines), /output one/)
  assert.match(plain(lines), /Hide steps \(2\)/u)
  assert.doesNotMatch(plain(lines), /output two/)
  const afterOpen = view.renderStats
  assert.ok(afterOpen.renderedBlocks < afterOpen.blocks, 'later turns reuse their cached blocks')

  assert.equal(view.toggleTurnSteps(1), true)
  lines = view.render(100)
  assert.doesNotMatch(plain(lines), /output one/)
  assert.equal(view.toggleTurnSteps(99), false)
})

test('fold keeps the running turn current step title-only and click cannot expand it', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('live task'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-live', 'bash', '{"command":"echo live"}'))
  state = applySessionEvent(state, toolResult('call-live', 'live output'))
  const tool = state.entries.find((entry) => entry.kind === 'tool')
  assert.ok(tool !== undefined)

  const view = new TranscriptView(i18n, theme)
  view.setStepsView('fold')
  view.setToolsExpanded(true)
  view.setState(state, undefined)
  const lines = view.render(100)
  assert.match(plain(lines), /echo live/)
  assert.doesNotMatch(plain(lines), /live output/)
  assert.equal(view.toggleToolEntry(tool.key), false)
  assert.doesNotMatch(plain(view.render(100)), /live output/)

  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  view.setState(state, undefined)
  assert.match(plain(view.render(100)), /Show steps \(1\)/u)
  assert.equal(view.toggleTurnSteps(1), true)
  assert.match(plain(view.render(100)), /live output/)
})
