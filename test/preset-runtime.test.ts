import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import type { AgentPresetSummary, AgentPresetsLike } from '../src/core/ports/services.js'
import { selectedAgentPreset } from '../src/adapters/dsh/session-adapter.js'

function fakeAgent(id: string): Agent {
  return {
    id,
    status: 'idle',
    session: { id, seq: 0 },
    model: { current: () => undefined },
    ctx: { on: () => () => true },
    followup: () => {},
    steer: () => {},
    cancel: () => {},
  } as unknown as Agent
}

type CreateOptions = Parameters<AgentRegistryLike['create']>[0]
type ResumeOptions = Parameters<AgentRegistryLike['resume']>[0]

class FakeAgents implements AgentRegistryLike {
  readonly created: CreateOptions[] = []
  readonly resumed: ResumeOptions[] = []
  readonly live = new Map<string, Agent>()
  turnBoundary: ((session: Agent['session']) => { openTurnStartSeq: number | null; lastTurn: number }) | undefined

  async create(options: CreateOptions): Promise<AgentHandle> {
    this.created.push(options)
    return { agent: fakeAgent(String(options.sessionId)), dispose: async () => {} }
  }

  async resume(options: ResumeOptions): Promise<AgentHandle> {
    this.resumed.push(options)
    return { agent: fakeAgent(String(options.resumeSessionId)), dispose: async () => {} }
  }

  get(id: string): Agent | undefined {
    return this.live.get(id)
  }

  turnBoundaryOf(session: Agent['session']): { openTurnStartSeq: number | null; lastTurn: number } {
    if (this.turnBoundary === undefined) throw new Error('no turn boundary')
    return this.turnBoundary(session)
  }
}

class FakePresets implements AgentPresetsLike {
  available = true
  reason: string | undefined
  readonly mounts: Array<{ ctx: unknown; id: string | undefined }> = []
  resolveFails = false

  constructor(
    private readonly rows: AgentPresetSummary[],
    private readonly fallbackId: string | undefined = rows[0]?.id,
  ) {}

  readonly ready = async (): Promise<void> => {}

  async list(): Promise<readonly AgentPresetSummary[]> {
    return this.rows
  }

  async resolve(id?: string): Promise<AgentPresetSummary> {
    if (this.resolveFails) throw new Error('no default preset')
    const wanted = id ?? this.fallbackId
    const row = this.rows.find((candidate) => candidate.id === wanted)
    if (row === undefined) throw new Error(`unknown preset ${String(wanted)}`)
    return row
  }

  async select(_agent: Agent, id: string): Promise<string> {
    return id
  }

  async mount(agentCtx: unknown, id?: string): Promise<unknown> {
    this.mounts.push({ ctx: agentCtx, id })
    return { id }
  }

  async defaultId(): Promise<string | undefined> {
    return this.fallbackId
  }

  async diagnostics(): Promise<[]> {
    return []
  }
}

interface FakeQuery extends SessionQueryEngine {
  readonly calls: string[]
  readonly reads: number
  readonly disposals: number
  readonly modes: Array<string | undefined>
}

function fakeQuery(
  events: readonly SessionEvent[],
  config: { headerPreset?: string; fails?: boolean } = {},
): FakeQuery {
  const state = {
    calls: [] as string[],
    reads: 0,
    disposals: 0,
    modes: [] as Array<string | undefined>,
  }
  const recorded = (): string | null => {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index] as { type?: string; data?: unknown } | undefined
      if (event?.type !== 'agent-preset/selected') continue
      const value = (event.data as { agentPreset?: unknown }).agentPreset
      if (typeof value === 'string' && value !== '') return value
    }
    return config.headerPreset ?? null
  }
  const query = {
    get calls() {
      return state.calls
    },
    get reads() {
      return state.reads
    },
    get disposals() {
      return state.disposals
    },
    get modes() {
      return state.modes
    },
    async observeSession(id: string, options?: { projectionMode?: string }) {
      state.calls.push(id)
      state.modes.push(options?.projectionMode)
      if (config.fails === true) throw new Error('log unavailable')
      return {
        source: 'live',
        header: { id },
        inheritedEventCount: 0,
        events: [...events],
        cursor: events.at(-1)?.seq ?? -1,
        projections: { asOfSeq: 0, values: { agentPreset: recorded() } },
        retain() {
          return this
        },
        [Symbol.dispose]: () => {
          state.disposals += 1
        },
      }
    },
    async readSession(): Promise<never> {
      state.reads += 1
      throw new Error('the preset path must not read the whole log')
    },
    async listSessions() {
      return []
    },
    async readTitleSnapshots() {
      return []
    },
  }
  return query as unknown as FakeQuery
}

