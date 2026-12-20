import assert from 'node:assert/strict'
import test from 'node:test'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { buildBranchRows, buildSessionTree } from '../src/ui/session-tree.js'
import {
  assistantMessage,
  event,
  ptcDispatch,
  ptcStart,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

const i18n = new I18n(en)

function settledTurn() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('', 'reasoning'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, event('assistant/attempt', { turn: 1, step: 1, stream: [] }))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

test('defaults to user and assistant rows with children folded', () => {
  const rows = buildSessionTree(settledTurn(), new Set(), i18n)
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['user', 'assistant'],
  )
  assert.equal(rows[0]?.text, 'run tests')
  assert.equal(rows[0]?.foldable, true)
  assert.equal(rows[0]?.expanded, false)
  assert.equal(rows[1]?.text, 'done')
  assert.equal(rows[1]?.muted, false)
  assert.deepEqual(rows[1]?.target, { entryKey: rows[1]?.target?.entryKey, part: 'text' })
})

test('expanding a user group adds muted thinking, tool and notice rows before the answer', () => {
  const rows = buildSessionTree(settledTurn(), new Set([1]), i18n)
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['user', 'thinking', 'tool', 'notice', 'assistant'],
  )
  assert.equal(rows[0]?.expanded, true)
  for (const row of rows.slice(1, 4)) {
    assert.equal(row.depth, 1)
    assert.equal(row.muted, true)
  }
  assert.equal(rows[1]?.target?.part, 'thinking')
  assert.equal(rows[2]?.label, 'bash')
  assert.match(rows[2]?.text ?? '', /npm test/u)
  assert.equal(rows[3]?.target?.part, undefined)
})

test('a user message without steps is a leaf', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('hello'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('hi'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const rows = buildSessionTree(state, new Set(), i18n)
  assert.equal(rows[0]?.foldable, false)
  assert.equal(rows[0]?.expanded, false)
  assert.equal(rows.length, 2)
})

test('keeps the first user row as the parent for a multi-user turn', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('first'))
  state = applySessionEvent(state, userMessage('second'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-1', 'read', '{"path":"a"}'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const rows = buildSessionTree(state, new Set([1]), i18n)
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['user', 'tool', 'user'],
  )
  assert.equal(rows[0]?.text, 'first')
  assert.equal(rows[1]?.depth, 1)
  assert.equal(rows[2]?.text, 'second')
})

test('uses a muted turn row when a turn has no user message', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-1', 'read', '{"path":"a"}'))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const closed = buildSessionTree(state, new Set(), i18n)
  assert.deepEqual(
    closed.map((row) => row.kind),
    ['turn', 'assistant'],
  )
  assert.equal(closed[0]?.muted, true)
  assert.equal(closed[0]?.foldable, true)
  const opened = buildSessionTree(state, new Set([1]), i18n)
  assert.deepEqual(
    opened.map((row) => row.kind),
    ['turn', 'tool', 'assistant'],
  )
})

test('puts orphan notices at the top level and keeps PTC subcalls off the tree', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, event('assistant/attempt', { turn: 0, step: 0, stream: [] }))
  state = applySessionEvent(state, userMessage('run'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('root', 'run_code', '{}'))
  state = applySessionEvent(state, ptcStart('root', 'sub', 'read', { path: 'a' }))
  state = applySessionEvent(state, ptcDispatch('root', 'sub', 'read', { path: 'a' }, 'x'))
  state = applySessionEvent(state, toolResult('root', 'done'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const rows = buildSessionTree(state, new Set([1]), i18n)
  const notice = rows.find((row) => row.kind === 'notice')
  assert.ok(notice !== undefined)
  assert.equal(notice.depth, 0)
  assert.equal(rows[0]?.kind, 'notice', 'a pre-turn orphan notice sorts before the turn')
  assert.equal(rows.filter((row) => row.kind === 'tool').length, 1)
})

test('an empty state yields an empty tree', () => {
  assert.deepEqual(buildSessionTree(undefined, new Set(), i18n), [])
  assert.deepEqual(buildSessionTree(emptyTranscriptState(), new Set(), i18n), [])
})

test('attaches a mapped local notice to its turn instead of the orphan tail', () => {
  const state = settledTurn()
  const localKey = 'local-notice:1'
  const local = {
    kind: 'notice' as const,
    key: localKey,
    seq: -1,
    level: 'info' as const,
    text: 'local command output',
  }
  const withLocal = {
    ...state,
    entries: [...state.entries, local],
    turnIndexByKey: new Map([...state.turnIndexByKey, [localKey, 1]]),
  }
  const rows = buildSessionTree(withLocal, new Set([1]), i18n)
  const localRow = rows.find((row) => row.text === 'local command output')
  assert.ok(localRow !== undefined)
  assert.equal(localRow.depth, 1)
  assert.equal(localRow.muted, true)
})

test('branch rows list only user input and assistant text, in sequence order', () => {
  const rows = buildBranchRows(settledTurn(), i18n)
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['user', 'assistant'],
  )
  assert.equal(rows[0]?.text, 'run tests')
  assert.equal(rows[1]?.text, 'done')
  assert.ok((rows[0]?.seq ?? -1) < (rows[1]?.seq ?? -1))
  for (const row of rows) {
    assert.equal(row.foldable, false)
    assert.equal(row.expanded, false)
    assert.equal(row.depth, 0)
    assert.equal(row.turn, undefined)
  }
})

test('branch rows drop thinking, tool and notice entries', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('hello'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('', 'reasoning only'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"ls"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, event('notice/local', { level: 'info', messageKey: 'x' }))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const rows = buildBranchRows(state, i18n)
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['user'],
  )
  assert.equal(rows[0]?.text, 'hello')
})

test('branch rows keep every assistant text row and the empty state', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('one'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('first answer'))
  state = applySessionEvent(state, assistantMessage('second answer'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const rows = buildBranchRows(state, i18n)
  assert.deepEqual(
    rows.map((row) => row.text),
    ['one', 'first answer', 'second answer'],
  )

  assert.deepEqual(buildBranchRows(undefined, i18n), [])
  assert.deepEqual(buildBranchRows(emptyTranscriptState(), i18n), [])
})
