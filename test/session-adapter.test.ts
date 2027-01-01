import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { LlmAttemptId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  type PendingSubmission,
  SessionAdapter,
  type SessionAdapterOptions,
} from '../src/adapters/dsh/session-adapter.js'
import type { OutgoingImage } from '../src/core/attachment/types.js'
import { SubagentReadOnlyError } from '../src/core/errors.js'
import type { AdmittedPromptContentPartLike, AttachmentsLike } from '../src/core/ports/services.js'
import type { SendWhileRunning } from '../src/core/preferences/settings.js'
import type { ModelSelectionChoice } from '../src/core/provider/model-catalog.js'
import { FakeAgent, FakeSessionQuery } from './fake-dsh.js'
import {
  compactionEnd,
  compactionStart,
  compactionSummary,
  event,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

function atSeq(event: SessionEvent, seq: number): SessionEvent {
  return { ...event, seq } as unknown as SessionEvent
}

function fakeMessage(id: string, text: string): UserMessage {
  return {
    id,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  } as unknown as UserMessage
}

type WorkspaceAwareAdapterOptions = Partial<SessionAdapterOptions> & {
  onWorkspaceRootChange?: (cwd: string) => void
}

type SubagentPromptHook = (text: string, images: readonly OutgoingImage[], delivery: 'queue' | 'steer') => Promise<void>

interface ExtendedSubagentHooks {
  readonly readOnly: boolean
  readonly prompt?: SubagentPromptHook
  readonly interrupt?: () => void
  readonly selectModel?: (selection: ModelSelectionChoice) => Promise<void>
}

function subagentHooks(hooks: ExtendedSubagentHooks): NonNullable<SessionAdapterOptions['subagent']> {
  return hooks as unknown as NonNullable<SessionAdapterOptions['subagent']>
}

function sessionModelSelector(adapter: SessionAdapter): (selection: ModelSelectionChoice) => Promise<boolean> {
  const target = adapter as unknown as { selectModel?: (selection: ModelSelectionChoice) => Promise<boolean> }
  assert.equal(typeof target.selectModel, 'function', 'SessionFeed exposes selectModel')
  if (target.selectModel === undefined) throw new Error('unreachable')
  const method = target.selectModel
  return (selection) => method.call(target, selection)
}

async function selectSessionModel(adapter: SessionAdapter, selection: ModelSelectionChoice): Promise<boolean> {
  return sessionModelSelector(adapter)(selection)
}

function workspaceRootOf(adapter: SessionAdapter): string | undefined {
  return (adapter as unknown as { workspaceRoot?: string }).workspaceRoot
}

function createAdapter(
  agent: FakeAgent,
  query?: FakeSessionQuery,
  interactions?: { close(): void },
  extra: WorkspaceAwareAdapterOptions = {},
) {
  const calls = { states: 0, drafts: 0, statuses: 0 }
  const adapter = new SessionAdapter({
    ...extra,
    agent: agent.asAgent(),
    ...(query === undefined ? {} : { sessionQuery: query.asQuery() }),
    ...(interactions === undefined ? {} : { interactions }),
    clock: () => 10_000,
    onState: () => {
      calls.states += 1
    },
    onDraft: () => {
      calls.drafts += 1
    },
    onStatus: () => {
      calls.statuses += 1
    },
  } as SessionAdapterOptions)
  return { adapter, calls }
}

type UserPromptSource = {
  kind?: unknown
  rpcId?: unknown
  clientTimeZone?: unknown
}

const IANA_AREA_LOCATION = /^[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+$/

/** Test-local oracle mirroring DSH's strict `canonicalizeTimeZone` boundary. */
function canonicalTimeZone(value: string): string | undefined {
  if (value.length === 0 || value.trim() !== value) return undefined
  if (value !== 'UTC' && !IANA_AREA_LOCATION.test(value)) return undefined
  let canonical: string
  try {
    canonical = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    return undefined
  }
  if (canonical !== 'UTC' && !IANA_AREA_LOCATION.test(canonical)) return undefined
  return canonical
}

function expectedLocalTimeZone(): string | undefined {
  try {
    return canonicalTimeZone(new Intl.DateTimeFormat().resolvedOptions().timeZone)
  } catch {
    return undefined
  }
}

function assertUserPromptSource(
  message: UserMessage | undefined,
  label: string,
): { rpcId: string; clientTimeZone: string | undefined } {
  assert.ok(message !== undefined, `${label}: user message was submitted`)
  const source = message.source as unknown as UserPromptSource
  assert.equal(source.kind, 'user', `${label}: source.kind is user`)
  assert.equal(typeof source.rpcId, 'string', `${label}: source.rpcId is a string`)
  if (typeof source.rpcId !== 'string') throw new Error('unreachable')
  assert.ok(source.rpcId.length > 0, `${label}: source.rpcId is non-empty`)
  const expectedZone = expectedLocalTimeZone()
  if (expectedZone === undefined) {
    assert.equal(
      'clientTimeZone' in source,
      false,
      `${label}: source omits clientTimeZone when the local zone is unusable`,
    )
    assert.equal(source.clientTimeZone, undefined, `${label}: source.clientTimeZone is undefined`)
  } else {
    assert.equal(typeof source.clientTimeZone, 'string', `${label}: source.clientTimeZone is a string`)
    if (typeof source.clientTimeZone !== 'string') throw new Error('unreachable')
    assert.equal(source.clientTimeZone, expectedZone, `${label}: source.clientTimeZone equals the canonical local zone`)
    assert.equal(
      canonicalTimeZone(source.clientTimeZone),
      source.clientTimeZone,
      `${label}: clientTimeZone is canonical`,
    )
  }
  return {
    rpcId: source.rpcId,
    clientTimeZone: typeof source.clientTimeZone === 'string' ? source.clientTimeZone : undefined,
  }
}

test('subscribes before taking the live cut and replays the gap', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  const live = atSeq(userMessage('live message'), 2)
  agent.emitSession(live)
  query.pending.get('session-test')?.([atSeq(userMessage('snapshot message'), 1)])
  await loading

  assert.deepEqual(
    adapter.state.entries.map((entry) => (entry.kind === 'user' ? entry.text : entry.kind)),
    ['snapshot message', 'live message'],
  )
})

test('detach releases the UI without cancelling the agent', async () => {
  const agent = new FakeAgent()
  agent.status = 'running'
  let closed = 0
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query, {
    close: () => {
      closed += 1
    },
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  adapter.detach()
  assert.equal(agent.cancels.length, 0)
  assert.equal(closed, 1)
  for (const event of ['session/event', 'agent/assistant-stream', 'agent/status', 'agent/error']) {
    assert.equal(agent.listeners.get(event)?.size ?? 0, 0, `${event} stays subscribed`)
  }
  const before = adapter.state
  agent.emitSession(atSeq(userMessage('after detach'), 2))
  assert.equal(adapter.state, before)

  adapter.shutdown()
  assert.equal(agent.cancels.length, 0)
  assert.equal(closed, 1)
})

test('hydrates from the live observation, releases it and never reads the log', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([atSeq(userMessage('from the live cut'), 1)])
  await loading

  assert.deepEqual(query.calls, ['session-test'])
  assert.deepEqual(query.projectionModes, ['none'])
  assert.deepEqual(query.disposals, ['session-test'])
  assert.deepEqual(query.reads, [])
  assert.equal(adapter.state.entries[0]?.kind, 'user')
})

test('surfaces a lazily failing cut as a session error and releases the lease', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  query.eventsError = new Error('cut unavailable')
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  const notice = adapter.state.entries.find((entry) => entry.kind === 'notice')
  assert.ok(notice !== undefined)
  if (notice.kind === 'notice') {
    assert.equal(notice.messageKey, 'error.session')
    assert.equal(notice.params?.reason, 'cut unavailable')
  }
  assert.deepEqual(query.disposals, ['session-test'])
})

