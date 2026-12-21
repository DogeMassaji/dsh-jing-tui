import assert from 'node:assert/strict'
import test from 'node:test'
import type { OutgoingImage } from '../src/core/attachment/types.js'
import { SubagentAttachmentUnsupportedError, SubagentReadOnlyError } from '../src/core/errors.js'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SubagentHistoryAdapter } from '../src/adapters/dsh/subagent-history-adapter.js'
import { FakeAgent } from './fake-dsh.js'
import { resetFixtureSeq, userMessage } from './fixtures/events.js'
import type { StatusSnapshot } from '../src/core/transcript/status.js'

function sequence(events: readonly SessionEvent[], seq: number): SessionEvent[] {
  return events.map((event, index) => ({ ...event, seq: seq + index }) as unknown as SessionEvent)
}

function harness(
  options: {
    events?: readonly SessionEvent[]
    readOnly?: boolean
    prompt?: (text: string, delivery: 'queue' | 'steer') => Promise<void>
    onPromptAccepted?: () => void
    submissionMode?: () => 'interject' | 'queue'
    loadChunkSize?: number
    emitHydrationFrames?: boolean
  } = {},
) {
  const agent = new FakeAgent('child-cold')
  const states: number[] = []
  const statuses: StatusSnapshot[] = []
  let drafts = 0
  let yields = 0
  let closed = 0
  const adapter = new SubagentHistoryAdapter({
    agent: agent.asAgent(),
    sessionId: 'child-cold',
    header: {
      id: 'child-cold',
      createdAt: 1,
      cwd: '/tmp/child',
      origin: 'subagent',
      parentSession: 'root',
    },
    events: options.events ?? sequence([userMessage('from history')], 1),
    readOnly: options.readOnly ?? false,
    ...(options.prompt === undefined ? {} : { prompt: options.prompt }),
    ...(options.onPromptAccepted === undefined ? {} : { onPromptAccepted: options.onPromptAccepted }),
    ...(options.submissionMode === undefined ? {} : { submissionMode: options.submissionMode }),
    ...(options.loadChunkSize === undefined ? {} : { loadChunkSize: options.loadChunkSize }),
    ...(options.emitHydrationFrames === undefined
      ? {}
      : { emitHydrationFrames: options.emitHydrationFrames }),
    yieldToLoop: async () => {
      yields += 1
    },
    onState: (state) => {
      states.push(state.entries.length)
    },
    onDraft: () => {
      drafts += 1
    },
    onStatus: (status) => {
      statuses.push(status)
    },
  })
  adapter.setInteractions({
    close: () => {
      closed += 1
    },
  })
  return {
    adapter,
    agent,
    states,
    statuses,
    get drafts() {
      return drafts
    },
    get yields() {
      return yields
    },
    get closed() {
      return closed
    },
  }
}

test('folds cold history in chunks without an agent and reports idle status', async () => {
  resetFixtureSeq()
  const events = sequence(
    [userMessage('one'), userMessage('two'), userMessage('three'), userMessage('four'), userMessage('five')],
    1,
  )
  const h = harness({ events, loadChunkSize: 2, emitHydrationFrames: false })
  await h.adapter.load()
  assert.equal(h.adapter.isHydrated, true)
  assert.equal(h.adapter.hasContent, true)
  assert.equal(h.adapter.state.entries.length, 5)
  assert.equal(h.adapter.currentStatus.phase, 'idle')
  assert.equal(h.adapter.currentDraft.active, false)
  assert.deepEqual(h.adapter.jobHistoryRows, [])
  assert.deepEqual(h.adapter.pendingSubmissions, [])
  assert.equal(h.yields, 2)
  assert.equal(h.states.length, 1, 'suppressed hydration emits only the final page')
  assert.equal(h.adapter.session, h.agent.session)
  assert.equal(h.agent.listeners.size, 0, 'cold history never subscribes to a live Agent')
})

test('emits hydration frames when enabled and yields between chunks', async () => {
  resetFixtureSeq()
  const events = sequence([userMessage('a'), userMessage('b'), userMessage('c')], 1)
  const h = harness({ events, loadChunkSize: 1, emitHydrationFrames: true })
  await h.adapter.load()
  assert.equal(h.yields, 2)
  assert.deepEqual(h.states, [1, 2, 3])
  assert.equal(h.drafts > 0, true)
  assert.equal(h.statuses.at(-1)?.phase, 'idle')
})

test('continues a cold child through the prompt hook and maps delivery modes', async () => {
  let mode: 'interject' | 'queue' = 'interject'
  const calls: Array<{ text: string; delivery: 'queue' | 'steer' }> = []
  let accepted = 0
  const h = harness({
    prompt: async (text, delivery) => {
      calls.push({ text, delivery })
    },
    onPromptAccepted: () => {
      accepted += 1
    },
    submissionMode: () => mode,
  })
  await h.adapter.load()
  await h.adapter.send('follow up')
  mode = 'queue'
  await h.adapter.send('later')
  assert.deepEqual(calls, [
    { text: 'follow up', delivery: 'steer' },
    { text: 'later', delivery: 'queue' },
  ])
  assert.equal(accepted, 2)

  const image = { data: new Uint8Array([1]), mediaType: 'image/png' } as unknown as OutgoingImage
  await assert.rejects(h.adapter.send('', [image]), SubagentAttachmentUnsupportedError)
  assert.equal(calls.length, 2, 'attachments never reach the prompt hook')
})

test('read-only cold history rejects input and cancel without calling host routes', async () => {
  let prompts = 0
  const h = harness({
    readOnly: true,
    prompt: async () => {
      prompts += 1
    },
  })
  await h.adapter.load()
  await assert.rejects(h.adapter.send('nope'), SubagentReadOnlyError)
  h.adapter.cancel()
  assert.equal(prompts, 0)
  assert.equal(h.agent.cancels.length, 0)
})

test('missing continuation support and detach shutdown stay inert', async () => {
  let prompts = 0
  const h = harness({
    prompt: async () => {
      prompts += 1
    },
  })
  await h.adapter.load()
  h.adapter.detach()
  assert.equal(h.closed, 1)
  await assert.rejects(h.adapter.send('after detach'), /closed/u)
  assert.equal(prompts, 0)
  h.adapter.shutdown()
  assert.equal(h.closed, 1, 'shutdown is idempotent after detach')

  const missing = harness({ readOnly: false })
  await missing.adapter.load()
  await assert.rejects(missing.adapter.send('no route'), /continuation is unavailable/u)
  assert.equal(missing.adapter.removePending('x'), false)
  assert.equal(missing.adapter.isJobVisible('x'), false)
})
