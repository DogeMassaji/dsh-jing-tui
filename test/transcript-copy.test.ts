import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, type TuiMouseEvent } from '@earendil-works/pi-tui'
import { createStreamDraft } from '../src/core/transcript/stream-draft.js'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { renderUserEntryDetailed } from '../src/ui/message-view.js'
import { createTheme } from '../src/ui/theme.js'
import type { LabelCopyPayload } from '../src/core/transcript/copy.js'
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
const plain = (line: string): string => stripTerminalSequences(line)
const textOf = (lines: readonly string[]): string => lines.map(plain).join('\n')

function click(x: number, y: number): TuiMouseEvent {
  return {
    type: 'click',
    button: 'left',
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

function continuationState() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('first part'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'output'))
  state = applySessionEvent(state, assistantMessage('second part'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

function copyColumn(line: string): number {
  const column = plain(line).indexOf('[copy]')
  assert.ok(column >= 0, `missing copy button in ${plain(line)}`)
  return column
}

test('You and Assistant label rows render [copy] and keep 80/120 columns bounded', () => {
  for (const width of [80, 120]) {
    const view = new TranscriptView(i18n, theme)
    view.setState(continuationState(), undefined)
    const lines = view.render(width)
    const text = textOf(lines)
    assert.match(text, /You\s+.*?\[copy\]/u)
    assert.match(text, /Assistant\s+.*?\[copy\]/u)
    for (const line of lines) {
      assert.ok(stripTerminalSequences(line).length <= width)
    }
  }
})

test('colours disabled keeps copy buttons plain and width-bounded', () => {
  const noColor = createTheme('256color', false)
  const view = new TranscriptView(i18n, noColor)
  view.setState(continuationState(), undefined)
  const lines = view.render(80)
  assert.match(textOf(lines), /You\s+.*?\[copy\]/u)
  assert.match(textOf(lines), /Assistant\s+.*?\[copy\]/u)
  for (const line of lines) assert.doesNotMatch(line, /\u001b/u)
})

test('clicking copy buttons emits pure payloads; clicking the label itself does not', () => {
  const payloads: LabelCopyPayload[] = []
  const view = new TranscriptView(i18n, theme, Date.now, undefined, (payload) => payloads.push(payload))
  view.setState(continuationState(), undefined)
  let lines = view.render(100)
  const userRow = lines.findIndex((line) => plain(line).includes('You') && plain(line).includes('[copy]'))
  const assistantRow = lines.findIndex((line) => plain(line).includes('Assistant') && plain(line).includes('[copy]'))
  assert.ok(userRow >= 0 && assistantRow >= 0)

  assert.equal(view.handleMouse(click(0, userRow)), undefined)
  assert.equal(view.handleMouse(click(0, assistantRow)), undefined)
  assert.deepEqual(view.handleMouse(click(copyColumn(lines[userRow] ?? ''), userRow)), { handled: true })
  assert.deepEqual(view.handleMouse(click(copyColumn(lines[assistantRow] ?? ''), assistantRow)), { handled: true })
  assert.deepEqual(
    payloads.map((payload) => [payload.kind, payload.text]),
    [
      ['user', 'run tests'],
      ['assistant', 'first part\n\nsecond part'],
    ],
  )

  // Clicking the label row must not toggle anything or alter existing payloads.
  assert.equal(payloads.length, 2)
  lines = view.render(100)
  assert.match(textOf(lines), /Show steps \(1\)/u)
})

test('clicking a streaming draft Assistant copy button copies the current text snapshot', () => {
  const payloads: LabelCopyPayload[] = []
  const view = new TranscriptView(i18n, theme, Date.now, undefined, (payload) => payloads.push(payload))
  const draft = {
    ...createStreamDraft(),
    attemptId: 'a',
    revision: 1,
    turn: 2,
    step: 1,
    text: 'streaming \u001b[31manswer',
    active: true,
    indexes: new Set([0]),
  }
  view.setState(emptyTranscriptState(), draft)
  const lines = view.render(80)
  const row = lines.findIndex((line) => plain(line).trim() === 'Assistant [copy]')
  assert.ok(row >= 0)
  assert.deepEqual(view.handleMouse(click(copyColumn(lines[row] ?? ''), row)), { handled: true })
  assert.equal(payloads[0]?.text, 'streaming answer')
  assert.equal(payloads[0]?.turn, 2)
})

test('image-only user entries omit the copy button and keep the empty payload', () => {
  const entry = {
    kind: 'user' as const,
    key: 'user-image',
    seq: 1,
    text: '',
    time: undefined,
    images: [{ attachmentId: 'img-1' as never, mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1 }],
  }
  const rendered = renderUserEntryDetailed(entry, 80, theme, new Map(), 0, () => ['[image]'], i18n)
  assert.equal(rendered.copyButton, undefined)
  assert.doesNotMatch(textOf(rendered.lines), /\[copy\]/u)
})

test('narrow user header truncates the clock to keep [copy] visible', () => {
  const entry = {
    kind: 'user' as const,
    key: 'user-narrow',
    seq: 1,
    text: 'hello',
    time: Date.UTC(2026, 11, 15, 12, 20, 1),
  }
  const rendered = renderUserEntryDetailed(
    entry,
    18,
    theme,
    new Map(),
    Date.UTC(2026, 11, 15, 12, 20, 1),
    undefined,
    i18n,
  )
  assert.match(plain(rendered.lines[0] ?? ''), /You\s+.*?\[copy\]/u)
  assert.equal(rendered.copyButton?.start, 12)
  assert.equal(rendered.copyButton?.end, 18)
})

test('narrow assistant header truncates the clock to keep [copy] visible', () => {
  resetFixtureSeq()
  const completedAt = new Date(2026, 11, 15, 17, 42, 5).getTime()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(completedAt - 1_000))
  state = applySessionEvent(state, assistantMessage('hello'))
  state = applySessionEvent(state, turnEnd('completed', completedAt))
  const view = new TranscriptView(i18n, theme, () => completedAt)
  view.setState(state, undefined)
  const lines = view.render(24)
  const row = lines.findIndex((line) => plain(line).includes('Assistant') && plain(line).includes('[copy]'))
  assert.ok(row >= 0)
  assert.equal(stripTerminalSequences(lines[row] ?? '').length, 24)
  assert.doesNotMatch(plain(lines[row] ?? ''), /17:42:05/)
  assert.match(plain(lines[row] ?? ''), /Assistant\s+.*?\[copy\]/u)
})

test('assistant copy button stays clickable on its label row with expanded thinking', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('answer only', 'private reasoning'))
  const payloads: LabelCopyPayload[] = []
  const view = new TranscriptView(i18n, theme, Date.now, undefined, (payload) => payloads.push(payload))
  view.setStepsView('expand')
  view.setThinkingExpanded(true)
  view.setState(state, undefined)
  const lines = view.render(80)
  const row = lines.findIndex((line) => plain(line).trim() === 'Assistant [copy]')
  assert.ok(row >= 0)
  assert.deepEqual(view.handleMouse(click(copyColumn(lines[row] ?? ''), row)), { handled: true })
  assert.equal(payloads[0]?.text, 'answer only')
  assert.doesNotMatch(payloads[0]?.text ?? '', /private reasoning/)
})