test('surfaces an observation failure as a session error and stays usable', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  query.fail = new Error('log unavailable')
  const { adapter } = createAdapter(agent, query)
  await adapter.load()

  const notice = adapter.state.entries.find((entry) => entry.kind === 'notice')
  assert.ok(notice !== undefined)
  if (notice.kind === 'notice') {
    assert.equal(notice.messageKey, 'error.session')
    assert.equal(notice.params?.reason, 'log unavailable')
  }
  assert.deepEqual(query.disposals, [])
})

test('deduplicates repeated sequence numbers', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  const message = atSeq(userMessage('once'), 1)
  agent.emitSession(message)
  query.pending.get('session-test')?.([])
  await loading
  agent.emitSession(message)
  assert.equal(adapter.state.entries.length, 1)
})

test('sends followup when idle and steer when running', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.status = 'idle'
  await adapter.send('first')
  agent.status = 'running'
  await adapter.send('second')
  assert.equal(agent.followups.length, 1)
  assert.equal(agent.steers.length, 1)
  assert.equal(agent.followups[0]?.content[0]?.type, 'text')
})

test('reports a unique rpcId and the canonical local time zone on ordinary prompt submissions', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let mode: SendWhileRunning = 'interject'
  const { adapter } = createAdapter(agent, query, undefined, { submissionMode: () => mode })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.status = 'idle'
  await adapter.send('idle followup')
  const idle = assertUserPromptSource(agent.followups[0], 'idle followup')

  agent.status = 'running'
  await adapter.send('running steer')
  const steer = assertUserPromptSource(agent.steers[0], 'running steer')

  mode = 'queue'
  await adapter.send('running queue')
  const queue = assertUserPromptSource(agent.followups[1], 'running queue')

  assert.equal(new Set([idle.rpcId, steer.rpcId, queue.rpcId]).size, 3, 'each submission carries a distinct rpcId')
})

test('submissions omit clientTimeZone when the runtime local time zone is unusable', async () => {
  const originalTimeZone = process.env.TZ
  process.env.TZ = 'EST5EDT'
  try {
    assert.equal(expectedLocalTimeZone(), undefined, 'EST5EDT is rejected by the local-zone oracle')
    const agent = new FakeAgent()
    const query = new FakeSessionQuery()
    const { adapter } = createAdapter(agent, query)
    const loading = adapter.load()
    query.pending.get('session-test')?.([])
    await loading

    agent.status = 'idle'
    await adapter.send('still delivered')
    assert.equal(agent.followups.length, 1)
    assert.deepEqual(agent.followups[0]?.content, [{ type: 'text', text: 'still delivered' }])
    const source = assertUserPromptSource(agent.followups[0], 'unusable local zone')
    assert.equal(source.clientTimeZone, undefined)
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }
})

