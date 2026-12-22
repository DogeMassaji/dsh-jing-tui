import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, type TuiMouseEvent } from '@earendil-works/pi-tui'
import { createStreamDraft } from '../src/core/transcript/stream-draft.js'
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

function mouse(
  type: TuiMouseEvent['type'],
  x: number,
  y: number,
  button: TuiMouseEvent['button'] = 'left',
): TuiMouseEvent {
  return {
    type,
    button,
    x,
    y,
    screenX: x,
    screenY: y,
    width: 100,
    height: 40,
    shift: false,
    alt: false,
    ctrl: false,
  }
}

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

function rowOf(lines: readonly string[], needle: string | RegExp): number {
  const index = lines.findIndex((line) => {
    const text = stripTerminalSequences(line)
    return typeof needle === 'string' ? text.includes(needle) : needle.test(text)
  })
  assert.ok(index >= 0, `missing row ${String(needle)}`)
  return index
}

test('clicking a step summary row toggles that settled turn; other mouse events pass through', () => {
  const view = new TranscriptView(i18n, theme)
  view.setToolsExpanded(true)
  view.setThinkingExpanded(true)
  view.setState(twoSettledTurns(), undefined)
  let lines = view.render(100)
  const summaryRow = rowOf(lines, 'Show steps (2)')
  const bodyRow = rowOf(lines, 'first task')

  assert.equal(view.handleMouse(mouse('press', 2, summaryRow)), undefined)
  assert.equal(view.handleMouse(mouse('drag', 2, summaryRow)), undefined)
  assert.equal(view.handleMouse(mouse('wheel', 2, summaryRow)), undefined)
  assert.equal(view.handleMouse(mouse('click', 2, bodyRow)), undefined)
  assert.equal(view.handleMouse(mouse('click', 2, summaryRow, 'right')), undefined)
  assert.doesNotMatch(plain(view.render(100)), /output one/)

  assert.deepEqual(view.handleMouse(mouse('click', 2, summaryRow)), { handled: true })
  lines = view.render(100)
  assert.match(plain(lines), /output one/)
  assert.doesNotMatch(plain(lines), /output two/)
  assert.match(plain(lines), /Hide steps \(2\)/u)
})

test('clicking a no-user turn summary row reveals its collapsed steps', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-nu', 'bash', '{"command":"echo nu"}'))
  state = applySessionEvent(state, toolResult('call-nu', 'no user output'))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const view = new TranscriptView(i18n, theme)
  view.setToolsExpanded(true)
  view.setState(state, undefined)
  const lines = view.render(100)
  const summaryRow = rowOf(lines, 'Show steps (1)')
  assert.doesNotMatch(plain(lines), /no user output/u)
  assert.deepEqual(view.handleMouse(mouse('click', 2, summaryRow)), { handled: true })
  const opened = view.render(100)
  assert.match(plain(opened), /Hide steps \(1\)/u)
  assert.match(plain(opened), /no user output/u)
})

test('clicking the bottom hide-steps row collapses the expanded turn', () => {
  const view = new TranscriptView(i18n, theme)
  view.setThinkingExpanded(true)
  view.setToolsExpanded(true)
  view.setState(twoSettledTurns(), undefined)
  let lines = view.render(100)
  const summaryRow = rowOf(lines, 'Show steps (2)')
  assert.deepEqual(view.handleMouse(mouse('click', 2, summaryRow)), { handled: true })

  lines = view.render(100)
  const bottomRow = rowOf(lines, '▴ Hide steps (2)')
  assert.ok(bottomRow > rowOf(lines, 'output one'), 'the bottom control sits under the expanded content')
  assert.doesNotMatch(stripTerminalSequences(lines[bottomRow] ?? ''), /ctrl\+e/u, 'older turns omit the key hint')
  assert.deepEqual(view.handleMouse(mouse('click', 2, bottomRow)), { handled: true })

  const collapsed = plain(view.render(100))
  assert.doesNotMatch(collapsed, /output one/)
  assert.doesNotMatch(collapsed, /Hide steps/u)
})

test('clicking a thinking title toggles only that block and leaves the body line unhandled', () => {
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('expand')
  view.setState(twoSettledTurns(), undefined)
  let lines = view.render(100)
  const titleRow = rowOf(lines, 'Thinking…')
  assert.deepEqual(view.handleMouse(mouse('click', 3, titleRow)), { handled: true })
  lines = view.render(100)
  assert.match(plain(lines), /first reasoning/)
  assert.doesNotMatch(plain(lines), /output one/)
  assert.equal(view.renderStats.renderedBlocks, 1, 'clicking one thinking block re-renders only that block')
  assert.equal(view.handleMouse(mouse('click', 3, titleRow + 1)), undefined)
  assert.deepEqual(view.handleMouse(mouse('click', 3, titleRow)), { handled: true })
  assert.doesNotMatch(plain(view.render(100)), /first reasoning/)
})

