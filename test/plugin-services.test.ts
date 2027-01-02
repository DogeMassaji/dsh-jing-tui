import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { DshRuntime } from '../src/adapters/dsh/session-host.js'
import type {
  ProjectionSnapshotLike,
  SessionProjectionCacheLike,
  SessionTitleLike,
} from '../src/core/ports/services.js'
import { SessionBrowser } from '../src/adapters/dsh/session-browser.js'
import { runtimeServices } from '../src/plugin/capabilities.js'

interface Host {
  [name: string]: unknown
}

/** A Cordis context whose services appear only when the host map gains them. */
function fakeContext(host: Host): Context {
  return {
    agents: {},
    get: (name: string) => host[name],
  } as unknown as Context
}

const header: SessionHeader = {
  id: 'session-a',
  createdAt: 1,
  cwd: '/w/a',
} as SessionHeader

class FakeCache implements SessionProjectionCacheLike {
  constructor(private readonly title: string | undefined) {}

  cachedSnapshot(_header: SessionHeader): ProjectionSnapshotLike | undefined {
    if (this.title === undefined) return undefined
    return { asOfSeq: 5, values: { title: this.title } }
  }

  cachedPredecessorTitle(_header: SessionHeader): ProjectionSnapshotLike | undefined {
    return undefined
  }
}

test('a projection cache that initializes after startup still names rows', async () => {
  const host: Host = {}
  // What `Lifecycle.start` does: collect services while the cache is still
  // opening its storage domain.
  const services = runtimeServices(fakeContext(host), '/w/a')
  const cache = services.sessionProjectionCache
  assert.ok(cache)

  const query = {
    listSessions: async () => [{ header, live: false }],
  } as unknown as SessionQueryEngine
  const browser = new SessionBrowser({ query, cwd: '/w/a', cache })

  assert.deepEqual(
    (await browser.load()).map((row) => row.title),
    [undefined],
  )

  // The service finishes its async init and the same probe object now reads it.
  host.sessionProjectionCache = new FakeCache('Late title')

  assert.deepEqual(
    (await browser.load()).map((row) => row.title),
    ['Late title'],
  )
})

test('the cache probe forwards the predecessor fallback to the live service', () => {
  const host: Host = {}
  const services = runtimeServices(fakeContext(host), '/w/a')
  const cache = services.sessionProjectionCache
  assert.ok(cache)
  assert.equal(cache.cachedPredecessorTitle(header), undefined)

  const predecessor: ProjectionSnapshotLike = { asOfSeq: 2, values: { title: 'Seeded title' } }
  host.sessionProjectionCache = {
    cachedSnapshot: () => undefined,
    cachedPredecessorTitle: () => predecessor,
  } satisfies SessionProjectionCacheLike

  assert.equal(cache.cachedPredecessorTitle(header), predecessor)
})

test('the title probe reports an unavailable service and forwards once it arrives', () => {
  const host: Host = {}
  const probe = runtimeServices(fakeContext(host), '/w/a').sessionTitle
  assert.ok(probe)

  // A missing service must not look like a successful rename, but the UI
  // keeps its "titles unavailable" notice instead of a failed rename.
  assert.equal(probe.available?.(), false)
  assert.throws(() => probe.rename({ id: 'session-a' }, 'Title'), /not available yet/u)

  const calls: Array<{ session: unknown; title: string }> = []
  host.sessionTitle = {
    rename: (session: unknown, title: string) => {
      calls.push({ session, title })
      return { title }
    },
  } satisfies SessionTitleLike

  const session = { id: 'session-a' }
  assert.equal(probe.available?.(), true)
  assert.deepEqual(probe.rename(session, 'Title'), { title: 'Title' })
  assert.deepEqual(calls, [{ session, title: 'Title' }])
})

test('runtimeServices forwards a service that appears after startup', () => {
  const host: Host = {}
  const services = runtimeServices(fakeContext(host), '/w/a')
  assert.equal(services.sessionQuery, undefined)
  assert.equal(services.llm, undefined)

  const query = { listSessions: async () => [] } as unknown as SessionQueryEngine
  const llm = {} as NonNullable<ReturnType<typeof runtimeServices>['llm']>
  host.sessionQuery = query
  host.llm = llm

  assert.equal(services.sessionQuery, query)
  assert.equal(services.llm, llm)
})