test('routes running submissions by mode and projects inbox membership', async () => {
  const agent = new FakeAgent()
  agent.mirrorInbox = true
  const query = new FakeSessionQuery()
  let mode: SendWhileRunning = 'interject'
  const snapshots: PendingSubmission[][] = []
  const { adapter } = createAdapter(agent, query, undefined, {
    submissionMode: () => mode,
    onPending: (pending) => snapshots.push([...pending]),
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.status = 'running'
  await adapter.send('steer me')
  assert.equal(agent.steers.length, 1)
  assert.equal(snapshots.at(-1)?.[0]?.mode, 'interject')
  assert.equal(snapshots.at(-1)?.[0]?.text, 'steer me')
  assert.equal(snapshots.at(-1)?.[0]?.time, 10_000, 'pending rows carry the injected clock time')

  mode = 'queue'
  await adapter.send('queue me')
  assert.equal(agent.followups.length, 1)
  assert.deepEqual(
    snapshots.at(-1)?.map((pending) => [pending.text, pending.mode]),
    [
      ['steer me', 'interject'],
      ['queue me', 'queue'],
    ],
  )

  agent.claimInbox(agent.steers[0]?.id ?? 'missing')
  assert.deepEqual(
    snapshots.at(-1)?.map((pending) => pending.text),
    ['queue me'],
  )

  assert.equal(adapter.removePending(agent.followups[0]?.id ?? 'missing'), true)
  assert.deepEqual(snapshots.at(-1), [])
  assert.equal(adapter.pendingSubmissions.length, 0)
})

test('keeps three running submissions in order and undoes only the newest', async () => {
  const agent = new FakeAgent()
  agent.mirrorInbox = true
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.status = 'running'
  await adapter.send('one')
  await adapter.send('two')
  await adapter.send('three')
  assert.deepEqual(
    adapter.pendingSubmissions.map((pending) => pending.text),
    ['one', 'two', 'three'],
  )
  assert.equal(adapter.removePending(agent.steers[2]?.id ?? 'missing'), true)
  assert.deepEqual(
    adapter.pendingSubmissions.map((pending) => pending.text),
    ['one', 'two'],
  )
})

test('idle submissions ignore the running preference and stay unpending', async () => {
  const agent = new FakeAgent()
  agent.mirrorInbox = true
  const query = new FakeSessionQuery()
  let mode: SendWhileRunning = 'queue'
  const snapshots: PendingSubmission[][] = []
  const { adapter } = createAdapter(agent, query, undefined, {
    submissionMode: () => mode,
    onPending: (pending) => snapshots.push([...pending]),
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.status = 'idle'
  await adapter.send('normal turn')
  assert.equal(agent.followups.length, 1)
  assert.equal(agent.steers.length, 0)
  assert.equal(adapter.pendingSubmissions.length, 0)
  assert.deepEqual(snapshots, [])
  mode = 'interject'
})

test('seeds pending from the live inbox and clears it on detach', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const snapshots: PendingSubmission[][] = []
  const step = fakeMessage('msg-step', 'next step text')
  const turn = fakeMessage('msg-turn', 'next turn text')
  agent.inbox.nextStep.push(step)
  agent.inbox.nextTurn.push(turn)
  const { adapter } = createAdapter(agent, query, undefined, {
    onPending: (pending) => snapshots.push([...pending]),
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  assert.deepEqual(
    adapter.pendingSubmissions.map((pending) => [pending.messageId, pending.mode, pending.text]),
    [
      ['msg-step', 'interject', 'next step text'],
      ['msg-turn', 'queue', 'next turn text'],
    ],
  )
  adapter.detach()
  assert.deepEqual(adapter.pendingSubmissions, [])
  assert.deepEqual(snapshots.at(-1), [])
})

test('seeds cross-list order from durable inbox splices, not list order', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const olderQueue = fakeMessage('msg-older-queue', 'older queue')
  const newerInterject = fakeMessage('msg-newer-step', 'newer interject')
  agent.inbox.nextTurn.push(olderQueue)
  agent.inbox.nextStep.push(newerInterject)
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([
    event('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [olderQueue] }, { seq: 1 }),
    event('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [newerInterject] }, { seq: 2 }),
  ])
  await loading

  assert.deepEqual(
    adapter.pendingSubmissions.map((pending) => pending.text),
    ['older queue', 'newer interject'],
  )
  assert.equal(adapter.removePending(newerInterject.id), true)
  assert.deepEqual(
    adapter.pendingSubmissions.map((pending) => pending.text),
    ['older queue'],
  )
})

test('projects external client inserts while running but not idle followups', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  const idle = fakeMessage('msg-idle', 'idle from another client')
  agent.status = 'idle'
  agent.acceptInbox(idle, 'next-turn')
  assert.equal(adapter.pendingSubmissions.length, 0)

  const external = fakeMessage('msg-external', 'external interject')
  agent.status = 'running'
  agent.acceptInbox(external, 'next-step')
  assert.deepEqual(
    adapter.pendingSubmissions.map((pending) => [pending.text, pending.mode]),
    [['external interject', 'interject']],
  )
  assert.equal(adapter.removePending(external.id), true)
  assert.equal(adapter.pendingSubmissions.length, 0)
})

test('cancel keeps a pending row and still allows undo', async () => {
  const agent = new FakeAgent()
  agent.mirrorInbox = true
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.status = 'running'
  await adapter.send('keep me')
  assert.equal(adapter.pendingSubmissions.length, 1)
  adapter.cancel()
  assert.equal(agent.cancels.length, 1)
  assert.equal(agent.inbox.nextStep.length, 1)
  assert.equal(adapter.pendingSubmissions.length, 1)
  assert.equal(adapter.removePending(agent.steers[0]?.id ?? 'missing'), true)
  assert.equal(adapter.pendingSubmissions.length, 0)
})

test('a claimed-before-remove message drops the pending row without deleting another', async () => {
  const agent = new FakeAgent()
  agent.mirrorInbox = true
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.status = 'running'
  await adapter.send('first')
  await adapter.send('second')
  const first = agent.steers[0]
  const second = agent.steers[1]
  assert.ok(first !== undefined && second !== undefined)

  // DSH consumed the first without an event reaching this adapter.
  agent.inbox.nextStep.splice(0, 1)
  assert.equal(adapter.removePending(first.id), false)
  assert.deepEqual(
    adapter.pendingSubmissions.map((pending) => pending.messageId),
    [second.id],
  )
  assert.equal(agent.steers.length, 2)
})

test('refreshes context pressure on request/context and assistant/message before turn end', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let pressure: { pressureTokens?: number; contextWindow?: number } = {}
  let reads = 0
  const { adapter } = createAdapter(agent, query, undefined, {
    tokenMeter: {
      contextPressure: () => {
        reads += 1
        return pressure
      },
    },
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading
  assert.equal(reads, 1, 'hydration reads the initial pressure')
  assert.equal(adapter.currentStatus.contextWindow, undefined)

  pressure = { contextWindow: 100_000 }
  agent.emitSession(event('request/context', { provider: 'p', model: 'm', contextWindow: 100_000 }))
  assert.equal(reads, 2)
  assert.equal(adapter.currentStatus.contextWindow, 100_000)
  assert.equal(adapter.currentStatus.contextPercent, undefined)

  pressure = { pressureTokens: 9_000, contextWindow: 100_000 }
  agent.emitSession(
    event('assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'assistant-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'model' },
      },
      stream: [],
      usage: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 105 },
    }),
  )
  assert.equal(reads, 3)
  assert.equal(adapter.currentStatus.contextTokens, 9_000, 'the live meter wins over usage fallback')
  assert.equal(adapter.currentStatus.contextPercent, 9)
})

test('compaction events refresh occupancy from projected tokens before the next turn', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let pressure: { pressureTokens?: number; projectedTokens?: number; contextWindow?: number } = {}
  const { adapter } = createAdapter(agent, query, undefined, {
    tokenMeter: { contextPressure: () => pressure },
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  pressure = { pressureTokens: 543_466, projectedTokens: 543_608, contextWindow: 1_048_576 }
  agent.emitSession(event('request/context', { provider: 'p', model: 'm', contextWindow: 1_048_576 }))
  agent.emitSession(
    event('assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'assistant-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'model' },
      },
      stream: [],
      usage: {
        inputTokens: 100_000,
        outputTokens: 100,
        cacheReadTokens: 443_466,
        cacheWriteTokens: 0,
        totalTokens: 543_566,
      },
    }),
  )
  assert.equal(adapter.currentStatus.contextTokens, 543_608, 'the projection value wins before compaction')
  assert.equal(adapter.currentStatus.contextPercent, 52)

  pressure = { pressureTokens: 543_466, projectedTokens: 135_317, contextWindow: 1_048_576 }
  agent.emitSession(compactionStart('c1'))
  agent.emitSession(compactionSummary('c1', 410_411))
  agent.emitSession(
    event(
      'user/message',
      {
        id: 'checkpoint-1',
        role: 'user',
        content: [{ type: 'text', text: 'condensed history' }],
        source: { kind: 'compact-checkpoint', compactionId: 'c1' },
      },
      { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 } },
    ),
  )
  assert.equal(adapter.currentStatus.contextTokens, 135_317, 'the replacement refreshes before compaction ends')
  assert.equal(adapter.currentStatus.contextPercent, 13)

  pressure = { pressureTokens: 543_466, projectedTokens: 130_000, contextWindow: 1_048_576 }
  agent.emitSession(compactionEnd('c1'))
  assert.equal(adapter.currentStatus.contextTokens, 130_000, 'compaction end also refreshes')
  assert.equal(adapter.currentStatus.contextPercent, 12)
})

