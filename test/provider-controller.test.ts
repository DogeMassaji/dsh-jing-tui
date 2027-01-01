import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import type { AgentDefaultModelService } from '../src/adapters/dsh/session-host.js'
import { DialogHost } from '../src/app/dialog-host.js'
import { NoticeService } from '../src/app/notice-service.js'
import { PromptService } from '../src/app/prompt-service.js'
import { ProviderController, type ProviderControllerDeps } from '../src/app/provider-controller.js'
import type { LlmLike } from '../src/core/ports/services.js'
import type { ProviderFlowView, ProviderRouteView, ProviderSnapshot } from '../src/core/provider/admin.js'
import { applyModelSelection, type ModelSelectionChoice } from '../src/core/provider/model-catalog.js'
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
import { FakeScheduler } from './fake-scheduler.js'
import { applyPlanWithFake, type FakePlanHost } from './fakes/provider-gateway.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await tick()
  }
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

function flow(overrides: Partial<ProviderFlowView> = {}): ProviderFlowView {
  return {
    key: 'openai',
    label: 'OpenAI',
    methods: [{ id: 'token', label: 'Token' }],
    inFlight: false,
    configured: false,
    route: 'openai',
    ...overrides,
  }
}

function snapshot(overrides: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    routes: [route({ current: true, default: true })],
    namespaces: [],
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

interface Harness {
  controller: ProviderController
  host: DialogHost
  scheduler: FakeScheduler
  agent: FakeAgent
  notices: Array<{ level: string; key: string; params?: Readonly<Record<string, string | number>> }>
  saved: Array<Record<string, unknown>>
  applied: Array<{ selection: Record<string, unknown>; model: string }>
  providerHost: ProviderGateway &
    FakePlanHost & {
      snapshots: ProviderSnapshot[]
      describes: number
      deleted: string[]
      cancelled: string[]
      applySignals: AbortSignal[]
    }
  statusChanges: number
  hostChanges: number
}

type ExtendedProviderControllerDeps = Omit<ProviderControllerDeps, 'applySessionModel'> & {
  applySessionModel: (selection: ModelSelectionChoice, model: string) => boolean | Promise<boolean>
}

function harness(
  options: {
    agent?: FakeAgent
    providerHost?: ProviderGateway | null
    llm?: LlmLike | null
    applySessionModel?: (selection: ModelSelectionChoice, model: string) => boolean | Promise<boolean>
  } = {},
): Harness {
  const host = new DialogHost()
  const scheduler = new FakeScheduler(1_000)
  const notices: Harness['notices'] = []
  const saved: Harness['saved'] = []
  const applied: Harness['applied'] = []
  const agent = options.agent ?? new FakeAgent()
  const providerHostState = {
    snapshots: [snapshot()],
    describes: 0,
    deleted: [] as string[],
    cancelled: [] as string[],
    applySignals: [] as AbortSignal[],
  }
  const providerHost: ProviderGateway &
    FakePlanHost & {
      snapshots: ProviderSnapshot[]
      describes: number
      deleted: string[]
      cancelled: string[]
      applySignals: AbortSignal[]
    } = {
    ...providerHostState,
    snapshots: providerHostState.snapshots,
    describes: 0,
    deleted: providerHostState.deleted,
    cancelled: providerHostState.cancelled,
    applySignals: providerHostState.applySignals,
    async snapshot() {
      this.describes += 1
      return this.snapshots.at(-1) ?? snapshot()
    },
    async applyPlan(plan: ProviderPlan, options?: ProviderApplyOptions): Promise<ProviderApplyOutcome> {
      if (options?.signal !== undefined) this.applySignals.push(options.signal)
      return applyPlanWithFake(this, plan, options)
    },
    async mutate() {
      return { kind: 'written' }
    },
    async setCredential() {
      return { kind: 'ok' }
    },
    async removeCredential() {
      return { kind: 'ok' }
    },
    async resolveCredential() {
      return undefined
    },
    async deleteRecord(key: string) {
      this.deleted.push(key)
      return { kind: 'ok' }
    },
    async discoverModels() {
      return { kind: 'unavailable', message: 'unused' }
    },
    async beginAuthorization() {
      return { kind: 'authorized' }
    },
    cancelAuthorization(key: string) {
      this.cancelled.push(key)
    },
    async waitForAuthorizationSettled() {
      return true
    },
  }
  const llm: LlmLike | undefined =
    options.llm === null
      ? undefined
      : (options.llm ?? {
          listProviders: () => [{ id: 'fake', name: 'Fake' }],
          listModels: async () => [{ provider: 'fake', id: 'm1', name: 'Model 1' }],
          resolveModelInfo: async (provider: string, model: string) => ({
            provider,
            id: model,
            name: 'Model 1',
            context: { contextWindow: 1_000 },
            reasoning: {
              efforts: [
                { id: 'low', name: 'Low' },
                { id: 'high', name: 'High' },
              ],
              defaultEffort: 'high',
            },
          }),
        })
  const defaultModel: AgentDefaultModelService = {
    currentSelection: () => ({ provider: 'fake', model: 'm1' }),
    saveSelection: async (selection) => {
      saved.push(selection as Record<string, unknown>)
    },
  }
  const state: Harness = {
    controller: undefined as never,
    host,
    scheduler,
    agent,
    notices,
    saved,
    applied,
    providerHost,
    statusChanges: 0,
    hostChanges: 0,
  }
  const prompts = new PromptService({
    dialogs: host,
    i18n,
    theme,
    modalMaxRows: () => 20,
    dockWindowSize: () => 8,
  })
  const deps: ExtendedProviderControllerDeps = {
    dialogs: host,
    prompts,
    notices: new NoticeService({
      notice: (level, key, params) => notices.push({ level, key, ...(params === undefined ? {} : { params }) }),
      output: () => {},
    }),
    i18n,
    theme,
    scheduler,
    modalMaxRows: () => 20,
    dockWindowSize: () => 8,
    requestRender: () => {},
    providerAdmin: () => (options.providerHost === null ? undefined : providerHost),
    llm: () => llm,
    agentDefaultModel: () => defaultModel,
    currentAgent: () => agent.asAgent(),
    isRunning: () => false,
    isQuitting: () => false,
    canRunFlow: () => true,
    applySessionModel: (selection, model) => {
      if (options.applySessionModel !== undefined) return options.applySessionModel(selection, model)
      applyModelSelection(agent.asAgent(), selection)
      applied.push({ selection: selection as unknown as Record<string, unknown>, model })
      return true
    },
    onStatusChanged: () => {
      state.statusChanges += 1
    },
    onHostChanged: () => {
      state.hostChanges += 1
    },
  }
  state.controller = new ProviderController(deps as unknown as ProviderControllerDeps)
  return state
}

function topText(host: DialogHost): string {
  const view = host.top?.view
  return view === undefined ? '' : stripTerminalSequences(view.render(80).join('\n'))
}

test('showModel applies a model and effort and persists the default selection', async () => {
  const h = harness()
  const pending = h.controller.showModel()
  await waitFor(() => topText(h.host).includes('m1'))
  const modal = h.host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\r')
  await tick()
  assert.match(topText(h.host), /Reasoning effort/u)
  modal.handleInput('\r')
  await pending
  assert.deepEqual(h.agent.selections.at(-1), { provider: 'fake', model: 'm1', reasoningEffort: 'high' })
  assert.deepEqual(h.saved.at(-1), { provider: 'fake', model: 'm1', reasoningEffort: 'high' })
  assert.deepEqual(h.applied.at(-1), {
    selection: { provider: 'fake', model: 'm1', reasoningEffort: 'high' },
    model: 'm1',
  })
  assert.equal(h.statusChanges > 0, true)
})

test('model picker retries when a host event invalidates the catalog during loading', async () => {
  let controller: ProviderController | undefined
  let calls = 0
  const llm: LlmLike = {
    listProviders: () => [{ id: 'fake', name: 'Fake' }],
    listModels: async (provider) => {
      calls += 1
      if (calls === 1) controller?.onHostEvent('llm')
      return [{ provider, id: calls === 1 ? 'stale' : 'm1', name: 'Model 1' }]
    },
    resolveModelInfo: async (provider, model) => ({ provider, id: model, name: 'Model 1' }),
  }
  const h = harness({ llm })
  controller = h.controller
  const pending = h.controller.showModel()
  await waitFor(() => topText(h.host).includes('m1'))
  assert.doesNotMatch(topText(h.host), /No models in the catalog/u)
  assert.equal(calls, 2)
  h.host.top?.view.handleInput('\u001b')
  await pending
  assert.equal(h.host.size, 0)
})

test('closing the model picker aborts its in-flight catalog read', async () => {
  let release: ((models: readonly { provider: string; id: string; name: string }[]) => void) | undefined
  let metadataCalls = 0
  const llm: LlmLike = {
    listProviders: () => [{ id: 'fake', name: 'Fake' }],
    listModels: () =>
      new Promise<readonly { provider: string; id: string; name: string }[]>((resolve) => {
        release = resolve
      }),
    resolveModelInfo: async (provider, model) => {
      metadataCalls += 1
      return { provider, id: model, name: 'Model 1' }
    },
  }
  const h = harness({ llm })
  const pending = h.controller.showModel()
  await waitFor(() => h.host.size === 1)
  h.host.top?.view.handleInput('\u001b')
  await pending
  assert.equal(h.host.size, 0)
  release?.([{ provider: 'fake', id: 'm1', name: 'Model 1' }])
  await tick()
  await tick()
  assert.equal(metadataCalls, 0)
  assert.equal(h.notices.length, 0)
})

test('resolveEffectiveEffort reads the model default and refreshes status', async () => {
  const h = harness()
  h.controller.resolveEffectiveEffort()
  await tick()
  assert.equal(h.controller.effectiveEffort, 'high')
  assert.equal(h.statusChanges, 1)
  assert.equal(h.notices.length, 0)
})

test('showEffort applies only the effort and persists it', async () => {
  const h = harness()
  h.agent.currentModel = { provider: 'fake', model: 'm1', reasoningEffort: 'low' }
  const pending = h.controller.showEffort()
  await waitFor(() => topText(h.host).includes('Reasoning effort'))
  const modal = h.host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  await pending
  assert.deepEqual(h.agent.selections.at(-1), { provider: 'fake', model: 'm1', reasoningEffort: 'high' })
  assert.deepEqual(h.saved.at(-1), { provider: 'fake', model: 'm1', reasoningEffort: 'high' })
})

test('provider list shows routes, refreshes on host events and cancels cleanly', async () => {
  const h = harness()
  const pending = h.controller.showProvider()
  await waitFor(() => topText(h.host).includes('OpenAI'))
  const initialDescribes = h.providerHost.describes
  h.controller.onHostEvent('credentials')
  assert.equal(h.hostChanges, 1)
  assert.equal(h.scheduler.activeCount, 1)
  h.scheduler.advance(0)
  await tick()
  assert.equal(h.providerHost.describes, initialDescribes + 1)
  const modal = h.host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\u001b')
  await pending
  assert.equal(h.host.size, 0)
})

test('describe failures degrade to a notice and provider host absence falls back to legacy picker', async () => {
  const failing = harness()
  failing.providerHost.snapshot = async () => {
    throw new Error('host offline')
  }
  await failing.controller.showProvider()
  assert.deepEqual(failing.notices.at(-1), {
    level: 'warn',
    key: 'error.providerSnapshot',
    params: { reason: 'host offline' },
  })
  assert.equal(failing.host.size, 0)

  const legacy = harness({ providerHost: null })
  const pending = legacy.controller.showProvider()
  await waitFor(() => topText(legacy.host).includes('Fake'))
  legacy.host.top?.view.handleInput('\u001b')
  await pending
  assert.equal(legacy.host.size, 0)
})

test('login picks a flow and method, runs authorization and reports success', async () => {
  const h = harness()
  h.providerHost.snapshots = [snapshot({ routes: [route({ configured: false })], flows: [flow()] })]
  const pending = h.controller.showLogin()
  await waitFor(() => topText(h.host).includes('OpenAI'))
  // Flow picker -> method picker -> authorization modal, which closes itself.
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Token'))
  h.host.top?.view.handleInput('\r')
  await pending
  assert.equal(h.host.size, 0)
  assert.ok(h.notices.some((notice) => notice.key === 'notice.provider.authSuccess'))
})

test('an in-flight login offers only cancellation and notifies', async () => {
  const h = harness()
  h.providerHost.snapshots = [snapshot({ routes: [route({ configured: false })], flows: [flow({ inFlight: true })] })]
  const pending = h.controller.showLogin()
  await waitFor(() => topText(h.host).includes('OpenAI'))
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Cancel sign-in'))
  h.host.top?.view.handleInput('\r')
  await pending
  assert.deepEqual(h.providerHost.cancelled, ['openai'])
  assert.ok(h.notices.some((notice) => notice.key === 'notice.provider.authCancelRequested'))
})

test('logout removes the configured flow record and reports success', async () => {
  const h = harness()
  h.providerHost.snapshots = [snapshot({ routes: [route()], flows: [flow({ configured: true })] })]
  const pending = h.controller.showLogout()
  await waitFor(() => topText(h.host).includes('OpenAI'))
  h.host.top?.view.handleInput('\r')
  await pending
  assert.deepEqual(h.providerHost.deleted, ['openai'])
  assert.ok(h.notices.some((notice) => notice.key === 'notice.provider.loggedOut'))
})

test('model picker reports a missing llm catalog without opening a modal', async () => {
  const h = harness({ llm: null })
  await h.controller.showModel()
  assert.equal(h.host.size, 0)
  assert.deepEqual(h.notices.at(-1), { level: 'warn', key: 'error.modelCatalog' })
})

test('action menu reflects all flows for a route and cancels every in-flight flow', async () => {
  const h = harness()
  h.providerHost.snapshots = [
    snapshot({
      routes: [
        route({
          route: 'codex',
          displayName: 'Codex',
          current: true,
          configured: false,
          auth: { source: 'account', configured: false, recordKey: 'llm-pi-ai/codex/oauth' },
        }),
      ],
      flows: [
        flow({ key: 'llm-pi-ai/codex/oauth', route: 'codex', inFlight: false, configured: false }),
        flow({ key: 'llm-pi-ai/codex/api', route: 'codex', inFlight: true, configured: true }),
      ],
    }),
  ]
  const pending = h.controller.showProvider()
  await waitFor(() => topText(h.host).includes('Codex'))
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Provider: codex'))
  const menu = topText(h.host)
  assert.match(menu, /Cancel sign-in/u)
  assert.match(menu, /Sign out/u)
  assert.match(menu, /Sign in again/u)
  h.host.top?.view.handleInput('\u001b')
  await waitFor(() => topText(h.host).includes('Add provider'))
  h.host.top?.view.handleInput('\u001b')
  await pending

  const cancelling = harness()
  cancelling.providerHost.snapshots = [
    snapshot({
      routes: [route({ route: 'codex', displayName: 'Codex', current: true, configured: false })],
      flows: [
        flow({ key: 'llm-pi-ai/codex/oauth', route: 'codex', inFlight: true, configured: false }),
        flow({ key: 'llm-pi-ai/codex/api', route: 'codex', inFlight: true, configured: true }),
      ],
    }),
  ]
  const cancelPending = cancelling.controller.showProvider()
  await waitFor(() => topText(cancelling.host).includes('Codex'))
  cancelling.host.top?.view.handleInput('\r')
  await waitFor(() => topText(cancelling.host).includes('Provider: codex'))
  cancelling.host.top?.view.handleInput('\u001b[B')
  cancelling.host.top?.view.handleInput('\u001b[B')
  cancelling.host.top?.view.handleInput('\r')
  await waitFor(() => cancelling.providerHost.cancelled.length === 2)
  assert.deepEqual(cancelling.providerHost.cancelled, ['llm-pi-ai/codex/oauth', 'llm-pi-ai/codex/api'])
  await waitFor(() => topText(cancelling.host).includes('Add provider'))
  cancelling.host.top?.view.handleInput('\u001b')
  await cancelPending
})

test('discovery timeout races a provider that ignores abort and cleans up its timer', async () => {
  const h = harness()
  h.providerHost.snapshots = [
    snapshot({
      routes: [
        route({
          active: false,
          configured: false,
          current: false,
          default: false,
          auth: { source: 'unknown', configured: false },
        }),
      ],
      flows: [],
    }),
  ]
  const signals: Array<AbortSignal | undefined> = []
  h.providerHost.discoverModels = async (_ns, _request, signal) => {
    signals.push(signal)
    return new Promise<never>(() => {})
  }
  const pending = h.controller.showProvider()
  await waitFor(() => topText(h.host).includes('OpenAI'))
  h.host.top?.view.handleInput('\u001b[A')
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Add provider'))
  h.host.top?.view.handleInput('\r') // mode: catalog
  await waitFor(() => topText(h.host).includes('Choose a catalog provider'))
  h.host.top?.view.handleInput('\r') // route: openai
  await waitFor(() => topText(h.host).includes('Display name'))
  h.host.top?.view.handleInput('\r') // display name empty
  await waitFor(() => topText(h.host).includes('API key'))
  h.host.top?.view.handleInput('\r') // skip key
  await waitFor(() => topText(h.host).includes('Endpoint URL'))
  h.host.top?.view.handleInput('\r') // empty endpoint
  await waitFor(() => topText(h.host).includes('Discover models'))
  h.host.top?.view.handleInput('\r') // discover
  await waitFor(() => topText(h.host).includes('Discovering models'))
  assert.equal(h.scheduler.delays.includes(15_000), true)
  h.scheduler.advance(15_000)
  await waitFor(() => topText(h.host).includes('Model ids'))
  assert.equal(signals[0]?.aborted, true)
  assert.equal(h.scheduler.activeCount, 0, 'the discovery timer is cleared')
  assert.ok(h.notices.some((notice) => notice.key === 'provider.error.discoveryAborted'))
  h.host.top?.view.handleInput('\u001b') // cancel manual models
  await waitFor(() => topText(h.host).includes('Add provider'))
  h.host.top?.view.handleInput('\u001b')
  await pending
})

test('cancelling a hanging discovery closes the busy modal without waiting for timeout', async () => {
  const h = harness()
  h.providerHost.snapshots = [
    snapshot({
      routes: [
        route({
          active: false,
          configured: false,
          current: false,
          default: false,
          auth: { source: 'unknown', configured: false },
        }),
      ],
      flows: [],
    }),
  ]
  h.providerHost.discoverModels = async () => new Promise<never>(() => {})
  const pending = h.controller.showProvider()
  await waitFor(() => topText(h.host).includes('OpenAI'))
  h.host.top?.view.handleInput('\u001b[A')
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Add provider'))
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Choose a catalog provider'))
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Display name'))
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('API key'))
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Endpoint URL'))
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Discover models'))
  h.host.top?.view.handleInput('\r')
  await waitFor(() => topText(h.host).includes('Discovering models'))
  h.host.top?.view.handleInput('\u001b')
  await waitFor(() => topText(h.host).includes('Model ids'))
  assert.equal(h.scheduler.activeCount, 0)
  assert.equal(h.scheduler.delays.length, 0)
  h.host.top?.view.handleInput('\u001b')
  await waitFor(() => topText(h.host).includes('Add provider'))
  h.host.top?.view.handleInput('\u001b')
  await pending
})

