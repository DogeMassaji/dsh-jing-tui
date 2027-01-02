import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, type TuiMouseEvent, visibleWidth } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { mergeLocalEntries } from '../src/core/transcript/overlay.js'
import { buildStepPlan } from '../src/core/transcript/step-view.js'
import { createStreamDraft } from '../src/core/transcript/stream-draft.js'
import {
  collectLabelCopyCandidates,
  hitTestTranscriptMouse,
  resolveLabelCopyPayload,
  type TranscriptHitRegion,
} from '../src/core/transcript/copy.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { buildBranchRows, buildSessionTree } from '../src/ui/session-tree.js'
import { createTheme } from '../src/ui/theme.js'
import { TranscriptView } from '../src/ui/transcript-view.js'
import { FakeScheduler } from './fake-scheduler.js'
import {
  assistantMessage,
  presented,
  resetFixtureSeq,
  todoWrite,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plainTheme = createTheme('256color', false)
const plain = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line))
const HINT = '[click below to copy]'
const ANY_HINT_PATTERN = /click(?: below)? to copy/u

function hintedRows(lines: readonly string[], hint = HINT): number[] {
  return lines.map((line, row) => (stripTerminalSequences(line).includes(hint) ? row : -1)).filter((row) => row >= 0)
}

function hoverEvent(x: number, y: number): TuiMouseEvent {
  return mouse('move', x, y, 'none')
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

function rowOf(lines: readonly string[], needle: string, from = 0): number {
  const index = lines.findIndex((line, row) => row >= from && stripTerminalSequences(line).includes(needle))
  assert.ok(index >= 0, `missing row ${needle}`)
  return index
}

function settledState() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('build the report'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"echo report"}'))
  state = applySessionEvent(state, toolResult('call-1', 'tool output'))
  state = applySessionEvent(state, assistantMessage('report answer'))
  state = applySessionEvent(
    state,
    presented(1, 'call-present', [
      { path: '/home/me/out/report.md', description: 'Final report' },
      { path: '/tmp/plain.txt' },
    ]),
  )
  state = applySessionEvent(
    state,
    todoWrite([
      { content: 'done task', status: 'completed' },
      { content: 'next task', status: 'in_progress' },
    ]),
  )
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  return state
}

function multiTurnTodoState() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('round a'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(
    state,
    todoWrite([
      { content: 'a-check', status: 'completed' },
      { content: 'a-second', status: 'completed' },
    ]),
  )
  state = applySessionEvent(state, turnEnd('completed', 2_000))

  state = applySessionEvent(state, userMessage('round b'))
  state = applySessionEvent(state, turnStart(3_000))
  state = applySessionEvent(
    state,
    todoWrite([
      { content: 'b-check', status: 'completed' },
      { content: 'b-pending', status: 'pending' },
    ]),
  )
  state = applySessionEvent(state, turnEnd('completed', 4_000))

  state = applySessionEvent(state, userMessage('round c'))
  state = applySessionEvent(state, turnStart(5_000))
  state = applySessionEvent(state, turnEnd('completed', 6_000))

  state = applySessionEvent(state, userMessage('round d'))
  state = applySessionEvent(state, turnStart(7_000))
  state = applySessionEvent(state, todoWrite([{ content: 'd-active', status: 'in_progress' }]))
  state = applySessionEvent(state, turnEnd('completed', 8_000))
  return state
}

function runningTodoState() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('work in progress'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('earlier answer'))
  state = applySessionEvent(
    state,
    todoWrite([
      { content: 'first task', status: 'completed' },
      { content: 'second task', status: 'pending' },
    ]),
  )
  return state
}

function twoTurnHoverState() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('first round'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('first answer'))
  state = applySessionEvent(
    state,
    presented(1, 'call-p1', [{ path: '/home/me/out/first.md', description: 'First report' }]),
  )
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  state = applySessionEvent(state, userMessage('second round'))
  state = applySessionEvent(state, turnStart(3_000))
  state = applySessionEvent(state, assistantMessage('```ts\nconst answer = 1\n```\n\nsecond answer'))
  state = applySessionEvent(
    state,
    presented(2, 'call-p2', [
      { path: '/home/me/out/second.md', description: 'Second report' },
      { path: '/tmp/third.txt' },
    ]),
  )
  state = applySessionEvent(state, turnEnd('completed', 4_000))
  return state
}