test('hover mode shows [copy] only over the matching text and forgets labels when leaving the label', () => {
  let payloads: LabelCopyPayload[] = []
  const view = new TranscriptView(i18n, theme, Date.now, undefined, (payload) => payloads.push(payload), {
    copyButtonMode: 'hover',
    copyHoverKeepMs: 0,
  })
  const hover = (x: number, y: number): TuiMouseEvent => ({
    type: 'move',
    button: 'none',
    x,
    y,
    screenX: x,
    screenY: y,
    width: 100,
    height: 40,
    shift: false,
    alt: false,
    ctrl: false,
  })
  const rowOf = (lines: readonly string[], needle: string): number => {
    const row = lines.findIndex((line) => plain(line).includes(needle))
    assert.ok(row >= 0, `missing row ${needle}`)
    return row
  }

  view.setState(continuationState(), undefined)
  let lines = view.render(100)
  assert.doesNotMatch(textOf(lines), /\[copy\]/u)
  const userBodyRow = rowOf(lines, 'run tests')
  assert.deepEqual(view.handleMouse(hover(2, userBodyRow)), { handled: true, render: true })
  lines = view.render(100)
  assert.match(textOf(lines), /You\s+.*?\[copy\]/u)
  assert.doesNotMatch(textOf(lines), /Assistant\b[^\n]*\[copy\]/u)
  assert.ok(view.renderStats.renderedBlocks < view.renderStats.blocks, 'hovering only repaints affected blocks')
  assert.ok(view.renderStats.reusedBlocks > 0, 'later blocks hit the cache')
  assert.deepEqual(
    view.handleMouse(hover(2, userBodyRow)),
    { handled: true, render: false },
    'same label is not repainted or cleared',
  )

  const assistantRow = rowOf(lines, 'first part')
  assert.deepEqual(view.handleMouse(hover(2, assistantRow)), { handled: true, render: true })
  lines = view.render(100)
  assert.match(textOf(lines), /Assistant\s+.*?\[copy\]/u)
  assert.doesNotMatch(textOf(lines), /You\s+.*?\[copy\]/u)
  assert.ok(view.renderStats.renderedBlocks < view.renderStats.blocks)
  assert.ok(view.renderStats.reusedBlocks > 0)

  const continuationRow = rowOf(lines, 'second part')
  assert.deepEqual(view.handleMouse(hover(2, continuationRow)), { handled: true, render: false })
  assert.match(textOf(view.render(100)), /Assistant\s+.*?\[copy\]/u)

  // The turn divider is not message content: leaving the block clears the icon.
  assert.deepEqual(view.handleMouse(hover(2, 0)), { handled: true, render: true })
  lines = view.render(100)
  assert.doesNotMatch(textOf(lines), /\[copy\]/u)

  assert.deepEqual(view.handleMouse(hover(2, userBodyRow)), { handled: true, render: true })
  lines = view.render(100)
  const copyRow = lines.findIndex((line) => plain(line).includes('You') && plain(line).includes('[copy]'))
  assert.ok(copyRow >= 0)
  assert.deepEqual(view.handleMouse(click(copyColumn(lines[copyRow] ?? ''), copyRow)), { handled: true })
  assert.deepEqual(
    payloads.map((payload) => payload.text),
    ['run tests'],
  )
  payloads = []
})

