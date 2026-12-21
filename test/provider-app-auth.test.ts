import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { App } from '../src/app/tui-app.js'
import type {
  AuthorizationInteractionLike,
  AuthorizationRequestLike,
  DeepSeekClientMetadataLike,
} from '../src/core/ports/services.js'
import type {
  ProviderAuthorizationOutcome,
  ProviderCredentialOutcome,
  ProviderFlowView,
  ProviderHostEvent,
  ProviderRouteView,
  ProviderSnapshot,
  ProviderWriteOutcome,
} from '../src/core/provider/admin.js'
import type { ProviderApplyOutcome, ProviderGateway, ProviderPlan } from '../src/core/provider/plan.js'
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
    route: 'codex',
    displayName: 'Codex',
    active: true,
    configurable: true,
    declared: false,
    settingsNs: 'llm-pi-ai',
    settingsPath: ['providers', 'codex'],
    configured: false,
    userConfigured: false,
    baseConfigured: false,
    auth: { source: 'account', configured: false, recordKey: 'llm-pi-ai/codex' },
    current: true,
    default: false,
    ...overrides,
  }
}

function flow(overrides: Partial<ProviderFlowView> = {}): ProviderFlowView {
  return {
    key: 'llm-pi-ai/codex',
    label: 'ChatGPT (Codex)',
    methods: [{ id: 'oauth', label: 'Sign in with ChatGPT' }],
    inFlight: false,
    configured: false,
    route: 'codex',
    ...overrides,
  }
}