function event(seq: number, type: string, data: Record<string, unknown>): SessionEvent {
  return { seq, type, data } as unknown as SessionEvent
}

test('create mounts the default preset through the setup callback', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc' }])
  const runtime = new DshRuntime({ agents, agentPresets: presets })

  await runtime.open()
  const options = agents.created[0]
  assert.ok(options !== undefined)
  assert.equal(typeof options.setup, 'function')

  const agentCtx = { id: 'agent-ctx' }
  await options.setup?.(agentCtx as never, fakeAgent('session-x'))
  assert.deepEqual(presets.mounts, [{ ctx: agentCtx, id: 'standard' }])
})

test('without a preset registry create keeps exactly the previous options', async () => {
  const agents = new FakeAgents()
  const runtime = new DshRuntime({
    agents,
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'fake', model: 'fake-model' }),
      saveSelection: async () => {},
    },
  })
  await runtime.open()
  const options = agents.created[0]
  assert.deepEqual(Object.keys(options ?? {}), ['sessionId', 'meta', 'agentOptions'])
  assert.equal(options?.setup, undefined)
})

test('resume mounts the preset recorded by the session log', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresets([{ id: 'standard' }, { id: 'minimal' }, { id: 'ptc' }])
  const query = fakeQuery([
    event(0, 'user/message', {}),
    event(1, 'agent-preset/selected', { agentPreset: 'minimal' }),
    event(2, 'agent-preset/selected', { agentPreset: 'ptc' }),
  ])
  const runtime = new DshRuntime({ agents, sessionQuery: query, agentPresets: presets })

  await runtime.open('saved-session')
  assert.deepEqual(query.calls, ['saved-session'])
  assert.deepEqual(query.modes, ['all'])
  assert.equal(query.reads, 0)
  assert.equal(query.disposals, 1)
  const options = agents.resumed[0]
  assert.equal(typeof options?.setup, 'function')
  await options?.setup?.({} as never, fakeAgent('saved-session'))
  assert.deepEqual(
    presets.mounts.map((mount) => mount.id),
    ['ptc'],
  )
})

test('resume falls back to the default when the log records no selection', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc' }])
  const query = fakeQuery([event(0, 'user/message', {})])
  const runtime = new DshRuntime({ agents, sessionQuery: query, agentPresets: presets })

  await runtime.open('saved-session')
  await agents.resumed[0]?.setup?.({} as never, fakeAgent('saved-session'))
  assert.deepEqual(
    presets.mounts.map((mount) => mount.id),
    ['standard'],
  )
})

test('resume uses the header preset when the log records no selection', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresets([{ id: 'standard' }, { id: 'minimal' }])
  const query = fakeQuery([event(0, 'user/message', {})], { headerPreset: 'minimal' })
  const runtime = new DshRuntime({ agents, sessionQuery: query, agentPresets: presets })

  await runtime.open('saved-session')
  await agents.resumed[0]?.setup?.({} as never, fakeAgent('saved-session'))
  assert.deepEqual(
    presets.mounts.map((mount) => mount.id),
    ['minimal'],
  )
  assert.equal(query.reads, 0)
  assert.equal(query.disposals, 1)
})

test('resume with an unreadable log still uses the default preset', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresets([{ id: 'standard' }])
  const query = fakeQuery([], { fails: true })
  const runtime = new DshRuntime({ agents, sessionQuery: query, agentPresets: presets })

  await runtime.open('saved-session')
  await agents.resumed[0]?.setup?.({} as never, fakeAgent('saved-session'))
  assert.deepEqual(
    presets.mounts.map((mount) => mount.id),
    ['standard'],
  )
  assert.equal(query.reads, 0)
  assert.equal(query.disposals, 0)
})

