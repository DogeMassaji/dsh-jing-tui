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
  ProviderCredentialOutcome,
  ProviderFlowView,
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
    displayName: 'OpenAI',
    active: true,
    configurable: true,
    declared: false,
    settingsNs: 'llm-pi-ai',
    settingsPath: ['providers', 'openai'],
    configured: true,
    userConfigured: true,
    baseConfigured: false,
    baseURL: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    auth: { source: 'api-key', configured: true, origin: 'stored' },
    current: true,
    default: false,
    ...overrides,
  }
}

function snapshot(routes: readonly ProviderRouteView[], overrides: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    routes,
    namespaces: [
      {
        ns: 'llm-pi-ai',
        value: {
          providers: {
            openai: {
              displayName: 'OpenAI',
              apiKeyEnv: 'OPENAI_API_KEY',
              headers: { 'X-Keep': 'yes' },
              timeoutMs: 9000,
              models: [{ id: 'm1', custom: true }],
            },
            custom: {
              displayName: 'Custom',
              api: 'openai-completions',
              baseURL: 'https://gateway.example/v1',
              models: [{ id: 'm1' }],
            },
          },
        },
        user: { providers: {} },
        revision: 12,
      },
    ],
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
  readonly deletedRecords: string[] = []
  readonly applySignals: Array<AbortSignal | undefined> = []
  readonly credentialInfo: Record<string, CredentialInfoLike | undefined>
  readonly resolved: Record<string, ResolvedCredentialLike | undefined>
  view: ProviderSnapshot
  mutateOutcome: ProviderWriteOutcome = { kind: 'written' }
  deleteRecordOutcome: ProviderCredentialOutcome = { kind: 'ok' }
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

  async removeCredential(ref: string): Promise<ProviderCredentialOutcome> {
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

  async deleteRecord(key: string): Promise<ProviderCredentialOutcome> {
    this.deletedRecords.push(key)
    return this.deleteRecordOutcome
  }

  async discoverModels(
    _ns: string,
    _request: LlmModelDiscoveryRequestLike,
  ): Promise<{ kind: 'unavailable'; message: string }> {
    return { kind: 'unavailable', message: 'unused' }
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
  hostOptions: ConstructorParameters<typeof FakeProviderHost>[1] = {},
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
  const clearInput = async (count: number): Promise<void> => {
    for (let index = 0; index < count; index += 1) terminal.input('\u007f')
    await settle()
  }
  return { app, tui, terminal, host, agent, render, type, key, clearInput }
}

async function openEditMenu(harness: Awaited<ReturnType<typeof createHarness>>): Promise<void> {
  harness.terminal.input('/provider')
  harness.terminal.input('\r')
  await settle()
  await harness.key('\r') // current route action menu
  await harness.key('\u001b[B') // choose model -> edit provider
  await harness.key('\r')
}

test('edit menu lists target fields and a display-name edit sends a targeted path op', async () => {
  const harness = await createHarness(snapshot([route()]))
  await openEditMenu(harness)
  const menu = harness.render()
  assert.match(menu, /Edit provider: openai/u)
  assert.match(menu, /API key/u)
  assert.match(menu, /Models/u)
  assert.match(menu, /Display name/u)
  assert.match(menu, /Delete provider/u)
  assert.doesNotMatch(menu, /Base URL/u)
  await harness.key('\u001b[B')
  await harness.key('\u001b[B')
  await harness.key('\r')
  assert.match(harness.render(), /Display name/u)
  await harness.clearInput(6)
  await harness.type('Renamed')
  assert.deepEqual(harness.host.mutations, [
    {
      ns: 'llm-pi-ai',
      ops: [{ op: 'set', path: ['providers', 'openai', 'displayName'], value: 'Renamed' }],
      revision: 12,
    },
  ])
  assert.match(harness.render(), /Provider “openai” updated/u)
  assert.equal(harness.host.applySignals.length, 1)
  assert.ok(harness.host.applySignals[0] instanceof AbortSignal)
  await harness.app.quit(0)
})

test('declared custom routes expose Base URL and Protocol edits', async () => {
  const custom = route({
    route: 'custom',
    displayName: 'Custom',
    declared: true,
    settingsPath: ['providers', 'custom'],
    api: 'openai-completions',
    baseURL: 'https://gateway.example/v1',
    apiKeyEnv: undefined,
    auth: { source: 'none', configured: true },
    current: false,
  })
  const harness = await createHarness(snapshot([custom]))
  await openEditMenu(harness)
  const menu = harness.render()
  assert.match(menu, /Base URL/u)
  assert.match(menu, /Protocol/u)
  await harness.key('\u001b[B') // Base URL
  await harness.key('\r')
  assert.match(harness.render(), /Base URL/u)
  await harness.clearInput(custom.baseURL?.length ?? 0)
  await harness.type('https://gateway.example/v2')
  assert.deepEqual(harness.host.mutations[0]?.ops, [
    {
      op: 'set',
      path: ['providers', 'custom', 'baseURL'],
      value: 'https://gateway.example/v2',
    },
  ])
  await harness.app.quit(0)
})

test('replace API key goes through the masked modal and never echoes the secret', async () => {
  const harness = await createHarness(snapshot([route()]), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'stored' } },
    resolved: { OPENAI_API_KEY: { value: 'sk-old', source: 'stored' } },
  })
  await openEditMenu(harness)
  await harness.key('\r') // API key
  assert.match(harness.render(), /API key action/u)
  await harness.key('\u001b[B') // keep -> replace
  await harness.key('\r')
  assert.match(harness.render(), /Edit provider API key/u)
  const secret = 'sk-ui-edit-secret-1234'
  for (const char of secret) harness.terminal.input(char)
  await settle()
  assert.doesNotMatch(harness.render(), /sk-ui-edit-secret-1234/u)
  await harness.key('\r')
  assert.deepEqual(harness.host.sets, [{ ref: 'OPENAI_API_KEY', value: secret }])
  assert.equal(harness.host.mutations.length, 0)
  assert.match(harness.render(), /Provider “openai” updated/u)
  assert.equal(harness.host.applySignals.length, 1)
  assert.ok(harness.host.applySignals[0] instanceof AbortSignal)
  await harness.app.quit(0)
})