test('showModel waits for the async apply result and saves the default only when it returns true', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const applied: ModelSelectionChoice[] = []
  const h = harness({
    applySessionModel: async (selection) => {
      applied.push(selection)
      await gate
      return true
    },
  })
  const pending = h.controller.showModel()
  await waitFor(() => topText(h.host).includes('m1'))
  const modal = h.host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\r')
  await tick()
  assert.match(topText(h.host), /Reasoning effort/u)
  modal.handleInput('\r')
  await waitFor(() => applied.length === 1)
  assert.equal(h.saved.length, 0, 'the default is persisted only after the async apply resolves')
  let settled = false
  void pending.then(() => {
    settled = true
  })
  await tick()
  assert.equal(settled, false, 'showModel waits for the session apply result')
  release()
  await pending
  assert.deepEqual(h.saved.at(-1), { provider: 'fake', model: 'm1', reasoningEffort: 'high' })
  assert.equal(h.host.size, 0)
})

test('model picker ignores escape and external cancellation while an async apply is in flight', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const requested: ModelSelectionChoice[] = []
  const agent = new FakeAgent()
  const h = harness({
    agent,
    applySessionModel: async (selection) => {
      requested.push(selection)
      await gate
      applyModelSelection(agent.asAgent(), selection)
      return true
    },
  })
  const pending = h.controller.openModelPicker({ backOnCancel: true })
  await waitFor(() => topText(h.host).includes('m1'))
  const modal = h.host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\r')
  await tick()
  assert.match(topText(h.host), /Reasoning effort/u)
  modal.handleInput('\r')
  await waitFor(() => requested.length === 1)

  let settlements = 0
  let outcome: 'applied' | 'back' | 'cancelled' | undefined
  void pending.then((value) => {
    settlements += 1
    outcome = value
  })
  await tick()
  assert.equal(settlements, 0, 'the picker must stay unsettled while the async apply is pending')
  assert.equal(h.host.size, 1)
  assert.equal(h.host.top?.request.id, 'model-picker')

  modal.handleInput('\u001b')
  await tick()
  assert.equal(settlements, 0, 'Escape must not settle the picker while the apply is in flight')
  assert.equal(h.host.size, 1, 'Escape must leave the picker modal open while applying')
  assert.equal(h.host.top?.request.id, 'model-picker')
  assert.equal(outcome, undefined)

  assert.equal(h.host.cancelTop('ctrl-c'), false, 'Ctrl+C must be refused while applying')
  assert.equal(h.host.closeAll('shutdown'), 0, 'external close must skip the picker while applying')
  await tick()
  assert.equal(settlements, 0)
  assert.equal(h.host.size, 1)
  assert.equal(h.host.top?.request.id, 'model-picker')
  assert.equal(h.saved.length, 0, 'the default must not be saved while apply is pending')
  assert.equal(agent.selections.length, 0, 'the session model must not update before apply resolves')
  assert.equal(h.statusChanges, 0, 'status must not refresh while apply is pending')

  release()
  const result = await pending
  assert.equal(result, 'applied')
  await tick()
  assert.equal(settlements, 1, 'the picker must settle exactly once')
  assert.equal(outcome, 'applied')
  assert.equal(h.host.size, 0)
  assert.equal(requested.length, 1)
  assert.deepEqual(agent.selections, [{ provider: 'fake', model: 'm1', reasoningEffort: 'high' }])
  assert.deepEqual(h.saved, [{ provider: 'fake', model: 'm1', reasoningEffort: 'high' }])
  assert.equal(h.statusChanges, 1, 'status refreshes exactly once after the apply settles')
})