function collapsedHoverState() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('build code'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-build', 'bash', '{"command":"echo build"}'))
  state = applySessionEvent(state, toolResult('call-build', 'build output'))
  state = applySessionEvent(state, assistantMessage('Intro\n\n```ts\nconst built = 1\n```'))
  state = applySessionEvent(state, presented(1, 'call-out', [{ path: '/home/me/out/result.md' }]))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  return state
}

test('renders settled deliveries before the todo block and footer, and keeps both visible when steps are collapsed', () => {
  const state = settledState()
  const view = new TranscriptView(i18n, theme, () => 2_500, undefined, undefined, { home: '/home/me' })
  view.setState(state, undefined)
  for (const width of [80, 120]) {
    const lines = view.render(width)
    const text = plain(lines).join('\n')
    assert.match(text, /Show steps \(1\)/u, 'only the tool call counts as a step')
    assert.doesNotMatch(text, /tool output/u)
    const presentedRow = rowOf(lines, 'Presented files (2)')
    const todoRow = rowOf(lines, 'Todo · 1/2 done')
    const footerRow = rowOf(lines, 'Completed in')
    assert.ok(presentedRow < todoRow && todoRow < footerRow, 'presented → todo → footer order')
    assert.match(text, /Presented files \(2\) \[click below to copy\]/u)
    assert.ok((lines[presentedRow] ?? '').includes(theme.accent(HINT)), 'always mode shows the accent hint')
    assert.equal((lines[presentedRow] ?? '').includes('· click to copy'), false, 'the old muted hint is gone')
    assert.match(text, /report\.md · ~\/out\/report\.md — Final report/u)
    assert.match(text, /plain\.txt · \/tmp\/plain\.txt/u)
    assert.match(text, /✓ done task/u)
    assert.match(text, /● next task/u)
    for (const line of lines) assert.ok(visibleWidth(line) <= width)
  }

  const noColor = new TranscriptView(i18n, plainTheme, () => 2_500, undefined, undefined, { home: '/home/me' })
  noColor.setState(state, undefined)
  for (const line of noColor.render(80)) {
    assert.equal(line.includes('\u001b'), false, 'colourless view emits no ANSI')
  }
})

test('puts a running todo after visible content and after the streaming draft, without changing entries', () => {
  const state = runningTodoState()
  assert.equal(state.entries.at(-1)?.kind, 'todo')
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  let lines = view.render(100)
  const text = plain(lines).join('\n')
  assert.ok(rowOf(lines, 'earlier answer') < rowOf(lines, 'Todo · 1/2 done'))
  assert.doesNotMatch(text, /Presented files/u)

  const draft = {
    ...createStreamDraft(),
    attemptId: 'a',
    revision: 1,
    turn: 1,
    step: 1,
    text: 'streaming answer',
    active: true,
    indexes: new Set([0]),
  }
  view.setState(state, draft)
  lines = view.render(100)
  const draftRow = rowOf(lines, 'streaming answer')
  const todoRow = rowOf(lines, 'Todo · 1/2 done')
  assert.ok(draftRow < todoRow, 'the todo block renders after the streaming draft')
  assert.equal(state.entries.at(-1)?.kind, 'todo', 'the view never reorders state entries')
  assert.equal(
    state.entries.some((entry) => entry.kind === 'assistant' && entry.text === 'streaming answer'),
    false,
  )

  view.setState(state, undefined)
  lines = view.render(100)
  assert.ok(rowOf(lines, 'earlier answer') < rowOf(lines, 'Todo · 1/2 done'))

  const localNotice = {
    entry: {
      kind: 'notice' as const,
      key: 'app-notice:1',
      seq: -1,
      level: 'info' as const,
      text: 'local notice',
    },
    afterSeq: state.lastSeq,
  }
  const overlayed = { ...state, entries: mergeLocalEntries(state.entries, [localNotice]) }
  assert.equal(overlayed.entries.at(-1)?.key, 'app-notice:1')
  view.setState(overlayed, undefined)
  lines = view.render(100)
  assert.ok(
    rowOf(lines, 'local notice') < rowOf(lines, 'Todo · 1/2 done'),
    'todo stays at the visible tail over local rows',
  )
  view.setState(overlayed, draft)
  lines = view.render(100)
  assert.ok(rowOf(lines, 'local notice') < rowOf(lines, 'streaming answer'))
  assert.ok(
    rowOf(lines, 'streaming answer') < rowOf(lines, 'Todo · 1/2 done'),
    'todo stays after draft over local rows',
  )
  assert.equal(overlayed.entries.at(-1)?.key, 'app-notice:1', 'the view never reorders state entries')

  assert.deepEqual(view.handleMouse(mouse('click', 0, rowOf(lines, 'Todo · 1/2 done'))), { handled: true })
  lines = view.render(100)
  assert.match(plain(lines).join('\n'), /▸ Todo · 1\/2 done/u)
  assert.equal(view.renderStats.renderedBlocks, 1, 'toggling still re-renders only the todo block')
})