test('a replaced tool result refreshes occupancy from projected tokens', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let pressure: { pressureTokens?: number; projectedTokens?: number; contextWindow?: number } = {
    pressureTokens: 200_000,
    projectedTokens: 200_000,
    contextWindow: 1_048_576,
  }
  const { adapter } = createAdapter(agent, query, undefined, {
    tokenMeter: { contextPressure: () => pressure },
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.emitSession(event('request/context', { provider: 'p', model: 'm', contextWindow: 1_048_576 }))
  assert.equal(adapter.currentStatus.contextTokens, 200_000)
  assert.equal(adapter.currentStatus.contextPercent, 19)

  agent.emitSession(toolCall('call-1', 'bash', '{"command":"big"}'))
  const original = toolResult('call-1', 'large output')
  agent.emitSession(original)

  pressure = { pressureTokens: 200_000, projectedTokens: 120_000, contextWindow: 1_048_576 }
  agent.emitSession(
    event(
      'tool/result',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'tool-pruned',
          role: 'tool',
          toolCallId: 'call-1',
          content: [{ type: 'text', text: 'pruned output' }],
          source: { kind: 'tool' },
          isError: false,
        },
      },
      { surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq } },
    ),
  )
  assert.equal(adapter.currentStatus.contextTokens, 120_000)
  assert.equal(adapter.currentStatus.contextPercent, 11)
})

test('projects request context and usage without a token meter on the first turn', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.emitSession(event('request/context', { provider: 'p', model: 'm', contextWindow: 64_000 }))
  agent.emitSession(
    event('assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'assistant-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'model' },
      },
      stream: [],
      usage: { inputTokens: 1_000, outputTokens: 5, cacheReadTokens: 2_000, cacheWriteTokens: 0, totalTokens: 3_005 },
    }),
  )
  const status = adapter.currentStatus
  assert.equal(status.contextTokens, 3_000)
  assert.equal(status.contextWindow, 64_000)
  assert.equal(status.contextPercent, 5)
})

test('cancel keeps inbox and marks the status as cancelling', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  agent.status = 'running'
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  adapter.cancel()
  assert.equal(agent.cancels.length, 1)
  assert.deepEqual(agent.cancels[0], { cause: { kind: 'user' }, options: { keepInbox: true } })
  assert.equal(adapter.currentStatus.phase, 'cancelling')
})

test('degrades without session query and unsubscribes on shutdown', async () => {
  const agent = new FakeAgent()
  let closed = 0
  const { adapter } = createAdapter(agent, undefined, {
    close: () => {
      closed += 1
    },
  })
  await adapter.load()
  const notice = adapter.state.entries.find((entry) => entry.kind === 'notice')
  assert.ok(notice !== undefined)
  if (notice.kind === 'notice') assert.equal(notice.messageKey, 'error.noSessionQuery')

  const before = adapter.state
  adapter.shutdown()
  agent.emitSession(atSeq(userMessage('after shutdown'), 3))
  assert.equal(adapter.state, before)
  assert.equal(closed, 1)
})

test('ignores a snapshot that resolves after shutdown and clears cancelling on idle', async () => {
  const agent = new FakeAgent()
  agent.status = 'running'
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  adapter.cancel()
  agent.emitStatus('idle')
  assert.equal(adapter.currentStatus.phase, 'idle')

  adapter.shutdown()
  query.pending.get('session-test')?.([atSeq(userMessage('too late'), 1)])
  await loading
  assert.equal(adapter.state.entries.length, 0)
})

