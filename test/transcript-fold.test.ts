import assert from 'node:assert/strict'
import test from 'node:test'
import { applySessionEvent, applySessionEvents, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { mergeLocalEntries } from '../src/core/transcript/overlay.js'
import type { ToolCardData, TranscriptEntry, TranscriptState } from '../src/core/transcript/types.js'
import {
  assistantMessage,
  compactCheckpoint,
  compactionEnd,
  compactionPrune,
  compactionStart,
  compactionSummary,
  event,
  presented,
  ptcDispatch,
  ptcStart,
  resetFixtureSeq,
  todoWrite,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

test('folds user and assistant messages, including thinking and interruption', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  const prompt = userMessage('Read the README')
  state = applySessionEvent(state, prompt)
  state = applySessionEvent(state, assistantMessage('Three layers.', 'I should inspect first.', { interrupted: true }))

  assert.equal(state.entries.length, 2)
  const user = state.entries[0]
  const assistant = state.entries[1]
  assert.equal(user.kind, 'user')
  if (user.kind === 'user') {
    assert.equal(user.text, 'Read the README')
    assert.equal(user.time, prompt.time, 'the user entry keeps the event wall-clock time')
  }
  assert.equal(assistant.kind, 'assistant')
  if (assistant.kind === 'assistant') {
    assert.equal(assistant.text, 'Three layers.')
    assert.equal(assistant.thinking, 'I should inspect first.')
    assert.equal(assistant.interrupted, true)
  }
})

test('ignores injected user-role context', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('internal reminder', 'system-prompt'))
  assert.equal(state.entries.length, 0)
})

test('folds tool call and result, and is idempotent by seq', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  const call = toolCall('call-1', 'read', '{"path":"README.md"}')
  const result = toolResult('call-1', 'hello')
  state = applySessionEvent(state, call)
  state = applySessionEvent(state, result)
  const once = state
  state = applySessionEvent(state, result)

  assert.equal(state, once)
  assert.equal(state.entries.length, 1)
  const entry = state.entries[0]
  assert.equal(entry.kind, 'tool')
  if (entry.kind === 'tool') {
    assert.equal(entry.tool.status, 'ok')
    assert.equal(entry.tool.name, 'read')
    assert.equal(entry.tool.resultText, 'hello')
    assert.equal(entry.tool.callView?.card, 'generic')
  }
})

test('keeps durable image blocks returned by a tool', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('call-image', 'read_image', '{"file_path":"/tmp/a.png"}'))
  state = applySessionEvent(
    state,
    toolResult('call-image', 'Read image file [image/png]', {
      images: [
        {
          type: 'image',
          attachment: {
            attachmentId: 'attachment-1',
            mediaType: 'image/png',
            bytes: 128,
            width: 16,
            height: 16,
            name: 'a.png',
          },
        },
      ],
    }),
  )
  const entry = state.entries[0]
  assert.equal(entry.kind, 'tool')
  if (entry.kind === 'tool') {
    assert.equal(entry.tool.images?.length, 1)
    assert.equal(entry.tool.images?.[0]?.attachmentId, 'attachment-1')
    assert.equal(entry.tool.resultText, 'Read image file [image/png]')
  }
})

test('classifies rejected and aborted tool results', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('call-2', 'bash', '{"command":"rm -rf build"}'))
  state = applySessionEvent(
    state,
    toolResult('call-2', 'denied', { isError: true, code: 'SANDBOX_ESCALATION_REJECTED' }),
  )
  const entry = state.entries[0]
  assert.equal(entry.kind, 'tool')
  if (entry.kind === 'tool') assert.equal(entry.tool.status, 'rejected')

  resetFixtureSeq()
  state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('call-3', 'bash', '{"command":"sleep 10"}'))
  state = applySessionEvent(state, toolResult('call-3', 'aborted', { isError: true, code: 'ABORTED' }))
  const aborted = state.entries[0]
  assert.equal(aborted.kind, 'tool')
  if (aborted.kind === 'tool') assert.equal(aborted.tool.status, 'cancelled')
})

test('turn start/end records duration and cancels running tools on abort', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-4', 'bash', '{"command":"sleep 10"}'))
  state = applySessionEvent(state, turnEnd('aborted', 4_000))

  assert.equal(state.turnStartedAt, undefined)
  assert.equal(state.lastTurnDurationMs, 3_000)
  const entry = state.entries.find((item) => item.kind === 'tool')
  assert.ok(entry !== undefined)
  if (entry.kind === 'tool') assert.equal(entry.tool.status, 'cancelled')
  const turn = state.entries.at(-1)
  assert.equal(turn?.kind, 'turn')
  if (turn?.kind === 'turn') {
    assert.equal(turn.outcome, 'stopped')
    assert.equal(turn.durationMs, undefined)
    assert.equal(turn.endedAt, 4_000)
  }
  assert.ok(!state.entries.some((item) => item.kind === 'notice' && item.messageKey === 'notice.branch.busy'))
})

test('assigns turn numbers for user-first and turn-start-first event orders', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('first'))
  assert.equal(state.turnCount, 1)
  assert.equal(state.turnOpen, true)
  const firstUser = state.entries[0]
  assert.equal(firstUser?.kind, 'user')
  if (firstUser !== undefined) assert.equal(state.turnIndexByKey.get(firstUser.key), 1)

  state = applySessionEvent(state, turnStart(1_000))
  assert.equal(state.turnCount, 1, 'user already opened this turn')
  state = applySessionEvent(state, toolCall('call-turn', 'read', '{"path":"a"}'))
  const tool = state.entries.find((entry) => entry.kind === 'tool')
  if (tool !== undefined) assert.equal(state.turnIndexByKey.get(tool.key), 1)
  state = applySessionEvent(state, userMessage('same turn follow-up'))
  const secondUser = state.entries.filter((entry) => entry.kind === 'user').at(-1)
  if (secondUser !== undefined) assert.equal(state.turnIndexByKey.get(secondUser.key), 1)

  state = applySessionEvent(state, turnEnd('completed', 3_000))
  assert.equal(state.turnOpen, false)
  const footer = state.entries.at(-1)
  assert.equal(footer?.kind, 'turn')
  if (footer?.kind === 'turn') {
    assert.equal(state.turnIndexByKey.get(footer.key), 1)
    assert.equal(footer.endedAt, 3_000)
  }

  state = applySessionEvent(state, userMessage('second turn'))
  assert.equal(state.turnCount, 2)
  const thirdUser = state.entries.at(-1)
  if (thirdUser !== undefined) assert.equal(state.turnIndexByKey.get(thirdUser.key), 2)
})