test('Presents are absent while a turn runs and appear in the closing tail after turn/end', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('deliver'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, presented(1, 'call-p', [{ path: '/home/me/out/a.txt' }]))
  state = applySessionEvent(state, todoWrite([{ content: 'task', status: 'pending' }]))
  const view = new TranscriptView(i18n, theme, () => 2_000, undefined, undefined, { home: '/home/me' })
  view.setState(state, undefined)
  let text = plain(view.render(80)).join('\n')
  assert.doesNotMatch(text, /Presented files/u)
  assert.match(text, /Todo · 0\/1 done/u)

  state = applySessionEvent(state, turnEnd('aborted', 2_000))
  view.setState(state, undefined)
  const lines = view.render(80)
  const presentedRow = rowOf(lines, 'Presented files (1)')
  const todoRow = rowOf(lines, 'Todo · 0/1 done')
  const footerRow = rowOf(lines, 'Stopped')
  assert.ok(presentedRow < todoRow && todoRow < footerRow)
  text = plain(lines).join('\n')
  assert.match(text, /a\.txt · ~\/out\/a\.txt/u)
  assert.match(text, /○ task/u)
})

test('persists todo blocks for every calling turn while turns without todo_write stay empty', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(multiTurnTodoState(), undefined)
  const rows = plain(view.render(120))
  const text = rows.join('\n')
  assert.equal(rows.filter((line) => line.includes('Todo ·')).length, 3, 'rounds A, B and D show one block each')
  assert.match(text, /▾ Todo · 2\/2 done · ctrl\+l/u)
  assert.match(text, /▾ Todo · 1\/2 done · ctrl\+l/u)
  assert.match(text, /▾ Todo · 0\/1 done · ctrl\+l/u)
  assert.match(text, /a-check/u)
  assert.match(text, /b-pending/u)
  assert.match(text, /d-active/u)
  assert.ok(rowOf(rows, 'a-check') < rowOf(rows, 'round b'))
  assert.ok(rowOf(rows, 'round b') < rowOf(rows, 'b-pending'))
  assert.ok(rowOf(rows, 'b-pending') < rowOf(rows, 'round c'))
  assert.ok(rowOf(rows, 'round c') < rowOf(rows, 'd-active'))
})

test('a turn that calls todo_write with an empty list still renders its todo header', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('empty plan'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, todoWrite([]))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const text = plain(view.render(100)).join('\n')
  assert.match(text, /▾ Todo · 0\/0 done · ctrl\+l/u)
  assert.equal(plain(view.render(100)).filter((line) => line.includes('Todo ·')).length, 1)
})

test('todo blocks fold individually by click and all together by ctrl+l', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(multiTurnTodoState(), undefined)
  let rows = plain(view.render(120))
  const firstHeader = rowOf(rows, 'Todo · 2/2 done')
  assert.deepEqual(view.handleMouse(mouse('click', 0, firstHeader)), { handled: true })
  rows = plain(view.render(120))
  let text = rows.join('\n')
  assert.match(text, /▸ Todo · 2\/2 done/u)
  assert.match(text, /▾ Todo · 1\/2 done/u)
  assert.match(text, /▾ Todo · 0\/1 done/u)
  assert.doesNotMatch(text, /a-check/u)
  assert.match(text, /b-pending/u)

  assert.equal(view.toggleTodo(), true)
  rows = plain(view.render(120))
  text = rows.join('\n')
  assert.equal(rows.filter((line) => line.includes('▸ Todo ·')).length, 3, 'mixed state collapses every block')
  assert.doesNotMatch(text, /a-check|b-pending|d-active/u)

  assert.equal(view.toggleTodo(), true)
  rows = plain(view.render(120))
  text = rows.join('\n')
  assert.equal(rows.filter((line) => line.includes('▾ Todo ·')).length, 3, 'all collapsed expands every block')
  assert.match(text, /a-check/u)
  assert.match(text, /b-pending/u)
  assert.match(text, /d-active/u)
})

