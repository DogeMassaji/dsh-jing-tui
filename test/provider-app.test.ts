import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import type { ProviderHostEvent, ProviderRouteView, ProviderSnapshot } from '../src/core/provider/admin.js'
import type { ProviderApplyOutcome, ProviderGateway, ProviderPlan } from '../src/core/provider/plan.js'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import type { LlmLike } from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { applyPlanWithFake } from './fakes/provider-gateway.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function settle(): Promise<void> {
  for (let step = 0; step < 5; step += 1) await tick()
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
    auth: { source: 'api-key', configured: true, origin: 'stored' },
    current: false,
    default: false,
    ...overrides,
  }
}

function snapshot(routes: readonly ProviderRouteView[], overrides: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    routes,
    namespaces: [{ ns: 'llm-pi-ai', value: { providers: {} }, user: {}, revision: 1 }],
    flows: [],
    writable: true,
    capabilities: {
      llm: true,
      settings: true,
      credentials: true,
      authorization: true,
      deepseekAccount: true,
      discovery: true,
    },
    ...overrides,
  }
}

class FakeProviderHost implements ProviderGateway {
  readonly describedContexts: Array<Record<string, unknown> | undefined> = []
  readonly cancelled: string[] = []
  readonly listeners = new Set<(event: ProviderHostEvent) => void>()
  view: ProviderSnapshot
  failDescribe: Error | undefined

  constructor(view: ProviderSnapshot) {
    this.view = view
  }

  async describe(context?: { currentRoute?: string; defaultRoute?: string }): Promise<ProviderSnapshot> {
    this.describedContexts.push(context as Record<string, unknown> | undefined)
    if (this.failDescribe !== undefined) throw this.failDescribe
    return this.view
  }

  async snapshot(context?: { currentRoute?: string; defaultRoute?: string }): Promise<ProviderSnapshot> {
    return this.describe(context)
  }

  async applyPlan(plan: ProviderPlan): Promise<ProviderApplyOutcome> {
    return applyPlanWithFake(this, plan)
  }

  async mutate(): Promise<{ kind: 'written' }> {
    return { kind: 'written' }
  }

  async setCredential(): Promise<{ kind: 'ok' }> {
    return { kind: 'ok' }
  }

  async removeCredential(): Promise<{ kind: 'ok' }> {
    return { kind: 'ok' }
  }

  async resolveCredential(): Promise<undefined> {
    return undefined
  }

  async deleteRecord(): Promise<{ kind: 'ok' }> {
    return { kind: 'ok' }
  }

  async discoverModels(): Promise<{ kind: 'unavailable'; message: string }> {
    return { kind: 'unavailable', message: 'unused' }
  }

  async beginAuthorization(): Promise<{ kind: 'unavailable'; message: string }> {
    return { kind: 'unavailable', message: 'unused' }
  }

  cancelAuthorization(key: string): void {
    this.cancelled.push(key)
  }

