import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import type { TreeTarget } from '../src/ui/session-tree.js'
import { SessionTreeModal } from '../src/ui/session-tree-modal.js'
import { createTheme } from '../src/ui/theme.js'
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
const plain = (lines: readonly string[]): string => lines.map((line) => stripTerminalSequences(line)).join('\n')

/** Visible column where `needle` begins on one stripped row. */
function contentColumn(line: string, needle: string): number {
  const index = line.indexOf(needle)
  assert.ok(index >= 0, `missing "${needle}" in ${line}`)
  return visibleWidth(line.slice(0, index))
}

function settledTurn() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('', 'reasoning'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, event('assistant/attempt', { turn: 1, step: 2, stream: [] }))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

function create(state = settledTurn(), onJump?: (target: TreeTarget) => void): SessionTreeModal {
  return new SessionTreeModal({
    state,
    i18n,
    theme,
    maxRows: () => 16,
    onJump: onJump ?? (() => {}),
    onCancel: () => {},
  })
}

function createBranch(
  state = settledTurn(),
  onBranch?: (row: { kind: string; seq?: number }) => void,
  onCancel: () => void = () => {},
): SessionTreeModal {
  return new SessionTreeModal({
    state,
    i18n,
    theme,
    mode: 'branch',
    maxRows: () => 16,
    onBranch: onBranch === undefined ? undefined : (row) => onBranch(row),
    onCancel,
  })
}

test('renders user and assistant by default and expands the user group with right', () => {
  const modal = create()
  const collapsed = plain(modal.render(80))
  assert.match(collapsed, /❯ ▸ user\s+run tests/u)
  assert.match(collapsed, /assistant\s+done/u)
  assert.doesNotMatch(collapsed, /npm test/u)

  modal.handleInput('\u001b[C')
  const expanded = plain(modal.render(80))
  assert.match(expanded, /❯ ▾ user\s+run tests/u)
  assert.match(expanded, /thinking\s+reasoning/u)
  assert.match(expanded, /bash\s+command="npm test"/u)
  assert.match(expanded, /notice/u)
  assert.match(expanded, /assistant\s+done/u)

  modal.handleInput('\u001b[D')
  assert.doesNotMatch(plain(modal.render(80)), /npm test/u)
})

test('right enters the first child, left returns to the parent, Enter jumps', () => {
  const targets: TreeTarget[] = []
  const modal = create(settledTurn(), (target) => targets.push(target))
  modal.handleInput('\u001b[C')
  modal.handleInput('\u001b[C')
  assert.match(plain(modal.render(80)), /❯\s+thinking/u)
  modal.handleInput('\r')
  assert.equal(targets.length, 1)
  assert.equal(targets[0]?.part, 'thinking')

  modal.handleInput('\u001b[D')
  assert.match(plain(modal.render(80)), /❯ ▾ user/u)
  for (let step = 0; step < 4; step += 1) modal.handleInput('\u001b[B')
  assert.match(plain(modal.render(80)), /❯\s+assistant/u)
  modal.handleInput('\r')
  assert.equal(targets[1]?.part, 'text')
})

test('tree rows share one content column across depth 0 and depth 1', () => {
  const modal = create()
  modal.handleInput('\u001b[C')
  for (const width of [80, 120]) {
    const lines = plain(modal.render(width)).split('\n')
    const columns = [
      contentColumn(lines.find((line) => line.includes('run tests')) ?? '', 'run tests'),
      contentColumn(lines.find((line) => line.includes('reasoning')) ?? '', 'reasoning'),
      contentColumn(lines.find((line) => line.includes('command=')) ?? '', 'command='),
      contentColumn(lines.find((line) => line.includes('assistant')) ?? '', 'done'),
    ]
    assert.equal(
      new Set(columns).size,
      1,
      `width ${width}: content columns differ (${columns.join(',')})\n${lines.join('\n')}`,
    )
  }
})

test('selection keeps the label and content columns unchanged', () => {
  const modal = create()
  const snapshot = (): {
    userLabel: number
    userContent: number
    assistantLabel: number
    assistantContent: number
    userCursor: number
    assistantCursor: number
  } => {
    const lines = plain(modal.render(80)).split('\n')
    const user = lines.find((line) => line.includes('run tests')) ?? ''
    const assistant = lines.find((line) => line.includes('assistant')) ?? ''
    return {
      userLabel: contentColumn(user, 'user'),
      userContent: contentColumn(user, 'run tests'),
      assistantLabel: contentColumn(assistant, 'assistant'),
      assistantContent: contentColumn(assistant, 'done'),
      userCursor: user.indexOf('❯'),
      assistantCursor: assistant.indexOf('❯'),
    }
  }
  const before = snapshot()
  assert.ok(before.userCursor >= 0, 'the latest user row starts selected')
  assert.equal(before.assistantCursor, -1)
  modal.handleInput('\u001b[B')
  const after = snapshot()
  assert.ok(after.assistantCursor >= 0, 'the assistant row is selected now')
  assert.equal(after.userCursor, -1)
  assert.equal(after.userLabel, before.userLabel)
  assert.equal(after.userContent, before.userContent)
  assert.equal(after.assistantLabel, before.assistantLabel)
  assert.equal(after.assistantContent, before.assistantContent)
})

