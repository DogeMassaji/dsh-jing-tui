import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { stripTerminalSequences, type TuiMouseEvent, visibleWidth } from '@earendil-works/pi-tui'
import { applySessionEvent, applySessionEvents, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { collectLabelCopyCandidates } from '../src/core/transcript/copy.js'
import { buildStepPlan } from '../src/core/transcript/step-view.js'
import type { TranscriptState } from '../src/core/transcript/types.js'
import { en } from '../src/i18n/en.js'
import { I18n, type Catalog } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { TranscriptView } from '../src/ui/transcript-view.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plainTheme = createTheme('256color', false)

type TextBlock = { type: 'text'; text: string }
type ActiveSection = {
  name: string
  state: 'active'
  order: number
  contentIndex: number
  noticeIndex?: readonly number[]
}
type RetiredSection = { name: string; state: 'retired'; noticeIndex?: readonly number[] }
type Section = ActiveSection | RetiredSection
type ReplaceSurface = { op: 'replace'; startSeq: number; endSeq: number }

interface SystemOptions {
  text?: string
  content?: readonly TextBlock[]
  sections?: readonly Section[]
  reset?: boolean
  surfaceOp?: 'append' | ReplaceSurface
  time?: number
  turn?: number
  step?: number
}

let nextSeq = 1

function resetSeq(): void {
  nextSeq = 1
}

function textBlock(text: string): TextBlock {
  return { type: 'text', text }
}

function event(
  type: string,
  data: unknown,
  options: { seq?: number; time?: number; surfaceOp?: unknown } = {},
): SessionEvent {
  const seq = options.seq ?? nextSeq++
  return {
    type,
    seq,
    time: options.time ?? 1_000 + seq,
    data,
    ...(options.surfaceOp === undefined ? {} : { surfaceOp: options.surfaceOp }),
  } as unknown as SessionEvent
}

function systemMessage(options: SystemOptions = {}): SessionEvent {
  const seq = nextSeq++
  const content = options.content ?? [textBlock(options.text ?? '')]
  const source = {
    kind: 'system-prompt',
    ...(options.reset === true ? { reset: true } : {}),
    ...(options.sections === undefined ? {} : { sections: options.sections }),
  }
  return event(
    'system/message',
    {
      turn: options.turn ?? 1,
      step: options.step ?? 1,
      message: {
        id: `system-${seq}`,
        role: 'system',
        content,
        source,
      },
    },
    { seq, time: options.time, surfaceOp: options.surfaceOp ?? 'append' },
  )
}

function userMessage(text: string): SessionEvent {
  const seq = nextSeq++
  return event(
    'user/message',
    {
      id: `user-${seq}`,
      role: 'user',
      content: [textBlock(text)],
      source: { kind: 'user' },
    },
    { seq },
  )
}

function assistantMessage(text: string, thinking = ''): SessionEvent {
  const seq = nextSeq++
  const content: unknown[] = []
  if (thinking !== '') content.push({ type: 'reasoning', text: thinking })
  content.push(textBlock(text))
  return event(
    'assistant/message',
    {
      turn: 1,
      step: 1,
      message: {
        id: `assistant-${seq}`,
        role: 'assistant',
        content,
        source: { kind: 'model' },
      },
      stream: [],
    },
    { seq },
  )
}

function toolCall(callId: string, name: string, args: string): SessionEvent {
  return event('tool/call', { turn: 1, step: 1, callId, name, arguments: args })
}

function toolResult(callId: string, text: string): SessionEvent {
  return event('tool/result', {
    turn: 1,
    step: 1,
    message: {
      id: `tool-${callId}`,
      role: 'tool',
      toolCallId: callId,
      content: [textBlock(text)],
      source: { kind: 'tool' },
      isError: false,
    },
  })
}

function turnStart(turn = 1): SessionEvent {
  return event('turn/start', { turn }, { time: 1_000 })
}

function turnEnd(turn = 1): SessionEvent {
  return event('turn/end', { turn, reason: { kind: 'completed' } }, { time: 2_000 })
}

function mouse(
  type: TuiMouseEvent['type'],
  x: number,
  y: number,
  button: TuiMouseEvent['button'] = 'left',
  modifiers: Partial<Pick<TuiMouseEvent, 'shift' | 'alt' | 'ctrl'>> = {},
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
    ...modifiers,
  }
}

const plain = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line))

function textOf(lines: readonly string[]): string {
  return plain(lines).join('\n')
}

function rowOf(lines: readonly string[], needle: string): number {
  const index = lines.findIndex((line) => stripTerminalSequences(line).includes(needle))
  assert.ok(index >= 0, `missing row ${needle}`)
  return index
}

function renderPlain(state: TranscriptState, width = 120): string[] {
  const view = new TranscriptView(i18n, plainTheme)
  view.setState(state, undefined)
  return plain(view.render(width))
}

function stateWithUpdate(update: SystemOptions): TranscriptState {
  resetSeq()
  return applySessionEvents(emptyTranscriptState(), [
    systemMessage({ text: 'Initial system prompt' }),
    userMessage('work'),
    turnStart(1),
    systemMessage(update),
  ])
}