  subscribe(listener: (event: ProviderHostEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(event: ProviderHostEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}

function fakeLlm(calls: string[] = []): LlmLike {
  return {
    listProviders: () => [{ id: 'openai', name: 'OpenAI' }],
    listModels: async (provider: string) => {
      calls.push(`models:${provider}`)
      return [
        { provider, id: 'm1', name: 'Model one' },
        { provider, id: 'm2', name: 'Model two' },
      ]
    },
    resolveModelInfo: async (provider, model) => ({
      provider,
      id: model,
      name: model,
      reasoning: {
        efforts: [
          { id: 'low', name: 'Low' },
          { id: 'high', name: 'High' },
        ],
        defaultEffort: 'low',
      },
    }),
  }
}

async function createHarness(
  view: ProviderSnapshot,
  options: { columns?: number; rows?: number; llmCalls?: string[]; theme?: ReturnType<typeof createTheme> } = {},
) {
  const terminal = new FakeTerminal()
  terminal.columns = options.columns ?? 100
  terminal.rows = options.rows ?? 30
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const host = new FakeProviderHost(view)
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    providerAdmin: host,
    llm: fakeLlm(options.llmCalls),
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: options.theme ?? createTheme('256color'),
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
  agent.currentModel = { provider: 'openai', model: 'm1' }
  await settle()
  tui.renderNow(true)
  const fits = (width: number): void => {
    for (const line of tui.getScreenLines()) assert.ok(visibleWidth(line) <= width)
  }
  return { app, tui, terminal, host, registry, agent, screen, fits }
}

test('/provider lists provider routes with status, add entry and describe context', async () => {
  const routes = [
    route({ route: 'openai', displayName: 'OpenAI', current: true }),
    route({
      route: 'anthropic',
      displayName: 'Anthropic',
      active: false,
      configured: false,
      auth: { source: 'unknown', configured: false },
    }),
    route({
      route: 'gateway',
      displayName: 'Gateway',
      declared: true,
      apiKeyEnv: undefined,
      auth: { source: 'none', configured: true },
    }),
  ]
  const harness = await createHarness(snapshot(routes))
  harness.terminal.input('/provider')
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  const screen = harness.screen()
  assert.match(screen, /Provider/u)
  assert.match(screen, /\+ Add provider…/u)
  assert.match(screen, /openai — OpenAI \[current\]\s+configured/u)
  assert.match(screen, /anthropic — Anthropic\s+not configured/u)
  assert.match(screen, /gateway — Gateway\s+configured/u)
  assert.doesNotMatch(screen, /\b(?:catalog|custom)\b/u)
  assert.equal(harness.host.describedContexts.at(-1)?.currentRoute, 'openai')
  harness.fits(100)
  await harness.app.quit(0)
})

test('choosing a route opens actions and reuses the model picker with back navigation', async () => {
  const harness = await createHarness(
    snapshot([route({ current: true })], {
      flows: [
        {
          key: 'llm-pi-ai/openai',
          label: 'OpenAI',
          methods: [{ id: 'oauth', label: 'Sign in' }],
          inFlight: false,
          configured: false,
          route: 'openai',
        },
      ],
    }),
  )
  harness.terminal.input('/provider')
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /❯ ● openai — OpenAI/u)
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  const actions = harness.screen()
  assert.match(actions, /Provider: openai/u)
  assert.match(actions, /Choose model…/u)
  assert.match(actions, /Edit provider…/u)
  assert.match(actions, /Sign in…/u)
  assert.ok(actions.indexOf('❯') >= 0)

  harness.terminal.input('\r') // choose model
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /Model and reasoning/u)
  assert.match(harness.screen(), /openai\/m1/u)
  // Esc returns to the provider list rather than closing the whole flow.
  harness.terminal.input('\u001b')
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /\+ Add provider…/u)

  harness.terminal.input('\r') // action menu again
  await settle()
  harness.terminal.input('\r') // choose model
  await settle()
  harness.tui.renderNow(true)
  harness.terminal.input('\r') // model
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /Reasoning effort/u)
  harness.terminal.input('\u001b[B')
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  assert.deepEqual(harness.agent.selections.at(-1), { provider: 'openai', model: 'm1', reasoningEffort: 'high' })
  await harness.app.quit(0)
})

test('read-only snapshots disable management, list account actions and cancel in-flight attempts', async () => {
  const readOnly = snapshot(
    [
      route({
        route: 'deepseek-account',
        displayName: 'DeepSeek account',
        settingsNs: 'llm-deepseek-account',
        settingsPath: [],
        apiKeyEnv: undefined,
        auth: { source: 'account', configured: true },
        account: true,
      }),
      route({
        route: 'openai',
        current: true,
        auth: { source: 'account', configured: false, recordKey: 'llm-pi-ai/openai' },
      }),
    ],
    {
      writable: false,
      flows: [
        {
          key: 'llm-pi-ai/openai',
          label: 'OpenAI',
          methods: [{ id: 'oauth', label: 'Sign in' }],
          inFlight: true,
          configured: true,
          route: 'openai',
        },
      ],
      account: { status: 'credential-stored' },
    },
  )
  const harness = await createHarness(readOnly)
  harness.terminal.input('/provider')
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /Read-only: provider management is unavailable\./u)
  // Cursor starts on the current route; open its action menu.
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  const actions = harness.screen()
  assert.match(actions, /Edit provider…/u)
  assert.match(actions, /Cancel sign-in/u)
  assert.match(actions, /Sign out/u)
  harness.terminal.input('\u001b[B')
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /Read-only: this action requires writable settings and credentials\./u)
  // Move to Cancel sign-in and confirm.
  harness.terminal.input('\u001b[B')
  harness.terminal.input('\r')
  await settle()
  assert.deepEqual(harness.host.cancelled, ['llm-pi-ai/openai'])
  await harness.app.quit(0)

  const account = await createHarness(
    snapshot(
      [
        route({
          route: 'deepseek-account',
          displayName: 'DeepSeek account',
          settingsNs: 'llm-deepseek-account',
          settingsPath: [],
          apiKeyEnv: undefined,
          auth: { source: 'account', configured: true },
          account: true,
          current: true,
        }),
      ],
      { account: { status: 'credential-stored' } },
    ),
  )
  account.terminal.input('/provider')
  account.terminal.input('\r')
  await settle()
  account.terminal.input('\r')
  await settle()
  account.tui.renderNow(true)
  assert.match(account.screen(), /Sign out of DeepSeek account/u)
  await account.app.quit(0)
})

