import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, type TuiMouseEvent, visibleWidth } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { hitTestTranscriptMouse, type LabelCopyPayload, type TranscriptHitRegion } from '../src/core/transcript/copy.js'
import { createStreamDraft } from '../src/core/transcript/stream-draft.js'
import type { TranscriptState } from '../src/core/transcript/types.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { defaultCopyButtonMode } from '../src/ui/mouse-mode.js'
import { createTheme } from '../src/ui/theme.js'
import { TranscriptView } from '../src/ui/transcript-view.js'
import { FakeScheduler } from './fake-scheduler.js'
import {
  assistantMessage,
  presented,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plainTheme = createTheme('256color', false)
const plainLine = (line: string): string => stripTerminalSequences(line).trimEnd()
const plainText = (lines: readonly string[]): string => lines.map(plainLine).join('\n')
const HINT = '[click below to copy]'
const OLD_HINT = '· click to copy'

function assistantState(text: string, thinking = ''): TranscriptState {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('question'))
  state = applySessionEvent(state, assistantMessage(text, thinking))
  return state
}

function copyView(themeChoice = theme): { view: TranscriptView; copied: string[] } {
  const copied: string[] = []
  const view = new TranscriptView(i18n, themeChoice, Date.now, undefined, undefined, {
    onCopyCode: (text) => copied.push(text),
  })
  return { view, copied }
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

function moveEvent(x: number, y: number): TuiMouseEvent {
  return mouse('move', x, y, 'none')
}

function hintedRows(lines: readonly string[], hint = HINT): number[] {
  return lines.map((line, row) => (stripTerminalSequences(line).includes(hint) ? row : -1)).filter((row) => row >= 0)
}

function hoverCodeView(
  options: {
    keepMs?: number
    scheduler?: FakeScheduler
    onHoverChange?: () => void
    onCopyCode?: (text: string) => void
  } = {},
): TranscriptView {
  return new TranscriptView(i18n, theme, Date.now, undefined, undefined, {
    copyButtonMode: 'hover',
    copyHoverKeepMs: options.keepMs ?? 2_000,
    scheduler: options.scheduler,
    onHoverChange: options.onHoverChange,
    onCopyCode: options.onCopyCode,
  })
}

function rowOf(lines: readonly string[], needle: string, from = 0): number {
  const index = lines.findIndex((line, row) => row >= from && stripTerminalSequences(line).includes(needle))
  assert.ok(index >= 0, `missing row ${needle}`)
  return index
}

function endFenceRow(lines: readonly string[], start: number): number {
  for (let row = start + 1; row < lines.length; row += 1) {
    if (plainLine(lines[row] ?? '').trim() === '```') return row
  }
  assert.fail('missing closing fence row')
}

function fenceRowBefore(lines: readonly string[], row: number): number {
  for (let candidate = row - 1; candidate >= 0; candidate -= 1) {
    if (plainLine(lines[candidate] ?? '').includes('```')) return candidate
  }
  assert.fail(`missing opening fence before row ${row}`)
}

function closingFenceRow(lines: readonly string[], start: number): number {
  for (let row = start + 1; row < lines.length; row += 1) {
    if (
      plainLine(lines[row] ?? '')
        .trimEnd()
        .endsWith('```')
    )
      return row
  }
  assert.fail('missing closing fence row')
}

function collapsedStepsState(): TranscriptState {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run the tools'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('```ts\nconst a = 1\n```'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"one"}'))
  state = applySessionEvent(state, toolResult('call-1', 'hidden output'))
  state = applySessionEvent(state, assistantMessage('```ts\nconst b = 2\n```'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  return state
}

function twoCodeBlocksState(): TranscriptState {
  return assistantState(
    [
      'intro',
      '',
      '```ts',
      'const first = 1',
      '```',
      '',
      'middle',
      '',
      '```js',
      'const second = 2',
      '```',
      '',
      'outro',
    ].join('\n'),
  )
}

test('assistant fenced code blocks show a hint on the opening fence line only', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(assistantState('```ts\nconst x = 1\n  y\n```'), undefined)
  const lines = view.render(80)
  const start = rowOf(lines, '```ts')
  assert.match(plainLine(lines[start] ?? ''), /```ts \[click below to copy\]$/u)
  assert.equal(plainLine(lines[start + 1] ?? ''), '   const x = 1')
  assert.equal(plainLine(lines[start + 2] ?? ''), '     y')
  assert.equal(plainLine(lines[start + 3] ?? ''), ' ```')
  assert.equal(endFenceRow(lines, start), start + 3, 'the hint adds no extra rows')
  for (const row of [start + 1, start + 2, start + 3]) {
    assert.doesNotMatch(plainLine(lines[row] ?? ''), /click(?: below)? to copy/u)
  }

  const plainSourceView = new TranscriptView(i18n, theme)
  plainSourceView.setState(assistantState('```\nplain code\n```'), undefined)
  const plainSourceLines = plainSourceView.render(80)
  const plainSourceStart = rowOf(plainSourceLines, '```')
  assert.match(plainLine(plainSourceLines[plainSourceStart] ?? ''), /``` \[click below to copy\]$/u)
})

test('shows hints for diff and tilde fenced blocks', () => {
  for (const [body, expectedCode] of [
    ['```diff\n- old line\n+ new line\n```', '- old line\n+ new line'],
    ['~~~js\nconst t = 1\n~~~', 'const t = 1'],
  ] as const) {
    const { view, copied } = copyView()
    view.setState(assistantState(body), undefined)
    const lines = view.render(80)
    const start = rowOf(lines, '```')
    assert.ok(plainLine(lines[start] ?? '').includes(HINT))
    const codeRow = rowOf(lines, expectedCode.split('\n')[0] ?? '')
    assert.deepEqual(view.handleMouse(mouse('click', 2, codeRow)), { handled: true })
    assert.deepEqual(copied, [expectedCode])
  }
})

test('styles the hint with accent and keeps colourless output ANSI-free and readable', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(assistantState('```ts\nconst x = 1\n```'), undefined)
  const lines = view.render(80)
  const start = rowOf(lines, '```ts')
  assert.ok((lines[start] ?? '').includes(theme.accent(HINT)), 'the hint uses the accent theme style')
  assert.ok((lines[start] ?? '').includes(` ${theme.accent(HINT)}`), 'a plain space separates fence and hint')
  assert.equal((lines[start] ?? '').includes(OLD_HINT), false, 'the old muted hint is gone')
  assert.equal((lines[start] ?? '').includes(theme.muted(HINT)), false, 'the hint is not muted')
  const codeRow = rowOf(lines, 'const x = 1')
  assert.ok((lines[codeRow] ?? '').includes('\u001b['), 'code highlighting is preserved')
  assert.ok(plainLine(lines[codeRow] ?? '').includes('const x = 1'))

  const plainView = new TranscriptView(i18n, plainTheme)
  plainView.setState(assistantState('```ts\nconst x = 1\n```'), undefined)
  const plainLines = plainView.render(80)
  for (const line of plainLines) assert.equal(line.includes('\u001b'), false, 'colourless output has no ANSI')
  const plainStart = rowOf(plainLines, '```ts')
  assert.ok(plainLine(plainLines[plainStart] ?? '').includes(`\`\`\`ts ${HINT}`))
})