test('turn-start-first still numbers the following user message', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(1_000))
  assert.equal(state.turnCount, 1)
  state = applySessionEvent(state, userMessage('after start'))
  const user = state.entries.at(-1)
  assert.equal(user?.kind, 'user')
  if (user !== undefined) assert.equal(state.turnIndexByKey.get(user.key), 1)
})

test('a failed turn keeps its reason notice and ends with a failed footer', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('partial'))
  state = applySessionEvent(state, turnEnd('error', 3_000))

  const turn = state.entries.at(-1)
  assert.equal(turn?.kind, 'turn')
  if (turn?.kind === 'turn') {
    assert.equal(turn.outcome, 'failed')
    assert.equal(turn.endedAt, 3_000)
  }
  const notice = state.entries.find((item) => item.kind === 'notice' && item.messageKey === 'notice.turnError')
  assert.ok(notice !== undefined)
})

test('uses presenter resolvers and falls back when absent', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('call-5', 'read', '{"path":"a.ts"}'), {
    call: () => ({ card: 'generic', title: 'Read a.ts' }),
    result: () => ({ card: 'read', path: 'a.ts', offset: 1, lines: [{ number: 1, text: 'x' }], totalLines: 1 }),
  })
  state = applySessionEvent(state, toolResult('call-5', 'x'), {
    result: () => ({ card: 'read', path: 'a.ts', offset: 1, lines: [{ number: 1, text: 'x' }], totalLines: 1 }),
  })
  const entry = state.entries[0]
  assert.equal(entry.kind, 'tool')
  if (entry.kind === 'tool') {
    assert.equal(entry.tool.callView?.card, 'generic')
    assert.equal(entry.tool.resultView?.card, 'read')
  }
})

test('ignores unknown events and updates the session title', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, event('future/event', { whatever: true }))
  assert.equal(state.entries.length, 0)
  state = applySessionEvent(state, event('session/title', { title: 'Refactor the parser' }))
  assert.equal(state.title, 'Refactor the parser')
})

test('settles running tool cards on non-aborted turn ends', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-6', 'bash', '{"command":"sleep 1"}'))
  state = applySessionEvent(state, turnEnd('completed', 2_000))
  const entry = state.entries.find((item) => item.kind === 'tool')
  assert.ok(entry !== undefined)
  if (entry.kind === 'tool') assert.equal(entry.tool.status, 'failed')
  const turn = state.entries.at(-1)
  assert.equal(turn?.kind, 'turn')
  if (turn?.kind === 'turn') {
    assert.equal(turn.outcome, 'completed')
    assert.equal(turn.durationMs, 1_000)
    assert.equal(turn.endedAt, 2_000)
  }
})

test('folds PTC dispatches under the parent tool card', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('root', 'run_code', '{}'))
  state = applySessionEvent(state, ptcStart('root', 'root:ptc:1', 'read', { path: 'a.ts' }))
  let root = state.entries[0]
  assert.equal(root?.kind, 'tool')
  if (root?.kind === 'tool') {
    assert.equal(root.tool.subCalls?.length, 1)
    assert.equal(root.tool.subCalls?.[0]?.status, 'running')
    assert.equal(root.tool.subCalls?.[0]?.name, 'read')
    assert.deepEqual(root.tool.subCalls?.[0]?.argumentsValue, { path: 'a.ts' })
  }

  state = applySessionEvent(state, ptcDispatch('root', 'root:ptc:1', 'read', { path: 'a.ts' }, 'hello'))
  root = state.entries[0]
  if (root?.kind === 'tool') {
    const child = root.tool.subCalls?.[0]
    assert.equal(child?.status, 'ok')
    assert.equal(child?.resultText, 'hello')
    assert.ok(child?.endedAt !== undefined)
  }
})

test('maps PTC failures like tool results', () => {
  const settle = (options: { code?: string; reason?: string }): ToolCardData | undefined => {
    resetFixtureSeq()
    let state = emptyTranscriptState()
    state = applySessionEvent(state, toolCall('root', 'run_code', '{}'))
    state = applySessionEvent(state, ptcStart('root', 'sub', 'bash', { command: 'x' }))
    state = applySessionEvent(
      state,
      ptcDispatch('root', 'sub', 'bash', { command: 'x' }, 'failed output', { isError: true, ...options }),
    )
    const root = state.entries[0]
    return root?.kind === 'tool' ? root.tool.subCalls?.[0] : undefined
  }

  const failed = settle({ code: 'BOOM', reason: 'exploded' })
  assert.equal(failed?.status, 'failed')
  assert.match(failed?.error ?? '', /exploded/)
  assert.equal(failed?.resultText, 'failed output')

  assert.equal(settle({ code: 'ABORTED' })?.status, 'cancelled')
  assert.equal(settle({ code: 'SANDBOX_ESCALATION_REJECTED' })?.status, 'rejected')
})

test('resolves presenters for PTC children and passes meta through', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('root', 'run_code', '{}'))
  state = applySessionEvent(state, ptcStart('root', 'sub', 'read', { path: 'a.ts' }), {
    call: () => ({ card: 'generic', title: 'Read a.ts' }),
  })
  let seenMeta: unknown
  state = applySessionEvent(state, ptcDispatch('root', 'sub', 'read', { path: 'a.ts' }, 'x', { meta: { offset: 1 } }), {
    result: (_name, _args, result) => {
      seenMeta = result.meta
      return { card: 'read', path: 'a.ts', offset: 1, lines: [{ number: 1, text: 'x' }], totalLines: 1 }
    },
  })
  const root = state.entries[0]
  assert.equal(root?.kind, 'tool')
  if (root?.kind !== 'tool') return
  const child = root.tool.subCalls?.[0]
  assert.equal(child?.callView?.card === 'generic' ? child.callView.title : undefined, 'Read a.ts')
  assert.equal(child?.resultView?.card, 'read')
  assert.deepEqual(seenMeta, { offset: 1 })
})

