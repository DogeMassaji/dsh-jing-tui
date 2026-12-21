import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { App } from '../src/app/tui-app.js'
import type {
  CredentialInfoLike,
  LlmModelDiscoveryRequestLike,
  ResolvedCredentialLike,
} from '../src/core/ports/services.js'
import type {
  ProviderDiscoveryOutcome,
  ProviderHostEvent,
  ProviderRouteView,
  ProviderSnapshot,
  ProviderWriteOutcome,
} from '../src/core/provider/admin.js'
import type {
  ProviderApplyOptions,
  ProviderApplyOutcome,
  ProviderGateway,
  ProviderPlan,
} from '../src/core/provider/plan.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { applyPlanWithFake } from './fakes/provider-gateway.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function settle(): Promise<void> {
  for (let step = 0; step < 6; step += 1) await tick()
}

class Registry implements AgentRegistryLike {
  agent: FakeAgent | undefined

  async create(): Promise<AgentHandle> {
    const agent = new FakeAgent()
    this.agent = agent
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(): Promise<AgentHandle> {
    return this.create()
  }

  get(id?: unknown): Agent | undefined {
    if (this.agent === undefined) return undefined
    if (id !== undefined && String(this.agent.id) !== String(id)) return undefined
    return this.agent.asAgent()
  }
}

function fakeQuery(): SessionQueryEngine {
  return {
    observeSession: async (id: string) => ({
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events: [],
      cursor: -1,
      retain() {
        return this
      },
      [Symbol.dispose]: () => {},
    }),
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
}

function route(overrides: Partial<ProviderRouteView> = {}): ProviderRouteView {
  return {
    route: 'openai',
    displayName: 'openai',
    active: false,
    configurable: true,
    declared: false,
    settingsNs: 'llm-pi-ai',
    settingsPath: ['providers', 'openai'],
    configured: false,
    userConfigured: false,
    baseConfigured: false,
    auth: { source: 'unknown', configured: false },
    current: false,
    default: false,
    ...overrides,
  }
}

function snapshot(routes: readonly ProviderRouteView[], overrides: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    routes,
    namespaces: [{ ns: 'llm-pi-ai', value: { providers: {} }, user: {}, revision: 9 }],
    flows: [],
    writable: true,
    capabilities: {
      llm: true,
      settings: true,
      credentials: true,
      authorization: true,
      deepseekAccount: false,
      discovery: true,
    },
    ...overrides,
  }
}

class FakeProviderHost implements ProviderGateway {
  readonly mutations: Array<{ ns: string; ops: readonly unknown[]; revision: number | undefined }> = []
  readonly sets: Array<{ ref: string; value: string }> = []
  readonly removes: string[] = []
  readonly discoveryRequests: LlmModelDiscoveryRequestLike[] = []
  readonly applySignals: Array<AbortSignal | undefined> = []
  readonly credentialInfo: Record<string, CredentialInfoLike | undefined>
  readonly resolved: Record<string, ResolvedCredentialLike | undefined>
  view: ProviderSnapshot
  mutateOutcome: ProviderWriteOutcome = { kind: 'written' }
  discoverOutcome: ProviderDiscoveryOutcome = {
    kind: 'found',
    models: [
      { id: 'a', name: 'Model A' },
      { id: 'b', name: 'Model B' },
    ],
  }
  readonly listeners = new Set<(event: ProviderHostEvent) => void>()

  constructor(
    view: ProviderSnapshot,
    options: {
      credentialInfo?: Record<string, CredentialInfoLike | undefined>
      resolved?: Record<string, ResolvedCredentialLike | undefined>
    } = {},
  ) {
    this.view = view
    this.credentialInfo = options.credentialInfo ?? {}
    this.resolved = options.resolved ?? {}
  }

  async describe(): Promise<ProviderSnapshot> {
    return this.view
  }

  async snapshot(): Promise<ProviderSnapshot> {
    return this.view
  }

  async applyPlan(plan: ProviderPlan, options?: ProviderApplyOptions): Promise<ProviderApplyOutcome> {
    this.applySignals.push(options?.signal)
    return applyPlanWithFake(this, plan, options)
  }