test('falls back to the profile default model before the first request', async () => {
  const agent = new FakeAgent()
  agent.model.current = () => undefined
  const query = new FakeSessionQuery()
  const adapter = new SessionAdapter({
    agent: agent.asAgent(),
    sessionQuery: query.asQuery(),
    defaultModel: 'fallback-model',
    onState: () => {},
    onDraft: () => {},
    onStatus: () => {},
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading
  assert.equal(adapter.currentStatus.model, 'fallback-model')
})

test('hydrates in chunks so a long history does not block the first frames', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let states = 0
  let yields = 0
  const adapter = new SessionAdapter({
    agent: agent.asAgent(),
    sessionQuery: query.asQuery(),
    loadChunkSize: 2,
    yieldToLoop: async () => {
      yields += 1
    },
    onState: () => {
      states += 1
    },
    onDraft: () => {},
    onStatus: () => {},
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([
    atSeq(userMessage('one'), 1),
    atSeq(userMessage('two'), 2),
    atSeq(userMessage('three'), 3),
    atSeq(userMessage('four'), 4),
    atSeq(userMessage('five'), 5),
  ])
  await loading
  assert.equal(yields, 2)
  assert.ok(states >= 3)
  assert.equal(adapter.state.entries.length, 5)
})

test('one malformed event is reported and skipped without poisoning the transcript', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const malformed = {
    type: 'user/message',
    seq: 2,
    time: 2,
    get data(): never {
      throw new Error('bad payload')
    },
  }
  const loading = adapter.load()
  query.pending.get('session-test')?.([
    atSeq(userMessage('before'), 1),
    malformed as never,
    atSeq(userMessage('after'), 3),
  ])
  await loading
  assert.equal(adapter.state.entries.length, 3)
  assert.equal(adapter.state.entries[0]?.kind, 'user')
  assert.equal(adapter.state.entries[1]?.kind, 'notice')
  if (adapter.state.entries[1]?.kind === 'notice') {
    assert.equal(adapter.state.entries[1].messageKey, 'notice.badEvent')
  }
  assert.equal(adapter.state.entries[2]?.kind, 'user')
})

test('folds durable job history from hydration and keeps folding live events', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  query.pending.get('session-test')?.([
    event(
      'job/registered',
      { jobId: 'bash-1', owner: 'session-test', kind: 'bash', label: 'npm test', startedAt: 100 },
      { seq: 1 },
    ),
    event(
      'job/settled',
      {
        jobId: 'bash-1',
        owner: 'session-test',
        kind: 'bash',
        label: 'npm test',
        startedAt: 100,
        finishedAt: 250,
        status: 'completed',
        cause: 'producer',
        producerReported: true,
      },
      { seq: 2 },
    ),
    event(
      'job/registered',
      { jobId: 'parent-job', owner: 'parent', kind: 'bash', label: 'parent work', startedAt: 300 },
      { seq: 3 },
    ),
  ])
  await loading
  assert.equal(adapter.isHydrated, true)
  assert.deepEqual(adapter.jobHistoryRows, [
    {
      id: 'bash-1',
      owner: 'session-test',
      label: 'npm test',
      status: 'completed',
      startedAt: 100,
      finishedAt: 250,
    },
  ])

  agent.emitSession(
    event(
      'job/registered',
      { jobId: 'bash-2', owner: 'session-test', kind: 'bash', label: 'build', startedAt: 400 },
      { seq: 4 },
    ),
  )
  assert.deepEqual(
    adapter.jobHistoryRows.map((row) => [row.id, row.status]),
    [
      ['bash-1', 'completed'],
      ['bash-2', 'running'],
    ],
  )

  agent.emitSession(
    event(
      'job/settled',
      {
        jobId: 'bash-2',
        owner: 'session-test',
        kind: 'bash',
        label: 'build',
        startedAt: 400,
        finishedAt: 500,
        status: 'failed',
        cause: 'producer',
        producerReported: true,
        detail: 'exit code: 1',
      },
      { seq: 5 },
    ),
  )
  assert.deepEqual(
    adapter.jobHistoryRows.map((row) => [row.id, row.status, row.finishedAt]),
    [
      ['bash-1', 'completed', 250],
      ['bash-2', 'failed', 500],
    ],
  )
})

test('no session query leaves the job history empty', async () => {
  const agent = new FakeAgent()
  const { adapter } = createAdapter(agent)
  await adapter.load()
  assert.equal(adapter.isHydrated, true)
  assert.equal(adapter.jobHistoryRows.length, 0)

  agent.emitSession(
    event(
      'job/registered',
      { jobId: 'bash-live', owner: 'session-test', kind: 'bash', label: 'live', startedAt: 10 },
      { seq: 1 },
    ),
  )
  assert.deepEqual(
    adapter.jobHistoryRows.map((row) => [row.id, row.status]),
    [['bash-live', 'running']],
  )
})

test('classifies foreground bash from tool results and notifies the dock hook', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  let changes = 0
  const { adapter } = createAdapter(agent, undefined, undefined, {
    onJobHistoryChange: () => {
      changes += 1
    },
  })
  await adapter.load()

  agent.emitSession(
    event(
      'job/registered',
      {
        jobId: 'bash-fg',
        owner: 'session-test',
        kind: 'bash',
        label: 'echo hi',
        startedAt: 10,
        toolCall: { callId: 'call-fg', rootCallId: 'call-fg' },
      },
      { seq: 1 },
    ),
  )
  assert.equal(adapter.isJobVisible('bash-fg'), false)
  assert.equal(adapter.jobHistoryRows.length, 0)

  agent.emitSession(toolResult('call-fg', 'hi'))
  assert.equal(adapter.isJobVisible('bash-fg'), false)
  assert.equal(changes, 1, 'the live tool result notifies the dock once')
  assert.equal(adapter.jobHistoryRows.length, 0)

  agent.emitSession(
    event(
      'job/registered',
      {
        jobId: 'bash-bg',
        owner: 'session-test',
        kind: 'bash',
        label: 'sleep 60',
        startedAt: 20,
        toolCall: { callId: 'call-bg', rootCallId: 'call-bg' },
      },
      { seq: 3 },
    ),
  )
  assert.equal(adapter.isJobVisible('bash-bg'), false)
  agent.emitSession(toolResult('call-bg', 'started background job bash-bg'))
  assert.equal(adapter.isJobVisible('bash-bg'), true)
  assert.equal(changes, 2)
  assert.deepEqual(
    adapter.jobHistoryRows.map((row) => row.id),
    ['bash-bg'],
  )
})

test('the per-event fallback still collects job history without duplicates', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const malformed = {
    type: 'user/message',
    seq: 2,
    time: 2,
    get data(): never {
      throw new Error('bad payload')
    },
  }
  const loading = adapter.load()
  query.pending.get('session-test')?.([
    event(
      'job/registered',
      { jobId: 'bash-1', owner: 'session-test', kind: 'bash', label: 'npm test', startedAt: 100 },
      { seq: 1 },
    ),
    malformed as never,
    event(
      'job/settled',
      {
        jobId: 'bash-1',
        owner: 'session-test',
        kind: 'bash',
        label: 'npm test',
        startedAt: 100,
        finishedAt: 200,
        status: 'killed',
        cause: 'teardown',
        producerReported: true,
      },
      { seq: 3 },
    ),
  ])
  await loading
  assert.deepEqual(adapter.jobHistoryRows, [
    {
      id: 'bash-1',
      owner: 'session-test',
      label: 'npm test',
      status: 'killed',
      startedAt: 100,
      finishedAt: 200,
    },
  ])
})