test('long tool labels truncate with an ellipsis and keep the content column', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-1', 'mcp__very_long_tool_name', '{"command":"echo hi"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const modal = create(state)
  modal.handleInput('\u001b[C')
  const lines = plain(modal.render(80)).split('\n')
  const toolLine = lines.find((line) => line.includes('mcp__very…'))
  assert.ok(toolLine !== undefined, lines.join('\n'))
  assert.match(toolLine, /mcp__very…\s+command="echo hi"/u)
  const userLine = lines.find((line) => line.includes('run')) ?? ''
  assert.equal(contentColumn(toolLine, 'command='), contentColumn(userLine, 'run'))
})

test('scrolling a windowed tree never shifts the content column', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  for (let turn = 0; turn < 12; turn += 1) {
    state = applySessionEvent(state, userMessage(`question ${turn + 1}`))
    state = applySessionEvent(state, turnStart(1_000 + turn * 10))
    state = applySessionEvent(state, assistantMessage(`answer ${turn + 1}`))
    state = applySessionEvent(state, turnEnd('completed', 2_000 + turn * 10))
  }
  const modal = new SessionTreeModal({
    state,
    i18n,
    theme,
    maxRows: () => 10,
    onJump: () => {},
    onCancel: () => {},
  })
  const column = (): number => {
    const lines = plain(modal.render(80)).split('\n')
    return contentColumn(lines.find((line) => line.includes('answer')) ?? '', 'answer')
  }
  const first = column()
  for (let step = 0; step < 8; step += 1) modal.handleInput('\u001b[A')
  assert.equal(column(), first)
})

test('CJK labels align by display width inside the modal and stay bounded', () => {
  const cjk = new I18n({ ...en, 'modal.tree.user': '助手', 'modal.tree.assistant': '模型回答' })
  const modal = new SessionTreeModal({
    state: settledTurn(),
    i18n: cjk,
    theme,
    mode: 'branch',
    maxRows: () => 16,
    onBranch: () => {},
    onCancel: () => {},
  })
  const lines = plain(modal.render(80)).split('\n')
  const userLine = lines.find((line) => line.includes('助手'))
  const assistantLine = lines.find((line) => line.includes('模型回答'))
  assert.ok(userLine !== undefined && assistantLine !== undefined, lines.join('\n'))
  assert.equal(contentColumn(userLine, 'run tests'), contentColumn(assistantLine, 'done'))
  for (const line of modal.render(80)) assert.ok(visibleWidth(line) <= 80)
})

test('aligned rows stay inside 30, 80 and 120 columns without trailing spaces', () => {
  const modal = create()
  modal.handleInput('\u001b[C')
  for (const width of [30, 80, 120]) {
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `${width}: ${visibleWidth(line)} ${line}`)
      if (line !== ' ') {
        assert.equal(
          stripTerminalSequences(line),
          stripTerminalSequences(line).replace(/\s+$/u, ''),
          `width ${width}: trailing whitespace`,
        )
      }
    }
  }
})

