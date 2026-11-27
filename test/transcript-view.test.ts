import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/dsh/transcript-fold.js'
import { createStreamDraft, applyStreamFrame } from '../src/dsh/stream-draft.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { TranscriptView } from '../src/ui/transcript-view.js'
import { createTheme } from '../src/ui/theme.js'
import { assistantMessage, event, resetFixtureSeq, userMessage } from './fixtures/events.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plain = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line).trimEnd())

function stateWithMessages() {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('Read the project structure'))
  state = applySessionEvent(state, assistantMessage('Three layers:\n\n```ts\nconst x = 1\n```', 'inspect first'))
  state = applySessionEvent(state, event('session/title', { title: 'Demo' }))
  return state
}

test('renders user, assistant, thinking and markdown in order', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(stateWithMessages(), undefined)
  const lines = plain(view.render(80))
  const text = lines.join('\n')
  assert.match(text, /You  Read the project structure/)
  assert.match(text, /Assistant/)
  assert.match(text, /Thinking · Ctrl\+T to expand/)
  assert.match(text, /```ts/)
  assert.match(text, /const x = 1/)
})

test('expands and collapses thinking without changing messages', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(stateWithMessages(), undefined)
  view.setThinkingExpanded(true)
  const text = plain(view.render(80)).join('\n')
  assert.match(text, /Thinking · Ctrl\+T to collapse/)
  assert.match(text, /inspect first/)
  assert.doesNotMatch(text, /inspect first\ninspect first/)
})

test('renders the streaming draft at the tail', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, { type: 'start', attemptId: 'a', revision: 1, turn: 1, step: 1 })
  draft = applyStreamFrame(draft, {
    type: 'chunk',
    attemptId: 'a',
    revision: 2,
    index: 0,
    time: 1,
    chunk: { type: 'text-delta', index: 0, text: 'streaming now' },
  })
  const view = new TranscriptView(i18n, theme)
  view.setState(stateWithMessages(), draft)
  const lines = plain(view.render(80))
  assert.match(lines.join('\n'), /streaming now/)
  assert.equal(lines.at(-1)?.trim(), 'streaming now')
})

test('stays width-bounded at 80 and 120 columns with wide characters', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('中文 emoji 🚀 and a very long line '.repeat(8)))
  state = applySessionEvent(state, assistantMessage('中文回答 '.repeat(30)))

  for (const width of [80, 120]) {
    const view = new TranscriptView(i18n, theme)
    view.setState(state, undefined)
    const lines = view.render(width)
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
  }
})

test('renders notices with localized keys', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, event('assistant/attempt', { turn: 1, step: 1, stream: [] }))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  assert.match(plain(view.render(80)).join('\n'), /Assistant attempt ended without a visible message/)
})