test('clicks toggle the todo header row, re-render only that block, and keep the folded state per key', () => {
  let expands = 0
  const view = new TranscriptView(i18n, theme, () => 2_000, undefined, undefined, {
    home: '/home/me',
    onExpandChange: () => {
      expands += 1
    },
  })
  const state = runningTodoState()
  view.setState(state, undefined)
  let lines = view.render(100)
  let headerRow = rowOf(lines, 'Todo · 1/2 done')
  assert.match(plain(lines).join('\n'), /✓ first task/u)
  assert.match(plain(lines).join('\n'), /○ second task/u)

  assert.deepEqual(view.handleMouse(mouse('click', 0, headerRow)), { handled: true })
  assert.equal(expands, 1)
  lines = view.render(100)
  assert.equal(view.renderStats.renderedBlocks, 1, 'only the todo block re-renders')
  assert.ok(view.renderStats.reusedBlocks >= 2)
  assert.match(plain(lines).join('\n'), /▸ Todo · 1\/2 done/u)
  assert.doesNotMatch(plain(lines).join('\n'), /first task/u)

  headerRow = rowOf(lines, 'Todo · 1/2 done')
  for (const blocked of [
    mouse('click', 5, headerRow, 'right'),
    mouse('drag', 5, headerRow),
    mouse('press', 5, headerRow),
    mouse('wheel', 5, headerRow),
    mouse('click', 5, headerRow, 'left', { shift: true }),
    mouse('click', 5, rowOf(lines, 'earlier answer')),
    mouse('click', 100, headerRow),
  ]) {
    assert.equal(view.handleMouse(blocked), undefined)
  }
  assert.equal(expands, 1)

  assert.deepEqual(view.handleMouse(mouse('click', 99, headerRow)), { handled: true })
  assert.equal(expands, 2)
  lines = view.render(100)
  assert.equal(view.renderStats.renderedBlocks, 1)
  assert.match(plain(lines).join('\n'), /▾ Todo · 1\/2 done/u)
  assert.match(plain(lines).join('\n'), /✓ first task/u)

  const itemRow = rowOf(lines, 'first task')
  assert.equal(view.handleMouse(mouse('click', 3, itemRow)), undefined, 'item rows are not clickable')

  // A new snapshot with the same todo key keeps the folded state.
  view.handleMouse(mouse('click', 0, rowOf(lines, 'Todo · 1/2 done')))
  lines = view.render(100)
  assert.match(plain(lines).join('\n'), /▸ Todo/u)
  const refreshed = applySessionEvent(
    state,
    todoWrite([
      { content: 'replacement one', status: 'pending' },
      { content: 'replacement two', status: 'pending' },
    ]),
  )
  view.setState(refreshed, undefined)
  lines = view.render(100)
  assert.match(plain(lines).join('\n'), /▸ Todo · 0\/2 done/u)
  assert.doesNotMatch(plain(lines).join('\n'), /replacement one/u)

  // A new turn's todo key starts expanded again.
  const next = applySessionEvent(applySessionEvent(refreshed, turnEnd('completed', 2_100)), userMessage('next'))
  const nextTodo = applySessionEvent(next, todoWrite([{ content: 'fresh task', status: 'pending' }]))
  view.setState(nextTodo, undefined)
  lines = view.render(100)
  assert.match(plain(lines).join('\n'), /▾ Todo · 0\/1 done/u)
  assert.match(plain(lines).join('\n'), /fresh task/u)
})

test('toggleTodo toggles the displayed todo block and returns false without one', () => {
  const view = new TranscriptView(i18n, theme)
  assert.equal(view.toggleTodo(), false)
  view.setState(runningTodoState(), undefined)
  assert.equal(view.toggleTodo(), true)
  let lines = view.render(100)
  const collapsed = plain(lines).join('\n')
  assert.match(collapsed, /▸ Todo · 1\/2 done · ctrl\+l/u)
  assert.doesNotMatch(collapsed, /first task/u)

  assert.equal(view.toggleTodo(), true)
  lines = view.render(100)
  const expanded = plain(lines).join('\n')
  assert.match(expanded, /▾ Todo · 1\/2 done · ctrl\+l/u)
  assert.match(expanded, /✓ first task/u)
})

test('reset and dispose clear the temporary todo fold state', () => {
  const view = new TranscriptView(i18n, theme)
  const state = runningTodoState()
  view.setState(state, undefined)
  let lines = view.render(100)
  assert.deepEqual(view.handleMouse(mouse('click', 0, rowOf(lines, 'Todo'))), { handled: true })
  lines = view.render(100)
  assert.match(plain(lines).join('\n'), /▸ Todo/u)

  view.reset()
  lines = view.render(100)
  assert.match(plain(lines).join('\n'), /▾ Todo/u)
  assert.match(plain(lines).join('\n'), /first task/u)

  assert.deepEqual(view.handleMouse(mouse('click', 0, rowOf(lines, 'Todo'))), { handled: true })
  lines = view.render(100)
  assert.match(plain(lines).join('\n'), /▸ Todo/u)
  view.dispose()
  lines = view.render(100)
  assert.match(plain(lines).join('\n'), /▾ Todo/u)
  assert.match(plain(lines).join('\n'), /first task/u)
})