function imageLLM(inputModalities: readonly string[] = ['text', 'image']) {
  return {
    listProviders: () => [],
    listModels: async () => [],
    resolveModelInfo: async () => ({
      provider: 'fake',
      id: 'fake-model',
      name: 'Fake',
      inputModalities,
    }),
  }
}

test('admits images and builds an image UserMessage', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const admitted: unknown[] = []
  const attachments: AttachmentsLike = {
    readImage: async (ref) => ({ ref, data: new Uint8Array([1]) }),
    admitPromptContent: async (parts) => {
      admitted.push(...parts)
      return parts.map((part, index): AdmittedPromptContentPartLike => {
        if (part.type !== 'image' || 'attachment' in part) return part
        return {
          type: 'image',
          attachment: {
            attachmentId: `a-${index}` as ImageAttachmentRef['attachmentId'],
            mediaType: part.mediaType,
            bytes: 3,
            width: 1,
            height: 1,
            ...(part.name === undefined ? {} : { name: part.name }),
          },
        }
      })
    },
  }
  const { adapter } = createAdapter(agent, query, undefined, { attachments: () => attachments, llm: () => imageLLM() })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  await adapter.send('look', [
    {
      data: new Uint8Array([1, 2, 3]),
      mediaType: 'image/png',
      name: 'a.png',
    },
  ])
  assert.equal(admitted.length, 2)
  assert.deepEqual((admitted[0] as { type: string }).type, 'text')
  assert.deepEqual((admitted[1] as { type: string; mediaType: string }).type, 'image')
  assert.deepEqual((admitted[1] as { data: string }).data, 'AQID')
  const content = agent.followups[0]?.content ?? []
  assert.equal(content[0]?.type, 'text')
  assert.equal(content[1]?.type, 'image')
  if (content[1]?.type === 'image') {
    assert.equal(content[1].attachment.mediaType, 'image/png')
    assert.equal(content[1].attachment.name, 'a.png')
  }
})

test('image submissions report a user source with rpcId and the canonical local time zone', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const attachments: AttachmentsLike = {
    readImage: async (ref) => ({ ref, data: new Uint8Array([1]) }),
    admitPromptContent: async (parts) => parts as unknown as AdmittedPromptContentPartLike[],
  }
  const { adapter } = createAdapter(agent, query, undefined, { attachments: () => attachments, llm: () => imageLLM() })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  await adapter.send('with image', [{ data: new Uint8Array([1, 2, 3]), mediaType: 'image/png', name: 'a.png' }])
  assert.equal(agent.followups.length, 1)
  assertUserPromptSource(agent.followups[0], 'image submission')
})

test('rejects images for a text-only model or a profile without attachments', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const image = { data: new Uint8Array([1]), mediaType: 'image/png' as const }
  const { adapter } = createAdapter(agent, query, undefined, { llm: () => imageLLM(['text']) })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading
  await assert.rejects(() => adapter.send('look', [image]), /does not support image input/u)
  assert.equal(agent.followups.length, 0)

  const { adapter: noStore } = createAdapter(agent, query, undefined, { llm: () => imageLLM() })
  await assert.rejects(() => noStore.send('look', [image]), /attachments are unavailable/u)
  assert.equal(agent.followups.length, 0)
})

test('keeps image submissions in order when admission is slow', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const attachments: AttachmentsLike = {
    readImage: async (ref) => ({ ref, data: new Uint8Array([1]) }),
    admitPromptContent: async (parts) => {
      await gate
      return parts as unknown as AdmittedPromptContentPartLike[]
    },
  }
  const { adapter } = createAdapter(agent, query, undefined, { attachments: () => attachments, llm: () => imageLLM() })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  const first = adapter.send('', [{ data: new Uint8Array([1]), mediaType: 'image/png' }])
  const second = adapter.send('text')
  release?.()
  await Promise.all([first, second])
  assert.equal(agent.followups.length, 2)
  assert.equal(agent.followups[0]?.content[0]?.type, 'image')
  assert.equal(agent.followups[1]?.content[0]?.type, 'text')
})

test('content marker flips once when the first non-notice entry appears', async () => {
  const agent = new FakeAgent()
  let contentCalls = 0
  const { adapter } = createAdapter(agent, undefined, undefined, {
    onContent: () => {
      contentCalls += 1
    },
  })
  await adapter.load()
  assert.equal(adapter.hasContent, false, 'a notice-only transcript is not content')
  assert.equal(contentCalls, 0)

  agent.emitSession(atSeq(userMessage('hello'), 1))
  assert.equal(adapter.hasContent, true)
  assert.equal(contentCalls, 1)
  agent.emitSession(atSeq(userMessage('again'), 2))
  assert.equal(contentCalls, 1, 'content is reported only once')
})