test('keeps hint-bearing code blocks width-bounded at 80, 120 and narrow widths', () => {
  for (const width of [120, 80, 40, 20]) {
    const view = new TranscriptView(i18n, theme)
    view.setState(assistantState('```ts\nconst x = 1\n  y\n```'), undefined)
    const lines = view.render(width)
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
    const start = rowOf(lines, '```ts')
    const end = endFenceRow(lines, start)
    assert.equal(end - start, 3, `code block rows stayed intact at ${width}`)
    assert.match(plainLine(lines[start] ?? ''), /```ts/u)
    assert.equal(plainLine(lines[start] ?? '').includes(OLD_HINT), false, `no old muted hint at ${width}`)
    if (width >= 80) assert.match(plainLine(lines[start] ?? ''), /```ts \[click below to copy\]$/u)
    else if (width < 40)
      assert.equal(
        plainLine(lines[start] ?? '').includes('click below to copy'),
        false,
        'the hint is truncated or omitted at narrow widths',
      )
  }
})

test('user message fenced code blocks have no hint and no copy hit', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('```ts\nconst userCode = 1\n```'))
  state = applySessionEvent(state, assistantMessage('done'))
  const { view, copied } = copyView()
  view.setState(state, undefined)
  const lines = view.render(80)
  const start = rowOf(lines, '```ts')
  const end = endFenceRow(lines, start)
  assert.doesNotMatch(lines.map(plainLine).join('\n'), /click(?: below)? to copy/u)
  for (const row of [start, rowOf(lines, 'const userCode = 1'), end]) {
    assert.equal(view.handleMouse(mouse('click', 2, row)), undefined)
  }
  assert.deepEqual(copied, [])
})

test('thinking block fenced code has no hint and no copy hit', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('answer', '```ts\nconst hiddenCode = 1\n```'))
  const { view, copied } = copyView()
  view.setThinkingExpanded(true)
  view.setState(state, undefined)
  const lines = view.render(80)
  assert.match(plainLine(lines[rowOf(lines, 'hiddenCode')] ?? ''), /hiddenCode/u)
  assert.doesNotMatch(lines.map(plainLine).join('\n'), /click(?: below)? to copy/u)
  const start = rowOf(lines, '```ts')
  const end = endFenceRow(lines, start)
  for (const row of [start, rowOf(lines, 'hiddenCode'), end]) {
    assert.equal(view.handleMouse(mouse('click', 2, row)), undefined)
  }
  assert.deepEqual(copied, [])
})

test('indented code blocks have no hint and no copy hit', () => {
  const { view, copied } = copyView()
  view.setState(assistantState('    const indented = 1\n    second = 2'), undefined)
  const lines = view.render(80)
  assert.doesNotMatch(lines.map(plainLine).join('\n'), /click(?: below)? to copy/u)
  const row = rowOf(lines, 'indented')
  assert.equal(view.handleMouse(mouse('click', 4, row)), undefined)
  assert.deepEqual(copied, [])
})

test('clicking any row and column of an assistant code block copies its code', () => {
  const { view, copied } = copyView()
  view.setState(assistantState('```ts\nconst x = 1\n  y\n```'), undefined)
  const lines = view.render(80)
  const start = rowOf(lines, '```ts')
  const code = rowOf(lines, 'const x = 1')
  const end = endFenceRow(lines, start)
  for (const row of [start, code, end]) {
    for (const x of [0, 79]) {
      assert.deepEqual(view.handleMouse(mouse('click', x, row)), { handled: true })
    }
  }
  assert.equal(copied.length, 6)
  for (const text of copied) assert.equal(text, 'const x = 1\n  y')
})

test('each fenced code block in one assistant body copies its own code', () => {
  const { view, copied } = copyView()
  view.setState(
    assistantState('intro\n\n```ts\nconst a = 1\n```\n\nmiddle\n\n```js\nconst b = 2\n```\n\noutro'),
    undefined,
  )
  const lines = view.render(80)
  const firstStart = rowOf(lines, '```ts')
  const secondStart = rowOf(lines, '```js')
  assert.ok(plainLine(lines[firstStart] ?? '').includes(HINT))
  assert.ok(plainLine(lines[secondStart] ?? '').includes(HINT))
  const firstCode = rowOf(lines, 'const a = 1')
  const secondCode = rowOf(lines, 'const b = 2')
  const clickAndExpect = (row: number, expected: string): void => {
    assert.deepEqual(view.handleMouse(mouse('click', 3, row)), { handled: true })
    assert.equal(copied.at(-1), expected)
  }
  clickAndExpect(firstStart, 'const a = 1')
  clickAndExpect(firstCode, 'const a = 1')
  clickAndExpect(endFenceRow(lines, firstStart), 'const a = 1')
  clickAndExpect(secondStart, 'const b = 2')
  clickAndExpect(secondCode, 'const b = 2')
  clickAndExpect(endFenceRow(lines, secondStart), 'const b = 2')
})