  async mutate(ns: string, ops: readonly unknown[], revision: number | undefined): Promise<ProviderWriteOutcome> {
    this.mutations.push({ ns, ops, revision })
    return this.mutateOutcome
  }

  async setCredential(ref: string, value: string): Promise<{ kind: 'ok' }> {
    this.sets.push({ ref, value })
    this.resolved[ref] = { value, source: 'stored' }
    return { kind: 'ok' }
  }

  async removeCredential(ref: string): Promise<{ kind: 'ok' }> {
    this.removes.push(ref)
    delete this.resolved[ref]
    return { kind: 'ok' }
  }

  async describeCredential(ref: string): Promise<CredentialInfoLike | undefined> {
    return this.credentialInfo[ref]
  }

  async resolveCredential(ref: string): Promise<ResolvedCredentialLike | undefined> {
    return this.resolved[ref]
  }

  async deleteRecord(): Promise<{ kind: 'ok' }> {
    return { kind: 'ok' }
  }

  async discoverModels(_ns: string, request: LlmModelDiscoveryRequestLike): Promise<ProviderDiscoveryOutcome> {
    this.discoveryRequests.push(request)
    return this.discoverOutcome
  }

  async beginAuthorization(): Promise<{ kind: 'unavailable'; message: string }> {
    return { kind: 'unavailable', message: 'unused' }
  }