test('content marker reports historical entries folded during hydration', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let contentCalls = 0
  const { adapter } = createAdapter(agent, query, undefined, {
    onContent: () => {
      contentCalls += 1
    },
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([atSeq(userMessage('from history'), 1)])
  await loading
  assert.equal(adapter.hasContent, true)
  assert.equal(contentCalls, 1)
})

test('tracks the live token rate from accepted stream frames and keeps it within the session', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let now = 10_000
  const adapter = new SessionAdapter({
    agent: agent.asAgent(),
    sessionQuery: query.asQuery(),
    clock: () => now,
    onState: () => {},
    onDraft: () => {},
    onStatus: () => {},
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  const attemptId = 'attempt-rate' as LlmAttemptId
  agent.emitStream({ type: 'start', attemptId, revision: 1, turn: 1, step: 1 })
  assert.equal(adapter.currentStatus.tokenRate, undefined, 'no output yet in this session')

  now = 11_000
  agent.emitStream({
    type: 'chunk',
    attemptId,
    revision: 2,
    index: 0,
    time: now,
    chunk: { type: 'text-delta', index: 0, text: 'a'.repeat(400) },
  })
  // A stale duplicate must not add tokens to the window.
  agent.emitStream({
    type: 'chunk',
    attemptId,
    revision: 2,
    index: 0,
    time: now,
    chunk: { type: 'text-delta', index: 0, text: 'b'.repeat(4_000) },
  })
  now = 12_000
  assert.equal(adapter.currentStatus.tokenRate, 50, '100 estimated tokens over the 2s window')

  agent.emitStream({
    type: 'chunk',
    attemptId,
    revision: 3,
    index: 1,
    time: now,
    chunk: { type: 'reasoning-delta', index: 1, text: 'r'.repeat(40) },
  })
  now = 13_000
  assert.equal(adapter.currentStatus.tokenRate, 55, '110 tokens over the full 2s window')

  agent.emitStream({
    type: 'end',
    attemptId,
    revision: 4,
    index: 2,
    outcome: { kind: 'abandoned' },
  })
  now = 20_000
  assert.equal(adapter.currentStatus.tokenRate, 55, 'stream end keeps the final rate')

  // A new stream in the same session starts from the previous rate until new output arrives.
  agent.emitStream({ type: 'start', attemptId, revision: 5, turn: 2, step: 1 })
  assert.equal(adapter.currentStatus.tokenRate, 55, 'a new stream carries the last rate')
  now = 21_000
  agent.emitStream({
    type: 'chunk',
    attemptId,
    revision: 6,
    index: 0,
    time: now,
    chunk: { type: 'text-delta', index: 0, text: 'c'.repeat(400) },
  })
  now = 22_000
  assert.equal(adapter.currentStatus.tokenRate, 50, 'new output recomputes the live rate')

  agent.emitSession(turnStart(22_000))
  assert.equal(adapter.currentStatus.tokenRate, 50, 'turn/start keeps the rate')
  agent.emitSession(turnEnd('completed', 23_000))
  assert.equal(adapter.currentStatus.tokenRate, 50, 'turn/end keeps the rate')

  agent.emitSession(event('session/end-seed', {}))
  assert.equal(adapter.currentStatus.tokenRate, undefined, 're-entering the session clears the rate')

  now = 23_500
  agent.emitStream({
    type: 'chunk',
    attemptId,
    revision: 7,
    index: 1,
    time: now,
    chunk: { type: 'text-delta', index: 0, text: 'd'.repeat(400) },
  })
  assert.equal(adapter.currentStatus.tokenRate, undefined, 'a chunk without a live window is ignored')
})

test('a borrowed adapter shutdown detaches without cancelling the running agent', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let closed = 0
  const { adapter } = createAdapter(
    agent,
    query,
    {
      close: () => {
        closed += 1
      },
    },
    { owned: false },
  )
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading
  agent.status = 'running'
  adapter.shutdown()
  assert.equal(agent.cancels.length, 0, 'borrowed sessions are never cancelled')
  assert.equal(closed, 1)
  assert.equal(agent.listeners.get('session/event')?.size ?? 0, 0)
})

test('suppressed hydration frames still yield between chunks and emit only the final page', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  let yields = 0
  let states = 0
  const adapter = new SessionAdapter({
    agent: agent.asAgent(),
    sessionQuery: query.asQuery(),
    loadChunkSize: 2,
    emitHydrationFrames: false,
    yieldToLoop: async () => {
      yields += 1
    },
    onState: () => {
      states += 1
    },
    onDraft: () => {},
    onStatus: () => {},
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([
    atSeq(userMessage('one'), 1),
    atSeq(userMessage('two'), 2),
    atSeq(userMessage('three'), 3),
    atSeq(userMessage('four'), 4),
    atSeq(userMessage('five'), 5),
  ])
  await loading
  assert.equal(yields, 2, 'chunks still yield to the event loop')
  assert.equal(states, 1, 'only the final state is emitted')
  assert.equal(adapter.state.entries.length, 5)
})

test('live continuable subagent sends through the prompt hook and cancels through interrupt', async () => {
  const agent = new FakeAgent()
  agent.status = 'running'
  let submissionMode: SendWhileRunning = 'interject'
  const prompts: Array<{ text: string; images: readonly OutgoingImage[]; delivery: 'queue' | 'steer' }> = []
  let interrupts = 0
  const { adapter } = createAdapter(agent, undefined, undefined, {
    submissionMode: () => submissionMode,
    subagent: subagentHooks({
      readOnly: false,
      prompt: async (text, images, delivery) => {
        prompts.push({ text, images, delivery })
      },
      interrupt: () => {
        interrupts += 1
      },
    }),
  })
  await adapter.send('follow up')
  assert.deepEqual(prompts, [{ text: 'follow up', images: [], delivery: 'steer' }])
  assert.equal(agent.followups.length, 0)
  assert.equal(agent.steers.length, 0)

  submissionMode = 'queue'
  await adapter.send('later')
  assert.deepEqual(prompts.at(-1), { text: 'later', images: [], delivery: 'queue' })

  adapter.cancel()
  assert.equal(interrupts, 1)
  assert.equal(agent.cancels.length, 0, 'subagent cancel uses the subagent interrupt route')
})

test('subagent prompt hook receives text, ordered images and the delivery mode', async () => {
  const agent = new FakeAgent()
  const images: OutgoingImage[] = [
    { data: new Uint8Array([1, 2, 3]), mediaType: 'image/png', name: 'a.png' },
    { data: new Uint8Array([4, 5]), mediaType: 'image/jpeg' },
  ]
  const prompts: Array<{ text: string; images: readonly OutgoingImage[]; delivery: 'queue' | 'steer' }> = []
  let admissionCalls = 0
  let submissionMode: SendWhileRunning = 'interject'
  const { adapter } = createAdapter(agent, undefined, undefined, {
    submissionMode: () => submissionMode,
    llm: () => imageLLM(['text']),
    attachments: () => ({
      readImage: async (ref) => ({ ref, data: new Uint8Array([1]) }),
      admitPromptContent: async (parts) => {
        admissionCalls += 1
        return parts.map((part, index): AdmittedPromptContentPartLike => {
          if (part.type !== 'image' || 'attachment' in part) return part
          return {
            type: 'image',
            attachment: {
              attachmentId: `a-${index}` as ImageAttachmentRef['attachmentId'],
              mediaType: part.mediaType,
              bytes: part.data.length,
              width: 1,
              height: 1,
              ...(part.name === undefined ? {} : { name: part.name }),
            },
          }
        })
      },
    }),
    subagent: subagentHooks({
      readOnly: false,
      prompt: async (text, received, delivery) => {
        prompts.push({ text, images: received, delivery })
      },
    }),
  })

  const failures: unknown[] = []
  try {
    await adapter.send('look', images)
    submissionMode = 'queue'
    await adapter.send('', [images[0]!])
  } catch (error) {
    failures.push(error)
  }
  assert.deepEqual(failures, [], 'subagent image sends reach the prompt hook')
  assert.deepEqual(prompts, [
    { text: 'look', images, delivery: 'steer' },
    { text: '', images: [images[0]!], delivery: 'queue' },
  ])
  assert.equal(admissionCalls, 0, 'subagent images are admitted by the host, not by the local attachment store')
  assert.equal(agent.followups.length, 0)
  assert.equal(agent.steers.length, 0)
})

test('read-only subagent rejects input and cancel without touching prompt or agent', async () => {
  const agent = new FakeAgent()
  let prompts = 0
  let interrupts = 0
  let modelSelections = 0
  const image: OutgoingImage = { data: new Uint8Array([1]), mediaType: 'image/png', name: 'a.png' }
  const { adapter } = createAdapter(agent, undefined, undefined, {
    subagent: subagentHooks({
      readOnly: true,
      prompt: async () => {
        prompts += 1
      },
      interrupt: () => {
        interrupts += 1
      },
      selectModel: async () => {
        modelSelections += 1
      },
    }),
  })
  await assert.rejects(adapter.send('nope'), SubagentReadOnlyError)
  await assert.rejects(adapter.send('look', [image]), SubagentReadOnlyError)
  const selectModel = sessionModelSelector(adapter)
  await assert.rejects(selectModel({ provider: 'p2', model: 'm2', reasoningEffort: 'low' }), SubagentReadOnlyError)
  adapter.cancel()
  assert.equal(prompts, 0)
  assert.equal(modelSelections, 0)
  assert.equal(interrupts, 0)
  assert.equal(agent.cancels.length, 0)
  assert.equal(agent.followups.length, 0)
  assert.equal(agent.selections.length, 0)
})

test('main session model selection applies to the Agent and reports a global default save', async () => {
  const agent = new FakeAgent()
  const { adapter } = createAdapter(agent)
  const selection: ModelSelectionChoice = { provider: 'p2', model: 'm2', reasoningEffort: 'low' }
  const persist = await selectSessionModel(adapter, selection)
  assert.equal(persist, true)
  assert.deepEqual(agent.selections, [selection])
  assert.deepEqual(agent.currentModel, selection)
})

test('subagent model selection delegates to the subagent hook and never saves the global default', async () => {
  const agent = new FakeAgent()
  const selections: ModelSelectionChoice[] = []
  const { adapter } = createAdapter(agent, undefined, undefined, {
    subagent: subagentHooks({
      readOnly: false,
      selectModel: async (selection) => {
        selections.push(selection)
      },
    }),
  })
  const selection: ModelSelectionChoice = { provider: 'p2', model: 'm2', reasoningEffort: 'low' }
  const persist = await selectSessionModel(adapter, selection)
  assert.equal(persist, false)
  assert.deepEqual(selections, [selection])
  assert.equal(agent.selections.length, 0, 'live subagent selection never calls the Agent model directly')
  assert.deepEqual(agent.currentModel, { provider: 'fake', model: 'fake-model' })
})

test('subagent model selection fails explicitly without a subagent hook and keeps the old model', async () => {
  const agent = new FakeAgent()
  const { adapter } = createAdapter(agent, undefined, undefined, {
    subagent: subagentHooks({ readOnly: false }),
  })
  const selectModel = sessionModelSelector(adapter)
  await assert.rejects(selectModel({ provider: 'p2', model: 'm2', reasoningEffort: 'low' }))
  assert.equal(agent.selections.length, 0)
  assert.deepEqual(agent.currentModel, { provider: 'fake', model: 'fake-model' })
})

test('hydrates the latest workspace root and notifies without losing transcript folding', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const seen: string[] = []
  const { adapter } = createAdapter(agent, query, undefined, {
    onWorkspaceRootChange: (cwd) => seen.push(cwd),
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([
    event('workspace-root/change', { cwd: '/one' }, { seq: 1 }),
    atSeq(userMessage('still folds'), 2),
    event('workspace-root/change', { cwd: '/two' }, { seq: 3 }),
    event('working-directory/change', { cwd: '/legacy' }, { seq: 4 }),
    event('workspace-root/change', { cwd: '' }, { seq: 5 }),
    event('workspace-root/change', {}, { seq: 6 }),
    atSeq(userMessage('after ignored'), 7),
  ])
  await loading

  assert.equal(workspaceRootOf(adapter), '/two')
  assert.equal(seen.at(-1), '/two')
  assert.equal(seen.includes('/legacy'), false)
  assert.equal(seen.includes(''), false)
  assert.ok(seen.every((cwd) => cwd.length > 0))
  assert.deepEqual(
    adapter.state.entries.map((entry) => (entry.kind === 'user' ? entry.text : entry.kind)),
    ['still folds', 'after ignored'],
  )
})

test('live workspace-root changes update the adapter and ignore legacy or invalid cwd events', async () => {
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const seen: string[] = []
  const { adapter } = createAdapter(agent, query, undefined, {
    onWorkspaceRootChange: (cwd) => seen.push(cwd),
  })
  const loading = adapter.load()
  query.pending.get('session-test')?.([])
  await loading

  agent.emitSession(event('working-directory/change', { cwd: '/legacy' }, { seq: 1 }))
  assert.notEqual(workspaceRootOf(adapter), '/legacy')
  assert.deepEqual(seen, [])

  agent.emitSession(event('workspace-root/change', { cwd: '/live' }, { seq: 2 }))
  assert.equal(workspaceRootOf(adapter), '/live')
  assert.deepEqual(seen, ['/live'])

  agent.emitSession(event('workspace-root/change', { cwd: '' }, { seq: 3 }))
  agent.emitSession(event('workspace-root/change', {}, { seq: 4 }))
  agent.emitSession(event('working-directory/change', { cwd: '/legacy-2' }, { seq: 5 }))
  agent.emitSession(atSeq(userMessage('after ignored events'), 6))
  assert.equal(workspaceRootOf(adapter), '/live')
  assert.deepEqual(seen, ['/live'])
  assert.equal(
    adapter.state.entries.some((entry) => entry.kind === 'user' && entry.text === 'after ignored events'),
    true,
  )
})