test('clicking a tool title toggles only that card and body rows do not toggle', () => {
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('expand')
  view.setState(twoSettledTurns(), undefined)
  let lines = view.render(100)
  const titleRow = rowOf(lines, 'bash')
  assert.deepEqual(view.handleMouse(mouse('click', 3, titleRow)), { handled: true })
  lines = view.render(100)
  assert.match(plain(lines), /output one/)
  assert.doesNotMatch(plain(lines), /output two/)
  assert.equal(view.handleMouse(mouse('click', 3, titleRow + 1)), undefined)
  assert.deepEqual(view.handleMouse(mouse('click', 3, titleRow)), { handled: true })
  assert.doesNotMatch(plain(view.render(100)), /output one/)
})

test('clicking the streaming draft thinking title toggles the draft reasoning', () => {
  const view = new TranscriptView(i18n, theme)
  const draft = {
    ...createStreamDraft(),
    attemptId: 'a',
    revision: 1,
    turn: 1,
    step: 1,
    thinking: 'draft reasoning',
    active: true,
    indexes: new Set([0]),
  }
  view.setState(emptyTranscriptState(), draft)
  const lines = view.render(80)
  const titleRow = rowOf(lines, 'Thinking…')
  assert.deepEqual(view.handleMouse(mouse('click', 1, titleRow)), { handled: true })
  assert.match(plain(view.render(80)), /draft reasoning/)
  assert.deepEqual(view.handleMouse(mouse('click', 1, titleRow)), { handled: true })
  assert.doesNotMatch(plain(view.render(80)), /draft reasoning/)
})

test('a draft thinking override stays on its own attempt and never leaks to the next draft', () => {
  const view = new TranscriptView(i18n, theme)
  view.setThinkingExpanded(true)
  const draftA = {
    ...createStreamDraft(),
    attemptId: 'a',
    revision: 1,
    turn: 1,
    step: 1,
    thinking: 'first thought',
    active: true,
    indexes: new Set([0]),
  }
  view.setState(emptyTranscriptState(), draftA)
  const lines = view.render(80)
  assert.match(plain(lines), /first thought/)
  const titleRow = rowOf(lines, 'Thinking…')
  assert.deepEqual(view.handleMouse(mouse('click', 1, titleRow)), { handled: true })
  assert.doesNotMatch(plain(view.render(80)), /first thought/)

  const draftA2 = { ...draftA, revision: 2, thinking: 'first thought plus', indexes: new Set([0, 1]) }
  view.setState(emptyTranscriptState(), draftA2)
  assert.doesNotMatch(plain(view.render(80)), /first thought plus/, 'same attempt keeps the click override')

  const draftB = {
    ...createStreamDraft(),
    attemptId: 'b',
    revision: 1,
    turn: 2,
    step: 1,
    thinking: 'second thought',
    active: true,
    indexes: new Set([0]),
  }
  view.setState(emptyTranscriptState(), draftB)
  assert.match(plain(view.render(80)), /second thought/, 'next attempt follows the global setting again')
})

test('fold keeps the streaming draft thinking title-only and click cannot expand it', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('live task'))
  const draft = {
    ...createStreamDraft(),
    attemptId: 'live',
    revision: 1,
    turn: 1,
    step: 1,
    thinking: 'running thought',
    active: true,
    indexes: new Set([0]),
  }
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('fold')
  view.setThinkingExpanded(true)
  view.setState(state, draft)
  let lines = view.render(80)
  assert.match(plain(lines), /Thinking…/)
  assert.doesNotMatch(plain(lines), /running thought/)
  assert.doesNotMatch(plain(lines), /ctrl\+t/)
  const titleRow = rowOf(lines, 'Thinking…')
  assert.deepEqual(view.handleMouse(mouse('click', 1, titleRow)), { handled: true })
  lines = view.render(80)
  assert.doesNotMatch(plain(lines), /running thought/)
  assert.doesNotMatch(plain(lines), /ctrl\+t/)
})

test('two clicks before the next frame both resolve from the last rendered hit regions', () => {
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('expand')
  view.setState(twoSettledTurns(), undefined)
  const lines = view.render(100)
  const titleRows = lines
    .map((line, index) => ({ line: stripTerminalSequences(line), index }))
    .filter(({ line }) => /\bbash\b/u.test(line))
    .map(({ index }) => index)
  assert.equal(titleRows.length, 2)
  const first = titleRows[0] as number
  const second = titleRows[1] as number

  assert.deepEqual(view.handleMouse(mouse('click', 3, first)), { handled: true })
  assert.deepEqual(view.handleMouse(mouse('click', 3, second)), { handled: true })
  const rendered = plain(view.render(100))
  assert.match(rendered, /output one/)
  assert.match(rendered, /output two/)
})

test('wheel, press, drag and release return before building hit regions', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(twoSettledTurns(), undefined)
  const lines = view.render(100)
  const row = rowOf(lines, 'Show steps')
  for (const type of ['wheel', 'press', 'drag', 'release', 'move'] as const) {
    assert.equal(view.handleMouse(mouse(type, 3, row)), undefined)
  }
})