function allActionsState(): TranscriptState {
  resetSeq()
  const initial = systemMessage({
    content: [
      textBlock('alpha line one\nalpha line two'),
      textBlock('beta'),
      textBlock('gamma'),
      textBlock('delta text'),
      textBlock('epsilon'),
    ],
    sections: [
      { name: 'A', state: 'active', order: 0, contentIndex: 0 },
      { name: 'B', state: 'active', order: 1, contentIndex: 1 },
      { name: 'C', state: 'active', order: 2, contentIndex: 2 },
      { name: 'D', state: 'active', order: 3, contentIndex: 3 },
      { name: 'E', state: 'active', order: 4, contentIndex: 4 },
    ],
  })
  const update = systemMessage({
    content: [
      textBlock('Top notice first'),
      textBlock('zeta added text'),
      textBlock('beta updated text'),
      textBlock('removed E notice'),
      textBlock('reordered D notice'),
      textBlock('alpha line one\nalpha line two'),
      textBlock('beta notice one'),
      textBlock(''),
      textBlock('delta text'),
      textBlock('Top notice second'),
      textBlock('beta notice two'),
    ],
    reset: true,
    sections: [
      { name: 'E', state: 'retired', noticeIndex: [3] },
      { name: 'C', state: 'active', order: 2, contentIndex: 7 },
      { name: 'A', state: 'active', order: 0, contentIndex: 5 },
      { name: 'D', state: 'active', order: 9, contentIndex: 8, noticeIndex: [4] },
      { name: 'B', state: 'active', order: 1, contentIndex: 2, noticeIndex: [6, 10] },
      { name: 'F', state: 'active', order: 5, contentIndex: 1 },
    ],
  })
  return applySessionEvents(emptyTranscriptState(), [initial, userMessage('conversation'), turnStart(1), update])
}

function longUpdateState(): TranscriptState {
  resetSeq()
  const initial = systemMessage({
    content: [textBlock('baseline alpha'), textBlock('baseline beta')],
    sections: [
      { name: 'a-very-long-source-name', state: 'active', order: 0, contentIndex: 0 },
      { name: 'second-long-source-name', state: 'active', order: 1, contentIndex: 1 },
    ],
  })
  const update = systemMessage({
    content: [
      textBlock(
        'a very long first line with enough words to wrap across narrow terminals\nsecond wrapped line of the source text',
      ),
      textBlock('a very long notice line that must also wrap and stay inside the terminal width'),
    ],
    reset: true,
    sections: [
      { name: 'a-very-long-source-name', state: 'active', order: 0, contentIndex: 0 },
      { name: 'second-long-source-name', state: 'retired', noticeIndex: [1] },
    ],
  })
  return applySessionEvents(emptyTranscriptState(), [
    initial,
    userMessage('check the long update'),
    turnStart(1),
    update,
  ])
}

function customEnglishCatalog(): Catalog {
  const catalog: Record<string, string> = {}
  for (const [key, value] of Object.entries(en)) {
    catalog[key] = value
      .replaceAll('System prompt update', 'Prompt changes')
      .replaceAll('Replaces all earlier instructions', 'Replaces previous guidance')
      .replace(/\b(Added|Updated|Cleared|Reordered|Removed|Unchanged)\b/gu, (word) => word.toUpperCase())
      .replace(/\bsections\b/gu, 'parts')
  }
  return catalog
}

function assertSafeRenderedLine(line: string): void {
  const stripped = stripTerminalSequences(line)
  assert.equal(line.includes('\u001b'), false, 'no raw ESC in rendered line')
  assert.equal(stripped.includes('\u001b'), false, 'no ESC after stripping terminal sequences')
  assert.equal(
    /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u.test(stripped),
    false,
    `control characters remain: ${JSON.stringify(stripped)}`,
  )
}

test('initial system prompts stay hidden and appends after a nonempty prompt render update blocks', () => {
  resetSeq()
  const view = new TranscriptView(i18n, plainTheme)
  let state = emptyTranscriptState()
  state = applySessionEvent(state, systemMessage({ text: 'Initial system prompt' }))
  view.setState(state, undefined)
  assert.doesNotMatch(textOf(view.render(100)), /System prompt update/u)

  state = applySessionEvent(state, userMessage('first question'))
  state = applySessionEvent(state, turnStart(1))
  state = applySessionEvent(state, assistantMessage('first answer'))
  state = applySessionEvent(
    state,
    systemMessage({
      content: [textBlock('alpha body')],
      sections: [{ name: 'alpha', state: 'active', order: 0, contentIndex: 0 }],
    }),
  )
  view.setState(state, undefined)
  const lines = view.render(100)
  assert.match(textOf(lines), /System prompt update/u)
  assert.match(textOf(lines), /alpha/u)
  assert.match(plain(lines)[rowOf(lines, 'System prompt update')]!, /▸/u)

  // An empty first append reserves a node but is not a nonempty retained prompt.
  resetSeq()
  let emptyFirst = applySessionEvent(emptyTranscriptState(), systemMessage({ content: [textBlock('   ')] }))
  const freshView = new TranscriptView(i18n, plainTheme)
  freshView.setState(emptyFirst, undefined)
  assert.doesNotMatch(textOf(freshView.render(100)), /System prompt update/u)
  emptyFirst = applySessionEvent(emptyFirst, systemMessage({ content: [textBlock('First real prompt')] }))
  freshView.setState(emptyFirst, undefined)
  assert.doesNotMatch(textOf(freshView.render(100)), /System prompt update/u)
  emptyFirst = applySessionEvent(emptyFirst, systemMessage({ content: [textBlock('Later delta')] }))
  freshView.setState(emptyFirst, undefined)
  assert.match(textOf(freshView.render(100)), /System prompt update/u)
})