test('nests PTC children and accepts a settle-first dispatch', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('root', 'run_code', '{}'))
  state = applySessionEvent(state, ptcStart('root', 'a', 'grep', { pattern: 'x' }))
  state = applySessionEvent(state, ptcStart('a', 'b', 'read', { path: 'b.ts' }, 'root'))
  state = applySessionEvent(state, ptcDispatch('a', 'b', 'read', { path: 'b.ts' }, 'nested', { rootCallId: 'root' }))
  state = applySessionEvent(state, ptcDispatch('root', 'c', 'glob', { pattern: '*.ts' }, 'c.ts'))

  const root = state.entries[0]
  assert.equal(root?.kind, 'tool')
  if (root?.kind !== 'tool') return
  const first = root.tool.subCalls?.[0]
  assert.equal(first?.callId, 'a')
  assert.equal(first?.subCalls?.[0]?.status, 'ok')
  assert.equal(first?.subCalls?.[0]?.resultText, 'nested')
  const settleFirst = root.tool.subCalls?.[1]
  assert.equal(settleFirst?.callId, 'c')
  assert.equal(settleFirst?.status, 'ok')
  assert.equal(settleFirst?.resultText, 'c.ts')
})

test('ignores orphan, self-parented and duplicate PTC dispatches', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, ptcDispatch('missing', 'x', 'read', {}, 'nope'))
  assert.equal(state.entries.length, 0)

  state = applySessionEvent(state, toolCall('root', 'run_code', '{}'))
  state = applySessionEvent(state, ptcStart('root', 'root', 'read', {}))
  state = applySessionEvent(state, ptcStart('root', 'dup', 'read', {}))
  state = applySessionEvent(state, ptcStart('root', 'dup', 'read', {}))
  const root = state.entries[0]
  assert.equal(root?.kind, 'tool')
  if (root?.kind === 'tool') assert.equal(root.tool.subCalls?.length, 1)
})

test('caps the PTC tree at 256 levels and covers every dropped seq', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  const events = [toolCall('root', 'run_code', '{}')]
  let parent = 'root'
  for (let index = 1; index <= 257; index += 1) {
    const id = `c${index}`
    events.push(ptcStart(parent, id, 'read', {}))
    parent = id
  }
  state = applySessionEvents(state, events)
  const root = state.entries[0]
  assert.equal(root?.kind, 'tool')
  if (root?.kind !== 'tool') return
  let depth = 0
  let cursor: ToolCardData = root.tool
  while (cursor.subCalls?.[0] !== undefined) {
    depth += 1
    cursor = cursor.subCalls[0]
  }
  assert.equal(depth, 255, 'c256 would sit at depth 257 and is dropped')
  assert.equal(state.subCallIndex.has('c255'), true)
  assert.equal(state.subCallIndex.has('c256'), false, 'the over-depth child is not indexed')
  assert.equal(state.seenSeq.size, 258, 'every event including the dropped child advances seq')
  assert.equal(state.lastSeq, 258)
  for (let seq = 1; seq <= 258; seq += 1) {
    assert.equal(state.seenSeq.has(seq), true, `seq ${seq} is covered without holes`)
  }
})

test('settles running PTC children when a turn ends', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('root', 'run_code', '{}'))
  state = applySessionEvent(state, ptcStart('root', 'child', 'read', {}))
  state = applySessionEvent(state, turnEnd('aborted', 2_000))
  const root = state.entries.find((item) => item.kind === 'tool')
  assert.equal(root?.kind, 'tool')
  if (root?.kind !== 'tool') return
  assert.equal(root.tool.subCalls?.[0]?.status, 'cancelled')
  assert.equal(root.tool.subCalls?.[0]?.endedAt, 2_000)
})

test('folds todo/write snapshots last-write-wins', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, event('todo/write', { todos: [{ content: 'a', status: 'pending' }] }))
  assert.deepEqual(state.todosByTurn?.get(1), [{ content: 'a', status: 'pending' }])
  state = applySessionEvent(
    state,
    event('todo/write', {
      todos: [
        { content: 'a', status: 'completed' },
        { content: 'b', status: 'in_progress' },
      ],
    }),
  )
  assert.deepEqual(state.todosByTurn?.get(1), [
    { content: 'a', status: 'completed' },
    { content: 'b', status: 'in_progress' },
  ])
})

test('ignores malformed todo snapshots without corrupting the current list', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, todoWrite([{ content: 'keep', status: 'pending' }]))
  const malformed = [
    { todos: 'nope' },
    { todos: [null] },
    { todos: [{ content: 42, status: 'pending' }] },
    { todos: [{ content: '   ', status: 'pending' }] },
    { todos: [{ content: 'ok', status: 'odd' }] },
    {
      todos: [
        { content: 'ok', status: 'pending' },
        { content: 'bad', status: 'nope' },
      ],
    },
  ]
  for (const data of malformed) {
    state = applySessionEvent(state, event('todo/write', data))
    assert.deepEqual(state.todosByTurn?.get(1), [{ content: 'keep', status: 'pending' }])
    assert.equal(state.entries.filter((entry) => entry.kind === 'todo').length, 1)
  }
  state = applySessionEvent(state, todoWrite([{ content: 'next', status: 'completed' }]))
  assert.deepEqual(state.todosByTurn?.get(1), [{ content: 'next', status: 'completed' }])
})