test('clicks outside the code block do not trigger onCopyCode', () => {
  const { view, copied } = copyView()
  view.setState(assistantState('before\n\n```ts\nconst x = 1\n```\n\nafter'), undefined)
  const lines = view.render(80)
  const start = rowOf(lines, '```ts')
  const textRow = rowOf(lines, 'before')
  const afterRow = rowOf(lines, 'after')
  const labelRow = rowOf(lines, 'Assistant')
  const copyColumn = plainLine(lines[labelRow] ?? '').indexOf('[copy]')
  assert.ok(copyColumn >= 0)
  const gap = start - 1
  assert.equal(plainLine(lines[gap] ?? ''), '')
  for (const [x, y] of [
    [2, textRow],
    [2, gap],
    [2, afterRow],
    [0, labelRow],
    [copyColumn, labelRow],
  ] as const) {
    view.handleMouse(mouse('click', x, y))
  }
  assert.deepEqual(copied, [])
})

test('non-left, modified, drag, press and wheel events do not trigger onCopyCode', () => {
  const { view, copied } = copyView()
  view.setState(assistantState('```ts\nconst x = 1\n```'), undefined)
  const lines = view.render(80)
  const start = rowOf(lines, '```ts')
  const code = rowOf(lines, 'const x = 1')
  const blocked = [
    mouse('click', 2, start, 'right'),
    mouse('click', 2, start, 'left', { shift: true }),
    mouse('click', 2, start, 'left', { alt: true }),
    mouse('click', 2, start, 'left', { ctrl: true }),
    mouse('drag', 2, code),
    mouse('press', 2, code),
    mouse('wheel', 2, code),
    mouse('click', 100, code),
  ]
  for (const event of blocked) assert.equal(view.handleMouse(event), undefined)
  assert.deepEqual(copied, [])
})

test('copies raw code with tabs, indentation, CRLF normalization and control sanitisation', () => {
  const cases: readonly { readonly body: string; readonly needle: string; readonly expected: string }[] = [
    {
      body: '```ts\n\tconst a = 1\n  two spaces\n```',
      needle: 'const a = 1',
      expected: '\tconst a = 1\n  two spaces',
    },
    {
      body: '```ts\r\nconst a = 1\r\nconst b = 2\r\n```',
      needle: 'const a = 1',
      expected: 'const a = 1\nconst b = 2',
    },
    {
      body: '```ts\n esc\u001b[31mred\u001b[0m\u0007bell\n```',
      needle: 'escred',
      expected: ' escred bell',
    },
  ]
  for (const { body, needle, expected } of cases) {
    const { view, copied } = copyView()
    view.setState(assistantState(body), undefined)
    const lines = view.render(80)
    const row = rowOf(lines, needle)
    assert.deepEqual(view.handleMouse(mouse('click', 0, row)), { handled: true })
    assert.deepEqual(copied, [expected])
    assert.equal(copied[0]?.endsWith('\n'), false, 'no trailing newline is appended')
  }
})

test('empty and whitespace-only code blocks never invoke onCopyCode', () => {
  for (const body of ['```\n```', '```\n   \n```']) {
    const { view, copied } = copyView()
    view.setState(assistantState(body), undefined)
    const lines = view.render(80)
    const start = rowOf(lines, '```')
    const end = endFenceRow(lines, start)
    for (let row = start; row <= end; row += 1) {
      view.handleMouse(mouse('click', 2, row))
    }
    assert.deepEqual(copied, [])
  }
})