test('env-source key replacement warns in the notice and writes the managed credential', async () => {
  const envRoute = route({
    auth: { source: 'env', configured: true, origin: 'env', envNames: ['OPENAI_API_KEY'] },
  })
  const harness = await createHarness(snapshot([envRoute]), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
    resolved: { OPENAI_API_KEY: { value: 'env-value', source: 'env' } },
  })
  await openEditMenu(harness)
  await harness.key('\r')
  assert.match(harness.render(), /Keep environment credential/u)
  await harness.key('\u001b[B') // replace
  await harness.key('\r')
  await harness.type('sk-env-override')
  assert.deepEqual(harness.host.sets, [{ ref: 'OPENAI_API_KEY', value: 'sk-env-override' }])
  assert.match(harness.render(), /A stored key now overrides the environment variable OPENAI_API_KEY/u)
  await harness.app.quit(0)
})

test('delete flow confirms shared refs and removes the profile before credentials', async () => {
  const flow: ProviderFlowView = {
    key: 'llm-pi-ai/openai',
    label: 'OpenAI',
    methods: [{ id: 'oauth', label: 'Sign in' }],
    inFlight: false,
    configured: true,
    kind: 'grant',
    route: 'openai',
  }
  const other = route({ route: 'other', apiKeyEnv: 'OPENAI_API_KEY', current: false })
  const harness = await createHarness(snapshot([route(), other], { flows: [flow] }))
  await openEditMenu(harness)
  await harness.key('\u001b[B') // API key -> Models
  await harness.key('\u001b[B') // Models -> Display name
  await harness.key('\u001b[B') // Display name -> Delete provider
  await harness.key('\r')
  assert.match(harness.render(), /Delete provider\?/u)
  await harness.key('\r') // confirm delete
  assert.match(harness.render(), /Remove credentials too\?/u)
  await harness.key('\u001b[B') // keep -> remove key
  await harness.key('\r')
  const shared = harness.render()
  assert.match(shared, /Shared credential reference/u)
  assert.match(shared, /other/u)
  await harness.key('\r') // confirm shared
  assert.deepEqual(harness.host.mutations, [
    {
      ns: 'llm-pi-ai',
      ops: [{ op: 'unset', path: ['providers', 'openai'] }],
      revision: 12,
    },
  ])
  assert.deepEqual(harness.host.removes, ['OPENAI_API_KEY'])
  assert.deepEqual(harness.host.deletedRecords, [])
  assert.match(harness.render(), /Provider “openai” removed/u)
  await harness.app.quit(0)
})

test('base-only profiles show Reset to inherited and keep credentials untouched', async () => {
  const base = route({ baseConfigured: true, userConfigured: false, current: true })
  const harness = await createHarness(snapshot([base]))
  await openEditMenu(harness)
  const menu = harness.render()
  assert.match(menu, /Reset to inherited/u)
  assert.doesNotMatch(menu, /Delete provider/u)
  await harness.key('\u001b[B')
  await harness.key('\u001b[B')
  await harness.key('\u001b[B')
  await harness.key('\r') // reset entry
  assert.match(harness.render(), /Reset to inherited\?/u)
  await harness.key('\r')
  assert.deepEqual(harness.host.mutations[0]?.ops, [{ op: 'unset', path: ['providers', 'openai'] }])
  assert.deepEqual(harness.host.removes, [])
  assert.match(harness.render(), /reset to the inherited profile/u)
  await harness.app.quit(0)
})

test('revision conflict is reported without retrying and keeps the current session', async () => {
  const harness = await createHarness(snapshot([route()]))
  harness.host.mutateOutcome = { kind: 'conflict', message: 'changed elsewhere' }
  await openEditMenu(harness)
  await harness.key('\u001b[B')
  await harness.key('\u001b[B')
  await harness.key('\r') // display name
  await harness.clearInput(6)
  await harness.type('Renamed')
  assert.equal(harness.host.mutations.length, 1)
  assert.match(harness.render(), /Settings changed in another window/u)
  await harness.key('\u001b') // close provider list
  await harness.type('hello')
  assert.equal(harness.agent.followups.length, 1)
  await harness.app.quit(0)
})
