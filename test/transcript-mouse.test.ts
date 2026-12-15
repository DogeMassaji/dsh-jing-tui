import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, type TuiMouseEvent } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/dsh/transcript-fold.js'
import { createStreamDraft } from '../src/dsh/stream-draft.js'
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

test('clicking a thinking title toggles only that block and leaves the body line unhandled', () => {
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('expand')
  view.setState(twoSettledTurns(), undefined)
  let lines = view.render(100)
  const titleRow = rowOf(lines, 'Thinking...')
  assert.deepEqual(view.handleMouse(mouse('click', 3, titleRow)), { handled: true })
  lines = view.render(100)
  assert.match(plain(lines), /first reasoning/)
  assert.doesNotMatch(plain(lines), /output one/)
  assert.equal(view.renderStats.renderedBlocks, 1,
    'clicking one thinking block re-renders only that block')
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
  const titleRow = rowOf(lines, 'Thinking...')
  assert.deepEqual(view.handleMouse(mouse('click', 1, titleRow)), { handled: true })
  assert.match(plain(view.render(80)), /draft reasoning/)
  assert.deepEqual(view.handleMouse(mouse('click', 1, titleRow)), { handled: true })
  assert.doesNotMatch(plain(view.render(80)), /draft reasoning/)
})