test('surface replacements never render updates but decide whether later appends are updates', () => {
  resetSeq()
  const view = new TranscriptView(i18n, plainTheme)
  const initial = systemMessage({ text: 'Original prompt' })
  let state = applySessionEvents(emptyTranscriptState(), [
    initial,
    userMessage('work'),
    turnStart(1),
    assistantMessage('done'),
    turnEnd(1),
  ])
  const replace = systemMessage({
    content: [textBlock('Rebuilt prompt')],
    surfaceOp: { op: 'replace', startSeq: initial.seq, endSeq: initial.seq },
  })
  state = applySessionEvent(state, replace)
  view.setState(state, undefined)
  assert.doesNotMatch(textOf(view.render(100)), /System prompt update/u)

  const later = systemMessage({
    content: [textBlock('late body')],
    sections: [{ name: 'late', state: 'active', order: 0, contentIndex: 0 }],
  })
  state = applySessionEvent(state, later)
  view.setState(state, undefined)
  assert.match(textOf(view.render(100)), /System prompt update · late/u)

  // Replacing every nonempty prompt with an empty prompt makes the next append initial again.
  resetSeq()
  const emptyView = new TranscriptView(i18n, plainTheme)
  const original = systemMessage({ text: 'Prompt to erase' })
  let erased = applySessionEvent(emptyTranscriptState(), original)
  const eraseReplace = systemMessage({
    content: [textBlock('')],
    surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq },
  })
  erased = applySessionEvent(erased, eraseReplace)
  erased = applySessionEvent(erased, systemMessage({ text: 'Should be initial again' }))
  emptyView.setState(erased, undefined)
  assert.doesNotMatch(textOf(emptyView.render(100)), /System prompt update/u)

  const afterEraseUpdate = systemMessage({
    content: [textBlock('Now an update')],
    sections: [{ name: 'after', state: 'active', order: 0, contentIndex: 0 }],
  })
  erased = applySessionEvent(erased, afterEraseUpdate)
  emptyView.setState(erased, undefined)
  const erasedLines = emptyView.render(100)
  assert.equal(plain(erasedLines).filter((line) => line.includes('System prompt update')).length, 1)
  assert.match(textOf(erasedLines), /System prompt update · after/u)

  // A multi-node replacement also clears every retained nonempty node.
  resetSeq()
  const allView = new TranscriptView(i18n, plainTheme)
  const firstPrompt = systemMessage({ text: 'Prompt one' })
  let all = applySessionEvents(emptyTranscriptState(), [
    firstPrompt,
    userMessage('go'),
    turnStart(1),
    assistantMessage('ok'),
  ])
  const secondPrompt = systemMessage({
    content: [textBlock('Prompt two')],
    sections: [{ name: 'one', state: 'active', order: 0, contentIndex: 0 }],
  })
  all = applySessionEvent(all, secondPrompt)
  all = applySessionEvent(all, turnEnd(1))
  const replaceAll = systemMessage({
    content: [textBlock('')],
    surfaceOp: { op: 'replace', startSeq: firstPrompt.seq, endSeq: secondPrompt.seq },
  })
  all = applySessionEvent(all, replaceAll)
  all = applySessionEvent(all, systemMessage({ text: 'After all prompt text is gone' }))
  allView.setState(all, undefined)
  const allLines = allView.render(100)
  assert.equal(plain(allLines).filter((line) => line.includes('System prompt update')).length, 1)
  assert.match(textOf(allLines), /System prompt update · one/u)
})

test('a replace with endpoints outside the folding window stays uncertain and hides later appends', () => {
  resetSeq()
  const uncertainReplace = event(
    'system/message',
    {
      turn: 1,
      step: 1,
      message: {
        id: 'system-10',
        role: 'system',
        content: [textBlock('replacement prompt')],
        source: { kind: 'system-prompt' },
      },
    },
    { seq: 10, surfaceOp: { op: 'replace', startSeq: 2, endSeq: 5 } },
  )
  const view = new TranscriptView(i18n, plainTheme)
  let state = emptyTranscriptState()
  assert.doesNotThrow(() => {
    state = applySessionEvent(state, uncertainReplace)
  })
  view.setState(state, undefined)
  assert.doesNotMatch(textOf(view.render(100)), /System prompt update/u)

  const appendWhileUncertain = event(
    'system/message',
    {
      turn: 1,
      step: 1,
      message: {
        id: 'system-11',
        role: 'system',
        content: [textBlock('later appended prompt')],
        source: { kind: 'system-prompt' },
      },
    },
    { seq: 11, surfaceOp: 'append' },
  )
  assert.doesNotThrow(() => {
    state = applySessionEvent(state, appendWhileUncertain)
  })
  view.setState(state, undefined)
  assert.doesNotMatch(textOf(view.render(100)), /System prompt update/u)
})

test('sectioned updates keep source actions, order, notices, reset, and text in expanded order', () => {
  const state = allActionsState()
  const view = new TranscriptView(i18n, plainTheme)
  view.setState(state, undefined)
  let lines = view.render(140)
  assert.equal(plain(lines).filter((line) => line.includes('System prompt update')).length, 1)
  const collapsed = textOf(lines)
  assert.match(collapsed, /▸ System prompt update · 6 sections/u)
  assert.doesNotMatch(
    collapsed,
    /Replaces all earlier instructions|Top notice first|Top notice second|zeta added text|beta updated text|removed E notice|reordered D notice|alpha line one|alpha line two|beta notice one|beta notice two|delta text|Added F|Updated B|Cleared C|Reordered D|Removed E|Unchanged A/u,
  )

  assert.deepEqual(view.handleMouse(mouse('click', 2, rowOf(lines, 'System prompt update'))), { handled: true })
  lines = view.render(140)
  assert.match(textOf(lines), /▾ System prompt update · 6 sections/u)

  const expectedOrder = [
    'Replaces all earlier instructions',
    'Top notice first',
    'Top notice second',
    'Added F',
    'zeta added text',
    'Updated B',
    'beta notice one',
    'beta notice two',
    'beta updated text',
    'Removed E',
    'removed E notice',
    'Reordered D',
    'reordered D notice',
    'delta text',
    'Unchanged A',
    'alpha line one',
    'alpha line two',
    'Cleared C',
  ]
  const rows = expectedOrder.map((needle) => rowOf(lines, needle))
  for (let index = 1; index < rows.length; index += 1) {
    assert.ok(rows[index - 1]! < rows[index]!, `${expectedOrder[index - 1]} must appear before ${expectedOrder[index]}`)
  }
  const firstLineRow = rowOf(lines, 'alpha line one')
  const secondLineRow = rowOf(lines, 'alpha line two')
  assert.ok(firstLineRow !== secondLineRow && firstLineRow < secondLineRow)
  assert.equal(plain(lines)[firstLineRow]!.includes('alpha line two'), false)
})