test('clicking a presented file row copies the full path regardless of column, and ignores other rows', () => {
  const copied: string[] = []
  const view = new TranscriptView(i18n, theme, () => 2_500, undefined, undefined, {
    home: '/home/me',
    onCopyPath: (path) => copied.push(path),
  })
  view.setState(settledState(), undefined)
  const lines = view.render(100)
  const firstFileRow = rowOf(lines, 'report.md')
  const secondFileRow = rowOf(lines, 'plain.txt')
  const headerRow = rowOf(lines, 'Presented files (2)')
  assert.equal(view.handleMouse(mouse('click', 5, headerRow)), undefined)
  assert.equal(view.handleMouse(mouse('click', 100, firstFileRow)), undefined)
  for (const blocked of [
    mouse('click', 5, firstFileRow, 'right'),
    mouse('drag', 5, firstFileRow),
    mouse('press', 5, firstFileRow),
    mouse('wheel', 5, firstFileRow),
    mouse('click', 5, firstFileRow, 'left', { alt: true }),
  ]) {
    assert.equal(view.handleMouse(blocked), undefined)
  }
  assert.deepEqual(copied, [])

  assert.deepEqual(view.handleMouse(mouse('click', 2, firstFileRow)), { handled: true }, 'the dash prefix is clickable')
  assert.deepEqual(view.handleMouse(mouse('click', 99, secondFileRow)), { handled: true })
  assert.deepEqual(copied, ['/home/me/out/report.md', '/tmp/plain.txt'])
  assert.match(plain(view.render(100)).join('\n'), /report\.md · ~\/out\/report\.md/u)
})

test('the home option only affects displayed paths, not the copied absolute path', () => {
  const full: string[] = []
  const noHome = new TranscriptView(i18n, theme, () => 2_500, undefined, undefined, {
    onCopyPath: (path) => full.push(path),
  })
  noHome.setState(settledState(), undefined)
  const lines = noHome.render(100)
  assert.match(plain(lines).join('\n'), /report\.md · \/home\/me\/out\/report\.md/u)
  const fileRow = rowOf(lines, 'report.md')
  assert.deepEqual(noHome.handleMouse(mouse('click', 2, fileRow)), { handled: true })
  assert.deepEqual(full, ['/home/me/out/report.md'])
})

test('todo and presented rows stay outside steps, the session tree, branch rows and label copy payloads', () => {
  const state = settledState()
  const todo = state.entries.find((entry) => entry.kind === 'todo')
  const presentedEntry = state.entries.find((entry) => entry.kind === 'presented')
  assert.ok(todo !== undefined && presentedEntry !== undefined)
  const plan = buildStepPlan(state, 'afterTurn', new Set())
  assert.equal(plan.hiddenTools.size, 1)
  assert.equal(plan.summaries.get(1)?.count, 1)
  assert.equal(plan.hiddenTools.has(todo.key), false)
  assert.equal(plan.hiddenThinking.has(presentedEntry.key), false)

  const tree = buildSessionTree(state, new Set([1]), i18n)
  assert.equal(
    tree.some((row) => row.target?.entryKey === todo.key || row.target?.entryKey === presentedEntry.key),
    false,
  )
  assert.doesNotMatch(tree.map((row) => row.text).join('\n'), /done task|report\.md/u)

  const branch = buildBranchRows(state, i18n)
  assert.equal(
    branch.some((row) => row.target?.entryKey === todo.key || row.target?.entryKey === presentedEntry.key),
    false,
  )
  assert.doesNotMatch(branch.map((row) => row.text).join('\n'), /done task|report\.md/u)

  const candidates = collectLabelCopyCandidates(state, plan)
  assert.equal(
    candidates.some((item) => item.labelId === todo.key || item.labelId === presentedEntry.key),
    false,
  )
  assert.equal(resolveLabelCopyPayload(state, plan, todo.key, 'user'), undefined)
  assert.equal(resolveLabelCopyPayload(state, plan, presentedEntry.key, 'assistant'), undefined)
})