  subscribe(listener: (event: ProviderHostEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

async function createHarness(
  view: ProviderSnapshot,
  hostOptions: ConstructorParameters<typeof FakeProviderHost>[1] & { providerDiscoveryTimeoutMs?: number } = {},
) {
  const terminal = new FakeTerminal()
  terminal.columns = 100
  terminal.rows = 36
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const host = new FakeProviderHost(view, hostOptions)
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    providerAdmin: host,
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    ...(hostOptions.providerDiscoveryTimeoutMs === undefined
      ? {}
      : { providerDiscoveryTimeoutMs: hostOptions.providerDiscoveryTimeoutMs }),
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  await app.start()
  terminal.input('seed')
  terminal.input('\r')
  await settle()
  const agent = registry.agent
  assert.ok(agent !== undefined)
  agent.followups.length = 0
  tui.renderNow(true)
  const render = (): string => {
    tui.renderNow(true)
    return screen()
  }
  const type = async (text: string): Promise<void> => {
    for (const char of text) terminal.input(char)
    terminal.input('\r')
    await settle()
  }
  const key = async (input: string): Promise<void> => {
    terminal.input(input)
    await settle()
  }
  return { app, tui, terminal, host, agent, render, type, key }
}

async function openAdd(harness: Awaited<ReturnType<typeof createHarness>>): Promise<void> {
  harness.terminal.input('/provider')
  harness.terminal.input('\r')
  await settle()
  // Cursor starts on the only route; move up to the Add row.
  await harness.key('\u001b[A')
  await harness.key('\r')
}

test('catalog add runs the full wizard, applies once and returns to the provider list', async () => {
  const harness = await createHarness(snapshot([route()]), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
  })
  await openAdd(harness)
  assert.match(harness.render(), /Add provider/u)
  await harness.key('\r') // mode: catalog
  assert.match(harness.render(), /Choose a catalog provider/u)
  await harness.key('\r') // route: openai
  assert.match(harness.render(), /Display name/u)
  await harness.key('\r') // display name: empty (allowEmpty)
  assert.match(harness.render(), /API key/u)
  await harness.key('\r') // use env
  assert.match(harness.render(), /Endpoint URL/u)
  await harness.key('\r') // optional endpoint empty
  assert.match(harness.render(), /Discover models/u)
  await harness.key('\r') // discover
  await settle()
  const models = harness.render()
  assert.match(models, /Choose models/u)
  assert.match(models, /Model A/u)
  assert.match(models, /Model B/u)
  await harness.key(' ') // toggle Model A off
  await harness.key('\r')
  const review = harness.render()
  assert.match(review, /Review provider/u)
  assert.match(review, /openai/u)
  assert.match(review, /b/u)
  assert.doesNotMatch(review, /OPENAI_API_KEY/u)
  await harness.key('\r') // confirm save
  assert.deepEqual(harness.host.mutations, [
    {
      ns: 'llm-pi-ai',
      ops: [
        { op: 'set', path: ['providers', 'openai'], value: { apiKeyEnv: 'OPENAI_API_KEY', models: [{ id: 'b' }] } },
      ],
      revision: 9,
    },
  ])
  assert.equal(harness.host.sets.length, 0)
  assert.equal(harness.host.discoveryRequests[0]?.provider, 'openai')
  assert.equal(harness.host.applySignals.length, 1)
  assert.ok(harness.host.applySignals[0] instanceof AbortSignal)
  assert.match(harness.render(), /Provider/u)
  assert.match(harness.render(), /\+ Add provider…/u)
  await harness.app.quit(0)
})

test('custom add validates fields, falls back to manual models and shows warnings in review', async () => {
  const active = route({
    active: true,
    configured: true,
    current: true,
    apiKeyEnv: 'OTHER_API_KEY',
    auth: { source: 'api-key', configured: true },
  })
  const harness = await createHarness(snapshot([active]))
  harness.host.discoverOutcome = { kind: 'found', models: [] }
  await openAdd(harness)
  await harness.key('\u001b[B') // mode: custom
  await harness.key('\r')
  assert.match(harness.render(), /Custom route id/u)
  await harness.type('Bad Route')
  assert.match(harness.render(), /Route ids use lowercase/u)
  await harness.type('my-gateway')
  assert.match(harness.render(), /Display name/u)
  await harness.type('My Gateway')
  assert.match(harness.render(), /API key/u)
  await harness.key('\u001b[B') // store -> none
  await harness.key('\r')
  assert.match(harness.render(), /Endpoint URL/u)
  await harness.type('ftp://bad')
  assert.match(harness.render(), /Enter an http:\/\/ or https:\/\/ URL/u)
  await harness.type('http://gateway.example/v1')
  assert.match(harness.render(), /Wire protocol/u)
  await harness.key('\r') // openai-completions
  assert.match(harness.render(), /Discover models/u)
  await harness.key('\u001b[B') // manual
  await harness.key('\r')
  assert.match(harness.render(), /Model ids/u)
  await harness.type('m1,,m2')
  assert.match(harness.render(), /Model ids cannot be empty/u)
  await harness.type('m1, m2')
  const review = harness.render()
  assert.match(review, /Review provider/u)
  assert.match(review, /Non-loopback endpoints should use https/u)
  assert.match(review, /No credential is configured for this custom route/u)
  assert.match(review, /My Gateway/u)
  assert.match(review, /Models: 2/u)
  await harness.key('\r')
  assert.deepEqual(harness.host.mutations, [
    {
      ns: 'llm-pi-ai',
      ops: [
        {
          op: 'set',
          path: ['providers', 'my-gateway'],
          value: {
            displayName: 'My Gateway',
            baseURL: 'http://gateway.example/v1',
            api: 'openai-completions',
            models: [{ id: 'm1' }, { id: 'm2' }],
          },
        },
      ],
      revision: 9,
    },
  ])
  assert.equal(harness.host.sets.length, 0)
  await harness.app.quit(0)
})

test('discovery failure shows a redacted reason and allows manual model entry', async () => {
  const harness = await createHarness(snapshot([route()]), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
  })
  harness.host.discoverOutcome = { kind: 'refused', message: 'upstream api_key=sk-secret-9999 failed' }
  await openAdd(harness)
  await harness.key('\r') // catalog
  await harness.key('\r') // route openai
  await harness.key('\r') // display name empty
  await harness.key('\r') // use env
  await harness.key('\r') // endpoint empty
  await harness.key('\r') // discover
  await settle()
  const failed = harness.render()
  assert.match(failed, /Could not discover models/u)
  assert.match(failed, /\[redacted\]/u)
  assert.doesNotMatch(failed, /sk-secret/u)
  assert.match(failed, /Model ids/u)
  await harness.type('m9')
  assert.match(harness.render(), /Review provider/u)
  await harness.key('\r')
  assert.deepEqual(harness.host.mutations[0]?.ops, [
    {
      op: 'set',
      path: ['providers', 'openai'],
      value: { apiKeyEnv: 'OPENAI_API_KEY', models: [{ id: 'm9' }] },
    },
  ])
  await harness.app.quit(0)
})

test('discovery shows a cancellable busy modal and falls back to manual entry on cancel or timeout', async () => {
  const makeHarness = async (timeout?: number) => {
    const harness = await createHarness(snapshot([route()]), {
      credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
      ...(timeout === undefined ? {} : { providerDiscoveryTimeoutMs: timeout }),
    })
    harness.host.discoverModels = async (
      _ns: string,
      _request: LlmModelDiscoveryRequestLike,
      signal?: AbortSignal,
    ): Promise<ProviderDiscoveryOutcome> =>
      new Promise((resolve) => {
        const abort = (): void => resolve({ kind: 'refused', message: 'aborted' })
        if (signal?.aborted === true) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      })
    await openAdd(harness)
    await harness.key('\r') // catalog
    await harness.key('\r') // route
    await harness.key('\r') // display name
    await harness.key('\r') // key: use env
    await harness.key('\r') // endpoint empty
    await harness.key('\r') // discover
    await settle()
    return harness
  }

  const cancelled = await makeHarness()
  const busy = cancelled.render()
  assert.match(busy, /Discovering models/u)
  assert.match(busy, /Cancel discovery and enter models manually/u)
  await cancelled.key('\u001b')
  await settle()
  const manual = cancelled.render()
  assert.match(manual, /Model discovery was cancelled/u)
  assert.match(manual, /Model ids/u)
  assert.equal(cancelled.host.mutations.length, 0)
  await cancelled.app.quit(0)

  const timedOut = await makeHarness(100)
  assert.match(timedOut.render(), /Discovering models/u)
  await new Promise((resolve) => setTimeout(resolve, 150))
  await settle()
  const afterTimeout = timedOut.render()
  assert.match(afterTimeout, /Model discovery was cancelled/u)
  assert.match(afterTimeout, /Model ids/u)
  await timedOut.app.quit(0)
})

test('cancelling any wizard step or the review writes nothing and keeps the session alive', async () => {
  const harness = await createHarness(snapshot([route()]), {
    credentialInfo: { OPENAI_API_KEY: { configured: false } },
    resolved: { OPENAI_API_KEY: undefined },
  })
  await openAdd(harness)
  await harness.key('\r') // catalog
  await harness.key('\r') // route openai
  await harness.key('\r') // display name empty
  assert.match(harness.render(), /API key/u)
  await harness.key('\u001b[A') // skip -> store
  await harness.key('\r')
  assert.match(harness.render(), /Provider API key/u)
  await harness.type('sk-ui-secret-9876')
  await harness.key('\r') // endpoint empty
  await harness.key('\u001b[B') // discovery: manual
  await harness.key('\r')
  await harness.type('m1')
  assert.match(harness.render(), /Review provider/u)
  assert.doesNotMatch(harness.render(), /sk-ui-secret-9876/u)
  await harness.key('\u001b') // cancel review
  assert.equal(harness.host.sets.length, 0)
  assert.equal(harness.host.mutations.length, 0)
  assert.match(harness.render(), /\+ Add provider…/u)
  await harness.key('\u001b') // close list
  await harness.type('hello')
  assert.equal(harness.agent.followups.length, 1)
  await harness.app.quit(0)
})

test('discovery timeout still settles the wizard when a provider ignores abort', async () => {
  const harness = await createHarness(snapshot([route()]), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
    providerDiscoveryTimeoutMs: 60,
  })
  harness.host.discoverModels = () => new Promise<ProviderDiscoveryOutcome>(() => {})
  await openAdd(harness)
  await harness.key('\r') // catalog
  await harness.key('\r') // route
  await harness.key('\r') // display name
  await harness.key('\r') // key: use env
  await harness.key('\r') // endpoint empty
  await harness.key('\r') // discover
  await settle()
  assert.match(harness.render(), /Discovering models/u)
  await new Promise((resolve) => setTimeout(resolve, 110))
  await settle()
  const manual = harness.render()
  assert.match(manual, /Model discovery was cancelled/u)
  assert.match(manual, /Model ids/u)
  await harness.app.quit(0)
})