test('collapsed headers summarize changed sources in change order and switch to a count above two names', () => {
  let lines = renderPlain(
    stateWithUpdate({
      content: [textBlock('solo body')],
      sections: [{ name: 'solo', state: 'active', order: 0, contentIndex: 0 }],
    }),
  )
  assert.match(textOf(lines), /System prompt update · solo/u)
  assert.doesNotMatch(textOf(lines), /solo body/u)

  lines = renderPlain(
    stateWithUpdate({
      content: [textBlock('foo body'), textBlock('bar body')],
      sections: [
        { name: 'bar', state: 'active', order: 1, contentIndex: 1 },
        { name: 'foo', state: 'active', order: 0, contentIndex: 0 },
      ],
    }),
  )
  assert.match(textOf(lines), /System prompt update · foo, bar/u)
  assert.doesNotMatch(textOf(lines), /foo body|bar body/u)

  lines = renderPlain(
    stateWithUpdate({
      content: [textBlock('alpha body'), textBlock('beta body'), textBlock('gamma body')],
      sections: [
        { name: 'gamma', state: 'active', order: 2, contentIndex: 2 },
        { name: 'alpha', state: 'active', order: 0, contentIndex: 0 },
        { name: 'beta', state: 'active', order: 1, contentIndex: 1 },
      ],
    }),
  )
  const collapsed = textOf(lines)
  assert.match(collapsed, /System prompt update · 3 sections/u)
  assert.doesNotMatch(collapsed, /alpha|beta|gamma/u)

  lines = renderPlain(stateWithUpdate({ content: [textBlock('Full legacy body')] }))
  const header = plain(lines)[rowOf(lines, 'System prompt update')]!
  assert.match(header, /▸/u)
  assert.equal(header.includes('·'), false, 'no summary separator without source names')
  assert.doesNotMatch(textOf(lines), /Full legacy body/u)
})

test('a section-only update with empty overall text still renders and expands its source changes', () => {
  resetSeq()
  const state = applySessionEvents(emptyTranscriptState(), [
    systemMessage({
      content: [textBlock('alpha original'), textBlock('beta original')],
      sections: [
        { name: 'A', state: 'active', order: 0, contentIndex: 0 },
        { name: 'B', state: 'active', order: 1, contentIndex: 1 },
      ],
    }),
    userMessage('work'),
    turnStart(1),
    systemMessage({
      content: [textBlock(''), textBlock('')],
      sections: [
        { name: 'A', state: 'active', order: 0, contentIndex: 0 },
        { name: 'B', state: 'retired', noticeIndex: [1] },
      ],
    }),
  ])
  const view = new TranscriptView(i18n, plainTheme)
  view.setState(state, undefined)
  let lines = view.render(100)
  assert.equal(plain(lines).filter((line) => line.includes('System prompt update')).length, 1)
  assert.match(textOf(lines), /System prompt update · A, B/u)
  assert.doesNotMatch(textOf(lines), /Cleared A|Removed B|alpha original|beta original/u)

  assert.deepEqual(view.handleMouse(mouse('click', 2, rowOf(lines, 'System prompt update'))), { handled: true })
  lines = view.render(100)
  const expanded = textOf(lines)
  assert.match(expanded, /Cleared A/u)
  assert.match(expanded, /Removed B/u)
  assert.doesNotMatch(expanded, /alpha original|beta original/u)
  assert.ok(rowOf(lines, 'Cleared A') < rowOf(lines, 'Removed B'))
})

test('legacy updates without section metadata expand to the full prompt text with line breaks', () => {
  const state = stateWithUpdate({
    content: [textBlock('Legacy first line\nLegacy second line'), textBlock('Legacy third line')],
  })
  const view = new TranscriptView(i18n, plainTheme)
  view.setState(state, undefined)
  let lines = view.render(120)
  const collapsed = textOf(lines)
  assert.doesNotMatch(collapsed, /Legacy first line|Legacy second line|Legacy third line/u)
  assert.doesNotMatch(collapsed, /Replaces all earlier instructions/u)
  const headerRow = rowOf(lines, 'System prompt update')
  const header = plain(lines)[headerRow]!
  assert.match(header, /▸/u)
  assert.equal(header.includes('·'), false, 'no summary separator without source names')

  assert.deepEqual(view.handleMouse(mouse('click', 2, headerRow)), { handled: true })
  lines = view.render(120)
  const expanded = textOf(lines)
  assert.match(expanded, /▾ System prompt update/u)
  assert.doesNotMatch(expanded, /Replaces all earlier instructions/u)
  assert.ok(rowOf(lines, 'Legacy first line') < rowOf(lines, 'Legacy second line'))
  assert.ok(rowOf(lines, 'Legacy second line') < rowOf(lines, 'Legacy third line'))
  const firstRow = rowOf(lines, 'Legacy first line')
  assert.equal(plain(lines)[firstRow]!.includes('Legacy second line'), false)
})

