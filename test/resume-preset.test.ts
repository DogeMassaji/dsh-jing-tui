import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import type {
  AgentPresetSummary,
  AgentPresetsLike,
  ProjectionSnapshotLike,
  SessionPersistenceLike,
  SessionPersistenceSnapshotLike,
  SessionProjectionCacheLike,
} from '../src/core/ports/services.js'

function fakeAgent(id: string): Agent {
  return {
    id,
    status: 'idle',
    session: {
      id,
      seq: 0,
      header: { cwd: '/tmp/project' },
      snapshotEvents: () => [],
    },
    inbox: { nextTurn: [], nextStep: [] },
    model: { current: () => undefined },
    ctx: { on: () => () => true },
    followup: () => {},
    steer: () => {},
    cancel: () => {},
  } as unknown as Agent
}

class Registry implements AgentRegistryLike {
  readonly created: Array<Record<string, unknown>> = []
  readonly resumed: Array<Record<string, unknown>> = []
  readonly live = new Map<string, Agent>()
  readonly disposed: string[] = []

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    this.created.push(options as unknown as Record<string, unknown>)
    const agent = fakeAgent(String(options.sessionId))
    return {
      agent,
      dispose: async () => {
        this.disposed.push(agent.id)
      },
    }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    this.resumed.push(options as unknown as Record<string, unknown>)
    const agent = fakeAgent(String(options.resumeSessionId))
    return {
      agent,
      dispose: async () => {
        this.disposed.push(agent.id)
      },
    }
  }

  get(id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return this.live.get(String(id))
  }
}

interface PresetFakes {
  presets: AgentPresetsLike
  mounted: string[]
  resolved: Array<string | undefined>
}

function fakePresets(options: { broken?: ReadonlySet<string> } = {}): PresetFakes {
  const mounted: string[] = []
  const resolved: Array<string | undefined> = []
  const resolve = async (id?: string): Promise<AgentPresetSummary> => {
    resolved.push(id)
    const wanted = id ?? 'standard'
    return options.broken?.has(wanted) === true ? { id: wanted, broken: 'unusable' } : { id: wanted }
  }
  return {
    mounted,
    resolved,
    presets: {
      available: true,
      list: async () => [{ id: 'standard' }, { id: 'ptc' }],
      resolve,
      select: async () => 'standard',
      mount: async (_ctx, id) => {
        mounted.push(String(id))
        return undefined
      },
      defaultId: async () => 'standard',
      diagnostics: async () => [],
    },
  }
}

class Query {
  readonly modes: Array<string | undefined> = []
  projectedPreset: string | undefined

  async observeSession(_id: string, options?: { projectionMode?: string }): Promise<unknown> {
    this.modes.push(options?.projectionMode)
    const observation = {
      source: 'prepared',
      header: { id: 's1' },
      inheritedEventCount: 0,
      events: [],
      cursor: -1,
      ...(this.projectedPreset === undefined
        ? {}
        : { projections: { asOfSeq: 9, values: { agentPreset: this.projectedPreset } } }),
      retain() {
        return observation
      },
      [Symbol.dispose]: () => {},
    }
    return observation
  }

  asQuery(): SessionQueryEngine {
    return this as unknown as SessionQueryEngine
  }
}

interface Setup {
  snapshot?: SessionPersistenceSnapshotLike
  cached?: ProjectionSnapshotLike
  cacheThrows?: boolean
  statThrows?: boolean
}

function snapshotOf(
  header: Record<string, unknown> & { id: unknown },
  eventCount?: number,
): SessionPersistenceSnapshotLike {
  return {
    header,
    revision: 'rev-1',
    ...(eventCount === undefined ? {} : { eventCount }),
  }
}

async function openWith(
  setup: Setup,
  presetOptions: { broken?: ReadonlySet<string> } = {},
): Promise<{
  runtime: DshRuntime
  registry: Registry
  query: Query
  fakes: PresetFakes
  counts: { stat: number; cache: number }
}> {
  const registry = new Registry()
  const query = new Query()
  const fakes = fakePresets(presetOptions)
  const counts = { stat: 0, cache: 0 }
  const persistence: SessionPersistenceLike = {
    stat: async () => {
      counts.stat += 1
      if (setup.statThrows === true) throw new Error('stat failed')
      return setup.snapshot
    },
  }
  const cache: SessionProjectionCacheLike = {
    cachedSnapshot: () => {
      counts.cache += 1
      if (setup.cacheThrows === true) throw new Error('cache failed')
      return setup.cached
    },
    cachedPredecessorTitle: () => undefined,
  }
  const runtime = new DshRuntime({
    agents: registry,
    agentPresets: fakes.presets,
    sessionQuery: query.asQuery(),
    sessionPersistence: persistence,
    sessionProjectionCache: cache,
    cwd: '/tmp/project',
  })
  return { runtime, registry, query, fakes, counts }
}

async function mountResumed(registry: Registry, index = 0): Promise<void> {
  const options = registry.resumed[index] as
    | { setup?: (agentCtx: unknown, agent?: Agent) => Promise<void>; resumeSessionId?: string }
    | undefined
  await options?.setup?.({}, fakeAgent(String(options?.resumeSessionId ?? 's1')))
}