test('LaTeX blocks with fence-like lines do not hide the real fenced code block hint or copy', () => {
  const variants = [
    { label: 'bracket LaTeX', latex: ['\\[', '```js', 'const hidden = 1', '```', '\\]'].join('\n') },
    { label: 'dollar LaTeX', latex: ['$$', '```js', 'const hidden = 1', '```', '$$'].join('\n') },
  ] as const
  for (const { label, latex } of variants) {
    const { view, copied } = copyView()
    const body = [latex, '', '```js', 'const visible = 2', '```'].join('\n')
    view.setState(assistantState(body), undefined)
    const lines = view.render(80)
    const hiddenFence = rowOf(lines, '```js')
    const hiddenCode = rowOf(lines, 'const hidden = 1')
    const visibleCode = rowOf(lines, 'const visible = 2')
    const start = fenceRowBefore(lines, visibleCode)
    const end = closingFenceRow(lines, start)
    assert.ok(hiddenFence < start, `${label}: the hidden LaTeX fence precedes the real block`)
    assert.ok(hiddenCode < start, `${label}: the hidden LaTeX code precedes the real block`)
    assert.match(
      plainLine(lines[start] ?? ''),
      /```js \[click below to copy\]$/u,
      `${label}: real fence shows the hint`,
    )
    const hintedRows = lines.map((line, row) => (plainLine(line).includes(HINT) ? row : -1)).filter((row) => row >= 0)
    assert.deepEqual(hintedRows, [start], `${label}: only the real opening fence shows the hint`)
    assert.equal(plainLine(lines[hiddenFence] ?? '').includes(HINT), false)
    assert.equal(plainLine(lines[hiddenCode] ?? '').includes(HINT), false)

    const rows = [start, visibleCode, end]
    for (const row of rows) {
      assert.deepEqual(
        view.handleMouse(mouse('click', 2, row)),
        { handled: true },
        `${label}: row ${row} handles click`,
      )
    }
    assert.deepEqual(copied, ['const visible = 2', 'const visible = 2', 'const visible = 2'], label)
  }
})

test('forged legacy code-block markers stay on the visible opening fence and copy visible sanitised code', () => {
  const forgedMarker = '\x1b]9999;jing-code-block\x07'
  const body = [
    '\\[',
    '```js',
    'const hidden = 1',
    '```',
    '\\]',
    '',
    '```',
    `const first = '${forgedMarker}'`,
    `const second = '${forgedMarker}'`,
    '```',
  ].join('\n')
  const { view, copied } = copyView()
  view.setState(assistantState(body), undefined)
  const lines = view.render(80)
  const firstCode = rowOf(lines, 'const first =')
  const secondCode = rowOf(lines, 'const second =')
  const start = fenceRowBefore(lines, firstCode)
  const end = closingFenceRow(lines, start)
  assert.match(plainLine(lines[start] ?? ''), /``` \[click below to copy\]$/u)
  const hintedRows = lines.map((line, row) => (plainLine(line).includes(HINT) ? row : -1)).filter((row) => row >= 0)
  assert.deepEqual(hintedRows, [start], 'the hint appears only on the real opening fence row')
  assert.equal(plainLine(lines[firstCode] ?? '').trim(), "const first = ''")
  assert.equal(plainLine(lines[secondCode] ?? '').trim(), "const second = ''")
  assert.equal(plainLine(lines[end] ?? '').includes(HINT), false)

  const expectedCode = "const first = ''\nconst second = ''"
  for (const row of [start, firstCode, end]) {
    assert.deepEqual(view.handleMouse(mouse('click', 2, row)), { handled: true }, `row ${row} handles click`)
  }
  assert.deepEqual(copied, [expectedCode, expectedCode, expectedCode])
  for (const text of copied) {
    assert.equal(text.includes('hidden'), false, 'the hidden LaTeX code is never copied')
    assert.equal(text.includes('\u001b'), false, 'the copied payload has no escape sequence')
    assert.equal(text.includes('\u0007'), false, 'the copied payload has no control terminator')
    assert.equal(text.includes('jing-code-block'), false, 'the copied payload has no marker text')
  }
})

test('normalises lone CR line endings to LF when copying code', () => {
  const { view, copied } = copyView()
  view.setState(assistantState('```ts\rconst a = 1\rconst b = 2\r```'), undefined)
  const lines = view.render(80)
  const start = rowOf(lines, '```ts')
  const codeRow = rowOf(lines, 'const a = 1')
  const end = closingFenceRow(lines, start)
  assert.match(plainLine(lines[start] ?? ''), /```ts \[click below to copy\]$/u)
  for (const row of [start, codeRow, end]) {
    assert.deepEqual(view.handleMouse(mouse('click', 2, row)), { handled: true }, `row ${row} handles click`)
  }
  const expected = 'const a = 1\nconst b = 2'
  assert.deepEqual(copied, [expected, expected, expected])
})

test('fenced code nested in a blockquote copies pure code without the quote prefix', () => {
  const { view, copied } = copyView()
  view.setState(assistantState(['> ```ts', '> \tconst q = 1', '>   more', '> ```'].join('\n')), undefined)
  const lines = view.render(80)
  const codeRow = rowOf(lines, 'const q = 1')
  const start = fenceRowBefore(lines, codeRow)
  const end = closingFenceRow(lines, start)
  assert.match(plainLine(lines[start] ?? ''), /```ts \[click below to copy\]$/u)
  assert.ok(plainLine(lines[start] ?? '').includes('│'), 'the code block renders inside a blockquote')
  for (const row of [start, codeRow, end]) {
    assert.deepEqual(view.handleMouse(mouse('click', 2, row)), { handled: true }, `row ${row} handles click`)
  }
  const expected = '\tconst q = 1\n  more'
  assert.deepEqual(copied, [expected, expected, expected])
  for (const text of copied) {
    assert.equal(text.includes('│'), false, 'the quote prefix is excluded from the copied payload')
  }
})

test('fenced code nested in a list item copies pure code without list indentation', () => {
  const { view, copied } = copyView()
  view.setState(assistantState(['- item', '', '  ```ts', '  \tconst l = 1', '    more', '  ```'].join('\n')), undefined)
  const lines = view.render(80)
  const codeRow = rowOf(lines, 'const l = 1')
  const start = fenceRowBefore(lines, codeRow)
  const end = closingFenceRow(lines, start)
  assert.match(plainLine(lines[start] ?? ''), /```ts \[click below to copy\]$/u)
  for (const row of [start, codeRow, end]) {
    assert.deepEqual(view.handleMouse(mouse('click', 2, row)), { handled: true }, `row ${row} handles click`)
  }
  const expected = '\tconst l = 1\n  more'
  assert.deepEqual(copied, [expected, expected, expected])
  for (const text of copied) {
    assert.equal(text.startsWith('- '), false, 'the list marker is excluded from the copied payload')
  }
})

test('streaming draft code blocks show the hint and copy the latest draft snapshot', () => {
  const state = emptyTranscriptState()
  const draft = {
    ...createStreamDraft(),
    attemptId: 'a',
    revision: 1,
    turn: 1,
    step: 1,
    text: '```ts\nconst first = 1\n```',
    active: true,
    indexes: new Set([0]),
  }
  const { view, copied } = copyView()
  view.setState(state, draft)
  let lines = view.render(80)
  const start = rowOf(lines, '```ts')
  assert.match(plainLine(lines[start] ?? ''), /```ts \[click below to copy\]$/u)
  const codeRow = rowOf(lines, 'const first = 1')
  assert.deepEqual(view.handleMouse(mouse('click', 2, codeRow)), { handled: true })
  assert.deepEqual(copied, ['const first = 1'])

  const updated = {
    ...draft,
    revision: 2,
    text: '```ts\nconst first = 1\nconst second = 2\n```',
    indexes: new Set([0, 1]),
  }
  view.setState(state, updated)
  lines = view.render(80)
  const updatedStart = rowOf(lines, '```ts')
  assert.match(plainLine(lines[updatedStart] ?? ''), /```ts \[click below to copy\]$/u)
  const rows = [
    updatedStart,
    rowOf(lines, 'const first = 1'),
    rowOf(lines, 'const second = 2'),
    endFenceRow(lines, updatedStart),
  ]
  for (const row of rows) {
    assert.deepEqual(view.handleMouse(mouse('click', 4, row)), { handled: true })
  }
  assert.equal(copied.length, 1 + rows.length)
  for (const text of copied.slice(1)) assert.equal(text, 'const first = 1\nconst second = 2')
})

test('code block hits stay aligned with shared labels, step summaries and cached renders', () => {
  const { view, copied } = copyView()
  view.setState(collapsedStepsState(), undefined)
  const lines = view.render(80)
  const text = lines.map(plainLine).join('\n')
  assert.match(text, /Show steps \(1\) · ctrl\+e/u)
  assert.equal(
    lines.filter((line) => plainLine(line).trim().startsWith('Assistant')).length,
    1,
    'one shared Assistant label covers adjacent outputs',
  )
  assert.ok(plainLine(lines[rowOf(lines, '```ts')] ?? '').includes(HINT))
  const first = rowOf(lines, 'const a = 1')
  const second = rowOf(lines, 'const b = 2')
  assert.deepEqual(view.handleMouse(mouse('click', 2, first)), { handled: true })
  assert.deepEqual(view.handleMouse(mouse('click', 2, second)), { handled: true })
  assert.deepEqual(copied, ['const a = 1', 'const b = 2'])

  const cachedLines = view.render(80)
  assert.equal(view.renderStats.renderedBlocks, 0, 'the second render reuses cached blocks')
  const cachedFirst = rowOf(cachedLines, 'const a = 1')
  const cachedSecond = rowOf(cachedLines, 'const b = 2')
  assert.deepEqual(view.handleMouse(mouse('click', 78, cachedFirst)), { handled: true })
  assert.deepEqual(view.handleMouse(mouse('click', 78, cachedSecond)), { handled: true })
  assert.deepEqual(copied, ['const a = 1', 'const b = 2', 'const a = 1', 'const b = 2'])
})

test('code block hit regions re-align after a width change wraps the code rows', () => {
  const code = "const longValue = 'alpha beta gamma delta epsilon zeta eta'"
  const { view, copied } = copyView()
  view.setState(assistantState(`\`\`\`ts\n${code}\n\`\`\``), undefined)
  const wide = view.render(80)
  const wideStart = rowOf(wide, '```ts')
  assert.equal(endFenceRow(wide, wideStart) - wideStart, 2, 'the code fits on one row at width 80')
  const narrowLines = view.render(32)
  for (const line of narrowLines) assert.ok(visibleWidth(line) <= 32)
  const narrowStart = rowOf(narrowLines, '```ts')
  const narrowEnd = endFenceRow(narrowLines, narrowStart)
  assert.ok(narrowEnd - narrowStart > 2, 'the code wraps into extra rows at width 32')
  assert.ok(plainLine(narrowLines[narrowStart] ?? '').includes(HINT))
  const rows = Array.from({ length: narrowEnd - narrowStart + 1 }, (_, offset) => narrowStart + offset)
  for (const row of rows) {
    for (const x of [0, 31]) {
      assert.deepEqual(view.handleMouse(mouse('click', x, row)), { handled: true })
    }
  }
  assert.equal(copied.length, rows.length * 2)
  for (const text of copied) assert.equal(text, code)
})

test('Assistant label copy keeps the full source and presented paths keep copying beside code blocks', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('build report'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('```ts\nconst file = "report.md"\n```'))
  state = applySessionEvent(state, presented(1, 'call-present', [{ path: '/home/me/out/report.md' }]))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const labels: LabelCopyPayload[] = []
  const paths: string[] = []
  const copied: string[] = []
  const view = new TranscriptView(
    i18n,
    theme,
    () => 2_500,
    undefined,
    (payload) => labels.push(payload),
    {
      home: '/home/me',
      onCopyPath: (path) => paths.push(path),
      onCopyCode: (text) => copied.push(text),
    },
  )
  view.setState(state, undefined)
  const lines = view.render(80)
  const labelRow = rowOf(lines, 'Assistant')
  const copyColumn = plainLine(lines[labelRow] ?? '').indexOf('[copy]')
  assert.ok(copyColumn >= 0)
  assert.deepEqual(view.handleMouse(mouse('click', copyColumn, labelRow)), { handled: true })
  assert.deepEqual(
    labels.map((payload) => payload.text),
    ['```ts\nconst file = "report.md"\n```'],
  )
  assert.deepEqual(copied, [])

  const presentedRow = rowOf(lines, '~/out/report.md')
  assert.deepEqual(view.handleMouse(mouse('click', 2, presentedRow)), { handled: true })
  assert.deepEqual(paths, ['/home/me/out/report.md'])
  assert.deepEqual(copied, [])

  const codeRow = rowOf(lines, 'const file')
  assert.deepEqual(view.handleMouse(mouse('click', 2, codeRow)), { handled: true })
  assert.deepEqual(copied, ['const file = "report.md"'])
})

test('copy labels take priority over copyCode targets and copyCode requires an unmodified left click', () => {
  const regions: TranscriptHitRegion[] = [
    { y: 1, xStart: 0, xEnd: 10, target: { kind: 'copyCode', text: 'const x = 1' } },
    { y: 2, xStart: 0, xEnd: 10, target: { kind: 'copyCode', text: 'const x = 1' } },
    {
      y: 2,
      xStart: 0,
      xEnd: 10,
      target: { kind: 'copy', labelId: 'a1', labelKind: 'assistant', turn: 1 },
    },
    { y: 3, xStart: 0, xEnd: 10, target: { kind: 'copyPath', path: '/tmp/a.txt' } },
  ]
  assert.deepEqual(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 5, y: 1 }), {
    kind: 'copyCode',
    text: 'const x = 1',
  })
  assert.equal(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 5, y: 2 })?.kind, 'copy')
  assert.deepEqual(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 5, y: 3 }), {
    kind: 'copyPath',
    path: '/tmp/a.txt',
  })
  for (const event of [
    { type: 'click', button: 'right', x: 5, y: 1 },
    { type: 'click', button: 'left', x: 5, y: 1, shift: true },
    { type: 'click', button: 'left', x: 5, y: 1, alt: true },
    { type: 'click', button: 'left', x: 5, y: 1, ctrl: true },
    { type: 'drag', button: 'left', x: 5, y: 1 },
    { type: 'press', button: 'left', x: 5, y: 1 },
    { type: 'wheel', button: 'left', x: 5, y: 1 },
  ]) {
    assert.equal(hitTestTranscriptMouse(regions, event), undefined)
  }
})