test('malformed and empty system messages never throw or add empty update blocks', () => {
  resetSeq()
  const initial = systemMessage({
    content: [textBlock('alpha original')],
    sections: [{ name: 'alpha', state: 'active', order: 0, contentIndex: 0 }],
  })
  let state = applySessionEvents(emptyTranscriptState(), [initial, userMessage('go'), turnStart(1)])
  state = applySessionEvent(
    state,
    systemMessage({
      content: [textBlock('alpha body one')],
      sections: [{ name: 'alpha', state: 'active', order: 0, contentIndex: 0 }],
    }),
  )
  const view = new TranscriptView(i18n, plainTheme)
  view.setState(state, undefined)
  assert.equal(plain(view.render(100)).filter((line) => line.includes('System prompt update')).length, 1)
  const entryCount = state.entries.length

  const malformed: SessionEvent[] = [
    event('system/message', null, { surfaceOp: 'append' }),
    event('system/message', {}, { surfaceOp: 'append' }),
    event('system/message', { turn: 1, step: 1 }, { surfaceOp: 'append' }),
    event('system/message', { turn: 1, step: 1, message: null }, { surfaceOp: 'append' }),
    event(
      'system/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'bad-1',
          role: 'system',
          content: 'not-an-array',
          source: { kind: 'system-prompt' },
        },
      },
      { surfaceOp: 'append' },
    ),
    event(
      'system/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'bad-2',
          role: 'system',
          content: [{ type: 'text', text: 42 }],
          source: { kind: 'system-prompt' },
        },
      },
      { surfaceOp: 'append' },
    ),
    event(
      'system/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'bad-3',
          role: 'system',
          content: [null],
          source: { kind: 'system-prompt' },
        },
      },
      { surfaceOp: 'append' },
    ),
    systemMessage({ content: [textBlock('   ')] }),
    event(
      'system/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'bad-4',
          role: 'system',
          content: [textBlock('')],
          source: { kind: 'system-prompt', sections: [null] },
        },
      },
      { surfaceOp: 'append' },
    ),
    event(
      'system/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'bad-5',
          role: 'system',
          content: [textBlock('')],
          source: {
            kind: 'system-prompt',
            sections: [{ name: 7, state: 'active', order: 0, contentIndex: 0 }],
          },
        },
      },
      { surfaceOp: 'append' },
    ),
    event(
      'system/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'bad-6',
          role: 'system',
          content: [textBlock('')],
          source: { kind: 'system-prompt', sections: {} },
        },
      },
      { surfaceOp: 'append' },
    ),
    systemMessage({
      content: [textBlock('')],
      sections: [{ name: '', state: 'active', order: 0, contentIndex: 0 }],
    }),
    systemMessage({
      content: [textBlock('')],
      sections: [{ name: '   ', state: 'active', order: 0, contentIndex: 0 }],
    }),
    systemMessage({
      content: [textBlock('')],
      sections: [{ name: '', state: 'retired' }],
    }),
    event(
      'system/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'bad-7',
          role: 'system',
          content: [textBlock('')],
          source: {
            kind: 'system-prompt',
            sections: [
              {
                name: 'B',
                state: 'retired',
                noticeIndex: Array.from({ length: 150_000 }, () => 0),
              },
            ],
          },
        },
      },
      { surfaceOp: 'append' },
    ),
  ]

  for (const bad of malformed) {
    assert.doesNotThrow(() => {
      state = applySessionEvent(state, bad)
    })
    assert.equal(state.entries.length, entryCount, `malformed seq ${String(bad.seq)} adds no entry`)
    view.setState(state, undefined)
    const rows = plain(view.render(100))
    assert.equal(
      rows.filter((line) => line.includes('System prompt update')).length,
      1,
      `malformed seq ${String(bad.seq)} adds no update block`,
    )
  }

  state = applySessionEvent(
    state,
    systemMessage({
      content: [textBlock('beta body')],
      sections: [{ name: 'beta', state: 'active', order: 1, contentIndex: 0 }],
    }),
  )
  view.setState(state, undefined)
  const lines = view.render(100)
  const headers = plain(lines).filter((line) => line.includes('System prompt update'))
  assert.equal(headers.length, 2)
  assert.ok(headers.some((line) => line.includes('alpha')))
  assert.ok(headers.some((line) => line.includes('beta')))
})

test('system prompt updates keep their transcript event position across turns', () => {
  resetSeq()
  const state = applySessionEvents(emptyTranscriptState(), [
    systemMessage({ text: 'Initial prompt' }),
    userMessage('first question'),
    turnStart(1),
    assistantMessage('first answer'),
    systemMessage({
      content: [textBlock('alpha body')],
      sections: [{ name: 'alpha', state: 'active', order: 0, contentIndex: 0 }],
    }),
    assistantMessage('second answer'),
    systemMessage({
      content: [textBlock('beta body')],
      sections: [{ name: 'beta', state: 'active', order: 0, contentIndex: 0 }],
    }),
    turnEnd(1),
    systemMessage({
      content: [textBlock('gamma body')],
      sections: [{ name: 'gamma', state: 'active', order: 0, contentIndex: 0 }],
    }),
    userMessage('next question'),
  ])
  const view = new TranscriptView(i18n, plainTheme)
  view.setState(state, undefined)
  const lines = view.render(120)
  assert.equal(plain(lines).filter((line) => line.includes('System prompt update')).length, 3)
  assert.ok(rowOf(lines, 'first answer') < rowOf(lines, 'System prompt update · alpha'))
  assert.ok(rowOf(lines, 'System prompt update · alpha') < rowOf(lines, 'second answer'))
  assert.ok(rowOf(lines, 'second answer') < rowOf(lines, 'System prompt update · beta'))
  assert.ok(rowOf(lines, 'System prompt update · beta') < rowOf(lines, 'Completed in'))
  assert.ok(rowOf(lines, 'Completed in') < rowOf(lines, 'System prompt update · gamma'))
  assert.ok(rowOf(lines, 'System prompt update · gamma') < rowOf(lines, 'next question'))
})