test('resume uses the cached agentPreset without observing the full log', async () => {
  const h = await openWith({
    snapshot: snapshotOf({ id: 's1', version: 4, agentPreset: 'header-preset' }, 10),
    cached: { asOfSeq: 9, values: { agentPreset: 'cached-preset' } },
  })
  await h.runtime.open('s1')
  await mountResumed(h.registry)
  assert.deepEqual(h.fakes.mounted, ['cached-preset'])
  assert.equal(h.query.modes.length, 0, 'the fast path reads no event log')
  assert.equal(h.counts.stat, 1)
  assert.equal(h.counts.cache, 1)
  await h.runtime.dispose()
})

test('resume observes the exact log when the projection cache is absent or throws', async () => {
  for (const variant of [
    { snapshot: snapshotOf({ id: 's1', version: 4, agentPreset: 'header-preset' }, 10), cached: undefined },
    {
      snapshot: snapshotOf({ id: 's1', version: 4, agentPreset: 'header-preset' }, 10),
      cacheThrows: true,
    },
  ] satisfies Setup[]) {
    const h = await openWith(variant)
    h.query.projectedPreset = 'observed-preset'
    await h.runtime.open('s1')
    await mountResumed(h.registry)
    assert.deepEqual(h.fakes.mounted, ['observed-preset'])
    assert.deepEqual(h.query.modes, ['all'])
    await h.runtime.dispose()
  }
})

test('resume observes the exact log when the backend cannot prove cache freshness', async () => {
  const h = await openWith({
    snapshot: snapshotOf({ id: 's1', version: 4, agentPreset: 'header-preset' }),
    cached: { asOfSeq: 9, values: { agentPreset: 'cached-preset' } },
  })
  h.query.projectedPreset = 'observed-preset'
  await h.runtime.open('s1')
  await mountResumed(h.registry)
  assert.deepEqual(h.fakes.mounted, ['observed-preset'])
  assert.deepEqual(h.query.modes, ['all'])
  await h.runtime.dispose()
})

test('a stale cached preset defers to the exact full-log observation', async () => {
  const h = await openWith({
    snapshot: snapshotOf({ id: 's1', version: 4, agentPreset: 'header-preset' }, 10),
    cached: { asOfSeq: 5, values: { agentPreset: 'stale-preset' } },
  })
  h.query.projectedPreset = 'observed-preset'
  await h.runtime.open('s1')
  await mountResumed(h.registry)
  assert.deepEqual(h.fakes.mounted, ['observed-preset'])
  assert.deepEqual(h.query.modes, ['all'])
  await h.runtime.dispose()
})

test('a missing header preset and cache still observe the session projection', async () => {
  const h = await openWith({
    snapshot: snapshotOf({ id: 's1', version: 4 }, 10),
    cached: undefined,
  })
  h.query.projectedPreset = 'projected-preset'
  await h.runtime.open('s1')
  await mountResumed(h.registry)
  assert.deepEqual(h.fakes.mounted, ['projected-preset'])
  assert.deepEqual(h.query.modes, ['all'])
  await h.runtime.dispose()
})

test('stat failures and unusable cached presets keep the default fallback warning', async () => {
  const statFailed = await openWith({
    statThrows: true,
    snapshot: snapshotOf({ id: 's1', version: 4 }),
  })
  statFailed.query.projectedPreset = 'projected-preset'
  await statFailed.runtime.open('s1')
  await mountResumed(statFailed.registry)
  assert.deepEqual(statFailed.fakes.mounted, ['projected-preset'])

  const broken = await openWith(
    {
      snapshot: snapshotOf({ id: 's1', version: 4, agentPreset: 'broken' }, 1),
      cached: { asOfSeq: 0, values: { agentPreset: 'broken' } },
    },
    { broken: new Set(['broken']) },
  )
  const opened = await broken.runtime.open('s1')
  await mountResumed(broken.registry)
  assert.deepEqual(broken.fakes.mounted, ['standard'])
  assert.deepEqual(opened.warnings, [
    { kind: 'preset', key: 'notice.preset.fallback', params: { id: 'broken', fallback: 'standard' } },
  ])
})

test('a live or parked session remains a zero-observation shortcut', async () => {
  const h = await openWith({
    snapshot: snapshotOf({ id: 'live-1', version: 4, agentPreset: 'header-preset' }, 10),
    cached: { asOfSeq: 9, values: { agentPreset: 'cached-preset' } },
  })
  const live = fakeAgent('live-1')
  h.registry.live.set('live-1', live)
  const opened = await h.runtime.open('live-1')
  assert.equal(opened.owned, false)
  assert.equal(opened.agent, live)
  assert.equal(h.query.modes.length, 0)
  assert.equal(h.counts.stat, 0)
  assert.equal(h.counts.cache, 0)
  assert.deepEqual(h.fakes.mounted, [])
  await h.runtime.dispose()
})

test('deferred resume setup prefers the registry live preset projection over a full observation', async () => {
  const h = await openWith({
    snapshot: snapshotOf({ id: 's1', version: 4 }, 10),
    cached: undefined,
  })
  const sessions: unknown[] = []
  h.fakes.presets.presetForSession = (session) => {
    sessions.push(session)
    return 'live-preset'
  }
  await h.runtime.open('s1')
  await mountResumed(h.registry)
  assert.equal(sessions.length, 1)
  assert.deepEqual(h.fakes.mounted, ['live-preset'])
  assert.equal(h.query.modes.length, 0, 'the live projection avoids the full-log observation')
  await h.runtime.dispose()
})