test('hover mode hides code hints until the pointer enters a block and switches immediately', () => {
  const scheduler = new FakeScheduler(1_000)
  let repaints = 0
  const view = hoverCodeView({
    scheduler,
    onHoverChange: () => {
      repaints += 1
    },
  })
  view.setState(twoCodeBlocksState(), undefined)
  let lines = view.render(100)
  assert.doesNotMatch(plainText(lines), /click(?: below)? to copy/u, 'hover mode starts with every code hint hidden')
  let firstStart = rowOf(lines, '```ts')
  let secondStart = rowOf(lines, '```js')
  assert.equal(plainLine(lines[firstStart] ?? ''), ' ```ts')
  assert.equal(plainLine(lines[secondStart] ?? ''), ' ```js')

  assert.deepEqual(view.handleMouse(moveEvent(2, firstStart)), { handled: true, render: true })
  lines = view.render(100)
  firstStart = rowOf(lines, '```ts')
  secondStart = rowOf(lines, '```js')
  assert.deepEqual(hintedRows(lines), [firstStart])
  assert.equal(plainLine(lines[firstStart] ?? ''), ` \`\`\`ts ${HINT}`)
  assert.equal(plainLine(lines[secondStart] ?? ''), ' ```js')
  assert.match(
    plainText(lines),
    /Assistant\s+.*?\[copy\]/u,
    'the Assistant label copy stays visible over the code block',
  )
  assert.ok(view.renderStats.renderedBlocks < view.renderStats.blocks, 'hovering repaints only the affected content')
  assert.ok(view.renderStats.reusedBlocks > 0)

  const codeRow = rowOf(lines, 'const first = 1')
  const endRow = endFenceRow(lines, firstStart)
  for (const row of [codeRow, endRow, firstStart]) {
    assert.deepEqual(
      view.handleMouse(moveEvent(2, row)),
      { handled: true, render: false },
      `moving inside row ${row} does not repaint`,
    )
    lines = view.render(100)
    assert.deepEqual(hintedRows(lines), [firstStart])
  }

  assert.deepEqual(view.handleMouse(moveEvent(2, secondStart)), { handled: true, render: true })
  lines = view.render(100)
  firstStart = rowOf(lines, '```ts')
  secondStart = rowOf(lines, '```js')
  assert.deepEqual(hintedRows(lines), [secondStart], 'moving to the second block hides the first immediately')
  assert.equal(plainLine(lines[firstStart] ?? ''), ' ```ts')
  assert.equal(plainLine(lines[secondStart] ?? ''), ` \`\`\`js ${HINT}`)

  assert.deepEqual(view.handleMouse(moveEvent(2, rowOf(lines, 'const second = 2'))), {
    handled: true,
    render: false,
  })
  assert.deepEqual(view.handleMouse(moveEvent(2, 0)), { handled: true, render: false })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [secondStart], 'leaving keeps the hint during the linger window')
  assert.deepEqual(scheduler.delays, [2_000])
  assert.equal(scheduler.activeCount, 1)
  scheduler.advance(1_999)
  assert.equal(repaints, 0)
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [secondStart])
  scheduler.advance(1)
  assert.equal(repaints, 1)
  assert.equal(scheduler.activeCount, 0)
  lines = view.render(100)
  assert.equal(plainLine(lines[secondStart] ?? ''), ' ```js')
  assert.doesNotMatch(plainText(lines), /\[copy\]/u, 'the label copy hides with the same linger timer')
})