test('system prompt updates are idempotent by seq and fold identically in batches and replays', () => {
  resetSeq()
  const events: SessionEvent[] = [
    systemMessage({ text: 'Initial prompt' }),
    userMessage('question'),
    turnStart(1),
    assistantMessage('answer'),
    systemMessage({
      content: [textBlock('alpha body')],
      sections: [{ name: 'alpha', state: 'active', order: 0, contentIndex: 0 }],
    }),
    systemMessage({ content: [textBlock('legacy update body')] }),
    turnEnd(1),
  ]
  const full = applySessionEvents(emptyTranscriptState(), events)
  assert.equal(plain(renderPlain(full)).filter((line) => line.includes('System prompt update')).length, 2)

  let sequential = emptyTranscriptState()
  for (const item of events) sequential = applySessionEvent(sequential, item)
  assert.deepEqual(sequential, full)
  assert.deepEqual(renderPlain(sequential), renderPlain(full))

  const update = events[4]!
  assert.equal(applySessionEvent(full, update), full)
  assert.equal(applySessionEvents(full, [update]), full)
  assert.equal(applySessionEvents(full, [update, update]), full)
  const withDuplicate = applySessionEvents(emptyTranscriptState(), [...events.slice(0, 5), update, ...events.slice(5)])
  assert.deepEqual(withDuplicate, full)

  for (let cut = 0; cut <= events.length; cut += 1) {
    let replayed = applySessionEvents(emptyTranscriptState(), events.slice(0, cut))
    replayed = applySessionEvents(replayed, events.slice(cut))
    assert.deepEqual(replayed, full, `cut ${cut} replays to the same state`)
    assert.deepEqual(renderPlain(replayed), renderPlain(full), `cut ${cut} renders the same transcript`)
    assert.equal(replayed.lastSeq, full.lastSeq)
    assert.equal(replayed.turnCount, full.turnCount)
    assert.equal(replayed.turnOpen, full.turnOpen)
  }
})

test('mouse clicks toggle a system prompt update header and preserve its fold state per entry', () => {
  resetSeq()
  const state = applySessionEvents(emptyTranscriptState(), [
    systemMessage({ text: 'Initial system prompt' }),
    userMessage('question'),
    turnStart(1),
    systemMessage({
      text: 'alpha body text',
      sections: [{ name: 'alpha', state: 'active', order: 0, contentIndex: 0 }],
    }),
  ])
  const view = new TranscriptView(i18n, plainTheme)
  view.setState(state, undefined)
  let lines = view.render(100)
  let headerRow = rowOf(lines, 'System prompt update')
  assert.match(textOf(lines), /▸ System prompt update/u)
  assert.doesNotMatch(textOf(lines), /alpha body text/u)

  for (const blocked of [
    mouse('click', 2, headerRow, 'right'),
    mouse('click', 2, headerRow, 'left', { shift: true }),
    mouse('click', 2, headerRow, 'left', { alt: true }),
    mouse('click', 2, headerRow, 'left', { ctrl: true }),
    mouse('drag', 2, headerRow),
    mouse('press', 2, headerRow),
    mouse('wheel', 2, headerRow),
  ]) {
    assert.equal(view.handleMouse(blocked), undefined)
  }
  assert.equal(view.handleMouse(mouse('click', 2, rowOf(lines, 'question'))), undefined)
  lines = view.render(100)
  assert.match(textOf(lines), /▸ System prompt update/u)
  assert.doesNotMatch(textOf(lines), /alpha body text/u)

  headerRow = rowOf(lines, 'System prompt update')
  assert.deepEqual(view.handleMouse(mouse('click', 0, headerRow)), { handled: true })
  lines = view.render(100)
  assert.match(textOf(lines), /▾ System prompt update/u)
  assert.match(textOf(lines), /alpha body text/u)

  const bodyRow = rowOf(lines, 'alpha body text')
  assert.equal(view.handleMouse(mouse('click', 4, bodyRow)), undefined)
  lines = view.render(100)
  assert.match(textOf(lines), /alpha body text/u)

  headerRow = rowOf(lines, 'System prompt update')
  for (const blocked of [
    mouse('click', 2, headerRow, 'right'),
    mouse('click', 2, headerRow, 'left', { shift: true }),
    mouse('click', 2, headerRow, 'left', { alt: true }),
    mouse('click', 2, headerRow, 'left', { ctrl: true }),
    mouse('drag', 2, headerRow),
    mouse('press', 2, headerRow),
    mouse('wheel', 2, headerRow),
  ]) {
    assert.equal(view.handleMouse(blocked), undefined)
  }
  lines = view.render(100)
  assert.match(textOf(lines), /alpha body text/u)

  headerRow = rowOf(lines, 'System prompt update')
  assert.deepEqual(view.handleMouse(mouse('click', 99, headerRow)), { handled: true })
  lines = view.render(100)
  assert.match(textOf(lines), /▸ System prompt update/u)
  assert.doesNotMatch(textOf(lines), /alpha body text/u)

  headerRow = rowOf(lines, 'System prompt update')
  assert.deepEqual(view.handleMouse(mouse('click', 0, headerRow)), { handled: true })
  lines = view.render(100)
  assert.match(textOf(lines), /alpha body text/u)

  const updated = applySessionEvent(state, assistantMessage('another answer'))
  view.setState(updated, undefined)
  lines = view.render(100)
  assert.match(textOf(lines), /alpha body text/u)
  headerRow = rowOf(lines, 'System prompt update')
  assert.deepEqual(view.handleMouse(mouse('click', 2, headerRow)), { handled: true })
  lines = view.render(100)
  assert.doesNotMatch(textOf(lines), /alpha body text/u)

  const updatedAgain = applySessionEvent(updated, assistantMessage('more text'))
  view.setState(updatedAgain, undefined)
  lines = view.render(100)
  assert.match(textOf(lines), /▸ System prompt update/u)
  assert.doesNotMatch(textOf(lines), /alpha body text/u)

  view.handleMouse(mouse('click', 2, rowOf(lines, 'System prompt update')))
  assert.match(textOf(view.render(100)), /alpha body text/u)
  view.reset()
  lines = view.render(100)
  assert.match(textOf(lines), /▸ System prompt update/u)
  assert.doesNotMatch(textOf(lines), /alpha body text/u)

  view.handleMouse(mouse('click', 2, rowOf(lines, 'System prompt update')))
  assert.match(textOf(view.render(100)), /alpha body text/u)
  view.dispose()
  lines = view.render(100)
  assert.match(textOf(lines), /▸ System prompt update/u)
  assert.doesNotMatch(textOf(lines), /alpha body text/u)
})

