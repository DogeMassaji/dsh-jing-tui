import assert from 'node:assert/strict'
import test from 'node:test'
import { SessionAdapter } from '../src/dsh/session-adapter.js'
import { FakeAgent, FakeSessionQuery } from './fake-dsh.js'
import { resetFixtureSeq, userMessage } from './fixtures/events.js'

function createAdapter(agent: FakeAgent, query?: FakeSessionQuery, interactions?: { close(): void }) {
  const calls = { states: 0, drafts: 0, statuses: 0 }
  const adapter = new SessionAdapter({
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
  })
  return { adapter, calls }
}

test('subscribes before taking the live cut and replays the gap', async () => {
  resetFixtureSeq()
  const agent = new FakeAgent()
  const query = new FakeSessionQuery()
  const { adapter } = createAdapter(agent, query)
  const loading = adapter.load()
  const live = { ...userMessage('live message'), seq: 2 }
  agent.emitSession(live)
  query.pending.get('session-test')?.([{ ...userMessage('snapshot message'), seq: 1 }])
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
  const { adapter } = createAdapter(agent, query, { close: () => { closed += 1 } })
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
  agent.emitSession({ ...userMessage('after detach'), seq: 2 })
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
  query.pending.get('session-test')?.([{ ...userMessage('from the live cut'), seq: 1 }])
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
  const message = { ...userMessage('once'), seq: 1 }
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
  adapter.send('first')
  agent.status = 'running'
  adapter.send('second')
  assert.equal(agent.followups.length, 1)
  assert.equal(agent.steers.length, 1)
  assert.equal(agent.followups[0]?.content[0]?.type, 'text')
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
  const { adapter } = createAdapter(agent, undefined, { close: () => { closed += 1 } })
  await adapter.load()
  const notice = adapter.state.entries.find((entry) => entry.kind === 'notice')
  assert.ok(notice !== undefined)
  if (notice.kind === 'notice') assert.equal(notice.messageKey, 'error.noSessionQuery')

  const before = adapter.state
  adapter.shutdown()
  agent.emitSession({ ...userMessage('after shutdown'), seq: 3 })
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
  query.pending.get('session-test')?.([{ ...userMessage('too late'), seq: 1 }])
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
    { ...userMessage('one'), seq: 1 },
    { ...userMessage('two'), seq: 2 },
    { ...userMessage('three'), seq: 3 },
    { ...userMessage('four'), seq: 4 },
    { ...userMessage('five'), seq: 5 },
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
    { ...userMessage('before'), seq: 1 },
    malformed as never,
    { ...userMessage('after'), seq: 3 },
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