test('hit targets for todo headers and file rows require an unmodified left click and copy buttons still win', () => {
  const regions: TranscriptHitRegion[] = [
    { y: 1, xStart: 0, xEnd: 10, target: { kind: 'todo', entryKey: 'todo:1' } },
    { y: 2, xStart: 0, xEnd: 10, target: { kind: 'copyPath', path: '/tmp/a.txt' } },
    {
      y: 3,
      xStart: 0,
      xEnd: 10,
      target: { kind: 'copy', labelId: 'u1', labelKind: 'user', turn: 1 },
    },
    { y: 3, xStart: 0, xEnd: 10, target: { kind: 'copyPath', path: '/tmp/b.txt' } },
  ]
  assert.deepEqual(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 5, y: 1 }), {
    kind: 'todo',
    entryKey: 'todo:1',
  })
  assert.deepEqual(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 9, y: 2 }), {
    kind: 'copyPath',
    path: '/tmp/a.txt',
  })
  assert.equal(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 5, y: 1, shift: true }), undefined)
  assert.equal(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 5, y: 1, alt: true }), undefined)
  assert.equal(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 5, y: 1, ctrl: true }), undefined)
  assert.equal(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 5, y: 3 })?.kind, 'copy')
  assert.equal(hitTestTranscriptMouse(regions, { type: 'drag', button: 'left', x: 5, y: 2 }), undefined)
})

test('hover mode reveals the Presented hint over the header and any file row and hides it after linger', () => {
  const scheduler = new FakeScheduler(1_000)
  let repaints = 0
  const view = new TranscriptView(i18n, theme, () => 2_500, undefined, undefined, {
    home: '/home/me',
    copyButtonMode: 'hover',
    copyHoverKeepMs: 2_000,
    scheduler,
    onHoverChange: () => {
      repaints += 1
    },
  })
  view.setState(twoTurnHoverState(), undefined)
  let lines = view.render(100)
  assert.doesNotMatch(plain(lines).join('\n'), ANY_HINT_PATTERN, 'hover mode starts with every Presented hint hidden')
  const initialLength = lines.length
  let firstHeader = rowOf(lines, 'Presented files (1)')
  let secondHeader = rowOf(lines, 'Presented files (2)')
  const firstFile = rowOf(lines, 'first.md')
  assert.equal(plain(lines)[firstHeader]?.trimEnd(), ' ◆ Presented files (1)')

  assert.deepEqual(view.handleMouse(hoverEvent(2, firstHeader)), { handled: true, render: true })
  lines = view.render(100)
  firstHeader = rowOf(lines, 'Presented files (1)')
  secondHeader = rowOf(lines, 'Presented files (2)')
  assert.deepEqual(hintedRows(lines), [firstHeader])
  assert.ok((lines[firstHeader] ?? '').includes(theme.accent(HINT)), 'the hovered hint uses the accent style')
  assert.equal(plain(lines)[firstHeader]?.trimEnd(), ` ◆ Presented files (1) ${HINT}`)
  assert.equal(plain(lines)[secondHeader]?.includes(HINT), false)
  assert.equal(lines.length, initialLength, 'the hint adds no rows')

  assert.deepEqual(view.handleMouse(hoverEvent(2, firstFile)), { handled: true, render: false })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [firstHeader], 'moving to a file row keeps the same block hint')

  assert.deepEqual(view.handleMouse(hoverEvent(2, 0)), { handled: true, render: false })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [firstHeader], 'leaving keeps the hint during the linger window')
  assert.deepEqual(scheduler.delays, [2_000])
  assert.equal(scheduler.activeCount, 1)
  scheduler.advance(1_999)
  assert.equal(repaints, 0)
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [firstHeader])
  scheduler.advance(1)
  assert.equal(repaints, 1)
  assert.equal(scheduler.activeCount, 0)
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [])
  assert.doesNotMatch(plain(lines).join('\n'), ANY_HINT_PATTERN)

  // Re-entering another Presented block switches immediately, and so does moving to a code block.
  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'second.md'))), { handled: true, render: true })
  lines = view.render(100)
  secondHeader = rowOf(lines, 'Presented files (2)')
  assert.deepEqual(hintedRows(lines), [secondHeader])
  assert.equal(plain(lines)[rowOf(lines, 'Presented files (1)')]?.includes(HINT), false)

  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'const answer = 1'))), { handled: true, render: true })
  lines = view.render(100)
  const codeStart = rowOf(lines, '```ts')
  assert.deepEqual(hintedRows(lines), [codeStart], 'switching to a code block hides the Presented hint immediately')
  assert.match(plain(lines)[codeStart]?.trimEnd() ?? '', /```ts \[click below to copy\]$/u)
  assert.equal(plain(lines)[secondHeader]?.includes(HINT), false)

  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'first.md'))), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [rowOf(lines, 'Presented files (1)')])
  assert.equal(plain(lines)[rowOf(lines, '```ts')]?.includes(HINT), false)

  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'third.txt'))), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [rowOf(lines, 'Presented files (2)')])
})