test('local notices after a todo row do not duplicate or strand the checklist', () => {
  const withLocalNotice = (state: TranscriptState): TranscriptState => {
    const key = 'local-notice:1'
    const turnIndexByKey = new Map(state.turnIndexByKey)
    if (state.turnCount > 0) turnIndexByKey.set(key, state.turnCount)
    return {
      ...state,
      entries: [...state.entries, { kind: 'notice', key, seq: -1, level: 'error', messageKey: 'error.agent' }],
      turnIndexByKey,
    }
  }
  resetFixtureSeq()
  let base = emptyTranscriptState()
  base = applySessionEvent(base, userMessage('go'))
  base = applySessionEvent(base, turnStart(1_000))
  base = applySessionEvent(base, toolCall('call-local', 'bash', '{"command":"true"}'))
  base = applySessionEvent(base, todoWrite([{ content: 'task', status: 'pending' }]))

  const ended = applySessionEvent(withLocalNotice(base), turnEnd('error', 2_000))
  assert.equal(ended.entries.filter((entry) => entry.kind === 'todo').length, 1)
  assert.equal(ended.entries.at(-1)?.kind, 'turn')
  const endedTodo = ended.entries.find((entry) => entry.kind === 'todo')
  if (endedTodo?.kind === 'todo') assert.deepEqual(endedTodo.todos, [{ content: 'task', status: 'pending' }])

  const emptied = applySessionEvent(withLocalNotice(base), todoWrite([]))
  assert.deepEqual(emptied.todosByTurn?.get(1), [])
  const emptiedTodo = emptied.entries.find((entry) => entry.kind === 'todo')
  assert.equal(emptiedTodo?.kind, 'todo')
  if (emptiedTodo?.kind === 'todo') assert.deepEqual(emptiedTodo.todos, [])

  const updated = applySessionEvent(withLocalNotice(base), toolResult('call-local', 'ok'))
  const moved = updated.entries.at(-1)
  assert.equal(moved?.kind, 'todo')
  if (moved?.kind === 'todo') assert.ok(moved.seq > 0)
  assert.equal(
    updated.entries.some((entry) => entry.key === 'local-notice:1'),
    true,
  )

  const replaced = applySessionEvent(withLocalNotice(base), todoWrite([{ content: 'task-2', status: 'in_progress' }]))
  const rows = replaced.entries.filter((entry) => entry.kind === 'todo')
  assert.equal(rows.length, 1)
  const only = rows[0]
  if (only?.kind === 'todo') assert.deepEqual(only.todos, [{ content: 'task-2', status: 'in_progress' }])
  assert.equal(replaced.entries.at(-1)?.kind, 'todo')
})

/** Stable label for one entry, used to assert transcript order. */
function label(entry: TranscriptEntry): string {
  switch (entry.kind) {
    case 'notice':
      return entry.messageKey ?? `notice:${entry.text ?? ''}`
    case 'user':
      return `user:${entry.text}`
    case 'assistant':
      return `assistant:${entry.text}`
    case 'tool':
      return `tool:${entry.tool.callId}`
    case 'turn':
      return `turn:${entry.outcome}`
    case 'todo':
      return `todo:${entry.todos.map((item) => `${item.status}:${item.content}`).join(',')}`
    case 'presented':
      return `presented:${entry.files.map((file) => file.path).join(',')}`
    default:
      return 'other'
  }
}

test('reports one notice per compaction attempt and hides the checkpoint replacement', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('before'))
  state = applySessionEvent(state, compactionStart())
  state = applySessionEvent(state, compactionSummary())
  state = applySessionEvent(state, compactCheckpoint('condensed history'))
  state = applySessionEvent(state, compactionEnd())
  state = applySessionEvent(state, userMessage('after'))

  assert.deepEqual(state.entries.map(label), ['user:before', 'notice.compaction', 'user:after'])
  const notice = state.entries[1]
  assert.equal(notice?.kind, 'notice')
  if (notice?.kind === 'notice') assert.equal(notice.level, 'info')
})

test('keeps a failed compaction silent so the command result is the only report', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('before'))
  state = applySessionEvent(state, compactionStart())
  state = applySessionEvent(state, compactionEnd('compaction-1', 'summary is not smaller than the shadowed content'))
  state = applySessionEvent(state, userMessage('after'))

  assert.deepEqual(state.entries.map(label), ['user:before', 'user:after'])
})

test('keeps model-free prune events out of the transcript', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, compactionPrune())
  assert.equal(state.entries.length, 0)
})

test('keeps UI-owned rows at their fold point instead of the tail', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('first'))
  const firstOutput = {
    entry: { kind: 'notice', key: 'app-notice:1', seq: -1, level: 'info', text: 'Compacted 3 items.' } as const,
    afterSeq: state.lastSeq,
  }
  state = applySessionEvent(state, userMessage('second'))
  const secondOutput = {
    entry: { kind: 'notice', key: 'app-notice:2', seq: -2, level: 'info', text: 'Compacted 4 items.' } as const,
    afterSeq: state.lastSeq,
  }
  state = applySessionEvent(state, userMessage('third'))

  const merged = mergeLocalEntries(state.entries, [firstOutput, secondOutput])
  assert.deepEqual(merged.map(label), [
    'user:first',
    'notice:Compacted 3 items.',
    'user:second',
    'notice:Compacted 4 items.',
    'user:third',
  ])
})

test('appends UI-owned rows pushed after the newest event and keeps their order', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('only'))
  const locals = [
    {
      entry: { kind: 'notice', key: 'app-notice:1', seq: -1, level: 'info', text: 'one' } as const,
      afterSeq: state.lastSeq,
    },
    {
      entry: { kind: 'notice', key: 'app-notice:2', seq: -2, level: 'info', text: 'two' } as const,
      afterSeq: state.lastSeq,
    },
  ]
  assert.deepEqual(mergeLocalEntries(state.entries, locals).map(label), ['user:only', 'notice:one', 'notice:two'])
  assert.deepEqual(mergeLocalEntries(state.entries, []).map(label), ['user:only'])
})