test('provider host events refresh the open list and invalidate the model catalog', async () => {
  const calls: string[] = []
  const harness = await createHarness(snapshot([route({ current: true })]), { llmCalls: calls })
  // Populate the model catalog once.
  harness.terminal.input('/model')
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /openai\/m1/u)
  const before = calls.filter((call) => call.startsWith('models:')).length
  assert.ok(before >= 1)
  harness.terminal.input('\u001b')
  await settle()

  harness.terminal.input('/provider')
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /openai — OpenAI/u)

  harness.host.view = snapshot([
    route({
      current: true,
      displayName: 'OpenAI Updated',
      auth: { source: 'env', configured: true, envNames: ['OPENAI_API_KEY'] },
    }),
  ])
  const describesBeforeBurst = harness.host.describedContexts.length
  harness.host.emit('credentials')
  harness.host.emit('settings')
  harness.host.emit('llm')
  await settle()
  assert.equal(harness.host.describedContexts.length, describesBeforeBurst + 1)
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /OpenAI Updated/u)
  assert.match(harness.screen(), /key: env/u)
  assert.match(harness.screen(), /\+ Add provider…/u)

  // The catalog cache was dropped; opening a model picker reads the llm again.
  harness.terminal.input('\r')
  await settle()
  harness.terminal.input('\r') // choose model
  await settle()
  harness.tui.renderNow(true)
  const after = calls.filter((call) => call.startsWith('models:')).length
  assert.ok(after > before)
  await harness.app.quit(0)
})

test('provider management and action menus stay within 80x24 and 120x40 terminals', async () => {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    const harness = await createHarness(
      snapshot(
        [
          route({ current: true }),
          route({
            route: 'anthropic',
            displayName: 'Anthropic with a very long display name',
            active: false,
            configured: false,
            auth: { source: 'unknown', configured: false },
          }),
        ],
        {
          flows: [
            {
              key: 'llm-pi-ai/openai',
              label: 'OpenAI',
              methods: [{ id: 'oauth', label: 'Sign in' }],
              inFlight: false,
              configured: false,
              route: 'openai',
            },
          ],
        },
      ),
      { columns, rows },
    )
    harness.terminal.input('/provider')
    harness.terminal.input('\r')
    await settle()
    harness.tui.renderNow(true)
    for (const line of harness.tui.getScreenLines()) assert.ok(visibleWidth(line) <= columns)
    assert.ok(harness.tui.getScreenLines().length <= rows)
    harness.terminal.input('\r')
    await settle()
    harness.tui.renderNow(true)
    for (const line of harness.tui.getScreenLines()) assert.ok(visibleWidth(line) <= columns)
    assert.ok(harness.tui.getScreenLines().length <= rows)
    await harness.app.quit(0)
  }
})

test('provider modal renders without ANSI when colors are disabled', async () => {
  const harness = await createHarness(snapshot([route({ current: true })]), {
    columns: 80,
    rows: 24,
    theme: createTheme('256color', false),
  })
  harness.terminal.input('/provider')
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  const lines = harness.tui.getScreenLines()
  const rule = lines.findIndex((line) => line.includes('─'.repeat(20)))
  assert.ok(rule >= 0)
  for (const line of lines.slice(rule)) {
    // pi-tui's alt-screen bookkeeping appends reset + OSC8 end to refreshed rows.
    const cleaned = line.replace(/\u001b\[0m\u001b\]8;;\u0007$/u, '')
    assert.equal(cleaned.includes('\u001b'), false, 'provider modal emits no ANSI without colors')
  }
  await harness.app.quit(0)
})

test('describe failure and escape paths keep the current session usable', async () => {
  const harness = await createHarness(snapshot([route({ current: true })]))
  harness.host.failDescribe = new Error('boom api_key=sk-secret-9999')
  harness.terminal.input('/provider')
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /Could not read providers/u)
  assert.doesNotMatch(harness.screen(), /sk-secret/u)
  assert.match(harness.screen(), /\[redacted\]/u)

  harness.host.failDescribe = undefined
  harness.terminal.input('/provider')
  harness.terminal.input('\r')
  await settle()
  harness.tui.renderNow(true)
  assert.match(harness.screen(), /Provider/u)
  harness.terminal.input('\u001b')
  await settle()
  harness.tui.renderNow(true)
  // Session still works after cancelling the manager.
  harness.terminal.input('hello')
  harness.terminal.input('\r')
  await settle()
  assert.equal(harness.agent.followups.length, 1)
  await harness.app.quit(0)
})
