import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  AuthorizationRequestLike,
  CredentialInfoLike,
  DeepSeekClientMetadataLike,
} from '../src/core/ports/services.js'
import type {
  ProviderAuthorizationOutcome,
  ProviderCredentialOutcome,
  ProviderFlowView,
  ProviderRouteView,
  ProviderSnapshot,
  ProviderWriteOutcome,
} from '../src/core/provider/admin.js'
import {
  type AuthorizationPromptInput,
  type AuthorizationSelectPromptInput,
  type AuthorizationSurface,
  deepSeekClientMetadata,
  logoutDeepSeekAccount,
  logoutProviderFlow,
  logoutProviderFlows,
  ProviderAuthorizationAttempt,
  type SanitizedNotice,
  sanitizeAuthorizationNotice,
} from '../src/core/provider/auth.js'
import type {
  ProviderApplyOptions,
  ProviderApplyOutcome,
  ProviderGateway,
  ProviderLiveFlowState,
  ProviderPlan,
} from '../src/core/provider/plan.js'
import { applyPlanWithFake, deleteCredentialRecordsWithFake } from './fakes/provider-gateway.js'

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

function route(overrides: Partial<ProviderRouteView> = {}): ProviderRouteView {
  return {
    route: 'codex',
    displayName: 'Codex',
    active: false,
    configurable: true,
    declared: false,
    settingsNs: 'llm-pi-ai',
    settingsPath: ['providers', 'codex'],
    configured: false,
    userConfigured: false,
    baseConfigured: false,
    auth: { source: 'account', configured: false, recordKey: 'llm-pi-ai/codex' },
    current: false,
    default: false,
    ...overrides,
  }
}