test('keeps user image blocks, including an image-only message', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(
    state,
    event('user/message', {
      id: 'user-image',
      role: 'user',
      content: [
        {
          type: 'image',
          attachment: {
            attachmentId: 'attachment-user',
            mediaType: 'image/png',
            bytes: 128,
            width: 16,
            height: 16,
            name: 'a.png',
          },
        },
      ],
      source: { kind: 'user' },
    }),
  )
  assert.equal(state.entries.length, 1)
  const entry = state.entries[0]
  assert.equal(entry.kind, 'user')
  if (entry.kind === 'user') {
    assert.equal(entry.text, '')
    assert.equal(entry.images?.length, 1)
    assert.equal(entry.images?.[0]?.attachmentId, 'attachment-user')
  }
})

test('batch folding does not mutate the previous state turn index', () => {
  const previous = applySessionEvents(emptyTranscriptState(), [userMessage('first'), assistantMessage('answer')])
  const indexBefore = new Map(previous.turnIndexByKey)
  const next = applySessionEvents(previous, [userMessage('second')])
  assert.deepEqual([...previous.turnIndexByKey.entries()], [...indexBefore.entries()])
  assert.notEqual(next.turnIndexByKey, previous.turnIndexByKey)
  assert.ok(next.turnIndexByKey.size > previous.turnIndexByKey.size)
})

test('a large single batch builds one complete turn index without touching the prior map', () => {
  resetFixtureSeq()
  const base = emptyTranscriptState()
  const events = Array.from({ length: 500 }, (_, index) =>
    index % 2 === 0 ? userMessage(`user ${index}`) : assistantMessage(`assistant ${index}`),
  )
  const previousIndex = base.turnIndexByKey
  const next = applySessionEvents(base, events)
  assert.equal(next.entries.length, 500)
  assert.equal(next.turnIndexByKey.size, 500)
  assert.equal(previousIndex.size, 0, 'the base turn index stays untouched')
  assert.notEqual(next.turnIndexByKey, previousIndex)
  for (const entry of next.entries) {
    assert.equal(next.turnIndexByKey.has(entry.key), true)
  }
})

test('unknown events preserve the state reference while advancing the seq watermark', () => {
  resetFixtureSeq()
  const state = applySessionEvents(emptyTranscriptState(), [userMessage('hello')])
  const unknown = event('plugin/unknown', { payload: true })
  const next = applySessionEvent(state, unknown)
  assert.notEqual(next, state, 'only the seen-seq watermark advances')
  assert.equal(next.entries, state.entries)
  assert.equal(next.toolIndex, state.toolIndex)
  assert.equal(next.subCallIndex, state.subCallIndex)
  assert.equal(next.turnIndexByKey, state.turnIndexByKey)
  assert.equal(next.title, state.title)
  assert.equal(next.todosByTurn, state.todosByTurn)
  assert.equal(next.turnCount, state.turnCount)
  assert.equal(next.turnOpen, state.turnOpen)
  assert.equal(next.runningToolCount, state.runningToolCount)
  assert.equal(next.seenSeq.has(unknown.seq), true)
  assert.equal(next.seenSeq.size, state.seenSeq.size + 1)
  assert.equal(next.lastSeq, unknown.seq)
  const replay = applySessionEvent(next, unknown)
  assert.equal(replay, next)

  const secondUnknown = event('plugin/unknown', { later: true })
  const batch = applySessionEvents(next, [secondUnknown, unknown])
  assert.equal(batch.entries, state.entries)
  assert.equal(batch.toolIndex, state.toolIndex)
  assert.equal(batch.subCallIndex, state.subCallIndex)
  assert.equal(batch.turnIndexByKey, state.turnIndexByKey)
  assert.equal(batch.lastSeq, secondUnknown.seq)
  assert.equal(batch.seenSeq.has(secondUnknown.seq), true)
  assert.equal(applySessionEvents(batch, [unknown, secondUnknown]), batch)
})

test('a batch with no unseen seq returns the original state reference', () => {
  resetFixtureSeq()
  const prompt = userMessage('hello')
  const state = applySessionEvents(emptyTranscriptState(), [prompt])
  assert.equal(applySessionEvents(state, [prompt]), state)
  assert.equal(applySessionEvents(state, []), state)
})

test('incremental prefix + suffix equals full replay at every cut', () => {
  resetFixtureSeq()
  const events = [
    userMessage('first'),
    assistantMessage('thinking...', 'plan', { id: 'a1' }),
    event('session/title', { title: 'Incremental' }),
    toolCall('call-1', 'read', '{"path":"README.md"}'),
    toolResult('call-1', 'contents'),
    event('plugin/unknown', { value: 1 }),
    turnEnd(),
    userMessage('second'),
    event('todo/write', { todos: [{ content: 'follow up', status: 'pending' }] }),
    toolCall('root', 'run_code', '{}'),
    ptcStart('root', 'sub', 'read', { path: 'a.ts' }),
    ptcDispatch('root', 'sub', 'read', { path: 'a.ts' }, 'nested'),
    assistantMessage('done', '', { id: 'a2' }),
  ]
  const full = applySessionEvents(emptyTranscriptState(), events)
  for (let cut = 0; cut <= events.length; cut += 1) {
    let incremental = applySessionEvents(emptyTranscriptState(), events.slice(0, cut))
    incremental = applySessionEvents(incremental, events.slice(cut))
    assert.deepEqual(incremental, full, `cut ${cut} replays to the same state`)
    assert.deepEqual(
      [...incremental.seenSeq].sort((a, b) => a - b),
      [...full.seenSeq].sort((a, b) => a - b),
    )
    assert.equal(incremental.lastSeq, full.lastSeq)
    assert.equal(incremental.turnCount, full.turnCount)
    assert.equal(incremental.turnOpen, full.turnOpen)
    assert.deepEqual([...incremental.turnIndexByKey], [...full.turnIndexByKey])
  }
})