test('runtimeServices forwards every optional capability from the live context', () => {
  const host: Host = {}
  const services = runtimeServices(fakeContext(host), '/w/a')
  const values = {
    sessionQuery: { listSessions: async () => [] },
    commands: { list: () => [] },
    tools: { list: () => [] },
    tokenMeter: {
      measure: () => undefined,
      contextPressure: () => ({ pressureTokens: 500, contextWindow: 1_000 }),
    },
    agentDefaultModel: { currentSelection: () => ({}) },
    workspaceFiles: { search: async () => ({ matches: [], truncated: false, incomplete: true }) },
    jobs: { list: () => [] },
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    jingTuiAgentPresets: { list: () => [] },
    agentTeams: { listTasks: () => [] },
    subagents: { listDescendants: async () => [] },
    workspaceRegistry: { list: () => [] },
    sessionPersistence: { list: async () => [] },
  }
  for (const [name, value] of Object.entries(values)) host[name] = value

  assert.equal(services.sessionQuery, values.sessionQuery as never)
  assert.equal(services.commands, values.commands as never)
  assert.equal(services.tools, values.tools as never)
  assert.equal(typeof services.tokenMeter?.contextPressure, 'function')
  assert.equal(services.agentDefaultModel, values.agentDefaultModel as never)
  assert.equal(services.workspaceFiles, values.workspaceFiles as never)
  assert.equal(services.jobs, values.jobs as never)
  assert.equal(services.llm, values.llm as never)
  assert.equal(services.agentPresets, values.jingTuiAgentPresets as never)
  assert.equal(services.agentTeams, values.agentTeams as never)
  assert.equal(services.subagents, values.subagents as never)
  assert.equal(services.workspaceRegistry, values.workspaceRegistry as never)
  assert.equal(services.sessionPersistence, values.sessionPersistence as never)
  // The late-arrival probes are stable wrappers, not the raw services.
  assert.equal(typeof services.sessionTitle?.rename, 'function')
  assert.equal(typeof services.sessionProjectionCache?.cachedSnapshot, 'function')
  assert.equal(typeof services.permissionPresets?.current, 'function')
})

test('runtimeServices exposes a lazy subagent model selection settings probe', async () => {
  const host: Host = {}
  const services = runtimeServices(fakeContext(host), '/w/a')
  const probe = services.subagentModelSelection
  assert.ok(probe !== undefined)
  assert.equal(probe.read(), undefined)

  const mutations: unknown[] = []
  host.settings = {
    writable: true,
    describe: () => [
      {
        ns: 'dsh-jing-tui-subagent-model-selection-settings',
        value: { enabled: false, allowedModels: [] },
        revision: 5,
      },
    ],
    mutate: async (ns: string, ops: readonly unknown[], expectedRevision?: number) => {
      mutations.push({ ns, ops, expectedRevision })
    },
  }
  host.llm = {
    listProviders: () => [{ id: 'provider-a', name: 'Provider A' }],
    listModels: async (provider: string) => [{ provider, id: 'model-a', name: 'Model A' }],
    resolveModelInfo: async (provider: string, model: string) => ({ provider, id: model, name: model }),
  }
  assert.deepEqual(probe.read(), { enabled: false })
  await probe.setEnabled(true)
  assert.deepEqual(mutations, [
    {
      ns: 'dsh-jing-tui-subagent-model-selection-settings',
      ops: [
        { op: 'set', path: ['enabled'], value: true },
        { op: 'set', path: ['allowedModels'], value: [{ provider: 'provider-a', model: 'model-a' }] },
      ],
      expectedRevision: 5,
    },
  ])
})