function snapshot(routes: readonly ProviderRouteView[], overrides: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    routes,
    namespaces: [{ ns: 'llm-pi-ai', value: { providers: {} }, user: {}, revision: 5 }],
    flows: [flow()],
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
  readonly calls: string[] = []
  readonly requests: AuthorizationRequestLike[] = []
  readonly cancelled: string[] = []
  readonly deletedRecords: string[] = []
  readonly deleteOutcomesByKey: Record<string, ProviderCredentialOutcome> = {}
  readonly mutations: Array<{ ns: string; ops: readonly unknown[]; revision: number | undefined }> = []
  readonly deepSeekCalls: DeepSeekClientMetadataLike[] = []
  readonly listeners = new Set<(event: ProviderHostEvent) => void>()
  view: ProviderSnapshot
  beginImpl: (request: AuthorizationRequestLike) => Promise<ProviderAuthorizationOutcome>
  mutateOutcome: ProviderWriteOutcome = { kind: 'written' }
  deepSeekOutcome: ProviderCredentialOutcome = { kind: 'ok' }

  constructor(view: ProviderSnapshot) {
    this.view = view
    this.beginImpl = async () => ({ kind: 'authorized' })
  }

  async describe(): Promise<ProviderSnapshot> {
    return this.view
  }

  async snapshot(): Promise<ProviderSnapshot> {
    return this.view
  }

  async applyPlan(plan: ProviderPlan): Promise<ProviderApplyOutcome> {
    return applyPlanWithFake(this, plan)
  }

  async mutate(ns: string, ops: readonly unknown[], revision: number | undefined): Promise<ProviderWriteOutcome> {
    this.calls.push('mutate')
    this.mutations.push({ ns, ops, revision })
    return this.mutateOutcome
  }

  async setCredential(): Promise<ProviderCredentialOutcome> {
    return { kind: 'ok' }
  }

  async removeCredential(): Promise<ProviderCredentialOutcome> {
    return { kind: 'ok' }
  }

  async resolveCredential(): Promise<undefined> {
    return undefined
  }

  async deleteRecord(key: string): Promise<ProviderCredentialOutcome> {
    this.calls.push(`delete:${key}`)
    this.deletedRecords.push(key)
    return this.deleteOutcomesByKey[key] ?? { kind: 'ok' }
  }

  async deleteCredentialRecords(keys: readonly string[]) {
    const results: Array<{ key: string; deleted: boolean; error?: string }> = []
    for (const key of keys) {
      const outcome = await this.deleteRecord(key)
      results.push(
        outcome.kind === 'ok'
          ? { key, deleted: true }
          : { key, deleted: false, ...(outcome.message === '' ? {} : { error: outcome.message }) },
      )
    }
    return results
  }

  async discoverModels(): Promise<{ kind: 'unavailable'; message: string }> {
    return { kind: 'unavailable', message: 'unused' }
  }

  async beginAuthorization(request: AuthorizationRequestLike): Promise<ProviderAuthorizationOutcome> {
    this.calls.push(`begin:${request.key}`)
    this.requests.push(request)
    return this.beginImpl(request)
  }

  cancelAuthorization(key: string): void {
    this.calls.push(`cancel:${key}`)
    this.cancelled.push(key)
  }

  async waitForAuthorizationSettled(key: string): Promise<boolean> {
    this.calls.push(`wait:${key}`)
    return true
  }

  async deepSeekSignOut(metadata: DeepSeekClientMetadataLike): Promise<ProviderCredentialOutcome> {
    this.calls.push('deepSeekSignOut')
    this.deepSeekCalls.push(metadata)
    return this.deepSeekOutcome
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
  options: { openUrl?: (url: string) => void | Promise<void> } = {},
) {
  const terminal = new FakeTerminal()
  terminal.columns = 100
  terminal.rows = 36
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const host = new FakeProviderHost(view)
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
    ...(options.openUrl === undefined ? {} : { openUrl: options.openUrl }),
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  await app.start()
  terminal.input('seed')
  terminal.input('\r')
  await settle()
  const agent = registry.agent
  assert.ok(agent !== undefined)
  agent.followups.length = 0
  agent.currentModel = { provider: 'codex', model: 'm1' }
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
  const command = async (line: string): Promise<void> => {
    terminal.input(line)
    terminal.input('\r')
    await settle()
  }
  return { app, tui, terminal, host, agent, render, type, key, command }
}

test('/login walks notify, text/secret/select prompts, activates a minimal profile and redacts secrets', async () => {
  const opened: string[] = []
  const harness = await createHarness(snapshot([route()]), {
    openUrl: (url) => {
      opened.push(url)
    },
  })
  let captured: AuthorizationInteractionLike | undefined
  harness.host.beginImpl = async (request) => {
    captured = request.interaction
    request.interaction.notify({
      message: 'Open auth page api_key=sk-secret-9999',
      url: 'https://auth.example/start?state=1',
      code: 'CODE-9',
    })
    const text = await request.interaction.prompt({ kind: 'text', message: 'Paste code', placeholder: 'code' })
    const secret = await request.interaction.prompt({ kind: 'secret', message: 'Paste secret' })
    const select = await request.interaction.prompt({
      kind: 'select',
      message: 'Pick account',
      options: [
        { id: 'a', label: 'Account A' },
        { id: 'b', label: 'Account B' },
      ],
    })
    assert.equal(text, 'typed-code')
    assert.equal(secret, 'sk-auth-secret-9999')
    assert.equal(select, 'b')
    return { kind: 'authorized' }
  }
  await harness.command('/login')
  assert.match(harness.render(), /Sign in/u)
  assert.match(harness.render(), /ChatGPT \(Codex\)/u)
  await harness.key('\r') // flow
  assert.match(harness.render(), /Sign in with ChatGPT/u)
  await harness.key('\r') // method

  const textPrompt = harness.render()
  assert.match(textPrompt, /Paste code/u)
  assert.match(textPrompt, /auth\.example\/start\?state=1/u)
  assert.match(textPrompt, /CODE-9/u)
  assert.doesNotMatch(textPrompt, /sk-secret-9999/u)
  assert.ok(captured !== undefined)

  await harness.type('typed-code')
  const secretPrompt = harness.render()
  assert.match(secretPrompt, /Paste secret/u)
  await harness.type('sk-auth-secret-9999')
  assert.doesNotMatch(harness.render(), /sk-auth-secret-9999/u)
  const selectPrompt = harness.render()
  assert.match(selectPrompt, /Pick account/u)
  assert.match(selectPrompt, /Account A/u)
  await harness.key('\u001b[B')
  await harness.key('\r')

  assert.equal(harness.host.requests[0]?.method, 'oauth')
  assert.deepEqual(harness.host.mutations, [
    {
      ns: 'llm-pi-ai',
      ops: [{ op: 'set', path: ['providers', 'codex'], value: {} }],
      revision: 5,
    },
  ])
  const final = harness.render()
  assert.match(final, /Signed in to ChatGPT \(Codex\)\./u)
  assert.doesNotMatch(final, /sk-secret/u)
  assert.doesNotMatch(final, /sk-auth-secret/u)
  assert.ok(visibleWidth(harness.tui.getScreenLines()[0] ?? '') <= 100)
  await harness.app.quit(0)
})

test('authorization notice URL opens through the injected opener and survives opener failure', async () => {
  const opened: string[] = []
  const harness = await createHarness(snapshot([route({ configured: true })]), {
    openUrl: (url) => {
      opened.push(url)
      throw new Error('no browser')
    },
  })
  let release: ((outcome: ProviderAuthorizationOutcome) => void) | undefined
  harness.host.beginImpl = async (request) => {
    request.interaction.notify({ message: 'Open in browser', url: 'https://auth.example/start?state=7' })
    return new Promise((resolve) => {
      release = resolve
    })
  }
  await harness.command('/login')
  await harness.key('\r')
  await harness.key('\r')
  const authScreen = harness.render()
  assert.match(authScreen, /Open in browser/u)
  assert.match(authScreen, /https:\/\/auth\.example\/start\?state=7/u)
  await harness.key('o')
  assert.deepEqual(opened, ['https://auth.example/start?state=7'])
  assert.match(harness.render(), /https:\/\/auth\.example\/start\?state=7/u)
  release?.({ kind: 'authorized' })
  await settle()
  assert.match(harness.render(), /Signed in to ChatGPT \(Codex\)\./u)
  await harness.app.quit(0)
})

test('login cancellation, in-flight cancel-only and failure paths report sanitized outcomes', async () => {
  const cancelHarness = await createHarness(snapshot([route()]))
  let cancelFlag = false
  cancelHarness.host.cancelAuthorization = (key: string) => {
    cancelHarness.host.cancelled.push(key)
    cancelFlag = true
  }
  cancelHarness.host.beginImpl = async (request) => {
    request.interaction.notify({ message: 'Waiting for code' })
    try {
      await request.interaction.prompt({ kind: 'text', message: 'Paste code' })
    } catch {
      if (cancelFlag) return { kind: 'cancelled' }
      throw new Error('unexpected')
    }
    return { kind: 'authorized' }
  }
  await cancelHarness.command('/login')
  await cancelHarness.key('\r')
  await cancelHarness.key('\r')
  assert.match(cancelHarness.render(), /Paste code/u)
  await cancelHarness.key('\u001b')
  assert.deepEqual(cancelHarness.host.cancelled, ['llm-pi-ai/codex'])
  const cancelled = cancelHarness.render()
  assert.match(cancelled, /Sign-in cancelled for ChatGPT \(Codex\)\./u)
  assert.equal(cancelHarness.host.calls.includes('mutate'), false)
  await cancelHarness.app.quit(0)

  const inFlight = await createHarness(
    snapshot([route()], {
      flows: [flow({ inFlight: true })],
    }),
  )
  await inFlight.command('/login')
  await inFlight.key('\r')
  assert.match(inFlight.render(), /Cancel sign-in/u)
  await inFlight.key('\r')
  assert.deepEqual(inFlight.host.cancelled, ['llm-pi-ai/codex'])
  assert.equal(inFlight.host.requests.length, 0)
  assert.match(inFlight.render(), /Sign-in cancellation requested\./u)
  await inFlight.app.quit(0)

  const failing = await createHarness(snapshot([route()]))
  failing.host.beginImpl = async () => ({
    kind: 'failed',
    message: 'flow broke api_key=sk-secret-9999',
    code: 'AUTH',
  })
  await failing.command('/login')
  await failing.key('\r')
  await failing.key('\r')
  const failed = failing.render()
  assert.match(failed, /Could not authorize the account/u)
  assert.match(failed, /\[redacted\]/u)
  assert.doesNotMatch(failed, /sk-secret/u)
  await failing.app.quit(0)

  const needsEnable = await createHarness(snapshot([route()]))
  needsEnable.host.mutateOutcome = { kind: 'refused', message: 'profile refused sk-secret-9999' }
  await needsEnable.command('/login')
  await needsEnable.key('\r')
  await needsEnable.key('\r')
  const notEnabled = needsEnable.render()
  assert.match(notEnabled, /Signed in, but the provider is not enabled yet/u)
  assert.doesNotMatch(notEnabled, /sk-secret/u)
  await needsEnable.app.quit(0)
})

test('/logout lists one entry per route and removes every flow record for that route', async () => {
  const view = snapshot(
    [route({ configured: true, auth: { source: 'account', configured: true, recordKey: 'llm-pi-ai/codex/oauth' } })],
    {
      flows: [
        flow({ key: 'llm-pi-ai/codex/oauth', label: 'ChatGPT (Codex)', inFlight: true, configured: true }),
        flow({ key: 'llm-pi-ai/codex/api', label: 'ChatGPT API', inFlight: false, configured: true }),
      ],
      account: { status: 'signed-out' },
    },
  )
  const harness = await createHarness(view)
  await harness.command('/logout')
  const picker = harness.render()
  assert.equal((picker.match(/ChatGPT \(Codex\)/gu) ?? []).length, 1)
  assert.doesNotMatch(picker, /ChatGPT API/u)
  await harness.key('\r')
  assert.deepEqual(harness.host.cancelled, ['llm-pi-ai/codex/oauth'])
  assert.deepEqual(harness.host.deletedRecords, ['llm-pi-ai/codex/oauth', 'llm-pi-ai/codex/api'])
  await harness.app.quit(0)
})

test('/logout cancels in-flight attempts, removes records without deleting profiles and flags current model', async () => {
  const view = snapshot(
    [route({ configured: true, auth: { source: 'account', configured: true, recordKey: 'llm-pi-ai/codex' } })],
    {
      flows: [flow({ inFlight: true, configured: true })],
      account: { status: 'credential-stored' },
    },
  )
  const harness = await createHarness(view)
  await harness.command('/logout')
  const picker = harness.render()
  assert.match(picker, /Sign out/u)
  assert.match(picker, /ChatGPT \(Codex\)/u)
  assert.match(picker, /DeepSeek account/u)
  await harness.key('\r')
  assert.deepEqual(harness.host.cancelled, ['llm-pi-ai/codex'])
  assert.deepEqual(harness.host.deletedRecords, ['llm-pi-ai/codex'])
  assert.equal(
    harness.host.calls.indexOf('cancel:llm-pi-ai/codex') < harness.host.calls.indexOf('delete:llm-pi-ai/codex'),
    true,
  )
  assert.equal(harness.host.calls.includes('mutate'), false)
  const loggedOut = harness.render()
  assert.match(loggedOut, /Signed out of ChatGPT \(Codex\)\./u)
  assert.match(loggedOut, /The current model uses this provider/u)

  harness.agent.currentModel = { provider: 'deepseek-account', model: 'm1' }
  await harness.command('/logout')
  await harness.key('\u001b[B')
  await harness.key('\r')
  assert.equal(harness.host.deepSeekCalls.length, 1)
  const metadata = harness.host.deepSeekCalls[0]
  assert.ok(metadata !== undefined)
  assert.deepEqual(Object.keys(metadata).sort(), ['locale', 'timezoneOffsetSeconds', 'version'])
  assert.equal(typeof metadata.version, 'string')
  assert.equal(typeof metadata.timezoneOffsetSeconds, 'number')
  assert.match(harness.render(), /Signed out of the DeepSeek account\./u)
  await harness.app.quit(0)

  const empty = await createHarness(snapshot([route()], { flows: [], account: { status: 'signed-out' } }))
  await empty.command('/logout')
  assert.match(empty.render(), /No signed-in accounts to sign out\./u)
  await empty.app.quit(0)
})

test('provider action menu starts login and DeepSeek guidance without faking browser login', async () => {
  const harness = await createHarness(
    snapshot(
      [route({ configured: true, auth: { source: 'account', configured: false, recordKey: 'llm-pi-ai/codex' } })],
      { flows: [flow()] },
    ),
  )
  await harness.command('/provider')
  await harness.key('\r') // action menu
  // Items: Choose model, Edit provider, Sign in.
  await harness.key('\u001b[B')
  await harness.key('\u001b[B')
  await harness.key('\r') // Sign in
  assert.match(harness.render(), /Sign in to ChatGPT \(Codex\)/u)
  await harness.key('\r') // method
  await settle()
  assert.ok(harness.host.requests.length === 1)
  assert.match(harness.render(), /Signed in to ChatGPT \(Codex\)\./u)
  await harness.app.quit(0)

  const deepseek = await createHarness(
    snapshot(
      [
        route({
          route: 'deepseek-account',
          displayName: 'DeepSeek account',
          settingsNs: 'llm-deepseek-account',
          settingsPath: [],
          apiKeyEnv: undefined,
          auth: { source: 'account', configured: false },
          account: true,
          current: true,
        }),
      ],
      { flows: [], account: { status: 'signed-out' } },
    ),
  )
  await deepseek.command('/provider')
  await deepseek.key('\r')
  // Items: Choose model, Sign in to DeepSeek account.
  await deepseek.key('\u001b[B')
  await deepseek.key('\r')
  assert.match(deepseek.render(), /Sign in to the DeepSeek account in the web UI or DSH/u)
  await deepseek.app.quit(0)

  const signedIn = await createHarness(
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
      { flows: [], account: { status: 'credential-stored' } },
    ),
  )
  signedIn.agent.currentModel = { provider: 'deepseek-account', model: 'm1' }
  await signedIn.command('/provider')
  await signedIn.key('\r')
  await signedIn.key('\u001b[B')
  await signedIn.key('\r')
  assert.equal(signedIn.host.deepSeekCalls.length, 1)
  const after = signedIn.render()
  assert.match(after, /Signed out of the DeepSeek account\./u)
  assert.match(after, /The current model uses this provider/u)
  await signedIn.app.quit(0)
})