test('Presented clearHover follows the linger window and keepMs <= 0 hides immediately', () => {
  const scheduler = new FakeScheduler(1_000)
  let repaints = 0
  const view = new TranscriptView(i18n, theme, () => 2_500, undefined, undefined, {
    home: '/home/me',
    copyButtonMode: 'hover',
    copyHoverKeepMs: 2_000,
    scheduler,
    onHoverChange: () => {
      repaints += 1
    },
  })
  view.setState(settledState(), undefined)
  let lines = view.render(100)
  assert.doesNotMatch(plain(lines).join('\n'), ANY_HINT_PATTERN)
  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'report.md'))), { handled: true, render: true })
  lines = view.render(100)
  const header = rowOf(lines, 'Presented files (2)')
  assert.deepEqual(hintedRows(lines), [header])
  view.clearHover()
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [header], 'clearHover keeps the hint during the linger window')
  assert.deepEqual(scheduler.delays, [2_000])
  scheduler.advance(2_000)
  assert.equal(repaints, 1)
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [])

  for (const keepMs of [0, -50]) {
    const immediate = new TranscriptView(i18n, theme, () => 2_500, undefined, undefined, {
      home: '/home/me',
      copyButtonMode: 'hover',
      copyHoverKeepMs: keepMs,
      scheduler: new FakeScheduler(1_000),
    })
    immediate.setState(settledState(), undefined)
    let immediateLines = immediate.render(100)
    assert.deepEqual(immediate.handleMouse(hoverEvent(2, rowOf(immediateLines, 'report.md'))), {
      handled: true,
      render: true,
    })
    immediateLines = immediate.render(100)
    assert.deepEqual(hintedRows(immediateLines), [rowOf(immediateLines, 'Presented files (2)')])
    assert.deepEqual(immediate.handleMouse(hoverEvent(2, 0)), { handled: true, render: true })
    immediateLines = immediate.render(100)
    assert.deepEqual(hintedRows(immediateLines), [], `keepMs ${keepMs} hides immediately on leave`)
    assert.deepEqual(immediate.handleMouse(hoverEvent(2, rowOf(immediateLines, 'report.md'))), {
      handled: true,
      render: true,
    })
    immediate.clearHover()
    immediateLines = immediate.render(100)
    assert.deepEqual(hintedRows(immediateLines), [], `clearHover hides immediately when keepMs is ${keepMs}`)
  }
})