test('hover keeps [copy] for the linger window and cancels the timer when re-entered', async () => {
  let repaints = 0
  const view = new TranscriptView(i18n, theme, Date.now, undefined, undefined, {
    copyButtonMode: 'hover',
    copyHoverKeepMs: 25,
    onHoverChange: () => {
      repaints += 1
    },
  })
  const hover = (x: number, y: number): TuiMouseEvent => ({
    type: 'move',
    button: 'none',
    x,
    y,
    screenX: x,
    screenY: y,
    width: 100,
    height: 40,
    shift: false,
    alt: false,
    ctrl: false,
  })
  view.setState(continuationState(), undefined)
  let lines = view.render(100)
  const userBodyRow = lines.findIndex((line) => plain(line).includes('run tests'))
  assert.ok(userBodyRow >= 0)
  assert.deepEqual(view.handleMouse(hover(2, userBodyRow)), { handled: true, render: true })
  lines = view.render(100)
  assert.match(textOf(lines), /You\s+.*?\[copy\]/u)

  // Moving off the text keeps the button during the linger window.
  assert.deepEqual(view.handleMouse(hover(2, 0)), { handled: true, render: false })
  assert.match(textOf(view.render(100)), /You\s+.*?\[copy\]/u)
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(repaints, 1)
  assert.doesNotMatch(textOf(view.render(100)), /\[copy\]/u)

  // Re-entering within the window cancels the pending hide.
  assert.deepEqual(view.handleMouse(hover(2, userBodyRow)), { handled: true, render: true })
  view.render(100)
  view.handleMouse(hover(2, 0))
  await new Promise((resolve) => setTimeout(resolve, 5))
  view.handleMouse(hover(2, userBodyRow))
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(repaints, 1, 're-entering cancels the delayed clear')
  assert.match(textOf(view.render(100)), /You\s+.*?\[copy\]/u)
})