test('every rendered line stays within narrow and wide terminal widths', () => {
  const state = longUpdateState()
  for (const width of [120, 80, 40, 12]) {
    const view = new TranscriptView(i18n, theme)
    view.setState(state, undefined)
    const collapsed = view.render(width)
    for (const line of collapsed) {
      assert.ok(
        visibleWidth(line) <= width,
        `collapsed width ${width} exceeded: ${visibleWidth(line)} for ${JSON.stringify(stripTerminalSequences(line))}`,
      )
    }
    const headerRow = collapsed.findIndex((line) => stripTerminalSequences(line).includes('▸'))
    assert.ok(headerRow >= 0, `collapsed header marker missing at width ${width}`)
    assert.deepEqual(view.handleMouse(mouse('click', Math.min(1, width - 1), headerRow)), { handled: true })
    const expanded = view.render(width)
    assert.ok(
      stripTerminalSequences(expanded[headerRow] ?? '').includes('▾'),
      `expanded header marker missing at width ${width}`,
    )
    for (const line of expanded) {
      assert.ok(
        visibleWidth(line) <= width,
        `expanded width ${width} exceeded: ${visibleWidth(line)} for ${JSON.stringify(stripTerminalSequences(line))}`,
      )
    }
  }
})

test('external ANSI escapes and control characters are sanitized and colorless output has no ANSI', () => {
  resetSeq()
  const dirtyName = 'bad\u001b[31mname\u0007'
  const dirtyNotice = 'notice \u001b[2Jclear \u001b]0;title\u0007 \u0000nul \u009b31mcsi\u009b0m \t tab'
  const dirtyText = 'first safe line \u001b[31mred\u001b[0m\nsecond safe line\u009b32m green'
  const dirtySourceNotice = 'source notice \u001b[31mclean\u001b[0m\u0007'
  const state = applySessionEvents(emptyTranscriptState(), [
    systemMessage({ text: 'Initial safe prompt' }),
    userMessage('work'),
    turnStart(1),
    systemMessage({
      content: [textBlock(dirtyNotice), textBlock(dirtyText), textBlock(dirtySourceNotice)],
      reset: true,
      sections: [
        {
          name: dirtyName,
          state: 'active',
          order: 0,
          contentIndex: 1,
          noticeIndex: [2],
        },
      ],
    }),
  ])
  const view = new TranscriptView(i18n, plainTheme)
  view.setState(state, undefined)
  let lines = view.render(100)
  const collapsed = textOf(lines)
  assert.match(collapsed, /System prompt update/u)
  assert.doesNotMatch(collapsed, /first safe line|nul|clear|\u001b|\u009b|\u0007|\u0000/u)
  for (const line of lines) assertSafeRenderedLine(line)

  const headerRow = rowOf(lines, 'System prompt update')
  assert.deepEqual(view.handleMouse(mouse('click', 2, headerRow)), { handled: true })
  lines = view.render(100)
  const expanded = textOf(lines)
  assert.match(expanded, /Replaces all earlier instructions/u)
  assert.match(expanded, /first safe line/u)
  assert.match(expanded, /red/u)
  assert.match(expanded, /second safe line/u)
  assert.match(expanded, /green/u)
  assert.match(expanded, /source notice/u)
  for (const line of lines) {
    assertSafeRenderedLine(line)
    assert.ok(visibleWidth(line) <= 100)
  }
  const firstLineRow = rowOf(lines, 'first safe line')
  const secondLineRow = rowOf(lines, 'second safe line')
  assert.ok(firstLineRow !== secondLineRow && firstLineRow < secondLineRow)
  assert.equal(plain(lines)[firstLineRow]!.includes('second safe line'), false)
})