function snapshot(overrides: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    routes: [route()],
    namespaces: [{ ns: 'llm-pi-ai', value: { providers: {} }, revision: 5 }],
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

class FakeHost implements ProviderGateway {
  readonly calls: string[] = []
  readonly mutations: Array<{ ns: string; ops: readonly unknown[]; revision: number | undefined }> = []
  readonly deletedRecords: string[] = []
  readonly cancelCalls: string[] = []
  readonly waitCalls: string[] = []
  readonly requests: AuthorizationRequestLike[] = []
  waitImpl: (() => Promise<boolean>) | undefined
  view: ProviderSnapshot
  beginImpl: (request: AuthorizationRequestLike) => Promise<ProviderAuthorizationOutcome>
  mutateOutcome: ProviderWriteOutcome = { kind: 'written' }
  deleteRecordOutcome: ProviderCredentialOutcome = { kind: 'ok' }
  deepSeekOutcome: ProviderCredentialOutcome = { kind: 'ok' }
  deepSeekCalls: DeepSeekClientMetadataLike[] = []
  hasCancel = true

  constructor(view: ProviderSnapshot = snapshot()) {
    this.view = view
    this.beginImpl = async (request) => {
      this.requests.push(request)
      return { kind: 'authorized' }
    }
  }

  async describe(): Promise<ProviderSnapshot> {
    this.calls.push('describe')
    return this.view
  }

  async snapshot(): Promise<ProviderSnapshot> {
    return this.describe()
  }

  async applyPlan(plan: ProviderPlan, options?: ProviderApplyOptions): Promise<ProviderApplyOutcome> {
    return applyPlanWithFake(this, plan, options)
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

  async describeCredential(): Promise<CredentialInfoLike | undefined> {
    return undefined
  }

  async resolveCredential(): Promise<{ value: string; source?: string } | undefined> {
    return undefined
  }

  async deleteRecord(key: string): Promise<ProviderCredentialOutcome> {
    this.calls.push(`deleteRecord:${key}`)
    this.deletedRecords.push(key)
    return this.deleteRecordOutcome
  }

  async discoverModels(): Promise<{ kind: 'unavailable'; message: string }> {
    return { kind: 'unavailable', message: 'unused' }
  }

  async beginAuthorization(request: AuthorizationRequestLike): Promise<ProviderAuthorizationOutcome> {
    this.calls.push(`begin:${request.key}`)
    this.requests.push(request)
    return this.beginImpl(request)
  }

  cancelAuthorization = this.hasCancel
    ? (key: string) => {
        this.calls.push(`cancel:${key}`)
        this.cancelCalls.push(key)
      }
    : undefined
  async waitForAuthorizationSettled(key: string): Promise<boolean> {
    this.calls.push(`wait:${key}`)
    this.waitCalls.push(key)
    return this.waitImpl === undefined ? true : this.waitImpl()
  }

  deepSeekSignOut: ((metadata: DeepSeekClientMetadataLike) => Promise<ProviderCredentialOutcome>) | undefined = async (
    metadata,
  ) => {
    this.calls.push('deepSeekSignOut')
    this.deepSeekCalls.push(metadata)
    return this.deepSeekOutcome
  }
}

class LiveFakeHost extends FakeHost {
  liveFlows: ProviderLiveFlowState[] | undefined
  deleteOutcomeByKey: Record<string, ProviderCredentialOutcome> = {}

  async listAuthorizationFlows(): Promise<readonly ProviderLiveFlowState[]> {
    return this.liveFlows ?? this.view.flows.map((entry) => ({ key: entry.key, inFlight: entry.inFlight }))
  }

  override async deleteRecord(key: string): Promise<ProviderCredentialOutcome> {
    const override = this.deleteOutcomeByKey[key]
    if (override !== undefined) {
      this.calls.push(`deleteRecord:${key}`)
      this.deletedRecords.push(key)
      return override
    }
    return super.deleteRecord(key)
  }

  async deleteCredentialRecords(keys: readonly string[]) {
    return deleteCredentialRecordsWithFake(this, keys)
  }
}

class FakeSurface implements AuthorizationSurface {
  readonly notices: SanitizedNotice[] = []
  readonly textPrompts: AuthorizationPromptInput[] = []
  readonly secretPrompts: AuthorizationPromptInput[] = []
  readonly selectPrompts: AuthorizationSelectPromptInput[] = []
  readonly answers: Array<string | undefined> = []
  noticeError: unknown

  notice(notice: SanitizedNotice): void {
    this.notices.push(notice)
    if (this.noticeError !== undefined) throw this.noticeError
  }

  async promptText(input: AuthorizationPromptInput): Promise<string | undefined> {
    this.textPrompts.push(input)
    return this.answers.shift()
  }

  async promptSecret(input: AuthorizationPromptInput): Promise<string | undefined> {
    this.secretPrompts.push(input)
    return this.answers.shift()
  }

  async promptSelect(input: AuthorizationSelectPromptInput): Promise<string | undefined> {
    this.selectPrompts.push(input)
    return this.answers.shift()
  }
}

test('sanitizes authorization notices before rendering', () => {
  assert.deepEqual(
    sanitizeAuthorizationNotice({
      message: 'open page\napi_key=sk-secret-1234',
      url: 'https://auth.example/start?state=abc',
      code: 'ABCD-1234',
    }),
    {
      message: 'open page api_key=[redacted]',
      url: 'https://auth.example/start?state=abc',
      code: 'ABCD-1234',
    },
  )
  assert.deepEqual(sanitizeAuthorizationNotice({ message: 'plain' }), { message: 'plain' })
})

test('authorization notices, prompts, success and minimal profile activation flow through', async () => {
  const host = new FakeHost()
  host.beginImpl = async (request) => {
    host.requests.push(request)
    request.interaction.notify({
      message: 'Continue api_key=sk-secret-9999',
      url: 'https://auth.example/start?x=1',
      code: 'CODE-1',
    })
    const text = await request.interaction.prompt({ kind: 'text', message: 'Paste code', placeholder: 'code' })
    const secret = await request.interaction.prompt({ kind: 'secret', message: 'Paste secret' })
    const select = await request.interaction.prompt({
      kind: 'select',
      message: 'Pick account',
      options: [
        { id: 'a', label: 'Account A', description: 'desc' },
        { id: 'b', label: 'Account B' },
      ],
    })
    assert.equal(text, 'typed-code')
    assert.equal(secret, 'sk-secret-typed')
    assert.equal(select, 'b')
    return { kind: 'authorized' }
  }
  const surface = new FakeSurface()
  surface.answers.push('typed-code', 'sk-secret-typed', 'b')
  const attempt = new ProviderAuthorizationAttempt(host, flow(), 'oauth', surface)
  const result = await attempt.run()
  assert.deepEqual(result, { kind: 'authorized', route: 'codex', profile: 'created' })
  assert.equal(host.requests[0]?.method, 'oauth')
  assert.deepEqual(surface.notices, [
    {
      message: 'Continue api_key=[redacted]',
      url: 'https://auth.example/start?x=1',
      code: 'CODE-1',
    },
  ])
  assert.equal(surface.textPrompts[0]?.message, 'Paste code')
  assert.equal(surface.textPrompts[0]?.placeholder, 'code')
  assert.equal(surface.secretPrompts[0]?.message, 'Paste secret')
  assert.equal(surface.selectPrompts[0]?.options[1]?.label, 'Account B')
  assert.deepEqual(host.mutations, [
    {
      ns: 'llm-pi-ai',
      ops: [{ op: 'set', path: ['providers', 'codex'], value: {} }],
      revision: 5,
    },
  ])
  assert.equal(JSON.stringify(result).includes('sk-secret'), false)
})

test('authorization succeeds without rewriting an existing profile or native route', async () => {
  const existing = new FakeHost(snapshot({ routes: [route({ configured: true })] }))
  const first = await new ProviderAuthorizationAttempt(existing, flow(), undefined, new FakeSurface()).run()
  assert.deepEqual(first, { kind: 'authorized', route: 'codex', profile: 'existing' })
  assert.equal(existing.mutations.length, 0)

  const native = new FakeHost(
    snapshot({
      routes: [route({ route: 'codex', settingsNs: 'llm-deepseek', settingsPath: [] })],
    }),
  )
  const second = await new ProviderAuthorizationAttempt(native, flow(), undefined, new FakeSurface()).run()
  assert.deepEqual(second, { kind: 'authorized', route: 'codex', profile: 'not-needed' })
  assert.equal(native.mutations.length, 0)

  const unrelated = new FakeHost(snapshot())
  const third = await new ProviderAuthorizationAttempt(
    unrelated,
    flow({ key: 'other-scope/other', route: undefined }),
    undefined,
    new FakeSurface(),
  ).run()
  assert.deepEqual(third, { kind: 'authorized', route: 'other', profile: 'not-needed' })

  const unknownRoute = await new ProviderAuthorizationAttempt(
    unrelated,
    flow({ key: 'loose-key', route: undefined }),
    undefined,
    new FakeSurface(),
  ).run()
  assert.deepEqual(unknownRoute, { kind: 'authorized', profile: 'not-needed' })
})

test('minimal profile failure reports signed in but not enabled without losing the credential', async () => {
  const host = new FakeHost()
  host.mutateOutcome = { kind: 'refused', message: 'profile failed api_key=sk-secret-9999' }
  const result = await new ProviderAuthorizationAttempt(host, flow(), 'oauth', new FakeSurface()).run()
  assert.equal(result.kind, 'authorized-needs-enable')
  if (result.kind === 'authorized-needs-enable') {
    assert.equal(result.route, 'codex')
    assert.equal(result.error.key, 'provider.error.profileNotEnabled')
    assert.equal(JSON.stringify(result).includes('sk-secret'), false)
  }
  assert.equal(host.mutations.length, 1)

  const readOnly = new FakeHost(snapshot({ writable: false }))
  const second = await new ProviderAuthorizationAttempt(readOnly, flow(), 'oauth', new FakeSurface()).run()
  assert.equal(second.kind, 'authorized-needs-enable')
  assert.equal(readOnly.mutations.length, 0)

  const unavailable = new FakeHost(
    snapshot({
      namespaces: [],
    }),
  )
  const third = await new ProviderAuthorizationAttempt(unavailable, flow(), 'oauth', new FakeSurface()).run()
  assert.equal(third.kind, 'authorized-needs-enable')

  const brokenDescribe = new FakeHost()
  brokenDescribe.describe = async () => {
    throw new Error('describe failed api_key=sk-secret-9999')
  }
  const fourth = await new ProviderAuthorizationAttempt(brokenDescribe, flow(), 'oauth', new FakeSurface()).run()
  assert.equal(fourth.kind, 'authorized-needs-enable')
  if (fourth.kind === 'authorized-needs-enable') {
    assert.equal(fourth.message.includes('sk-secret'), false)
  }
})

test('declining a prompt cancels through the seam cancel hook', async () => {
  const host = new FakeHost()
  let cancelled = false
  let requestSignal: AbortSignal | undefined
  host.cancelAuthorization = (key: string) => {
    host.cancelCalls.push(key)
    cancelled = true
  }
  host.beginImpl = async (request) => {
    requestSignal = request.signal
    try {
      await request.interaction.prompt({ kind: 'text', message: 'Paste code' })
    } catch {
      if (cancelled) return { kind: 'cancelled' }
      throw new Error('unexpected failure')
    }
    return { kind: 'authorized' }
  }
  const surface = new FakeSurface()
  surface.answers.push(undefined)
  const result = await new ProviderAuthorizationAttempt(host, flow(), 'oauth', surface).run()
  assert.deepEqual(result, { kind: 'cancelled' })
  assert.deepEqual(host.cancelCalls, ['llm-pi-ai/codex'])
  assert.equal(surface.textPrompts[0]?.signal.aborted, true)
  assert.equal(requestSignal?.aborted, true)
})

test('declining without a host cancel hook aborts the request signal', async () => {
  const host = new FakeHost()
  host.hasCancel = false
  host.cancelAuthorization = undefined
  let observedSignal: AbortSignal | undefined
  host.beginImpl = async (request) => {
    observedSignal = request.signal
    await request.interaction.prompt({ kind: 'secret', message: 'Secret' })
    return { kind: 'authorized' }
  }
  const surface = new FakeSurface()
  surface.answers.push(undefined)
  const result = await new ProviderAuthorizationAttempt(host, flow(), 'oauth', surface).run()
  assert.deepEqual(result, { kind: 'cancelled' })
  assert.equal(observedSignal?.aborted, true)
})

test('external abort and explicit cancel are idempotent and return cancelled', async () => {
  const host = new FakeHost()
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  host.cancelAuthorization = (key: string) => {
    host.cancelCalls.push(key)
    release?.()
  }
  host.beginImpl = async (request) => {
    request.interaction.prompt({ kind: 'text', message: 'Waiting' }).catch(() => {})
    await gate
    return { kind: 'cancelled' }
  }
  const surface = new FakeSurface()
  surface.promptText = async (input: AuthorizationPromptInput) => {
    surface.textPrompts.push(input)
    return new Promise<string | undefined>(() => {})
  }
  const external = new AbortController()
  const attempt = new ProviderAuthorizationAttempt(host, flow(), 'oauth', surface, { signal: external.signal })
  const running = attempt.run()
  await Promise.resolve()
  external.abort()
  attempt.cancel()
  attempt.cancel()
  const result = await running
  assert.deepEqual(result, { kind: 'cancelled' })
  assert.equal(surface.textPrompts[0]?.signal.aborted, true)
  assert.equal(host.cancelCalls.length, 1)

  const freshHost = new FakeHost()
  const alreadyAborted = new AbortController()
  alreadyAborted.abort()
  const second = new ProviderAuthorizationAttempt(freshHost, flow(), 'oauth', new FakeSurface(), {
    signal: alreadyAborted.signal,
  })
  assert.deepEqual(await second.run(), { kind: 'cancelled' })
  assert.deepEqual(freshHost.calls, ['cancel:llm-pi-ai/codex'])
})

test('a prompt signal withdrawal only closes that prompt and leaves the attempt running', async () => {
  const host = new FakeHost()
  let promptSignal: AbortSignal | undefined
  host.beginImpl = async (request) => {
    const promptAbort = new AbortController()
    const first = request.interaction.prompt({
      kind: 'text',
      message: 'Race prompt',
      signal: promptAbort.signal,
    })
    promptSignal = promptAbort.signal
    // The flow withdraws the losing prompt, then asks a second question.
    promptAbort.abort()
    await first.catch(() => {})
    const second = await request.interaction.prompt({ kind: 'text', message: 'Second prompt' })
    assert.equal(second, 'answer')
    return { kind: 'authorized' }
  }
  const surface = new FakeSurface()
  surface.answers.push('ignored', 'answer')
  const result = await new ProviderAuthorizationAttempt(host, flow(), 'oauth', surface).run()
  assert.equal(result.kind, 'authorized')
  assert.equal(host.cancelCalls.length, 0)
  assert.equal(surface.textPrompts.length, 2)
  assert.equal(surface.textPrompts[0]?.signal.aborted, true)
  assert.equal(surface.textPrompts[1]?.signal.aborted, false)
  assert.equal(promptSignal?.aborted, true)
})

test('in-flight, unavailable and redacted failures are reported distinctly', async () => {
  const inFlightHost = new FakeHost()
  inFlightHost.beginImpl = async () => ({
    kind: 'failed',
    message: 'already running',
    code: 'ALREADY_IN_FLIGHT',
  })
  const first = await new ProviderAuthorizationAttempt(inFlightHost, flow(), 'oauth', new FakeSurface()).run()
  assert.equal(first.kind, 'failed')
  if (first.kind === 'failed') assert.equal(first.error.key, 'provider.error.authorizationInFlight')

  const unavailableHost = new FakeHost()
  unavailableHost.beginImpl = async () => ({ kind: 'unavailable', message: 'not mounted' })
  const second = await new ProviderAuthorizationAttempt(unavailableHost, flow(), 'oauth', new FakeSurface()).run()
  assert.equal(second.kind, 'unavailable')
  if (second.kind === 'unavailable') assert.equal(second.error.key, 'provider.error.authorizationUnavailable')

  const failingHost = new FakeHost()
  failingHost.beginImpl = async () => {
    throw new Error('flow broke Bearer abc.def and sk-secret-9999')
  }
  const third = await new ProviderAuthorizationAttempt(failingHost, flow(), 'oauth', new FakeSurface()).run()
  assert.equal(third.kind, 'failed')
  if (third.kind === 'failed') {
    assert.equal(third.error.key, 'provider.error.authorizationFailed')
    assert.equal(JSON.stringify(third).includes('sk-secret'), false)
    assert.equal(JSON.stringify(third).includes('abc.def'), false)
  }

  const cancelledHost = new FakeHost()
  cancelledHost.beginImpl = async () => ({ kind: 'cancelled' })
  const fourth = await new ProviderAuthorizationAttempt(cancelledHost, flow(), 'oauth', new FakeSurface()).run()
  assert.deepEqual(fourth, { kind: 'cancelled' })

  const brokenSurface = new FakeSurface()
  brokenSurface.noticeError = new Error('surface broke')
  brokenSurface.answers.push('text-answer')
  const surfaceHost = new FakeHost()
  surfaceHost.beginImpl = async (request) => {
    request.interaction.notify({ message: 'hello' })
    assert.equal(await request.interaction.prompt({ kind: 'text', message: 'Name' }), 'text-answer')
    return { kind: 'authorized' }
  }
  const fifth = await new ProviderAuthorizationAttempt(surfaceHost, flow(), 'oauth', brokenSurface).run()
  assert.equal(fifth.kind, 'authorized')
})

test('logout cancels in-flight attempts before deleting the record and flags the current model', async () => {
  const host = new FakeHost()
  const result = await logoutProviderFlow(host, flow({ inFlight: true }), { currentRoute: 'codex' })
  assert.deepEqual(result, { kind: 'ok', route: 'codex', currentModelAffected: true })
  assert.deepEqual(host.cancelCalls, ['llm-pi-ai/codex'])
  assert.deepEqual(host.deletedRecords, ['llm-pi-ai/codex'])
  assert.equal(host.calls.indexOf('cancel:llm-pi-ai/codex') < host.calls.indexOf('deleteRecord:llm-pi-ai/codex'), true)
  assert.equal(host.mutations.length, 0)

  const notCurrent = await logoutProviderFlow(host, flow(), { currentRoute: 'other' })
  assert.equal(notCurrent.kind, 'ok')
  if (notCurrent.kind === 'ok') assert.equal(notCurrent.currentModelAffected, false)

  const failed = new FakeHost()
  failed.deleteRecordOutcome = { kind: 'refused', message: 'denied api_key=sk-secret-9999' }
  const refused = await logoutProviderFlow(failed, flow())
  assert.equal(refused.kind, 'refused')
  if (refused.kind === 'refused') {
    assert.equal(refused.error.key, 'provider.error.logoutFailed')
    assert.equal(JSON.stringify(refused).includes('sk-secret'), false)
  }

  const missing = new FakeHost()
  missing.deleteRecord = async () => {
    throw new Error('store missing sk-secret-9999')
  }
  const thrown = await logoutProviderFlow(missing, flow())
  assert.equal(thrown.kind, 'refused')
  if (thrown.kind === 'refused') assert.equal(JSON.stringify(thrown).includes('sk-secret'), false)
})

test('DeepSeek metadata, sign-out and unavailable degradation', async () => {
  const now = new Date('2026-01-01T00:00:00Z')
  const metadata = deepSeekClientMetadata({ version: '1.2.3', locale: 'zh-CN', now })
  assert.deepEqual(metadata, {
    version: '1.2.3',
    locale: 'zh-CN',
    timezoneOffsetSeconds: -now.getTimezoneOffset() * 60,
  })
  assert.equal(deepSeekClientMetadata({ version: '1', now }).locale, 'en')

  const host = new FakeHost()
  const ok = await logoutDeepSeekAccount(host, metadata)
  assert.deepEqual(ok, { kind: 'ok', currentModelAffected: false })
  assert.deepEqual(host.deepSeekCalls, [metadata])

  const refusedHost = new FakeHost()
  refusedHost.deepSeekOutcome = { kind: 'refused', message: 'signout api_key=sk-secret-9999' }
  const refused = await logoutDeepSeekAccount(refusedHost, metadata)
  assert.equal(refused.kind, 'refused')
  if (refused.kind === 'refused') assert.equal(JSON.stringify(refused).includes('sk-secret'), false)

  const unavailableHost = new FakeHost()
  unavailableHost.deepSeekOutcome = { kind: 'unavailable', message: 'absent' }
  const unavailable = await logoutDeepSeekAccount(unavailableHost, metadata)
  assert.equal(unavailable.kind, 'unavailable')
  if (unavailable.kind === 'unavailable') assert.equal(unavailable.error.key, 'provider.error.deepseekUnavailable')

  const noService = new FakeHost()
  noService.deepSeekSignOut = undefined
  const missing = await logoutDeepSeekAccount(noService, metadata)
  assert.equal(missing.kind, 'unavailable')
})

test('logout waits for in-flight cancellation to settle before deleting the record', async () => {
  const host = new FakeHost()
  let release: ((settled: boolean) => void) | undefined
  host.waitImpl = () =>
    new Promise<boolean>((resolve) => {
      release = resolve
    })
  const pending = logoutProviderFlow(host, flow({ inFlight: true }))
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(host.deletedRecords, [], 'delete waits for cancellation convergence')
  assert.deepEqual(host.waitCalls, ['llm-pi-ai/codex'])
  assert.equal(host.calls.indexOf('cancel:llm-pi-ai/codex') < host.calls.indexOf('wait:llm-pi-ai/codex'), true)
  release?.(true)
  const result = await pending
  assert.equal(result.kind, 'ok')
  assert.deepEqual(host.deletedRecords, ['llm-pi-ai/codex'])
})

test('logoutProviderFlows cancels every in-flight flow and deletes all records for a route', async () => {
  const host = new FakeHost()
  const flows = [
    flow({ key: 'llm-pi-ai/codex/oauth', label: 'ChatGPT OAuth', inFlight: true, configured: true }),
    flow({ key: 'llm-pi-ai/codex/api', label: 'ChatGPT API', inFlight: false, configured: true }),
  ]
  const result = await logoutProviderFlows(host, flows, { currentRoute: 'codex' })
  assert.deepEqual(result, { kind: 'ok', route: 'codex', currentModelAffected: true })
  assert.deepEqual(host.cancelCalls, ['llm-pi-ai/codex/oauth'])
  assert.deepEqual(host.waitCalls, ['llm-pi-ai/codex/oauth'])
  assert.deepEqual(host.deletedRecords, ['llm-pi-ai/codex/oauth', 'llm-pi-ai/codex/api'])
  assert.equal(
    host.calls.indexOf('wait:llm-pi-ai/codex/oauth') < host.calls.indexOf('deleteRecord:llm-pi-ai/codex/oauth'),
    true,
  )
})

test('logoutProviderFlows refuses to delete when an in-flight flow cannot be waited on', async () => {
  const host = new FakeHost()
  ;(host as unknown as { waitForAuthorizationSettled?: unknown }).waitForAuthorizationSettled = undefined
  const result = await logoutProviderFlows(host, [
    flow({ key: 'llm-pi-ai/codex/oauth', inFlight: true, configured: true }),
    flow({ key: 'llm-pi-ai/codex/api', inFlight: false, configured: true }),
  ])
  assert.equal(result.kind, 'refused')
  if (result.kind === 'refused') assert.equal(result.error.key, 'provider.error.logoutCancelPending')
  assert.deepEqual(host.deletedRecords, [])
  assert.deepEqual(host.cancelCalls, ['llm-pi-ai/codex/oauth'])
})

test('logout refuses to delete the record when cancellation does not settle or throws', async () => {
  const timedOut = new FakeHost()
  timedOut.waitImpl = async () => false
  const pending = await logoutProviderFlow(timedOut, flow({ inFlight: true }), { cancelTimeoutMs: 5 })
  assert.equal(pending.kind, 'refused')
  if (pending.kind === 'refused') {
    assert.equal(pending.error.key, 'provider.error.logoutCancelPending')
  }
  assert.deepEqual(timedOut.deletedRecords, [])

  const cancelFailed = new FakeHost()
  cancelFailed.cancelAuthorization = () => {
    throw new Error('cancel refused api_key=sk-secret-9999')
  }
  const failed = await logoutProviderFlow(cancelFailed, flow({ inFlight: true }))
  assert.equal(failed.kind, 'refused')
  if (failed.kind === 'refused') {
    assert.equal(failed.error.key, 'provider.error.logoutCancelFailed')
    assert.equal(JSON.stringify(failed).includes('sk-secret'), false)
  }
  assert.deepEqual(cancelFailed.deletedRecords, [])
})

test('authorization attempts clear the last prompted secret on every ending path', async () => {
  const outcomes: Array<{ kind: 'authorized' | 'cancelled' | 'failed'; secret: string }> = [
    { kind: 'authorized', secret: 'sk-authorized-secret' },
    { kind: 'cancelled', secret: 'sk-cancelled-secret' },
    { kind: 'failed', secret: 'sk-failed-secret' },
  ]
  for (const outcome of outcomes) {
    const host = new FakeHost()
    host.beginImpl = async (request) => {
      const secret = await request.interaction.prompt({ kind: 'secret', message: 'Paste secret' })
      if (outcome.kind === 'failed') throw new Error(`flow failed with ${secret}`)
      return { kind: outcome.kind }
    }
    const surface = new FakeSurface()
    surface.answers.push(outcome.secret)
    const attempt = new ProviderAuthorizationAttempt(host, flow(), 'oauth', surface)
    const result = await attempt.run()
    assert.equal(result.kind, outcome.kind)
    assert.equal(JSON.stringify(result).includes(outcome.secret), false)
    assert.equal(attempt.hasRetainedSecret(), false, `${outcome.kind} clears the last secret`)
  }
})

test('async cancel rejections are handled without unhandled rejections', async () => {
  const host = new FakeHost()
  host.cancelAuthorization = () => Promise.reject(new Error('cancel failed'))
  const attempt = new ProviderAuthorizationAttempt(host, flow(), 'oauth', new FakeSurface())
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason)
  }
  process.on('unhandledRejection', onUnhandled)
  try {
    attempt.cancel()
    await new Promise<void>((resolve) => setImmediate(resolve))
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('multiple prompted secrets are all retained and redacted across notices and failures', async () => {
  const first = 'old-custom-credential'
  const second = 'new-custom-credential'
  let attempt: ProviderAuthorizationAttempt | undefined
  const host = new FakeHost()
  host.beginImpl = async (request) => {
    assert.equal(await request.interaction.prompt({ kind: 'secret', message: 'First secret' }), first)
    assert.equal(attempt?.hasRetainedSecret(), true)
    request.interaction.notify({ message: `first notice ${first}` })
    assert.equal(await request.interaction.prompt({ kind: 'secret', message: `Second after ${first}` }), second)
    request.interaction.notify({ message: `both ${first} ${second}`, url: `https://auth.test/${second}` })
    throw new Error(`flow failed with ${first} and ${second}`)
  }
  const surface = new FakeSurface()
  surface.answers.push(first, second)
  attempt = new ProviderAuthorizationAttempt(host, flow(), 'oauth', surface)
  const result = await attempt.run()
  assert.equal(result.kind, 'failed')
  assert.equal(JSON.stringify(result).includes(first), false)
  assert.equal(JSON.stringify(result).includes(second), false)
  assert.equal(JSON.stringify(surface.secretPrompts).includes(first), false)
  assert.equal(JSON.stringify(surface.secretPrompts).includes(second), false)
  assert.equal(surface.notices.length, 2)
  assert.equal(JSON.stringify(surface.notices).includes(first), false)
  assert.equal(JSON.stringify(surface.notices).includes(second), false)
  assert.match(surface.notices[1]?.url ?? '', /\[redacted\]/u)
  assert.equal(attempt.hasRetainedSecret(), false)

  const outcomeHost = new FakeHost()
  outcomeHost.beginImpl = async (request) => {
    await request.interaction.prompt({ kind: 'secret', message: 'First' })
    await request.interaction.prompt({ kind: 'secret', message: 'Second' })
    return { kind: 'failed', message: `failed ${first} ${second}`, code: 'AUTH' } as ProviderAuthorizationOutcome
  }
  const outcomeSurface = new FakeSurface()
  outcomeSurface.answers.push(first, second)
  const failed = await new ProviderAuthorizationAttempt(outcomeHost, flow(), 'oauth', outcomeSurface).run()
  assert.equal(failed.kind, 'failed')
  assert.equal(JSON.stringify(failed).includes(first), false)
  assert.equal(JSON.stringify(failed).includes(second), false)

  assert.equal(sanitizeAuthorizationNotice({ message: `echo ${first}` }, [first]).message, 'echo [redacted]')
})

test('logout rechecks live flow state before deciding to cancel or delete', async () => {
  const started = new LiveFakeHost()
  started.liveFlows = [{ key: 'llm-pi-ai/codex', inFlight: true }]
  const first = await logoutProviderFlows(started, [flow({ inFlight: false, configured: true })])
  assert.equal(first.kind, 'ok')
  assert.deepEqual(started.cancelCalls, ['llm-pi-ai/codex'])
  assert.deepEqual(started.waitCalls, ['llm-pi-ai/codex'])
  assert.deepEqual(started.deletedRecords, ['llm-pi-ai/codex'])
  assert.equal(
    started.calls.indexOf('cancel:llm-pi-ai/codex') < started.calls.indexOf('deleteRecord:llm-pi-ai/codex'),
    true,
  )

  const idle = new LiveFakeHost()
  idle.liveFlows = [{ key: 'llm-pi-ai/codex', inFlight: false }]
  const second = await logoutProviderFlows(idle, [flow({ inFlight: true, configured: true })])
  assert.equal(second.kind, 'ok')
  assert.deepEqual(idle.cancelCalls, [])
  assert.deepEqual(idle.waitCalls, [])
  assert.deepEqual(idle.deletedRecords, ['llm-pi-ai/codex'])
})

test('logout issues every cancel and waits for all flows even when one fails', async () => {
  const flows = [
    flow({ key: 'llm-pi-ai/a', route: 'codex', inFlight: false, configured: true }),
    flow({ key: 'llm-pi-ai/b', route: 'codex', inFlight: false, configured: true }),
  ]
  const waitPending = new LiveFakeHost()
  waitPending.liveFlows = [
    { key: 'llm-pi-ai/a', inFlight: true },
    { key: 'llm-pi-ai/b', inFlight: true },
  ]
  waitPending.waitForAuthorizationSettled = async (key) => {
    waitPending.calls.push(`wait:${key}`)
    waitPending.waitCalls.push(key)
    return key !== 'llm-pi-ai/a'
  }
  const waitResult = await logoutProviderFlows(waitPending, flows)
  assert.equal(waitResult.kind, 'refused')
  if (waitResult.kind === 'refused') assert.equal(waitResult.error.key, 'provider.error.logoutCancelPending')
  assert.deepEqual(waitPending.cancelCalls, ['llm-pi-ai/a', 'llm-pi-ai/b'])
  assert.deepEqual(waitPending.waitCalls, ['llm-pi-ai/a', 'llm-pi-ai/b'])
  assert.deepEqual(waitPending.deletedRecords, [])

  const cancelFailed = new LiveFakeHost()
  cancelFailed.liveFlows = [
    { key: 'llm-pi-ai/a', inFlight: true },
    { key: 'llm-pi-ai/b', inFlight: true },
  ]
  const baseCancel = cancelFailed.cancelAuthorization
  cancelFailed.cancelAuthorization = (key: string) => {
    if (baseCancel !== undefined) baseCancel.call(cancelFailed, key)
    if (key === 'llm-pi-ai/a') throw new Error('cancel denied api_key=sk-secret-9999')
  }
  cancelFailed.waitForAuthorizationSettled = async (key) => {
    cancelFailed.calls.push(`wait:${key}`)
    cancelFailed.waitCalls.push(key)
    return true
  }
  const cancelResult = await logoutProviderFlows(cancelFailed, flows)
  assert.equal(cancelResult.kind, 'refused')
  if (cancelResult.kind === 'refused') {
    assert.equal(cancelResult.error.key, 'provider.error.logoutCancelFailed')
    assert.equal(JSON.stringify(cancelResult).includes('sk-secret'), false)
  }
  assert.deepEqual(cancelFailed.cancelCalls, ['llm-pi-ai/a', 'llm-pi-ai/b'])
  assert.deepEqual(cancelFailed.waitCalls, ['llm-pi-ai/a', 'llm-pi-ai/b'])
  assert.deepEqual(cancelFailed.deletedRecords, [])

  const waitThrows = new LiveFakeHost()
  waitThrows.liveFlows = [
    { key: 'llm-pi-ai/a', inFlight: true },
    { key: 'llm-pi-ai/b', inFlight: true },
  ]
  waitThrows.waitForAuthorizationSettled = async (key) => {
    waitThrows.calls.push(`wait:${key}`)
    waitThrows.waitCalls.push(key)
    if (key === 'llm-pi-ai/a') throw new Error('wait failed')
    return true
  }
  const thrown = await logoutProviderFlows(waitThrows, flows)
  assert.equal(thrown.kind, 'refused')
  if (thrown.kind === 'refused') assert.equal(thrown.error.key, 'provider.error.logoutCancelFailed')
  assert.deepEqual(waitThrows.waitCalls, ['llm-pi-ai/a', 'llm-pi-ai/b'])
  assert.deepEqual(waitThrows.deletedRecords, [])
})

test('logout reports per-record partial success with a warning instead of hiding it', async () => {
  const flows = [
    flow({ key: 'llm-pi-ai/a', route: 'codex', configured: true }),
    flow({ key: 'llm-pi-ai/b', route: 'codex', configured: true }),
  ]
  const host = new LiveFakeHost()
  host.liveFlows = flows.map((entry) => ({ key: entry.key, inFlight: false }))
  host.deleteOutcomeByKey['llm-pi-ai/b'] = {
    kind: 'refused',
    message: 'denied api_key=sk-secret-9999',
  }
  const result = await logoutProviderFlows(host, flows, { currentRoute: 'codex' })
  assert.equal(result.kind, 'partial')
  if (result.kind === 'partial') {
    assert.deepEqual(result.deleted, ['llm-pi-ai/a'])
    assert.deepEqual(
      result.failed.map((entry) => entry.key),
      ['llm-pi-ai/b'],
    )
    assert.equal(result.records.length, 2)
    assert.equal(result.currentModelAffected, true)
    assert.equal(result.error.key, 'provider.error.logoutFailed')
    assert.ok(result.warning.key.length > 0)
    assert.equal(JSON.stringify(result).includes('sk-secret'), false)
  }
  assert.deepEqual(host.deletedRecords, ['llm-pi-ai/a', 'llm-pi-ai/b'])

  // Older gateways without per-record deletion still expose the same partial result.
  const legacy = new FakeHost()
  const baseDelete = legacy.deleteRecord.bind(legacy)
  legacy.deleteRecord = async (key: string) => {
    if (key === 'llm-pi-ai/b') {
      legacy.calls.push(`deleteRecord:${key}`)
      legacy.deletedRecords.push(key)
      return { kind: 'refused', message: 'denied api_key=sk-secret-9999' }
    }
    return baseDelete(key)
  }
  const legacyResult = await logoutProviderFlows(legacy, flows)
  assert.equal(legacyResult.kind, 'partial')
  if (legacyResult.kind === 'partial') {
    assert.deepEqual(legacyResult.deleted, ['llm-pi-ai/a'])
    assert.deepEqual(
      legacyResult.failed.map((entry) => entry.key),
      ['llm-pi-ai/b'],
    )
    assert.equal(JSON.stringify(legacyResult).includes('sk-secret'), false)
  }
  assert.deepEqual(legacy.deletedRecords, ['llm-pi-ai/a', 'llm-pi-ai/b'])
})

test('profile activation passes the attempt signal and converts abort into cancelled', async () => {
  const host = new FakeHost()
  let captured: AbortSignal | undefined
  let release: (() => void) | undefined
  host.applyPlan = async (plan, options) => {
    captured = options?.signal
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return applyPlanWithFake(host, plan, options)
  }
  const attempt = new ProviderAuthorizationAttempt(host, flow(), 'oauth', new FakeSurface())
  const running = attempt.run()
  while (captured === undefined) await new Promise<void>((resolve) => setImmediate(resolve))
  assert.ok(captured instanceof AbortSignal)
  attempt.cancel()
  release?.()
  assert.deepEqual(await running, { kind: 'cancelled' })
})
