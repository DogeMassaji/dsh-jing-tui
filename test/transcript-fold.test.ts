import assert from 'node:assert/strict'
import test from 'node:test'
import { applySessionEvent, applySessionEvents, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { mergeLocalEntries } from '../src/core/transcript/overlay.js'
import type { ToolCardData, TranscriptEntry } from '../src/core/transcript/types.js'
import {
  assistantMessage,
  compactCheckpoint,
  compactionEnd,
  compactionPrune,
  compactionStart,
  compactionSummary,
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
  assert.ok(!state.entries.some((item) => item.kind === 'notice' && item.messageKey === 'notice.turnInterrupted'))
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
  assert.deepEqual(state.todos, [{ content: 'a', status: 'pending' }])
  state = applySessionEvent(
    state,
    event('todo/write', {
      todos: [
        { content: 'a', status: 'completed' },
        { content: 'b', status: 'in_progress' },
      ],
    }),
  )
  assert.deepEqual(state.todos, [
    { content: 'a', status: 'completed' },
    { content: 'b', status: 'in_progress' },
  ])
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
  assert.equal(next.todos, state.todos)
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
