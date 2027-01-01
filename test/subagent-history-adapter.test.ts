import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  SubagentHistoryAdapter,
  type SubagentHistoryAdapterOptions,
} from '../src/adapters/dsh/subagent-history-adapter.js'
import type { OutgoingImage } from '../src/core/attachment/types.js'
import { SubagentReadOnlyError } from '../src/core/errors.js'
import type { ModelSelectionChoice } from '../src/core/provider/model-catalog.js'
import type { StatusSnapshot } from '../src/core/transcript/status.js'
import type { TranscriptState } from '../src/core/transcript/types.js'
import { FakeAgent } from './fake-dsh.js'
import { resetFixtureSeq, userMessage } from './fixtures/events.js'

type ColdPromptHook = (text: string, images: readonly OutgoingImage[], delivery: 'queue' | 'steer') => Promise<void>

function sessionModelSelector(adapter: SubagentHistoryAdapter): (selection: ModelSelectionChoice) => Promise<boolean> {
  const target = adapter as unknown as { selectModel?: (selection: ModelSelectionChoice) => Promise<boolean> }
  assert.equal(typeof target.selectModel, 'function', 'SessionFeed exposes selectModel')
  if (target.selectModel === undefined) throw new Error('unreachable')
  const method = target.selectModel
  return (selection) => method.call(target, selection)
}

async function selectSessionModel(adapter: SubagentHistoryAdapter, selection: ModelSelectionChoice): Promise<boolean> {
  return sessionModelSelector(adapter)(selection)
}

function sequence(events: readonly SessionEvent[], seq: number): SessionEvent[] {
  return events.map((event, index) => ({ ...event, seq: seq + index }) as unknown as SessionEvent)
}

function harness(
  options: {
    events?: readonly SessionEvent[]
    readOnly?: boolean
    prompt?: ColdPromptHook
    selectModel?: (selection: ModelSelectionChoice) => Promise<void>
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
  const adapterOptions = {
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
    ...(options.selectModel === undefined ? {} : { selectModel: options.selectModel }),
    ...(options.onPromptAccepted === undefined ? {} : { onPromptAccepted: options.onPromptAccepted }),
    ...(options.submissionMode === undefined ? {} : { submissionMode: options.submissionMode }),
    ...(options.loadChunkSize === undefined ? {} : { loadChunkSize: options.loadChunkSize }),
    ...(options.emitHydrationFrames === undefined ? {} : { emitHydrationFrames: options.emitHydrationFrames }),
    yieldToLoop: async () => {
      yields += 1
    },
    onState: (state: TranscriptState) => {
      states.push(state.entries.length)
    },
    onDraft: () => {
      drafts += 1
    },
    onStatus: (status: StatusSnapshot) => {
      statuses.push(status)
    },
  } as unknown as SubagentHistoryAdapterOptions
  const adapter = new SubagentHistoryAdapter(adapterOptions)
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
  const calls: Array<{ text: string; images: readonly OutgoingImage[]; delivery: 'queue' | 'steer' }> = []
  let accepted = 0
  const h = harness({
    prompt: async (text, images, delivery) => {
      calls.push({ text, images, delivery })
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
    { text: 'follow up', images: [], delivery: 'steer' },
    { text: 'later', images: [], delivery: 'queue' },
  ])
  assert.equal(accepted, 2)
})

test('cold prompt hook forwards ordered images and image-only sends', async () => {
  const calls: Array<{ text: string; images: readonly OutgoingImage[]; delivery: 'queue' | 'steer' }> = []
  const h = harness({
    prompt: async (text, images, delivery) => {
      calls.push({ text, images, delivery })
    },
  })
  await h.adapter.load()
  const images: OutgoingImage[] = [
    { data: new Uint8Array([1, 2, 3]), mediaType: 'image/png', name: 'a.png' },
    { data: new Uint8Array([4, 5]), mediaType: 'image/jpeg' },
  ]
  const failures: unknown[] = []
  try {
    await h.adapter.send('look', images)
    await h.adapter.send('', [images[1]!])
  } catch (error) {
    failures.push(error)
  }
  assert.deepEqual(failures, [], 'cold image sends reach the prompt hook')
  assert.deepEqual(calls, [
    { text: 'look', images, delivery: 'steer' },
    { text: '', images: [images[1]!], delivery: 'steer' },
  ])
})

test('cold status starts from the facade current model and modelChanged updates and emits status', async () => {
  const h = harness()
  h.agent.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' }
  await h.adapter.load()
  assert.equal(h.adapter.currentStatus.model, 'm1')
  const before = h.statuses.length
  h.adapter.modelChanged('m2', true)
  assert.equal(h.adapter.currentStatus.model, 'm2')
  assert.equal(h.adapter.currentStatus.modelPending, true)
  assert.ok(h.statuses.length > before, 'modelChanged emits a status update')
  assert.equal(h.statuses.at(-1)?.model, 'm2')
  assert.equal(h.statuses.at(-1)?.modelPending, true)

  h.adapter.modelChanged('m3', false)
  assert.equal(h.adapter.currentStatus.model, 'm3')
  assert.notEqual(h.adapter.currentStatus.modelPending, true)
  assert.equal(h.statuses.at(-1)?.model, 'm3')
  assert.notEqual(h.statuses.at(-1)?.modelPending, true)
})

test('cold model selection delegates to the selectModel hook and reports no global default save', async () => {
  const selections: ModelSelectionChoice[] = []
  const h = harness({
    selectModel: async (selection) => {
      selections.push(selection)
    },
  })
  await h.adapter.load()
  const selection: ModelSelectionChoice = { provider: 'p2', model: 'm2', reasoningEffort: 'low' }
  const persist = await selectSessionModel(h.adapter, selection)
  assert.equal(persist, false)
  assert.deepEqual(selections, [selection])
  assert.equal(h.agent.selections.length, 0, 'cold model selection never calls the snapshot facade model directly')
})

test('cold model selection without a hook rejects explicitly and read-only rejects before hooks', async () => {
  const missing = harness()
  await missing.adapter.load()
  const missingSelectModel = sessionModelSelector(missing.adapter)
  await assert.rejects(missingSelectModel({ provider: 'p2', model: 'm2' }))
  assert.equal(missing.agent.selections.length, 0)

  let modelSelections = 0
  const readOnly = harness({
    readOnly: true,
    prompt: async () => {},
    selectModel: async () => {
      modelSelections += 1
    },
  })
  await readOnly.adapter.load()
  const readOnlySelectModel = sessionModelSelector(readOnly.adapter)
  await assert.rejects(
    readOnlySelectModel({ provider: 'p2', model: 'm2', reasoningEffort: 'low' }),
    SubagentReadOnlyError,
  )
  const image: OutgoingImage = { data: new Uint8Array([1]), mediaType: 'image/png' }
  await assert.rejects(readOnly.adapter.send('', [image]), SubagentReadOnlyError)
  assert.equal(modelSelections, 0)
  assert.equal(readOnly.agent.selections.length, 0)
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
  await assert.rejects(
    h.adapter.send('', [{ data: new Uint8Array([1]), mediaType: 'image/png' }]),
    SubagentReadOnlyError,
  )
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