test('the context pressure probe prefers projected occupancy and falls back to the meter', () => {
  const host: Host = {}
  const session = { id: 'session-a' }
  host.tokenMeter = {
    contextPressure: () => ({ pressureTokens: 543_466, contextWindow: 1_048_576 }),
  }
  const probe = runtimeServices(fakeContext(host), '/w/a').tokenMeter
  assert.ok(probe)
  assert.deepEqual(probe.contextPressure(session as never), {
    pressureTokens: 543_466,
    contextWindow: 1_048_576,
  })

  const keys: Array<readonly string[] | undefined> = []
  host.sessionProjections = {
    snapshot: (_session: unknown, requested?: readonly string[]) => {
      keys.push(requested)
      return {
        asOfSeq: 3,
        values: {
          contextPressure: {
            pressureTokens: 543_466,
            projectedTokens: 135_317,
            contextWindow: 1_048_576,
          },
        },
      }
    },
  }
  assert.deepEqual(probe.contextPressure(session as never), {
    pressureTokens: 543_466,
    projectedTokens: 135_317,
    contextWindow: 1_048_576,
  })
  assert.deepEqual(keys, [['contextPressure']])

  // A throwing meter cannot discard a valid projection reading.
  host.tokenMeter = {
    contextPressure: () => {
      throw new Error('meter offline')
    },
  }
  assert.deepEqual(probe.contextPressure(session as never), {
    pressureTokens: 543_466,
    projectedTokens: 135_317,
    contextWindow: 1_048_576,
  })

  host.sessionProjections = {
    snapshot: () => {
      throw new Error('projection offline')
    },
  }
  assert.deepEqual(probe.contextPressure(session as never), {})

  host.tokenMeter = {
    contextPressure: () => ({ pressureTokens: 543_466, contextWindow: 1_048_576 }),
  }
  assert.deepEqual(probe.contextPressure(session as never), {
    pressureTokens: 543_466,
    contextWindow: 1_048_576,
  })

  host.tokenMeter = undefined
  assert.equal(runtimeServices(fakeContext(host), '/w/a').tokenMeter, undefined)
})

test('runtimeServices reads the documented injection names', () => {
  const requested: string[] = []
  const agents = {}
  const ctx = {
    get: (name: string) => {
      requested.push(name)
      return name === 'agents' ? agents : undefined
    },
  } as unknown as Context
  const services = runtimeServices(ctx, '/w/a')

  assert.equal(services.agents, agents as never)
  void services.sessionQuery
  void services.commands
  void services.tools
  void services.tokenMeter
  void services.agentDefaultModel
  void services.workspaceFiles
  void services.jobs
  void services.llm
  void services.agentPresets
  void services.agentTeams
  void services.subagents
  void services.workspaceRegistry
  void services.sessionPersistence

  assert.deepEqual(
    new Set(requested),
    new Set([
      'agents',
      'sessionQuery',
      'commands',
      'tools',
      'tokenMeter',
      'agentDefaultModel',
      'workspaceFiles',
      'jobs',
      'llm',
      'jingTuiAgentPresets',
      'agentTeams',
      'subagents',
      'workspaceRegistry',
      'sessionPersistence',
    ]),
  )
})

test('runtimeServices reads agents without an inject declaration on the warm path', async () => {
  const root = new Context()
  const agents = {}
  await root.plugin({
    apply(provider) {
      provider.provide('agents', agents)
    },
  })

  let services: ReturnType<typeof runtimeServices> | undefined
  await root.plugin({
    apply(pluginCtx) {
      // The warm-boot path in `apply` hands the plugin context itself to
      // `startPlugin`; Cordis rejects a direct sibling-service read there.
      assert.throws(() => (pluginCtx as unknown as Host).agents, /without inject/u)
      services = runtimeServices(pluginCtx as unknown as Context, '/w/a')
    },
  })
  assert.ok(services)
  assert.equal(services.agents, agents as never)
})

test('runtimeServices exposes a lazy provider admin host', async () => {
  const host: Host = {}
  const services = runtimeServices(fakeContext(host), '/w/a')
  assert.ok(services.providerAdmin)
  assert.equal(new DshRuntime(services).providerAdmin, services.providerAdmin)

  const before = await services.providerAdmin.snapshot()
  assert.equal(before.capabilities.llm, false)
  assert.deepEqual(before.routes, [])

  host.llm = {
    listProviders: () => [{ id: 'p1', name: 'Provider one' }],
    listModels: async () => [],
    resolveModelInfo: async (provider: string, model: string) => ({ provider, id: model, name: model }),
  }
  host.settings = {
    writable: true,
    describe: () => [
      {
        ns: 'llm-pi-ai',
        value: { providers: { p1: {} } },
        revision: 1,
      },
    ],
    mutate: async () => {},
  }
  const after = await services.providerAdmin.snapshot()
  assert.equal(after.capabilities.llm, true)
  assert.equal(after.capabilities.settings, true)
  assert.equal(after.writable, true)
  assert.deepEqual(
    after.routes.map((route) => route.route),
    ['p1'],
  )
})