test('/login and /logout show one DeepSeek account entry instead of duplicating the platform flow', async () => {
  const platformFlow: ProviderFlowView = {
    key: 'deepseek-account-platform/default',
    label: 'DeepSeek',
    methods: [{ id: 'browser', label: 'DeepSeek' }],
    inFlight: false,
    configured: false,
    route: undefined,
    account: true,
  }
  const harness = await createHarness(
    snapshot([route()], {
      flows: [flow(), platformFlow],
      account: { status: 'signed-out' },
    }),
  )
  await harness.command('/login')
  const picker = harness.render()
  assert.match(picker, /ChatGPT \(Codex\)/u)
  assert.match(picker, /DeepSeek account/u)
  assert.equal((picker.match(/DeepSeek account/gu) ?? []).length, 1)
  assert.doesNotMatch(picker, /^\s+DeepSeek\s*$/mu)
  // Selecting the DeepSeek account entry only shows guidance, never starts the platform flow.
  await harness.key('\u001b[B') // flow -> DeepSeek account
  await harness.key('\r')
  assert.equal(harness.host.requests.length, 0)
  assert.match(harness.render(), /Sign in to the DeepSeek account in the web UI or DSH/u)
  await harness.app.quit(0)

  const signedIn = await createHarness(
    snapshot([route()], {
      flows: [{ ...platformFlow, configured: true }],
      account: { status: 'credential-stored' },
    }),
  )
  await signedIn.command('/logout')
  const logoutPicker = signedIn.render()
  assert.match(logoutPicker, /DeepSeek account/u)
  assert.equal((logoutPicker.match(/DeepSeek account/gu) ?? []).length, 1)
  assert.doesNotMatch(logoutPicker, /^\s+DeepSeek\s*$/mu)
  const before = signedIn.host.calls.length
  await signedIn.key('\r')
  assert.equal(signedIn.host.deepSeekCalls.length, 1)
  assert.equal(signedIn.host.deletedRecords.length, 0)
  assert.ok(signedIn.host.calls.length > before)
  await signedIn.app.quit(0)
})