test('hover-mode Presented clicks copy hidden rows and hover regions stay aligned across cache and resize', () => {
  const copied: string[] = []
  const view = new TranscriptView(i18n, theme, () => 2_500, undefined, undefined, {
    home: '/home/me',
    copyButtonMode: 'hover',
    copyHoverKeepMs: 0,
    scheduler: new FakeScheduler(1_000),
    onCopyPath: (path) => copied.push(path),
  })
  view.setState(settledState(), undefined)
  let lines = view.render(100)
  assert.doesNotMatch(plain(lines).join('\n'), ANY_HINT_PATTERN)
  const headerRow = rowOf(lines, 'Presented files (2)')
  const reportRow = rowOf(lines, 'report.md')
  const plainRow = rowOf(lines, 'plain.txt')
  assert.deepEqual(view.handleMouse(mouse('click', 2, reportRow)), { handled: true })
  assert.deepEqual(view.handleMouse(mouse('click', 99, plainRow)), { handled: true })
  assert.deepEqual(copied, ['/home/me/out/report.md', '/tmp/plain.txt'])
  assert.equal(
    view.handleMouse(mouse('click', 2, headerRow)),
    undefined,
    'clicking the Presented header copies nothing',
  )
  assert.equal(view.handleMouse(mouse('click', 99, headerRow)), undefined)
  assert.deepEqual(copied, ['/home/me/out/report.md', '/tmp/plain.txt'])

  assert.deepEqual(view.handleMouse(hoverEvent(2, headerRow)), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [rowOf(lines, 'Presented files (2)')])
  const cached = view.render(100)
  assert.equal(view.renderStats.renderedBlocks, 0, 'a stable hovered render reuses cached blocks')
  assert.deepEqual(hintedRows(cached), [rowOf(cached, 'Presented files (2)')])
  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'report.md'))), { handled: true, render: false })
  assert.deepEqual(view.handleMouse(hoverEvent(2, 0)), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [])

  for (const width of [64, 48]) {
    lines = view.render(width)
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `visible width ${visibleWidth(line)} > ${width}`)
    const currentFile = rowOf(lines, 'report.md')
    assert.deepEqual(view.handleMouse(hoverEvent(2, currentFile)), { handled: true, render: true })
    lines = view.render(width)
    for (const line of lines) assert.ok(visibleWidth(line) <= width)
    const currentHeader = rowOf(lines, 'Presented files (2)')
    assert.deepEqual(hintedRows(lines), [currentHeader], `the hint follows the current header at width ${width}`)
    assert.equal(plain(lines)[currentHeader]?.trimEnd(), ` ◆ Presented files (2) ${HINT}`)
    assert.deepEqual(view.handleMouse(hoverEvent(2, 0)), { handled: true, render: true })
    lines = view.render(width)
    assert.deepEqual(hintedRows(lines), [])
  }

  lines = view.render(30)
  for (const line of lines) assert.ok(visibleWidth(line) <= 30)
  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'report.md'))), { handled: true, render: true })
  lines = view.render(30)
  for (const line of lines) assert.ok(visibleWidth(line) <= 30)
  const narrowHeader = rowOf(lines, 'Presented files (2)')
  assert.equal(plain(lines)[narrowHeader]?.includes(HINT), false, 'the narrow header truncates the hint')
  assert.ok(plain(lines)[narrowHeader]?.includes('Presented files (2)'))
})

test('hover regions stay aligned with shared Assistant labels and collapsed step summaries', () => {
  const view = new TranscriptView(i18n, theme, () => 2_500, undefined, undefined, {
    home: '/home/me',
    copyButtonMode: 'hover',
    copyHoverKeepMs: 0,
    scheduler: new FakeScheduler(1_000),
  })
  view.setState(collapsedHoverState(), undefined)
  let lines = view.render(100)
  const text = plain(lines).join('\n')
  assert.match(text, /Show steps \(1\)/u)
  assert.equal(
    lines.filter((line) => stripTerminalSequences(line).trim().startsWith('Assistant')).length,
    1,
    'one shared Assistant label covers the adjacent outputs',
  )
  assert.doesNotMatch(text, ANY_HINT_PATTERN)

  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'const built = 1'))), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [rowOf(lines, '```ts')])
  assert.equal(plain(lines)[rowOf(lines, 'Presented files (1)')]?.includes(HINT), false)

  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'result.md'))), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [rowOf(lines, 'Presented files (1)')])
  assert.equal(plain(lines)[rowOf(lines, '```ts')]?.includes(HINT), false)

  assert.deepEqual(view.handleMouse(hoverEvent(2, 0)), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [])
  assert.equal(view.toggleTurnSteps(1), true)
  lines = view.render(100)
  assert.match(plain(lines).join('\n'), /Hide steps \(1\)/u)
  assert.doesNotMatch(plain(lines).join('\n'), ANY_HINT_PATTERN)

  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'result.md'))), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [rowOf(lines, 'Presented files (1)')])
  assert.deepEqual(view.handleMouse(hoverEvent(2, rowOf(lines, 'const built = 1'))), { handled: true, render: true })
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [rowOf(lines, '```ts')])
  assert.match(plain(lines).join('\n'), /Assistant\s+.*?\[copy\]/u)
})

test('always mode keeps Presented hints visible regardless of pointer movement', () => {
  const view = new TranscriptView(i18n, theme, () => 2_500, undefined, undefined, {
    home: '/home/me',
    copyButtonMode: 'always',
  })
  view.setState(settledState(), undefined)
  let lines = view.render(100)
  const header = rowOf(lines, 'Presented files (2)')
  assert.deepEqual(hintedRows(lines), [header])
  assert.ok((lines[header] ?? '').includes(theme.accent(HINT)))
  for (const needle of ['report.md', 'plain.txt']) {
    view.handleMouse(hoverEvent(2, rowOf(lines, needle)))
    lines = view.render(100)
    assert.deepEqual(hintedRows(lines), [rowOf(lines, 'Presented files (2)')])
  }
  view.handleMouse(hoverEvent(2, 0))
  lines = view.render(100)
  assert.deepEqual(hintedRows(lines), [rowOf(lines, 'Presented files (2)')])
})