test('hover mode cancels the code hint linger timer when re-entering a block', () => {
  const scheduler = new FakeScheduler(1_000)
  let repaints = 0
  const view = hoverCodeView({
    scheduler,
    keepMs: 2_000,
    onHoverChange: () => {
      repaints += 1
    },
  })
  view.setState(twoCodeBlocksState(), undefined)
  let lines = view.render(100)
  const firstStart = rowOf(lines, '```ts')
  assert.deepEqual(view.handleMouse(moveEvent(2, firstStart)), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [firstStart])
  assert.deepEqual(view.handleMouse(moveEvent(2, 0)), { handled: true, render: false })
  assert.equal(scheduler.activeCount, 1)
  scheduler.advance(1_000)
  assert.equal(repaints, 0)

  const reenter = view.handleMouse(moveEvent(2, rowOf(lines, 'const first = 1')))
  assert.equal(reenter?.handled, true)
  assert.equal(scheduler.activeCount, 0, 're-entering cancels the pending hide timer')
  scheduler.advance(5_000)
  assert.equal(repaints, 0, 'the cancelled linger never fires')
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [firstStart])
  assert.match(plainText(lines), /Assistant\s+.*?\[copy\]/u)
})

test('hover mode hides code hints immediately when copyHoverKeepMs is zero or negative', () => {
  for (const keepMs of [0, -50]) {
    const scheduler = new FakeScheduler(1_000)
    const view = hoverCodeView({ scheduler, keepMs })
    view.setState(twoCodeBlocksState(), undefined)
    let lines = view.render(100)
    const firstStart = rowOf(lines, '```ts')
    assert.deepEqual(view.handleMouse(moveEvent(2, firstStart)), { handled: true, render: true })
    lines = view.render(100)
    assert.deepEqual(hintedRows(lines), [firstStart])
    assert.deepEqual(view.handleMouse(moveEvent(2, 0)), { handled: true, render: true })
    lines = view.render(100)
    assert.deepEqual(hintedRows(lines), [], `keepMs ${keepMs} hides immediately on leave`)
    assert.equal(scheduler.activeCount, 0)
    assert.doesNotMatch(plainText(lines), /\[copy\]/u)
  }
})

test('clearHover delays code hint hiding like the Assistant label', () => {
  const scheduler = new FakeScheduler(1_000)
  let repaints = 0
  const view = hoverCodeView({
    scheduler,
    keepMs: 2_000,
    onHoverChange: () => {
      repaints += 1
    },
  })
  view.setState(twoCodeBlocksState(), undefined)
  let lines = view.render(100)
  const firstStart = rowOf(lines, '```ts')
  assert.deepEqual(view.handleMouse(moveEvent(2, firstStart)), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [firstStart])
  view.clearHover()
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [firstStart], 'clearHover keeps the hint during the linger window')
  assert.deepEqual(scheduler.delays, [2_000])
  scheduler.advance(2_000)
  assert.equal(repaints, 1)
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [])
  assert.doesNotMatch(plainText(lines), /\[copy\]/u)

  const immediate = hoverCodeView({ scheduler: new FakeScheduler(1_000), keepMs: 0 })
  immediate.setState(twoCodeBlocksState(), undefined)
  let immediateLines = immediate.render(100)
  const immediateStart = rowOf(immediateLines, '```ts')
  assert.deepEqual(immediate.handleMouse(moveEvent(2, immediateStart)), { handled: true, render: true })
  immediateLines = immediate.render(100)
  assert.deepEqual(hintedRows(immediateLines), [immediateStart])
  immediate.clearHover()
  immediateLines = immediate.render(100)
  assert.deepEqual(hintedRows(immediateLines), [], 'clearHover hides immediately when keepMs is zero')
})