test('showModel skips the global default save when the async apply returns false', async () => {
  const h = harness({ applySessionModel: async () => false })
  const pending = h.controller.showModel()
  await waitFor(() => topText(h.host).includes('m1'))
  const modal = h.host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\r')
  await tick()
  assert.match(topText(h.host), /Reasoning effort/u)
  modal.handleInput('\r')
  await pending
  assert.equal(h.saved.length, 0, 'a subagent session must not write the global default')
  assert.equal(h.host.size, 0)
})

test('showModel reports a failed apply and keeps the current model and default', async () => {
  const rejected = Promise.reject(new Error('model unavailable'))
  rejected.catch(() => {})
  const h = harness({ applySessionModel: () => rejected })
  const pending = h.controller.showModel()
  await waitFor(() => topText(h.host).includes('m1'))
  const modal = h.host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\r')
  await tick()
  assert.match(topText(h.host), /Reasoning effort/u)
  modal.handleInput('\r')
  await pending
  assert.equal(h.host.size, 0)
  assert.equal(h.agent.selections.length, 0)
  assert.equal(h.saved.length, 0)
  assert.deepEqual(h.notices.at(-1), {
    level: 'error',
    key: 'modal.model.applyFailed',
    params: { reason: 'model unavailable' },
  })
})

test('showEffort waits for the async apply result and skips the default save when it returns false', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const applied: ModelSelectionChoice[] = []
  const h = harness({
    applySessionModel: async (selection) => {
      applied.push(selection)
      await gate
      return false
    },
  })
  h.agent.currentModel = { provider: 'fake', model: 'm1', reasoningEffort: 'low' }
  const pending = h.controller.showEffort()
  await waitFor(() => topText(h.host).includes('Reasoning effort'))
  const modal = h.host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  await waitFor(() => applied.length === 1)
  assert.equal(h.saved.length, 0, 'the default is persisted only after the async apply resolves')
  let settled = false
  void pending.then(() => {
    settled = true
  })
  await tick()
  assert.equal(settled, false, 'showEffort waits for the session apply result')
  release()
  await pending
  assert.equal(h.saved.length, 0, 'a subagent session must not write the global default')
  assert.equal(h.agent.currentModel?.reasoningEffort, 'low')
  assert.equal(h.host.size, 0)
})

test('showEffort reports a failed apply and keeps the previous effort and default', async () => {
  const rejected = Promise.reject(new Error('effort unavailable'))
  rejected.catch(() => {})
  const h = harness({ applySessionModel: () => rejected })
  h.agent.currentModel = { provider: 'fake', model: 'm1', reasoningEffort: 'low' }
  const pending = h.controller.showEffort()
  await waitFor(() => topText(h.host).includes('Reasoning effort'))
  const modal = h.host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  await pending
  assert.equal(h.saved.length, 0)
  assert.equal(h.agent.selections.length, 0)
  assert.equal(h.agent.currentModel?.reasoningEffort, 'low')
  assert.equal(h.host.size, 0)
  assert.deepEqual(h.notices.at(-1), {
    level: 'error',
    key: 'command.effort.failed',
    params: { reason: 'effort unavailable' },
  })
})