function assertNondecreasingSeq(entries: readonly TranscriptEntry[]): void {
  for (let index = 1; index < entries.length; index += 1) {
    const previous = entries[index - 1]
    const current = entries[index]
    assert.ok(previous !== undefined && current !== undefined)
    assert.ok(current.seq >= previous.seq, `seq ${current.seq} after ${previous.seq} at ${index}`)
  }
}

test('persists a todo snapshot only for turns that called todo_write, including empty lists', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('round a'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, todoWrite([{ content: 'a1', status: 'completed' }]))
  state = applySessionEvent(state, turnEnd('completed', 2_000))

  state = applySessionEvent(state, userMessage('round b'))
  state = applySessionEvent(state, turnStart(3_000))
  state = applySessionEvent(state, todoWrite([{ content: 'b1', status: 'pending' }]))
  state = applySessionEvent(state, turnEnd('completed', 4_000))

  state = applySessionEvent(state, userMessage('round c'))
  state = applySessionEvent(state, turnStart(5_000))
  state = applySessionEvent(state, turnEnd('completed', 6_000))

  state = applySessionEvent(state, userMessage('round d'))
  state = applySessionEvent(state, turnStart(7_000))
  state = applySessionEvent(state, todoWrite([]))
  state = applySessionEvent(state, turnEnd('completed', 8_000))

  assert.deepEqual(
    state.entries.filter((entry) => entry.kind === 'todo').map((entry) => entry.key),
    ['todo:1', 'todo:2', 'todo:4'],
  )
  assert.deepEqual(state.todosByTurn?.get(1), [{ content: 'a1', status: 'completed' }])
  assert.deepEqual(state.todosByTurn?.get(2), [{ content: 'b1', status: 'pending' }])
  assert.equal(state.todosByTurn?.has(3), false)
  assert.deepEqual(state.todosByTurn?.get(4), [])
  assert.equal(state.turnIndexByKey.has('todo:4'), true)
  assertNondecreasingSeq(state.entries)
})