test('hovering any row of a wrapped code block reveals only its opening fence hint', () => {
  const code = "const longValue = 'alpha beta gamma delta epsilon zeta eta'"
  const copied: string[] = []
  const view = hoverCodeView({
    scheduler: new FakeScheduler(1_000),
    keepMs: 0,
    onCopyCode: (text) => copied.push(text),
  })
  view.setState(assistantState(`before\n\n\`\`\`ts\n${code}\n\`\`\`\n\nafter`), undefined)
  let lines = view.render(32)
  assert.doesNotMatch(plainText(lines), /click(?: below)? to copy/u)
  const start = rowOf(lines, '```ts')
  const end = endFenceRow(lines, start)
  assert.ok(end - start > 2, 'the code wraps into continuation rows at width 32')
  const rows = Array.from({ length: end - start + 1 }, (_, offset) => start + offset)
  for (const [index, row] of rows.entries()) {
    if (index > 0) {
      assert.deepEqual(view.handleMouse(moveEvent(2, 0)), { handled: true, render: true })
      lines = view.render(32)
      assert.deepEqual(hintedRows(lines), [])
      assert.equal(rowOf(lines, '```ts'), start)
    }
    assert.deepEqual(view.handleMouse(moveEvent(2, row)), { handled: true, render: true }, `row ${row} is hoverable`)
    lines = view.render(32)
    assert.deepEqual(hintedRows(lines), [start], `row ${row} reveals the opening fence hint`)
  }
  assert.deepEqual(view.handleMouse(moveEvent(2, 0)), { handled: true, render: true })
  lines = view.render(32)
  assert.deepEqual(hintedRows(lines), [])
  for (const needle of ['before', 'after']) {
    const row = rowOf(lines, needle)
    view.handleMouse(moveEvent(2, row))
    lines = view.render(32)
    assert.deepEqual(hintedRows(lines), [], `hovering the ${needle} text does not reveal code hints`)
    assert.deepEqual(view.handleMouse(moveEvent(2, 0)), { handled: true, render: true })
    lines = view.render(32)
  }
})

test('hover mode keeps hidden-state code, empty-block and Assistant label copy behavior', () => {
  const copied: string[] = []
  const labels: LabelCopyPayload[] = []
  const view = new TranscriptView(i18n, theme, Date.now, undefined, (payload) => labels.push(payload), {
    copyButtonMode: 'hover',
    copyHoverKeepMs: 0,
    scheduler: new FakeScheduler(1_000),
    onCopyCode: (text) => copied.push(text),
  })
  const source = [
    'intro',
    '',
    '```ts',
    'const first = 1',
    '```',
    '',
    'middle',
    '',
    '```js',
    'const second = 2',
    '```',
    '',
    'outro',
  ].join('\n')
  view.setState(assistantState(source), undefined)
  let lines = view.render(100)
  assert.doesNotMatch(plainText(lines), /click(?: below)? to copy/u)
  assert.doesNotMatch(plainText(lines), /\[copy\]/u)
  const firstCode = rowOf(lines, 'const first = 1')
  const secondFenceStart = rowOf(lines, '```js')
  const secondEnd = endFenceRow(lines, secondFenceStart)
  assert.deepEqual(view.handleMouse(mouse('click', 2, firstCode)), { handled: true })
  assert.deepEqual(view.handleMouse(mouse('click', 2, secondEnd)), { handled: true })
  assert.deepEqual(copied, ['const first = 1', 'const second = 2'])
  assert.equal(view.handleMouse(mouse('click', 2, rowOf(lines, 'intro'))), undefined)
  assert.equal(view.handleMouse(mouse('click', 2, rowOf(lines, 'middle'))), undefined)
  assert.deepEqual(copied, ['const first = 1', 'const second = 2'])

  // Hovering prose (not a code block) reveals only the Assistant [copy] label.
  assert.deepEqual(view.handleMouse(moveEvent(2, rowOf(lines, 'intro'))), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [], 'hovering prose keeps code hints hidden')
  let copyRow = lines.findIndex((line) => plainLine(line).includes('Assistant') && plainLine(line).includes('[copy]'))
  assert.ok(copyRow >= 0)
  assert.deepEqual(view.handleMouse(mouse('click', plainLine(lines[copyRow] ?? '').indexOf('[copy]'), copyRow)), {
    handled: true,
  })
  assert.equal(labels.length, 1)
  assert.equal(labels[0]?.text, source)

  // Hovering a code block shows both hints and keeps the label copy clickable.
  const firstStart = rowOf(lines, '```ts')
  assert.deepEqual(view.handleMouse(moveEvent(2, firstStart)), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [firstStart])
  copyRow = lines.findIndex((line) => plainLine(line).includes('Assistant') && plainLine(line).includes('[copy]'))
  assert.ok(copyRow >= 0)
  assert.deepEqual(view.handleMouse(mouse('click', plainLine(lines[copyRow] ?? '').indexOf('[copy]'), copyRow)), {
    handled: true,
  })
  assert.equal(labels.length, 2)
  assert.equal(labels[1]?.text, source)

  for (const body of ['```\n```', '```\n   \n```']) {
    const emptyCopied: string[] = []
    const emptyView = hoverCodeView({
      scheduler: new FakeScheduler(1_000),
      keepMs: 0,
      onCopyCode: (text) => emptyCopied.push(text),
    })
    emptyView.setState(assistantState(body), undefined)
    let emptyLines = emptyView.render(80)
    assert.doesNotMatch(plainText(emptyLines), /click(?: below)? to copy/u)
    const start = rowOf(emptyLines, '```')
    const end = endFenceRow(emptyLines, start)
    for (let row = start; row <= end; row += 1) {
      emptyView.handleMouse(mouse('click', 2, row))
    }
    emptyView.handleMouse(moveEvent(2, start))
    emptyLines = emptyView.render(80)
    assert.deepEqual(hintedRows(emptyLines), [rowOf(emptyLines, '```')], 'empty blocks still show the hover hint')
    for (let row = start; row <= end; row += 1) {
      emptyView.handleMouse(mouse('click', 2, row))
    }
    assert.deepEqual(emptyCopied, [])
  }
})