test('a failing default resolution leaves the agent options untouched and warns once', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresets([{ id: 'standard' }])
  presets.resolveFails = true
  const runtime = new DshRuntime({ agents, agentPresets: presets })

  const opened = await runtime.open()
  assert.equal(agents.created[0]?.setup, undefined)
  assert.deepEqual(opened.warnings, [
    { kind: 'preset', key: 'notice.preset.unavailable', params: { reason: 'no default preset' } },
  ])

  const resumed = new DshRuntime({
    agents: new FakeAgents(),
    agentPresets: presets,
    sessionQuery: fakeQuery([]),
  })
  await resumed.open('saved-session')
  const resumedAgents = resumed.agents as FakeAgents
  assert.equal(resumedAgents.resumed[0]?.setup, undefined)
})

test('resume falls back to the default when the recorded preset is gone', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresets([{ id: 'standard' }, { id: 'broken', broken: 'row failed' }])
  const query = fakeQuery([event(0, 'agent-preset/selected', { agentPreset: 'deleted-mode' })])
  const runtime = new DshRuntime({ agents, sessionQuery: query, agentPresets: presets })

  const opened = await runtime.open('saved-session')
  const options = agents.resumed[0]
  await options?.setup?.({} as never, fakeAgent('saved-session'))
  assert.deepEqual(
    presets.mounts.map((mount) => mount.id),
    ['standard'],
  )
  assert.deepEqual(opened.warnings, [
    { kind: 'preset', key: 'notice.preset.fallback', params: { id: 'deleted-mode', fallback: 'standard' } },
  ])
})

test('resume falls back when the recorded preset definition is broken', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresets([{ id: 'standard' }, { id: 'broken', broken: 'row failed' }])
  const query = fakeQuery([event(0, 'agent-preset/selected', { agentPreset: 'broken' })])
  const runtime = new DshRuntime({ agents, sessionQuery: query, agentPresets: presets })

  const opened = await runtime.open('saved-session')
  await agents.resumed[0]?.setup?.({} as never, fakeAgent('saved-session'))
  assert.deepEqual(
    presets.mounts.map((mount) => mount.id),
    ['standard'],
  )
  assert.equal(opened.warnings?.[0]?.kind === 'preset' ? opened.warnings[0].key : undefined, 'notice.preset.fallback')
})

test('isBlankSession checks the registry turn boundary and degrades safely', async () => {
  const agents = new FakeAgents()
  agents.turnBoundary = () => ({ openTurnStartSeq: null, lastTurn: 0 })
  const runtime = new DshRuntime({ agents })
  assert.equal(runtime.isBlankSession(fakeAgent('session')), true)

  agents.turnBoundary = () => ({ openTurnStartSeq: null, lastTurn: 1 })
  assert.equal(runtime.isBlankSession(fakeAgent('session')), false)

  agents.turnBoundary = () => ({ openTurnStartSeq: 3, lastTurn: 0 })
  assert.equal(runtime.isBlankSession(fakeAgent('session')), false)

  agents.turnBoundary = () => {
    throw new Error('bad projection')
  }
  assert.equal(runtime.isBlankSession(fakeAgent('session')), undefined)

  const withoutBoundary = new DshRuntime({
    agents: { ...agents, turnBoundaryOf: undefined } as unknown as AgentRegistryLike,
  })
  assert.equal(withoutBoundary.isBlankSession(fakeAgent('session')), undefined)
})

test('selectedAgentPreset reads the newest valid selection', () => {
  assert.equal(selectedAgentPreset([]), undefined)
  assert.equal(
    selectedAgentPreset([
      event(0, 'agent-preset/selected', { agentPreset: 'standard' }),
      event(1, 'agent-preset/selected', {}),
      event(2, 'agent-preset/selected', { agentPreset: 42 }),
    ]),
    'standard',
  )
  assert.equal(
    selectedAgentPreset([
      event(0, 'agent-preset/selected', { agentPreset: 'standard' }),
      event(1, 'agent-preset/selected', { agentPreset: 'cordis' }),
    ]),
    'cordis',
  )
})