test('system prompt update labels follow the active i18n catalog', () => {
  const state = allActionsState()
  const defaultView = new TranscriptView(i18n, plainTheme)
  defaultView.setState(state, undefined)
  const defaultCollapsedLines = defaultView.render(140)
  assert.match(textOf(defaultCollapsedLines), /System prompt update · 6 sections/u)
  assert.deepEqual(defaultView.handleMouse(mouse('click', 2, rowOf(defaultCollapsedLines, 'System prompt update'))), {
    handled: true,
  })
  const defaultExpanded = textOf(defaultView.render(140))
  for (const phrase of [
    'Replaces all earlier instructions',
    'Added F',
    'Updated B',
    'Cleared C',
    'Reordered D',
    'Removed E',
    'Unchanged A',
  ]) {
    assert.ok(defaultExpanded.includes(phrase), `default label ${phrase}`)
  }

  const customView = new TranscriptView(new I18n(customEnglishCatalog()), plainTheme)
  customView.setState(state, undefined)
  const customCollapsedLines = customView.render(140)
  const customCollapsed = textOf(customCollapsedLines)
  assert.match(customCollapsed, /Prompt changes · 6 parts/u)
  assert.doesNotMatch(customCollapsed, /System prompt update|6 sections/u)
  const customHeaderRow = customCollapsedLines.findIndex((line) => stripTerminalSequences(line).includes('▸'))
  assert.ok(customHeaderRow >= 0)
  assert.deepEqual(customView.handleMouse(mouse('click', 2, customHeaderRow)), { handled: true })
  const customExpanded = textOf(customView.render(140))
  for (const phrase of [
    'Replaces previous guidance',
    'ADDED F',
    'UPDATED B',
    'CLEARED C',
    'REORDERED D',
    'REMOVED E',
    'UNCHANGED A',
  ]) {
    assert.ok(customExpanded.includes(phrase), `custom label ${phrase}`)
  }
  assert.doesNotMatch(
    customExpanded,
    /System prompt update|Replaces all earlier instructions|Added F|Updated B|Cleared C|Reordered D|Removed E|Unchanged A|6 sections/u,
  )
})

test('system prompt updates stay visible across steps views and stay out of step counts and copy candidates', () => {
  resetSeq()
  const state = applySessionEvents(emptyTranscriptState(), [
    systemMessage({ text: 'Initial system prompt' }),
    userMessage('run the check'),
    turnStart(1),
    toolCall('call-1', 'bash', '{"command":"echo ok"}'),
    toolResult('call-1', 'tool output'),
    systemMessage({
      content: [textBlock('alpha body')],
      sections: [{ name: 'alpha', state: 'active', order: 0, contentIndex: 0 }],
    }),
    assistantMessage('final answer'),
    turnEnd(1),
  ])
  for (const mode of ['afterTurn', 'fold', 'expand'] as const) {
    const view = new TranscriptView(i18n, plainTheme)
    view.setToolsExpanded(true)
    view.setStepsView(mode)
    view.setState(state, undefined)
    const lines = view.render(100)
    const rows = plain(lines)
    const text = rows.join('\n')
    assert.equal(
      rows.filter((line) => line.includes('System prompt update')).length,
      1,
      `${mode} keeps the update block visible`,
    )
    const plan = buildStepPlan(state, mode, new Set())
    if (mode === 'expand') {
      assert.equal(plan.summaries.size, 0)
      assert.doesNotMatch(text, /Show steps/u)
      assert.match(text, /tool output/u)
    } else {
      assert.equal(plan.summaries.get(1)?.count, 1, `${mode} excludes the update from the step count`)
      assert.match(text, /Show steps \(1\)/u)
      assert.doesNotMatch(text, /Show steps \(2\)/u)
      assert.doesNotMatch(text, /tool output/u)
    }
  }

  const togglingView = new TranscriptView(i18n, plainTheme)
  togglingView.setToolsExpanded(true)
  togglingView.setState(state, undefined)
  let lines = togglingView.render(100)
  let summaryRow = rowOf(lines, 'Show steps (1)')
  assert.deepEqual(togglingView.handleMouse(mouse('click', 2, summaryRow)), { handled: true })
  lines = togglingView.render(100)
  let text = textOf(lines)
  assert.match(text, /Hide steps \(1\)/u)
  assert.match(text, /tool output/u)
  assert.equal(plain(lines).filter((line) => line.includes('System prompt update')).length, 1)
  summaryRow = rowOf(lines, 'Hide steps (1)')
  assert.deepEqual(togglingView.handleMouse(mouse('click', 2, summaryRow)), { handled: true })
  lines = togglingView.render(100)
  text = textOf(lines)
  assert.match(text, /Show steps \(1\)/u)
  assert.equal(plain(lines).filter((line) => line.includes('System prompt update')).length, 1)

  const plan = buildStepPlan(state, 'afterTurn', new Set())
  const candidates = collectLabelCopyCandidates(state, plan)
  assert.deepEqual(
    candidates.map((candidate) => candidate.text),
    ['run the check', 'final answer'],
  )
  for (const candidate of candidates) {
    assert.equal(candidate.text.includes('alpha'), false)
    assert.equal(candidate.text.includes('System prompt update'), false)
  }

  const copyView = new TranscriptView(i18n, plainTheme)
  copyView.setState(state, undefined)
  lines = copyView.render(100)
  assert.equal(plain(lines).filter((line) => line.includes('[copy]')).length, 2)
  assert.equal(plain(lines)[rowOf(lines, 'System prompt update')]!.includes('[copy]'), false)
  assert.deepEqual(copyView.handleMouse(mouse('click', 2, rowOf(lines, 'System prompt update'))), {
    handled: true,
  })
  lines = copyView.render(100)
  assert.equal(plain(lines).filter((line) => line.includes('[copy]')).length, 2)
  assert.equal(plain(lines)[rowOf(lines, 'System prompt update')]!.includes('[copy]'), false)
  for (const row of plain(lines)) {
    if (/System prompt update|alpha body|Added alpha|Replaces/u.test(row)) {
      assert.equal(row.includes('[copy]'), false, `update row has no copy button: ${row}`)
    }
  }
})