test('always mode and tmux/zellij/screen fallbacks keep code hints visible', () => {
  const fallbackModes = [
    defaultCopyButtonMode({ TERM: 'tmux-256color' }),
    defaultCopyButtonMode({ TERM: 'screen-256color' }),
    defaultCopyButtonMode({ TERM: 'xterm-256color', ZELLIJ: '0' }),
  ]
  assert.deepEqual(fallbackModes, ['always', 'always', 'always'])
  const views = [
    new TranscriptView(i18n, theme),
    new TranscriptView(i18n, theme, Date.now, undefined, undefined, { copyButtonMode: 'always' }),
    ...fallbackModes.map(
      (copyButtonMode) => new TranscriptView(i18n, theme, Date.now, undefined, undefined, { copyButtonMode }),
    ),
  ]
  for (const view of views) {
    view.setState(assistantState('```ts\nconst x = 1\n```'), undefined)
    let lines = view.render(80)
    let start = rowOf(lines, '```ts')
    assert.ok((lines[start] ?? '').includes(theme.accent(HINT)), 'the hint is always shown in accent style')
    view.handleMouse(moveEvent(2, 0))
    lines = view.render(80)
    start = rowOf(lines, '```ts')
    assert.deepEqual(hintedRows(lines), [start], 'always mode keeps the hint after pointer movement')
  }
})

test('hover code hints stay aligned with collapsed steps, caches and resized wrapped rows', () => {
  const scheduler = new FakeScheduler(1_000)
  const view = hoverCodeView({ scheduler, keepMs: 0 })
  view.setState(collapsedStepsState(), undefined)
  let lines = view.render(100)
  assert.doesNotMatch(plainText(lines), /click(?: below)? to copy/u)
  assert.equal(
    lines.filter((line) => plainLine(line).trim().startsWith('Assistant')).length,
    1,
    'one shared Assistant label covers adjacent outputs',
  )
  assert.match(plainText(lines), /Show steps \(1\)/u)
  const firstCode = rowOf(lines, 'const a = 1')
  const secondCode = rowOf(lines, 'const b = 2')
  assert.deepEqual(view.handleMouse(moveEvent(2, firstCode)), { handled: true, render: true })
  lines = view.render(100)
  let firstStart = rowOf(lines, '```ts')
  let secondStart = rowOf(lines, '```ts', firstStart + 1)
  assert.deepEqual(hintedRows(lines), [firstStart])
  assert.ok(view.renderStats.renderedBlocks < view.renderStats.blocks, 'only the affected content repaints')
  assert.ok(view.renderStats.reusedBlocks > 0)
  const cached = view.render(100)
  assert.equal(view.renderStats.renderedBlocks, 0, 'a stable hovered render reuses cached blocks')
  assert.deepEqual(hintedRows(cached), [firstStart])

  assert.deepEqual(view.handleMouse(moveEvent(2, secondCode)), { handled: true, render: true })
  lines = view.render(100)
  firstStart = rowOf(lines, '```ts')
  secondStart = rowOf(lines, '```ts', firstStart + 1)
  assert.deepEqual(hintedRows(lines), [secondStart], 'the first hint disappears without residue')
  assert.equal(plainLine(lines[firstStart] ?? ''), ' ```ts')

  // Revealing collapsed tool rows shifts every code block; hover regions follow the new rows.
  assert.deepEqual(view.handleMouse(moveEvent(2, 0)), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [])
  assert.equal(view.toggleTurnSteps(1), true)
  lines = view.render(100)
  assert.match(plainText(lines), /Hide steps \(1\)/u)
  assert.doesNotMatch(plainText(lines), /click(?: below)? to copy/u)
  const shiftedSecondCode = rowOf(lines, 'const b = 2')
  assert.deepEqual(view.handleMouse(moveEvent(2, shiftedSecondCode)), { handled: true, render: true })
  lines = view.render(100)
  firstStart = rowOf(lines, '```ts')
  secondStart = rowOf(lines, '```ts', firstStart + 1)
  assert.deepEqual(hintedRows(lines), [secondStart])

  const resizable = hoverCodeView({ scheduler: new FakeScheduler(1_000), keepMs: 0 })
  const longCode = "const longValue = 'alpha beta gamma delta epsilon zeta eta'"
  resizable.setState(assistantState(`before\n\n\`\`\`ts\n${longCode}\n\`\`\`\n\nafter`), undefined)
  let resized = resizable.render(100)
  assert.doesNotMatch(plainText(resized), /click(?: below)? to copy/u)
  const wideStart = rowOf(resized, '```ts')
  assert.equal(endFenceRow(resized, wideStart) - wideStart, 2, 'the code fits on one row at width 100')
  resized = resizable.render(32)
  for (const line of resized) assert.ok(visibleWidth(line) <= 32)
  let narrowStart = rowOf(resized, '```ts')
  const narrowEnd = endFenceRow(resized, narrowStart)
  assert.ok(narrowEnd - narrowStart > 2, 'the code wraps after resize')
  assert.deepEqual(resizable.handleMouse(moveEvent(2, narrowStart + 1)), { handled: true, render: true })
  resized = resizable.render(32)
  narrowStart = rowOf(resized, '```ts')
  assert.deepEqual(hintedRows(resized), [narrowStart], 'hover region tracks the resized wrapped block')

  assert.deepEqual(resizable.handleMouse(moveEvent(2, 0)), { handled: true, render: true })
  resized = resizable.render(32)
  assert.deepEqual(hintedRows(resized), [])
  const beforeLength = resized.length
  assert.deepEqual(resizable.handleMouse(moveEvent(2, rowOf(resized, 'alpha'))), { handled: true, render: true })
  resized = resizable.render(32)
  narrowStart = rowOf(resized, '```ts')
  assert.deepEqual(hintedRows(resized), [narrowStart])
  assert.equal(resized.length, beforeLength, 'showing the hint adds no rows')
  assert.equal(
    plainLine(resized[narrowStart] ?? '').split(HINT).length - 1,
    1,
    'the hint is not duplicated after re-entry',
  )

  resizable.handleMouse(moveEvent(2, 0))
  resizable.render(100)
  resized = resizable.render(100)
  narrowStart = rowOf(resized, '```ts')
  assert.equal(endFenceRow(resized, narrowStart) - narrowStart, 2)
  assert.deepEqual(resizable.handleMouse(moveEvent(2, rowOf(resized, 'alpha'))), { handled: true, render: true })
  resized = resizable.render(100)
  assert.deepEqual(hintedRows(resized), [rowOf(resized, '```ts')])
})