test('tree keeps SGR from row content in selected and unselected rows', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('\u001b[31mred\u001b[0m prompt'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('plain answer'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const modal = create(state)
  assert.ok(modal.render(80).join('\n').includes('\u001b[31mred\u001b[0m'), 'selected row keeps SGR')
  modal.handleInput('\u001b[B')
  assert.ok(modal.render(80).join('\n').includes('\u001b[31mred\u001b[0m'), 'unselected row keeps SGR')
})

test('muted rows stay weak unless selected', () => {
  const modal = create()
  modal.handleInput('\u001b[C')
  const rows = modal.render(80)
  const toolRow = rows.find((line) => stripTerminalSequences(line).includes('bash'))
  assert.ok(toolRow !== undefined)
  assert.match(toolRow, /\u001b\[38;5;67m/u, 'muted tool row')
  assert.doesNotMatch(toolRow, /\u001b\[1m/u, 'unselected tool row is not bold')

  modal.handleInput('\u001b[C')
  modal.handleInput('\u001b[B')
  const selected = modal.render(80).find((line) => /❯\s+bash/u.test(stripTerminalSequences(line)))
  assert.ok(selected !== undefined)
  assert.match(selected, /\u001b\[1m/u, 'selected muted row takes the accent focus')
})

test('windows long trees and keeps the cursor visible', () => {
  let state = emptyTranscriptState()
  resetFixtureSeq()
  for (let turn = 0; turn < 20; turn += 1) {
    state = applySessionEvent(state, userMessage(`task ${turn + 1}`))
    state = applySessionEvent(state, turnStart(1_000 + turn * 10))
    state = applySessionEvent(state, assistantMessage(`answer ${turn + 1}`))
    state = applySessionEvent(state, turnEnd('completed', 2_000 + turn * 10))
  }
  const modal = new SessionTreeModal({
    state,
    i18n,
    theme,
    maxRows: () => 10,
    onJump: () => {},
    onCancel: () => {},
  })
  const lines = modal.render(80)
  assert.ok(lines.length <= 10, `tree modal used ${lines.length} rows`)
  assert.match(plain(lines), /❯ .*task 20/u)
  assert.match(plain(lines), /\(\d+\/40\)/u)
  for (const line of lines) assert.ok(visibleWidth(line) <= 80)
})

test('empty state and narrow widths stay bounded', () => {
  const modal = new SessionTreeModal({
    state: undefined,
    i18n,
    theme,
    maxRows: () => 10,
    onJump: () => {},
    onCancel: () => {},
  })
  assert.match(plain(modal.render(80)), /No messages in this session\./u)
  for (const width of [30, 80, 120]) {
    const lines = modal.render(width)
    assert.ok(lines.length <= 10, `${width}: ${lines.length}`)
    for (const line of lines) assert.ok(visibleWidth(line) <= width)
  }
})

test('tree row roles, selected whole-row style, pager and hints follow the style rules', () => {
  const modal = create()
  modal.handleInput('\u001b[C')
  const rawRows = modal.render(80)
  const selected = rawRows.find((line) => stripTerminalSequences(line).includes('run tests')) ?? ''
  const selectedPlain = stripTerminalSequences(selected).slice(1)
  assert.match(selectedPlain, /^❯ ▾ user +run tests$/u)
  assert.ok(selected.includes(theme.selected(selectedPlain)), 'the selected tree row is one selected span')
  assert.equal(selected.includes('\u001b[7m'), false)
  assert.equal(selected.includes('\u001b[48;'), false)

  const assistant = rawRows.find((line) => stripTerminalSequences(line).includes('assistant')) ?? ''
  assert.ok(assistant.includes(theme.muted('assistant ')), 'the label column is muted')
  assert.ok(assistant.includes(theme.text('done')), 'unselected assistant content uses theme.text')
  const thinking = rawRows.find((line) => stripTerminalSequences(line).includes('thinking')) ?? ''
  const thinkingPlain = stripTerminalSequences(thinking).slice(1)
  assert.ok(thinking.includes(theme.muted(thinkingPlain)), 'thinking rows are muted as a whole')

  for (let step = 0; step < 4; step += 1) modal.handleInput('\u001b[B')
  const afterMove = modal.render(80)
  const userUnselected = afterMove.find((line) => stripTerminalSequences(line).includes('run tests')) ?? ''
  assert.ok(userUnselected.includes(theme.text('run tests')), 'unselected user content uses theme.text')
  const assistantSelected = afterMove.find((line) => stripTerminalSequences(line).includes('assistant')) ?? ''
  assert.ok(
    assistantSelected.includes(theme.selected(stripTerminalSequences(assistantSelected).slice(1))),
    'the selected assistant row is one selected span',
  )

  const treeText = plain(modal.render(80))
  assert.match(treeText, /↑\/↓ move · → expand · ← collapse · enter jump · esc close/u)

  // Windowed tree pager uses the shared weak two-space format.
  const windowed = new SessionTreeModal({
    state: settledTurn(),
    i18n,
    theme,
    maxRows: () => 8,
    onJump: () => {},
    onCancel: () => {},
  })
  windowed.handleInput('\u001b[C')
  const pagerLine = windowed.render(80).find((line) => stripTerminalSequences(line).includes('(')) ?? ''
  const pagerPlain = stripTerminalSequences(pagerLine).slice(1)
  assert.match(pagerPlain, /^  \(\d+\/\d+\)$/u)
  assert.ok(pagerLine.includes(theme.muted(pagerPlain)), 'tree pager is muted')

  const branch = createBranch(settledTurn(), () => {})
  assert.match(plain(branch.render(80)), /↑\/↓ move · enter branch · esc close/u)

  // Narrow widths keep the selected span and stay bounded with colours off.
  for (const width of [20, 80, 120]) {
    for (const line of modal.render(width)) assert.ok(visibleWidth(line) <= width, `tree width ${width}`)
  }
  const colourless = new SessionTreeModal({
    state: settledTurn(),
    i18n,
    theme: createTheme('256color', false),
    maxRows: () => 16,
    onJump: () => {},
    onCancel: () => {},
  })
  for (const width of [20, 80, 120]) {
    for (const line of colourless.render(width)) {
      assert.equal(line.includes('\u001b'), false, `tree colourless at ${width}`)
      assert.ok(visibleWidth(line) <= width)
    }
  }
})

test('focus and cancel are wired', () => {
  let cancelled = 0
  const modal = new SessionTreeModal({
    state: settledTurn(),
    i18n,
    theme,
    onJump: () => {},
    onCancel: () => {
      cancelled += 1
    },
  })
  modal.focused = true
  assert.equal(modal.focused, true)
  modal.handleInput('\u001b')
  assert.equal(cancelled, 1)
})

test('starts on the first user of the latest turn, not the last leaf', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('first'))
  state = applySessionEvent(state, userMessage('second'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('answer'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const modal = create(state)
  assert.match(plain(modal.render(80)), /❯ .*user\s+first/u)
  assert.doesNotMatch(plain(modal.render(80)), /❯ .*user\s+second/u)
})

test('falls back to the last visible row when the latest turn has no user', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('old'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('old answer'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  state = applySessionEvent(state, turnStart(3_000))
  state = applySessionEvent(state, assistantMessage('latest answer'))
  state = applySessionEvent(state, turnEnd('completed', 4_000))
  const modal = create(state)
  assert.match(plain(modal.render(80)), /❯ .*assistant\s+latest answer/u)
})

test('tree sanitizes user text and emits no ANSI with colours disabled', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('bad\u001b[2J\u0007\nnext'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('answer'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const plainTheme = createTheme('256color', false)
  const modal = new SessionTreeModal({
    state,
    i18n,
    theme: plainTheme,
    maxRows: () => 16,
    onJump: () => {},
    onCancel: () => {},
  })
  const rendered = modal.render(80).join('\n')
  assert.doesNotMatch(rendered, /\u001b/u)
  assert.doesNotMatch(rendered, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u)
  assert.match(stripTerminalSequences(rendered), /bad/u)
})

test('branch mode renders the flat user and assistant list and branches on Enter', () => {
  const picked: Array<{ kind: string; seq?: number }> = []
  const modal = createBranch(settledTurn(), (row) => picked.push(row))
  const text = plain(modal.render(80))
  assert.match(text, /Branch session/u)
  assert.match(text, /user\s+run tests/u)
  assert.match(text, /assistant\s+done/u)
  assert.match(text, /enter branch · esc close/u)
  assert.doesNotMatch(text, /▸|▾/u, 'no fold markers')
  assert.doesNotMatch(text, /thinking|bash|notice/u)

  modal.handleInput('\u001b[C')
  assert.doesNotMatch(plain(modal.render(80)), /thinking|bash/u, 'right does not expand in branch mode')

  modal.handleInput('\u001b[A')
  modal.handleInput('\r')
  assert.equal(picked.length, 1)
  assert.equal(picked[0]?.kind, 'user')
})

test('branch mode empty state and cancel', () => {
  let cancelled = 0
  const modal = createBranch(
    emptyTranscriptState(),
    () => {},
    () => {
      cancelled += 1
    },
  )
  assert.match(plain(modal.render(80)), /No user or assistant messages/)
  assert.match(plain(modal.render(80)), /Branch session/)
  modal.handleInput('\u001b')
  assert.equal(cancelled, 1)
})

test('branch mode stays inside 80 and 120 columns with long text', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('u'.repeat(200)))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('a'.repeat(200)))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const modal = createBranch(state)
  for (const width of [80, 120]) {
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `${width}: ${visibleWidth(line)}`)
    }
  }
})

test('branch mode renders without ANSI when colours are off', () => {
  const modal = new SessionTreeModal({
    state: settledTurn(),
    i18n,
    theme: createTheme('256color', false),
    mode: 'branch',
    maxRows: () => 16,
    onBranch: () => {},
    onCancel: () => {},
  })
  for (const width of [80, 120]) {
    for (const line of modal.render(width)) {
      assert.equal(line.includes('\u001b'), false, 'no ANSI without colors')
    }
  }
})

test('a branch row without a seq reports instead of branching', () => {
  let picked = 0
  const modal = createBranch(settledTurn(), () => {
    picked += 1
  })
  const internals = modal as unknown as { rows: Array<Record<string, unknown>> }
  internals.rows = internals.rows.map((row) => ({ ...row, seq: undefined }))
  modal.handleInput('\r')
  assert.equal(picked, 0)
  assert.match(plain(modal.render(80)), /no branch point/i)
})