test('todo snapshots stay unique per turn and persist across later turns', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('plan work'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-plan', 'todo_write', '{}'))
  const toolRef = state.entries.find((entry) => entry.kind === 'tool')

  const first = todoWrite([{ content: 'one', status: 'pending' }])
  state = applySessionEvent(state, first)
  assert.deepEqual(state.todosByTurn?.get(1), [{ content: 'one', status: 'pending' }])
  assert.equal(state.entries.filter((entry) => entry.kind === 'todo').length, 1)
  assert.equal(state.entries.at(-1)?.kind, 'todo')
  assert.equal(
    state.entries.find((entry) => entry.kind === 'tool'),
    toolRef,
    'earlier entries keep identity',
  )
  let todo = state.entries.at(-1)
  assert.equal(todo?.kind, 'todo')
  if (todo?.kind === 'todo') {
    assert.equal(todo.key, 'todo:1')
    assert.deepEqual(todo.todos, [{ content: 'one', status: 'pending' }])
    assert.equal(todo.seq, first.seq)
  }
  assert.equal(state.turnIndexByKey.get('todo:1'), 1)

  const progress = assistantMessage('progress')
  state = applySessionEvent(state, progress)
  assert.equal(state.entries.at(-1)?.kind, 'todo', 'a new event leaves the todo row at the tail')
  todo = state.entries.at(-1)
  if (todo?.kind === 'todo') assert.equal(todo.seq, progress.seq)
  assert.equal(state.entries.at(-2)?.kind, 'assistant')
  assert.deepEqual(label(state.entries.at(-2) as TranscriptEntry), 'assistant:progress')
  assert.equal(
    state.entries.find((entry) => entry.kind === 'tool'),
    toolRef,
  )
  assertNondecreasingSeq(state.entries)

  const second = todoWrite([
    { content: 'one', status: 'completed' },
    { content: 'two', status: 'in_progress' },
  ])
  state = applySessionEvent(state, second)
  const todoRows = state.entries.filter((entry) => entry.kind === 'todo')
  assert.equal(todoRows.length, 1, 'later snapshots overwrite the same turn row')
  todo = todoRows[0]
  if (todo?.kind === 'todo') {
    assert.deepEqual(todo.todos, [
      { content: 'one', status: 'completed' },
      { content: 'two', status: 'in_progress' },
    ])
    assert.equal(todo.seq, second.seq)
  }
  assert.equal(state.entries.at(-1)?.kind, 'todo')
  assertNondecreasingSeq(state.entries)

  const empty = todoWrite([])
  state = applySessionEvent(state, empty)
  assert.deepEqual(state.todosByTurn?.get(1), [])
  const emptyCallRow = state.entries.find((entry) => entry.kind === 'todo')
  assert.equal(emptyCallRow?.kind, 'todo', 'an empty todo/write call still records the block')
  if (emptyCallRow?.kind === 'todo') assert.deepEqual(emptyCallRow.todos, [])
  assert.equal(state.turnIndexByKey.get('todo:1'), 1)

  const third = todoWrite([{ content: 'three', status: 'pending' }])
  state = applySessionEvent(state, third)
  const end = turnEnd('completed', 2_000)
  state = applySessionEvent(state, end)
  assert.equal(state.entries.at(-1)?.kind, 'turn')
  assert.deepEqual(state.entries.slice(-2).map(label), ['todo:pending:three', 'turn:completed'])
  assert.equal(state.entries.at(-2)?.seq, state.entries.at(-1)?.seq)
  assert.deepEqual(state.todosByTurn?.get(1), [{ content: 'three', status: 'pending' }])
  for (const key of ['todo:1', `turn:${end.seq}`]) assert.equal(state.turnIndexByKey.get(key), 1)
  assertNondecreasingSeq(state.entries)

  const localNotice = {
    entry: { kind: 'notice', key: 'app-notice:1', seq: -1, level: 'info', text: 'local' } as const,
    afterSeq: state.lastSeq,
  }
  assert.deepEqual(mergeLocalEntries(state.entries, [localNotice]).map(label), [
    'user:plan work',
    'tool:call-plan',
    'assistant:progress',
    'todo:pending:three',
    'turn:completed',
    'notice:local',
  ])

  state = applySessionEvent(state, userMessage('next task'))
  assert.equal(state.turnCount, 2)
  assert.equal(state.turnOpen, true)
  assert.equal(
    state.entries.some((entry) => entry.key === 'todo:1'),
    true,
    'the previous turn keeps its todo block',
  )
  assert.deepEqual(state.todosByTurn?.get(1), [{ content: 'three', status: 'pending' }])
  assert.equal(state.turnIndexByKey.get('todo:1'), 1)
  assert.equal(
    state.entries.some((entry) => entry.kind === 'turn'),
    true,
    'the settled footer stays',
  )
  assertNondecreasingSeq(state.entries)

  state = applySessionEvent(state, todoWrite([{ content: 'second', status: 'in_progress' }]))
  assert.equal(state.entries.at(-1)?.kind, 'todo')
  const secondToDo = state.entries.at(-1)
  if (secondToDo?.kind === 'todo') assert.equal(secondToDo.key, 'todo:2')
  assert.deepEqual(state.todosByTurn?.get(2), [{ content: 'second', status: 'in_progress' }])
  state = applySessionEvent(state, turnEnd('aborted', 3_000))
  assert.equal(state.entries.at(-1)?.kind, 'turn')
  const persistedRows = state.entries.filter((entry) => entry.kind === 'todo')
  assert.deepEqual(
    persistedRows.map((entry) => entry.key),
    ['todo:1', 'todo:2'],
    'stopped turns keep every per-turn checklist',
  )
  assert.deepEqual(state.entries.slice(-2).map(label), ['todo:in_progress:second', 'turn:stopped'])
  state = applySessionEvent(state, turnStart(4_000))
  assert.equal(state.turnCount, 3)
  assert.equal(
    state.entries.filter((entry) => entry.kind === 'todo').length,
    2,
    'a turn without todo_write adds no block and removes none',
  )
  assert.deepEqual(state.todosByTurn?.get(1), [{ content: 'three', status: 'pending' }])
  assert.deepEqual(state.todosByTurn?.get(2), [{ content: 'second', status: 'in_progress' }])
  assertNondecreasingSeq(state.entries)
})
test('merges presented files per turn, delays display until turn end, and keeps order rules', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('deliver'))
  state = applySessionEvent(state, turnStart(1_000))

  const invalidEvents = [
    event('deliverables/presented', null),
    event('deliverables/presented', { turn: 0, callId: 'x', files: [{ path: '/repo/x' }] }),
    event('deliverables/presented', { turn: 1.5, callId: 'x', files: [{ path: '/repo/x' }] }),
    event('deliverables/presented', { turn: 1, callId: '', files: [{ path: '/repo/x' }] }),
    event('deliverables/presented', { turn: 1, callId: 'x', files: 'nope' }),
  ]
  for (const invalid of invalidEvents) state = applySessionEvent(state, invalid)
  assert.equal(state.presentedByTurn, undefined)

  state = applySessionEvent(
    state,
    event('deliverables/presented', {
      turn: 1,
      callId: 'call-p1',
      files: [
        { path: '/repo/a.md', description: 'first' },
        { path: '   ', description: 'blank' },
        { path: '/repo/b.txt', description: 42 },
        null,
        { path: '/repo/c.md' },
      ],
    }),
  )
  assert.deepEqual(state.presentedByTurn?.get(1), [
    { path: '/repo/a.md', description: 'first' },
    { path: '/repo/c.md' },
  ])
  assert.equal(
    state.entries.some((entry) => entry.kind === 'presented'),
    false,
    'running turns do not show deliveries',
  )

  state = applySessionEvent(
    state,
    presented(1, 'call-p2', [
      { path: '/repo/a.md', description: 'latest' },
      { path: '/repo/b.txt', description: 'bee' },
      { path: '/repo/c.md' },
    ]),
  )
  assert.deepEqual(state.presentedByTurn?.get(1), [
    { path: '/repo/a.md', description: 'latest' },
    { path: '/repo/c.md' },
    { path: '/repo/b.txt', description: 'bee' },
  ])
  assert.equal(
    state.entries.some((entry) => entry.kind === 'presented'),
    false,
  )

  const end = turnEnd('completed', 2_000)
  state = applySessionEvent(state, end)
  assert.deepEqual(state.entries.slice(-2).map(label), [
    'presented:/repo/a.md,/repo/c.md,/repo/b.txt',
    'turn:completed',
  ])
  const footerRef = state.entries.at(-1)
  const presentedEntry = state.entries.at(-2)
  assert.equal(presentedEntry?.kind, 'presented')
  if (presentedEntry?.kind === 'presented') {
    assert.equal(presentedEntry.key, 'presented:1')
    assert.equal(presentedEntry.seq, end.seq)
    assert.deepEqual(presentedEntry.files, state.presentedByTurn?.get(1))
  }
  assert.equal(state.turnIndexByKey.get('presented:1'), 1)
  assert.equal(state.entries.at(-1), footerRef)
  assertNondecreasingSeq(state.entries)

  const late = presented(1, 'call-late', [
    { path: '/repo/d.txt', description: 'late' },
    { path: '/repo/a.md', description: 'after end' },
  ])
  state = applySessionEvent(state, late)
  assert.equal(state.entries.filter((entry) => entry.kind === 'presented').length, 1)
  const updatedPresented = state.entries.at(-2)
  assert.equal(updatedPresented?.kind, 'presented')
  if (updatedPresented?.kind === 'presented') {
    assert.equal(updatedPresented.seq, end.seq)
    assert.deepEqual(updatedPresented.files, [
      { path: '/repo/a.md', description: 'after end' },
      { path: '/repo/c.md' },
      { path: '/repo/b.txt', description: 'bee' },
      { path: '/repo/d.txt', description: 'late' },
    ])
  }
  assert.equal(state.entries.at(-1), footerRef, 'late deliveries keep the footer object in place')
  assertNondecreasingSeq(state.entries)

  state = applySessionEvent(state, presented(2, 'call-p3', [{ path: '/repo/x.md', description: 'x' }]))
  assert.equal(
    state.entries.some((entry) => entry.key === 'presented:2'),
    false,
  )
  assert.deepEqual(state.presentedByTurn?.get(2), [{ path: '/repo/x.md', description: 'x' }])
  state = applySessionEvent(state, userMessage('second'))
  assert.equal(state.turnCount, 2)
  assert.deepEqual(state.todosByTurn, undefined)
  state = applySessionEvent(state, presented(2, 'call-p4', [{ path: '/repo/y.txt' }]))
  assert.equal(
    state.entries.some((entry) => entry.key === 'presented:2'),
    false,
    'still running',
  )
  state = applySessionEvent(state, turnEnd('aborted', 3_000))
  const stoppedRows = state.entries.slice(-2)
  assert.equal(stoppedRows[0]?.kind, 'presented')
  assert.equal(stoppedRows[1]?.kind, 'turn')
  if (stoppedRows[1]?.kind === 'turn') assert.equal(stoppedRows[1].outcome, 'stopped')
  if (stoppedRows[0]?.kind === 'presented') {
    assert.deepEqual(stoppedRows[0].files, [{ path: '/repo/x.md', description: 'x' }, { path: '/repo/y.txt' }])
  }
  assertNondecreasingSeq(state.entries)

  state = applySessionEvent(state, turnStart(4_000))
  state = applySessionEvent(state, presented(3, 'call-p5', [{ path: '/repo/z.md' }]))
  state = applySessionEvent(state, todoWrite([{ content: 'failed turn', status: 'in_progress' }]))
  const failedEnd = turnEnd('error', 5_000)
  state = applySessionEvent(state, failedEnd)
  assert.deepEqual(
    state.entries.slice(-4).map((entry) => (entry.kind === 'presented' ? 'presented' : label(entry))),
    ['presented', 'todo:in_progress:failed turn', 'notice.turnError', 'turn:failed'],
  )
  for (const entry of state.entries.slice(-4)) {
    assert.equal(entry.seq, failedEnd.seq)
    assert.equal(state.turnIndexByKey.get(entry.key), 3)
  }
  assertNondecreasingSeq(state.entries)
})

