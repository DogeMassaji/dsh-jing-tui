import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/dsh/transcript-fold.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { TranscriptView } from '../src/ui/transcript-view.js'
import { createTheme } from '../src/ui/theme.js'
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

function settled() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('', 'reasoning'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'command output'))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

test('reveals a folded tool and resolves its transcript line', () => {
  const state = settled()
  const tool = state.entries.find((entry) => entry.kind === 'tool')
  assert.ok(tool !== undefined)
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  assert.doesNotMatch(stripTerminalSequences(view.render(80).join('\n')), /command output/u)

  assert.equal(view.reveal({ entryKey: tool.key }), true)
  const lines = view.render(80)
  const line = view.lineOf({ entryKey: tool.key })
  assert.ok(line !== undefined)
  assert.match(stripTerminalSequences(lines[line] ?? ''), /bash/u)
  assert.match(stripTerminalSequences(lines.join('\n')), /command output/u)
  assert.match(stripTerminalSequences(lines.join('\n')), /Hide steps/u)
})

test('jumping to a user or assistant row does not open the step group', () => {
  const state = settled()
  const user = state.entries.find((entry) => entry.kind === 'user')
  const assistant = state.entries.find(
    (entry) => entry.kind === 'assistant' && entry.text.trim() !== '',
  )
  assert.ok(user !== undefined && assistant !== undefined)
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  assert.equal(view.reveal({ entryKey: user.key }), true)
  assert.equal(view.reveal({ entryKey: assistant.key, part: 'text' }), true)
  const text = stripTerminalSequences(view.render(80).join('\n'))
  assert.match(text, /Show steps \(2\)/u)
  assert.doesNotMatch(text, /Hide steps/u)
  assert.doesNotMatch(text, /command output/u)
})

test('resolves thinking and assistant text parts separately', () => {
  const state = settled()
  const thinkingAssistant = state.entries.find(
    (entry) => entry.kind === 'assistant' && entry.thinking.trim() !== '',
  )
  const textAssistant = state.entries.find(
    (entry) => entry.kind === 'assistant' && entry.text.trim() !== '',
  )
  assert.ok(thinkingAssistant !== undefined && textAssistant !== undefined)
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  view.reveal({ entryKey: thinkingAssistant.key, part: 'thinking' })
  const lines = view.render(80)
  const thinkingLine = view.lineOf({ entryKey: thinkingAssistant.key, part: 'thinking' })
  const textLine = view.lineOf({ entryKey: textAssistant.key, part: 'text' })
  assert.ok(thinkingLine !== undefined && textLine !== undefined)
  assert.match(stripTerminalSequences(lines[thinkingLine] ?? ''), /Thinking\.\.\./u)
  assert.match(stripTerminalSequences(lines[textLine] ?? ''), /done/u)
  assert.ok(textLine > thinkingLine)
})

test('Ctrl+E is a no-op while a turn is running', () => {
  const state = settled()
  const next = applySessionEvent(state, userMessage('next'))
  const running = applySessionEvent(next, turnStart(4_000))
  const view = new TranscriptView(i18n, theme)
  view.setState(running, undefined)
  assert.equal(view.toggleLatestSteps(), false)
})

test('missing targets report false and lineOf returns undefined', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(settled(), undefined)
  assert.equal(view.reveal({ entryKey: 'missing' }), false)
  assert.equal(view.lineOf({ entryKey: 'missing' }), undefined)
})