test('account mode in add provider enters the login picker', async () => {
  const harness = await createHarness(snapshot([route()]))
  await harness.command('/provider')
  await harness.key('\u001b[A') // route -> add
  await harness.key('\r')
  assert.match(harness.render(), /Add provider/u)
  await harness.key('\u001b[B')
  await harness.key('\u001b[B')
  await harness.key('\r') // mode: account
  assert.match(harness.render(), /Sign in/u)
  assert.match(harness.render(), /ChatGPT \(Codex\)/u)
  await harness.app.quit(0)
})

test('/logout reports per-record partial success with a warning notice', async () => {
  const view = snapshot(
    [route({ configured: true, auth: { source: 'account', configured: true, recordKey: 'llm-pi-ai/codex/oauth' } })],
    {
      flows: [
        flow({ key: 'llm-pi-ai/codex/oauth', label: 'ChatGPT (Codex)', inFlight: false, configured: true }),
        flow({ key: 'llm-pi-ai/codex/api', label: 'ChatGPT API', inFlight: false, configured: true }),
      ],
      account: { status: 'signed-out' },
    },
  )
  const harness = await createHarness(view)
  harness.host.deleteOutcomesByKey['llm-pi-ai/codex/api'] = {
    kind: 'refused',
    message: 'denied',
  }
  await harness.command('/logout')
  assert.match(harness.render(), /Sign out/u)
  await harness.key('\r')
  const rendered = harness.render()
  assert.match(rendered, /Signed out of ChatGPT \(Codex\)\./u)
  assert.match(rendered, /Could not sign out: llm-pi-ai\/codex\/api: denied/u)
  assert.equal(harness.host.deletedRecords.includes('llm-pi-ai/codex/oauth'), true)
  await harness.app.quit(0)
})