test('old state stays immutable and unknown events preserve todo and presented fields', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('first'))
  state = applySessionEvent(state, presented(1, 'call-p1', [{ path: '/repo/a.md', description: 'first' }]))
  state = applySessionEvent(state, todoWrite([{ content: 'task', status: 'pending' }]))
  const end = turnEnd('completed', 2_000)
  state = applySessionEvent(state, end)
  const previous = state
  const previousPresented = previous.presentedByTurn?.get(1)
  const previousEntries = [...previous.entries]
  const previousFooter = previous.entries.at(-1)

  state = applySessionEvent(state, assistantMessage('later'))
  assert.equal(previous.entries.length, previousEntries.length)
  assert.deepEqual(
    previous.entries.map((entry) => entry.key),
    previousEntries.map((entry) => entry.key),
    'the prior entries array and references are unchanged',
  )
  assert.equal(previous.entries.at(-1), previousFooter)
  assert.deepEqual(previous.presentedByTurn?.get(1), previousPresented)
  assert.equal(previous.todosByTurn?.get(1)?.length, 1)

  state = applySessionEvent(
    state,
    presented(1, 'call-late', [{ path: '/repo/a.md', description: 'new' }, { path: '/repo/b.txt' }]),
  )
  assert.deepEqual(previous.presentedByTurn?.get(1), previousPresented, 'the old turn map is not mutated')
  assert.deepEqual(state.presentedByTurn?.get(1), [{ path: '/repo/a.md', description: 'new' }, { path: '/repo/b.txt' }])

  const unknown = event('plugin/unknown', { payload: true })
  const next = applySessionEvent(state, unknown)
  assert.notEqual(next, state)
  assert.equal(next.entries, state.entries)
  assert.equal(next.turnIndexByKey, state.turnIndexByKey)
  assert.equal(next.todosByTurn, state.todosByTurn)
  assert.equal(next.presentedByTurn, state.presentedByTurn)
  assert.equal(next.seenSeq.has(unknown.seq), true)
})

test('incremental replay matches full replay for todo and presented events at every cut', () => {
  resetFixtureSeq()
  const events = [
    userMessage('first'),
    turnStart(1_000),
    todoWrite([{ content: 'a', status: 'in_progress' }]),
    assistantMessage('working'),
    presented(1, 'p1', [{ path: '/repo/a.md', description: 'first' }]),
    presented(1, 'p2', [{ path: '/repo/a.md', description: 'again' }, { path: '/repo/b.txt' }]),
    todoWrite([
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'pending' },
    ]),
    toolCall('call-1', 'todo_write', '{}'),
    toolResult('call-1', 'done'),
    presented(1, 'p3', [{ path: '/repo/c.txt' }]),
    turnEnd('completed', 2_000),
    presented(1, 'late', [{ path: '/repo/b.txt', description: 'late' }]),
    userMessage('second'),
    todoWrite([]),
    presented(2, 'p4', [{ path: '/repo/d.txt' }]),
    toolCall('root', 'run_code', '{}'),
    ptcStart('root', 'sub', 'present', {}),
    ptcDispatch('root', 'sub', 'present', {}, 'ok'),
    turnEnd('aborted', 3_000),
    turnStart(4_000),
  ]
  const full = applySessionEvents(emptyTranscriptState(), events)
  assertNondecreasingSeq(full.entries)
  for (let cut = 0; cut <= events.length; cut += 1) {
    let incremental = applySessionEvents(emptyTranscriptState(), events.slice(0, cut))
    incremental = applySessionEvents(incremental, events.slice(cut))
    assert.deepEqual(incremental, full, `cut ${cut} replays to the same state`)
    assert.equal(incremental.lastSeq, full.lastSeq)
    assert.equal(incremental.turnCount, full.turnCount)
    assert.equal(incremental.turnOpen, full.turnOpen)
    assertNondecreasingSeq(incremental.entries)
  }
})
