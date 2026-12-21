import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  CredentialInfoLike,
  LlmModelDiscoveryRequestLike,
  ResolvedCredentialLike,
} from '../src/core/ports/services.js'
import type {
  ProviderAuthorizationOutcome,
  ProviderCredentialOutcome,
  ProviderDiscoveryOutcome,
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
import {
  buildAddProfile,
  buildModelsValue,
  ProviderWizard,
  parseManualModelIds,
  validateApiKey,
  validateBaseURL,
  validateDisplayName,
  validateProtocol,
  validateRouteId,
  type WizardPrompt,
} from '../src/core/provider/wizard.js'
import { applyPlanWithFake } from './fakes/provider-gateway.js'

function route(overrides: Partial<ProviderRouteView> = {}): ProviderRouteView {
  return {
    route: 'openai',
    displayName: 'OpenAI',
    active: false,
    configurable: true,
    declared: false,
    settingsNs: 'llm-pi-ai',
    settingsPath: ['providers', 'openai'],
    configured: false,
    userConfigured: false,
    baseConfigured: false,
    defaultBaseURL: 'https://api.openai.com/v1',
    auth: { source: 'unknown', configured: false },
    current: false,
    default: false,
    ...overrides,
  }
}

function snapshot(overrides: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    routes: [route()],
    namespaces: [{ ns: 'llm-pi-ai', value: { providers: {} }, user: {}, revision: 7 }],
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

class FakeHost implements ProviderGateway {
  readonly calls: string[] = []
  readonly mutations: Array<{ ns: string; ops: readonly unknown[]; revision: number | undefined }> = []
  readonly sets: Array<{ ref: string; value: string }> = []
  readonly removes: string[] = []
  readonly discoveryRequests: Array<{ ns: string; request: LlmModelDiscoveryRequestLike }> = []
  readonly applySignals: Array<AbortSignal | undefined> = []
  readonly credentialInfo: Record<string, CredentialInfoLike | undefined>
  readonly resolved: Record<string, ResolvedCredentialLike | undefined>
  mutateOutcome: ProviderWriteOutcome = { kind: 'written' }
  discoverOutcome: ProviderDiscoveryOutcome = { kind: 'found', models: [{ id: 'm1', name: 'Model one' }] }
  setOutcome: ProviderCredentialOutcome = { kind: 'ok' }
  removeOutcome: ProviderCredentialOutcome = { kind: 'ok' }
  removeOutcomes: ProviderCredentialOutcome[] = []

  constructor(
    readonly view: ProviderSnapshot = snapshot(),
    options: {
      credentialInfo?: Record<string, CredentialInfoLike | undefined>
      resolved?: Record<string, ResolvedCredentialLike | undefined>
    } = {},
  ) {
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
    this.calls.push('mutate')
    this.mutations.push({ ns, ops, revision })
    return this.mutateOutcome
  }

  async setCredential(ref: string, value: string): Promise<ProviderCredentialOutcome> {
    this.calls.push(`set:${ref}`)
    this.sets.push({ ref, value })
    if (this.setOutcome.kind === 'ok') this.resolved[ref] = { value, source: 'stored' }
    return this.setOutcome
  }

  async removeCredential(ref: string): Promise<ProviderCredentialOutcome> {
    this.calls.push(`remove:${ref}`)
    this.removes.push(ref)
    const outcome = this.removeOutcomes.shift() ?? this.removeOutcome
    if (outcome.kind === 'ok') delete this.resolved[ref]
    return outcome
  }

  async describeCredential(ref: string): Promise<CredentialInfoLike | undefined> {
    this.calls.push(`describe:${ref}`)
    return this.credentialInfo[ref]
  }

  async resolveCredential(ref: string): Promise<ResolvedCredentialLike | undefined> {
    this.calls.push(`resolve:${ref}`)
    return this.resolved[ref]
  }

  async deleteRecord(key: string): Promise<ProviderCredentialOutcome> {
    this.calls.push(`deleteRecord:${key}`)
    return { kind: 'ok' }
  }

  async discoverModels(ns: string, request: LlmModelDiscoveryRequestLike): Promise<ProviderDiscoveryOutcome> {
    this.calls.push('discover')
    this.discoveryRequests.push({ ns, request })
    return this.discoverOutcome
  }

  async beginAuthorization(): Promise<ProviderAuthorizationOutcome> {
    return { kind: 'unavailable', message: 'unused' }
  }
}

async function promptOf(wizard: ProviderWizard, host: FakeHost): Promise<WizardPrompt> {
  const prompt = await wizard.prompt(host)
  assert.ok(prompt, 'expected a wizard prompt')
  return prompt
}

async function toCatalogReview(
  wizard: ProviderWizard,
  host: FakeHost,
  options: {
    keyChoice: string
    keyValue?: string
    baseURL?: string
    discovery?: 'manual' | 'discover'
    models?: readonly string[]
    displayName?: string
  },
): Promise<WizardPrompt> {
  assert.deepEqual((await promptOf(wizard, host)).id, 'mode')
  assert.equal(wizard.submit('catalog').ok, true)
  assert.equal((await promptOf(wizard, host)).id, 'route')
  assert.equal(wizard.submit('openai').ok, true)
  assert.equal((await promptOf(wizard, host)).id, 'displayName')
  assert.equal(wizard.submit(options.displayName ?? '').ok, true)
  assert.equal((await promptOf(wizard, host)).id, 'key')
  assert.equal(wizard.submit(options.keyChoice).ok, true)
  if (options.keyChoice === 'store') {
    assert.equal((await promptOf(wizard, host)).kind, 'secret')
    assert.equal(wizard.submit(options.keyValue ?? 'sk-test-key').ok, true)
  }
  assert.equal((await promptOf(wizard, host)).id, 'baseURL')
  assert.equal(wizard.submit(options.baseURL ?? '').ok, true)
  assert.equal((await promptOf(wizard, host)).id, 'discovery')
  const discovery = options.discovery ?? 'manual'
  assert.equal(wizard.submit(discovery).ok, true)
  if (discovery === 'discover') {
    assert.equal((await promptOf(wizard, host)).kind, 'discover')
    const outcome = await wizard.discover(host)
    assert.equal(outcome.ok, true)
  }
  const modelsPrompt = await promptOf(wizard, host)
  if (modelsPrompt.kind === 'multiSelect') {
    assert.equal(wizard.submit(options.models ?? modelsPrompt.selected).ok, true)
  } else {
    assert.equal(wizard.submit(options.models?.join(',') ?? 'm1').ok, true)
  }
  const review = await promptOf(wizard, host)
  assert.equal(review.kind, 'review')
  return review
}

async function toCustomReview(
  wizard: ProviderWizard,
  host: FakeHost,
  options: {
    route: string
    keyChoice?: string
    keyValue?: string
    baseURL?: string
    protocol?: string
    models?: string
    displayName?: string
  },
): Promise<WizardPrompt> {
  assert.equal(wizard.submit('custom').ok, true)
  assert.equal((await promptOf(wizard, host)).id, 'route')
  assert.equal(wizard.submit(options.route).ok, true)
  assert.equal((await promptOf(wizard, host)).id, 'displayName')
  assert.equal(wizard.submit(options.displayName ?? '').ok, true)
  assert.equal((await promptOf(wizard, host)).id, 'key')
  assert.equal(wizard.submit(options.keyChoice ?? 'none').ok, true)
  if (options.keyChoice === 'store') {
    assert.equal((await promptOf(wizard, host)).kind, 'secret')
    assert.equal(wizard.submit(options.keyValue ?? 'sk-custom').ok, true)
  }
  assert.equal((await promptOf(wizard, host)).id, 'baseURL')
  assert.equal(wizard.submit(options.baseURL ?? 'https://gateway.example/v1').ok, true)
  assert.equal((await promptOf(wizard, host)).id, 'protocol')
  assert.equal(wizard.submit(options.protocol ?? 'openai-completions').ok, true)
  assert.equal((await promptOf(wizard, host)).id, 'discovery')
  assert.equal(wizard.submit('manual').ok, true)
  assert.equal((await promptOf(wizard, host)).kind, 'text')
  assert.equal(wizard.submit(options.models ?? 'm1').ok, true)
  const review = await promptOf(wizard, host)
  assert.equal(review.kind, 'review')
  return review
}

test('validates route ids, display names, endpoints, protocols, keys and manual models', () => {
  assert.equal(validateRouteId('', []).ok, false)
  assert.equal(validateRouteId('Bad_Route', []).ok, false)
  assert.equal(validateRouteId('1route', []).ok, false)
  assert.equal(validateRouteId('a'.repeat(65), []).ok, false)
  assert.equal(validateRouteId('my-gateway', ['my-gateway']).ok, false)
  assert.equal(validateRouteId('my-gateway', []).ok, true)

  assert.equal(validateDisplayName('ok name').ok, true)
  assert.equal(validateDisplayName('bad\nname').ok, false)

  assert.equal(validateBaseURL('', true).ok, false)
  assert.equal(validateBaseURL('', false).ok, true)
  assert.equal(validateBaseURL('file:///tmp/x', true).ok, false)
  assert.equal(validateBaseURL('https://user:pass@example.com/v1', true).ok, false)
  assert.equal(validateBaseURL('https://example.com/v1#frag', true).ok, false)
  const https = validateBaseURL('https://example.com/v1', true)
  assert.equal(https.ok, true)
  assert.equal(https.ok && https.warning, undefined)
  const loopback = validateBaseURL('http://localhost:11434/v1', true)
  assert.equal(loopback.ok, true)
  assert.equal(loopback.ok && loopback.warning, undefined)
  const insecure = validateBaseURL('http://gateway.example/v1', true)
  assert.equal(insecure.ok, true)
  assert.equal(insecure.ok && insecure.warning?.key, 'provider.warning.insecureHttp')
  const query = validateBaseURL('http://gateway.example/v1?api_key=sk-secret-9999', true)
  assert.equal(query.ok, true)
  assert.equal(JSON.stringify(query.ok ? query.warning : undefined).includes('sk-secret'), false)
  assert.equal(query.ok && query.warning?.params?.url, 'http://gateway.example/v1')
  const fakeLoopback = validateBaseURL('http://127.evil.com/v1', true)
  assert.equal(fakeLoopback.ok, true)
  assert.equal(fakeLoopback.ok && fakeLoopback.warning?.key, 'provider.warning.insecureHttp')
  const loopbackIp = validateBaseURL('http://127.0.0.1:1234/v1', true)
  assert.equal(loopbackIp.ok && loopbackIp.warning, undefined)

  assert.equal(validateProtocol('openai-completions').ok, true)
  assert.equal(validateProtocol('openai-responses').ok, true)
  assert.equal(validateProtocol('anthropic-messages').ok, true)
  assert.equal(validateProtocol('google-generative-ai').ok, false)

  assert.equal(validateApiKey('   ').ok, false)
  assert.equal(validateApiKey('bad\nkey').ok, false)
  assert.equal(validateApiKey('x'.repeat(8 * 1024 + 1)).ok, false)
  assert.equal(validateApiKey(' sk-ok ').ok, true)

  const parsed = parseManualModelIds('m1, m2\nm1')
  assert.deepEqual(parsed, { ok: true, ids: ['m1', 'm2'] })
  assert.equal(parseManualModelIds('').ok, true)
  assert.equal(parseManualModelIds('m1,,m2').ok, false)
  assert.equal(parseManualModelIds('m1\n\u0007').ok, false)

  assert.deepEqual(buildModelsValue([{ id: 'a', custom: true }, 'b'], ['a', 'c']), [
    { id: 'a', custom: true },
    { id: 'c' },
  ])
  assert.equal(buildModelsValue([{ id: 'a' }], ['a', 'b'], { allCatalogIds: ['a', 'b'] }), undefined)
  assert.deepEqual(buildAddProfile({ route: 'r', displayName: 'R', apiKeyEnv: 'R_API_KEY', models: [{ id: 'm' }] }), {
    displayName: 'R',
    apiKeyEnv: 'R_API_KEY',
    models: [{ id: 'm' }],
  })
})

test('manual model entry shares the discovered model id length and count limits', () => {
  const maxLength = 256
  const okLong = 'm'.repeat(maxLength)
  const tooLong = 'm'.repeat(maxLength + 1)
  const parsedLong = parseManualModelIds(okLong)
  assert.equal(parsedLong.ok, true)
  if (parsedLong.ok) assert.deepEqual(parsedLong.ids, [okLong])
  assert.deepEqual(parseManualModelIds(tooLong), {
    ok: false,
    error: { key: 'provider.error.modelIdTooLong', params: { max: maxLength } },
  })

  const maxCount = 1000
  const many = Array.from({ length: maxCount }, (_, index) => `model-${index}`)
  const parsedMany = parseManualModelIds(many.join(','))
  assert.equal(parsedMany.ok, true)
  if (parsedMany.ok) assert.equal(parsedMany.ids?.length, maxCount)
  assert.deepEqual(parseManualModelIds([...many, 'one-too-many'].join(',')), {
    ok: false,
    error: { key: 'provider.error.tooManyModels', params: { max: maxCount } },
  })
  // Duplicates do not count against the limit.
  const duplicated = parseManualModelIds([...many, many[0]!].join(','))
  assert.equal(duplicated.ok, true)
})

test('custom endpoint warnings hide query strings while keeping the stored endpoint intact', () => {
  const endpoint = 'http://gateway.example/v1?api-version=2024-01-01&token=hidden'
  const validation = validateBaseURL(endpoint, true)
  assert.equal(validation.ok, true)
  if (validation.ok) {
    assert.equal(validation.value, endpoint)
    assert.equal(validation.warning?.key, 'provider.warning.insecureHttp')
    assert.equal(JSON.stringify(validation.warning).includes('token=hidden'), false)
    assert.equal(validation.warning?.params?.url, 'http://gateway.example/v1')
  }
})

test('catalog add uses env credentials, omits full catalog models and writes only declared fields', async () => {
  const host = new FakeHost(snapshot(), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
  })
  host.discoverOutcome = {
    kind: 'found',
    models: [{ id: 'gpt-4o', name: 'GPT-4o', contextWindow: 128_000 }, { id: 'gpt-4.1' }],
  }
  const wizard = new ProviderWizard(host.view)
  const keyPrompt = await (async () => {
    assert.equal(wizard.submit('catalog').ok, true)
    await promptOf(wizard, host)
    assert.equal(wizard.submit('openai').ok, true)
    await promptOf(wizard, host)
    assert.equal(wizard.submit('').ok, true)
    return promptOf(wizard, host)
  })()
  assert.equal(keyPrompt.kind, 'choice')
  if (keyPrompt.kind === 'choice') {
    assert.equal(keyPrompt.initialId, 'use-env')
    assert.deepEqual(
      keyPrompt.items.map((item) => item.id),
      ['use-env', 'store', 'skip'],
    )
  }
  assert.equal(wizard.submit('use-env').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('discover').ok, true)
  assert.equal((await promptOf(wizard, host)).kind, 'discover')
  assert.equal((await wizard.discover(host)).ok, true)
  const modelsPrompt = await promptOf(wizard, host)
  assert.equal(modelsPrompt.kind, 'multiSelect')
  if (modelsPrompt.kind === 'multiSelect') {
    assert.deepEqual(modelsPrompt.selected, ['gpt-4o', 'gpt-4.1'])
    assert.ok(
      modelsPrompt.items.every((item) => item.descriptionKey === undefined),
      'discovered model descriptions do not repeat the label name',
    )
  }
  assert.equal(wizard.submit(['gpt-4o']).ok, true)
  const review = await promptOf(wizard, host)
  assert.equal(review.kind, 'review')
  assert.equal(JSON.stringify(review).includes('sk-'), false)
  assert.equal(wizard.canApply, false)
  assert.equal(wizard.submit('confirm').ok, true)
  assert.equal(wizard.canApply, true)
  const applied = await wizard.apply(host)
  assert.deepEqual(applied, { kind: 'applied', route: 'openai', warnings: [] })
  assert.equal(host.sets.length, 0)
  assert.deepEqual(host.mutations[0], {
    ns: 'llm-pi-ai',
    ops: [
      { op: 'set', path: ['providers', 'openai'], value: { apiKeyEnv: 'OPENAI_API_KEY', models: [{ id: 'gpt-4o' }] } },
    ],
    revision: 7,
  })
  assert.equal(host.discoveryRequests[0]?.request.provider, 'openai')
  assert.equal(host.discoveryRequests[0]?.request.baseURL, undefined)
  assert.equal(wizard.isFinished, true)
})

test('catalog all-model selection unsets models and keeps the profile minimal', async () => {
  const host = new FakeHost(snapshot(), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
  })
  host.discoverOutcome = { kind: 'found', models: [{ id: 'a' }, { id: 'b' }] }
  const wizard = new ProviderWizard(host.view)
  const review = await toCatalogReview(wizard, host, {
    keyChoice: 'use-env',
    discovery: 'discover',
    models: ['a', 'b'],
  })
  if (review.kind === 'review') {
    assert.equal(
      review.lines.find((line) => line.labelKey === 'provider.review.models')?.valueKey,
      'provider.review.value.all',
    )
  }
  if (review.kind === 'review') {
    assert.equal(
      review.lines.find((line) => line.labelKey === 'provider.review.credential')?.valueKey,
      'provider.review.value.env',
    )
    assert.equal(
      review.lines.find((line) => line.labelKey === 'provider.review.models')?.valueKey,
      'provider.review.value.all',
    )
  }
  assert.equal(wizard.submit('confirm').ok, true)
  assert.equal((await wizard.apply(host)).kind, 'applied')
  assert.deepEqual(host.mutations[0]?.ops, [
    { op: 'set', path: ['providers', 'openai'], value: { apiKeyEnv: 'OPENAI_API_KEY' } },
  ])
})

test('stored key over env source warns and clears the draft secret after apply', async () => {
  const secret = 'sk-live-secret-value'
  const host = new FakeHost(snapshot(), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
    resolved: { OPENAI_API_KEY: { value: 'env-value', source: 'env' } },
  })
  const wizard = new ProviderWizard(host.view)
  const review = await toCatalogReview(wizard, host, {
    keyChoice: 'store',
    keyValue: ` ${secret} `,
    displayName: 'OpenAI Main',
    models: ['gpt-4o'],
  })
  if (review.kind === 'review') {
    assert.ok(review.warnings.some((warning) => warning.key === 'provider.warning.envOverridden'))
    assert.equal(
      review.lines.find((line) => line.labelKey === 'provider.review.credential')?.valueKey,
      'provider.review.value.stored',
    )
  }
  assert.equal(JSON.stringify(review).includes(secret), false)
  assert.equal(wizard.submit('confirm').ok, true)
  const applied = await wizard.apply(host)
  assert.equal(applied.kind, 'applied')
  if (applied.kind === 'applied') {
    assert.ok(applied.warnings.some((warning) => warning.key === 'provider.warning.envOverridden'))
  }
  assert.deepEqual(host.sets, [{ ref: 'OPENAI_API_KEY', value: secret }])
  assert.deepEqual(host.mutations[0]?.ops, [
    {
      op: 'set',
      path: ['providers', 'openai'],
      value: {
        displayName: 'OpenAI Main',
        apiKeyEnv: 'OPENAI_API_KEY',
        models: [{ id: 'gpt-4o' }],
      },
    },
  ])
  assert.equal(host.calls.indexOf('resolve:OPENAI_API_KEY') < host.calls.indexOf('set:OPENAI_API_KEY'), true)
  assert.equal(host.calls.indexOf('set:OPENAI_API_KEY') < host.calls.indexOf('mutate'), true)
  assert.equal(JSON.stringify(wizard).includes(secret), false)
})

test('custom add requires endpoint, protocol and at least one model and returns no-auth warnings', async () => {
  const host = new FakeHost(snapshot())
  const wizard = new ProviderWizard(host.view)
  const modePrompt = await promptOf(wizard, host)
  assert.equal(modePrompt.kind, 'choice')
  assert.equal(wizard.submit('custom').ok, true)
  await promptOf(wizard, host)
  const badRoute = wizard.submit('Bad Route')
  assert.equal(badRoute.ok, false)
  if (!badRoute.ok) assert.equal(badRoute.error.key, 'provider.error.routeInvalid')
  const duplicate = wizard.submit('openai')
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) assert.equal(duplicate.error.key, 'provider.error.routeTaken')
  assert.equal(wizard.submit('my-gateway').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('My Gateway').ok, true)
  const keyPrompt = await promptOf(wizard, host)
  if (keyPrompt.kind === 'choice') {
    assert.deepEqual(
      keyPrompt.items.map((item) => item.id),
      ['store', 'none'],
    )
  }
  assert.equal(wizard.submit('none').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, false)
  const loopback = wizard.submit('http://localhost:1234/v1')
  assert.equal(loopback.ok, true)
  const protocol = await promptOf(wizard, host)
  assert.equal(protocol.kind, 'choice')
  assert.equal(wizard.submit('bad').ok, false)
  assert.equal(wizard.submit('openai-completions').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('manual').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, false)
  assert.equal(wizard.submit('m1,,m2').ok, false)
  assert.equal(wizard.submit('m1, m2, m1').ok, true)
  const review = await promptOf(wizard, host)
  assert.equal(review.kind, 'review')
  if (review.kind === 'review') {
    assert.ok(review.warnings.some((warning) => warning.key === 'provider.warning.noAuth'))
  }
  assert.equal(wizard.submit('confirm').ok, true)
  const applied = await wizard.apply(host)
  assert.equal(applied.kind, 'applied')
  assert.deepEqual(host.mutations[0]?.ops, [
    {
      op: 'set',
      path: ['providers', 'my-gateway'],
      value: {
        displayName: 'My Gateway',
        baseURL: 'http://localhost:1234/v1',
        api: 'openai-completions',
        models: [{ id: 'm1' }, { id: 'm2' }],
      },
    },
  ])
  assert.equal(host.sets.length, 0)
})

test('custom add is disabled when no adapter namespace is available', async () => {
  const onlyActive = snapshot({
    routes: [
      route({
        route: 'active-only',
        active: true,
        configurable: false,
        settingsNs: '',
        settingsPath: [],
        auth: { source: 'unknown', configured: false },
      }),
    ],
    namespaces: [],
  })
  const host = new FakeHost(onlyActive)
  const wizard = new ProviderWizard(host.view)
  const mode = await promptOf(wizard, host)
  if (mode.kind === 'choice') {
    assert.equal(mode.items.find((item) => item.id === 'custom')?.disabled, true)
  }
  const result = wizard.submit('custom')
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.key, 'provider.error.customUnavailable')
})

test('discovery rejects invalid model ids and falls back to manual entry', async () => {
  const host = new FakeHost(snapshot())
  host.discoverOutcome = { kind: 'found', models: [{ id: '' }, { id: 'bad\nid' }, { id: 'x'.repeat(300) }] }
  const wizard = new ProviderWizard(host.view)
  assert.equal(wizard.submit('catalog').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('openai').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('skip').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('discover').ok, true)
  await promptOf(wizard, host)
  const outcome = await wizard.discover(host)
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.equal(outcome.error.key, 'provider.error.discoveryInvalid')
  assert.equal((await promptOf(wizard, host)).kind, 'text')
})

test('custom add only borrows a namespace from single-route profile entries', async () => {
  const nativeOnly = snapshot({
    routes: [
      route({
        route: 'deepseek-official',
        settingsNs: 'llm-deepseek',
        settingsPath: [],
        active: true,
        configured: true,
        auth: { source: 'api-key', configured: true },
      }),
    ],
    namespaces: [{ ns: 'llm-deepseek', value: {}, user: {}, revision: 3 }],
  })
  const nativeHost = new FakeHost(nativeOnly)
  const disabled = new ProviderWizard(nativeHost.view)
  const disabledPrompt = await promptOf(disabled, nativeHost)
  if (disabledPrompt.kind === 'choice') {
    assert.equal(disabledPrompt.items.find((item) => item.id === 'custom')?.disabled, true)
  }
  const refused = disabled.submit('custom')
  assert.equal(refused.ok, false)
  if (!refused.ok) assert.equal(refused.error.key, 'provider.error.customUnavailable')

  const customNs = snapshot({
    routes: [
      route({
        route: 'zeta',
        settingsNs: 'llm-custom-adapter',
        settingsPath: ['providers', 'zeta'],
      }),
    ],
    namespaces: [{ ns: 'llm-custom-adapter', value: { providers: {} }, user: {}, revision: 4 }],
  })
  const customHost = new FakeHost(customNs)
  const wizard = new ProviderWizard(customHost.view)
  await toCustomReview(wizard, customHost, { route: 'my-gateway' })
  assert.equal(wizard.submit('confirm').ok, true)
  assert.equal((await wizard.apply(customHost)).kind, 'applied')
  assert.deepEqual(customHost.mutations[0], {
    ns: 'llm-custom-adapter',
    ops: [
      {
        op: 'set',
        path: ['providers', 'my-gateway'],
        value: {
          baseURL: 'https://gateway.example/v1',
          api: 'openai-completions',
          models: [{ id: 'm1' }],
        },
      },
    ],
    revision: 4,
  })
})

test('an unreadable existing key is never deleted during rollback', async () => {
  const host = new FakeHost(snapshot(), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'stored' } },
  })
  host.mutateOutcome = { kind: 'refused', message: 'write failed' }
  // resolveCredential stays undefined even though describe says configured.
  const wizard = new ProviderWizard(host.view)
  await toCatalogReview(wizard, host, { keyChoice: 'store', keyValue: 'sk-new', models: ['m1'] })
  assert.equal(wizard.submit('confirm').ok, true)
  const result = await wizard.apply(host)
  assert.equal(result.kind, 'refused')
  if (result.kind === 'refused') {
    assert.ok(result.warnings.some((warning) => warning.key === 'provider.warning.keyMayHaveChanged'))
  }
  assert.deepEqual(host.removes, [])
})

test('discovery failure and abort fall back to manual model entry with a redacted reason', async () => {
  const host = new FakeHost(snapshot())
  host.discoverOutcome = { kind: 'refused', message: 'upstream api_key=sk-secret-9999 failed' }
  const wizard = new ProviderWizard(host.view)
  assert.equal(wizard.submit('catalog').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('openai').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('skip').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('discover').ok, true)
  await promptOf(wizard, host)
  const outcome = await wizard.discover(host)
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.equal(outcome.error.key, 'provider.error.discoveryFailed')
    assert.equal(JSON.stringify(outcome.error).includes('sk-secret'), false)
    assert.match(String(outcome.error.params?.reason), /\[redacted\]/u)
  }
  const manual = await promptOf(wizard, host)
  assert.equal(manual.kind, 'text')
  if (manual.kind === 'text') {
    assert.equal(manual.notice?.key, 'provider.error.discoveryFailed')
  }
  assert.equal(wizard.submit('m1').ok, true)
})

test('discovery empty, unavailable and abort report distinct errors and allow manual input', async () => {
  const cases: Array<{ outcome: ProviderDiscoveryOutcome; key: string; aborted?: boolean }> = [
    { outcome: { kind: 'found', models: [] }, key: 'provider.error.discoveryEmpty' },
    { outcome: { kind: 'unavailable', message: 'missing' }, key: 'provider.error.discoveryUnavailable' },
    { outcome: { kind: 'refused', message: 'aborted' }, key: 'provider.error.discoveryAborted', aborted: true },
  ]
  for (const entry of cases) {
    const host = new FakeHost(snapshot())
    host.discoverOutcome = entry.outcome
    const wizard = new ProviderWizard(host.view)
    assert.equal(wizard.submit('catalog').ok, true)
    await promptOf(wizard, host)
    assert.equal(wizard.submit('openai').ok, true)
    await promptOf(wizard, host)
    assert.equal(wizard.submit('').ok, true)
    await promptOf(wizard, host)
    assert.equal(wizard.submit('skip').ok, true)
    await promptOf(wizard, host)
    assert.equal(wizard.submit('').ok, true)
    await promptOf(wizard, host)
    assert.equal(wizard.submit('discover').ok, true)
    await promptOf(wizard, host)
    const controller = new AbortController()
    if (entry.aborted === true) controller.abort()
    const result = await wizard.discover(host, controller.signal)
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.key, entry.key)
    assert.equal((await promptOf(wizard, host)).kind, 'text')
  }
})

test('custom discovery sends a stored credential reference for an env key without persisting it', async () => {
  const secret = 'sk-draft-secret-123'
  const host = new FakeHost(snapshot(), {
    resolved: { MY_GATEWAY_API_KEY: { value: secret, source: 'env' } },
    credentialInfo: { MY_GATEWAY_API_KEY: { configured: true, source: 'env' } },
  })
  const wizard = new ProviderWizard(host.view)
  assert.equal(wizard.submit('custom').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('my-gateway').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('use-env').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('https://gateway.example/v1').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('anthropic-messages').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('discover').ok, true)
  await promptOf(wizard, host)
  assert.equal((await wizard.discover(host)).ok, true)
  const request = host.discoveryRequests[0]?.request
  assert.deepEqual(request, {
    baseURL: 'https://gateway.example/v1',
    api: 'anthropic-messages',
    credentialRef: 'MY_GATEWAY_API_KEY',
  })
  assert.equal(JSON.stringify(wizard).includes(secret), false)
})

test('custom discovery sends a newly typed draft key as apiKey without persisting it', async () => {
  const secret = 'sk-draft-secret-789'
  const host = new FakeHost(snapshot(), {
    resolved: { MY_GATEWAY_API_KEY: undefined },
    credentialInfo: { MY_GATEWAY_API_KEY: { configured: false } },
  })
  const wizard = new ProviderWizard(host.view)
  assert.equal(wizard.submit('custom').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('my-gateway').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('store').ok, true)
  assert.equal((await promptOf(wizard, host)).kind, 'secret')
  assert.equal(wizard.submit(secret).ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('https://gateway.example/v1').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('anthropic-messages').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('discover').ok, true)
  await promptOf(wizard, host)
  assert.equal((await wizard.discover(host)).ok, true)
  assert.deepEqual(host.discoveryRequests[0]?.request, {
    baseURL: 'https://gateway.example/v1',
    api: 'anthropic-messages',
    apiKey: secret,
  })
  wizard.cancel()
  assert.equal(JSON.stringify(wizard).includes(secret), false)
})

test('apply clears the draft secret on every early return and when the gateway throws', async () => {
  const secret = 'sk-draft-secret-999'
  const readOnlyHost = new FakeHost(snapshot({ writable: false }))
  const readOnly = new ProviderWizard(readOnlyHost.view)
  await toCatalogReview(readOnly, readOnlyHost, { keyChoice: 'store', keyValue: secret, models: ['m1'] })
  assert.equal(JSON.stringify(readOnly).includes(secret), true)
  assert.equal(readOnly.submit('confirm').ok, true)
  const refused = await readOnly.apply(readOnlyHost)
  assert.equal(refused.kind, 'refused')
  assert.equal(JSON.stringify(readOnly).includes(secret), false)

  const throwingHost = new FakeHost(snapshot())
  throwingHost.applyPlan = async () => {
    throw new Error('gateway offline')
  }
  const throwing = new ProviderWizard(throwingHost.view)
  await toCatalogReview(throwing, throwingHost, { keyChoice: 'store', keyValue: secret, models: ['m1'] })
  assert.equal(JSON.stringify(throwing).includes(secret), true)
  assert.equal(throwing.submit('confirm').ok, true)
  await assert.rejects(() => throwing.apply(throwingHost), /gateway offline/u)
  assert.equal(JSON.stringify(throwing).includes(secret), false)
})

test('apply rolls back a newly written key when the profile write fails', async () => {
  const host = new FakeHost(snapshot(), {
    credentialInfo: { OPENAI_API_KEY: { configured: false } },
  })
  host.mutateOutcome = { kind: 'conflict', message: 'changed elsewhere' }
  const wizard = new ProviderWizard(host.view)
  await toCatalogReview(wizard, host, { keyChoice: 'store', keyValue: 'sk-new-key', models: ['m1'] })
  assert.equal(wizard.submit('confirm').ok, true)
  const result = await wizard.apply(host)
  assert.equal(result.kind, 'conflict')
  assert.equal(host.sets.length, 1)
  assert.deepEqual(host.removes, ['OPENAI_API_KEY'])
  assert.equal(JSON.stringify(wizard).includes('sk-new-key'), false)
})

test('apply restores a replaced stored key and never deletes an existing key', async () => {
  const host = new FakeHost(snapshot(), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'stored' } },
    resolved: { OPENAI_API_KEY: { value: 'sk-old-key', source: 'stored' } },
  })
  host.mutateOutcome = { kind: 'refused', message: 'write failed' }
  const wizard = new ProviderWizard(host.view)
  await toCatalogReview(wizard, host, { keyChoice: 'store', keyValue: 'sk-new-key', models: ['m1'] })
  assert.equal(wizard.submit('confirm').ok, true)
  const result = await wizard.apply(host)
  assert.equal(result.kind, 'refused')
  assert.deepEqual(host.sets, [
    { ref: 'OPENAI_API_KEY', value: 'sk-new-key' },
    { ref: 'OPENAI_API_KEY', value: 'sk-old-key' },
  ])
  assert.deepEqual(host.removes, [])
})

test('apply does not roll back an env-source overwrite and reports it honestly', async () => {
  const host = new FakeHost(snapshot(), {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
    resolved: { OPENAI_API_KEY: { value: 'env-value', source: 'env' } },
  })
  host.mutateOutcome = { kind: 'refused', message: 'write failed' }
  const wizard = new ProviderWizard(host.view)
  await toCatalogReview(wizard, host, { keyChoice: 'store', keyValue: 'sk-new-key', models: ['m1'] })
  assert.equal(wizard.submit('confirm').ok, true)
  const result = await wizard.apply(host)
  assert.equal(result.kind, 'refused')
  if (result.kind === 'refused') {
    assert.ok(result.warnings.some((warning) => warning.key === 'provider.warning.keyMayHaveChanged'))
  }
  assert.equal(host.sets.length, 1)
  assert.deepEqual(host.removes, [])
})

test('apply preserves a shared reference on rollback and reports rollback failure', async () => {
  const sharedSnapshot = snapshot({
    routes: [
      route({
        route: 'other',
        active: true,
        configured: true,
        apiKeyEnv: 'MY_GATEWAY_API_KEY',
        auth: { source: 'api-key', configured: true },
      }),
      route(),
    ],
  })
  const host = new FakeHost(sharedSnapshot, {
    credentialInfo: { MY_GATEWAY_API_KEY: { configured: false } },
  })
  host.mutateOutcome = { kind: 'refused', message: 'write failed' }
  const wizard = new ProviderWizard(host.view)
  await toCustomReview(wizard, host, { route: 'my-gateway', keyChoice: 'store', keyValue: 'sk-new' })
  assert.equal(wizard.submit('confirm').ok, true)
  const result = await wizard.apply(host)
  assert.equal(result.kind, 'refused')
  if (result.kind === 'refused') {
    assert.ok(result.warnings.some((warning) => warning.key === 'provider.warning.keyMayHaveChanged'))
  }
  assert.deepEqual(host.removes, [])

  const failingHost = new FakeHost(snapshot(), {
    credentialInfo: { OPENAI_API_KEY: { configured: false } },
  })
  failingHost.mutateOutcome = { kind: 'refused', message: 'write failed' }
  failingHost.removeOutcomes = [{ kind: 'refused', message: 'unset failed' }]
  const second = new ProviderWizard(failingHost.view)
  await toCatalogReview(second, failingHost, { keyChoice: 'store', keyValue: 'sk-new', models: ['m1'] })
  assert.equal(second.submit('confirm').ok, true)
  const failed = await second.apply(failingHost)
  if (failed.kind === 'refused') {
    assert.ok(failed.warnings.some((warning) => warning.key === 'provider.warning.rollbackFailed'))
  } else {
    assert.fail('expected refusal')
  }
})

test('apply refuses read-only settings, unavailable settings and unconfirmed drafts', async () => {
  const readOnly = new FakeHost(snapshot({ writable: false }))
  const wizard = new ProviderWizard(readOnly.view)
  await toCatalogReview(wizard, readOnly, { keyChoice: 'skip', models: ['m1'] })
  assert.equal(wizard.submit('confirm').ok, true)
  const refused = await wizard.apply(readOnly)
  assert.equal(refused.kind, 'refused')
  if (refused.kind === 'refused') assert.equal(refused.error.key, 'provider.error.readOnly')

  const noSettings = new FakeHost(
    snapshot({
      capabilities: {
        llm: true,
        settings: false,
        credentials: true,
        authorization: true,
        deepseekAccount: false,
        discovery: false,
      },
    }),
  )
  const second = new ProviderWizard(noSettings.view)
  await toCatalogReview(second, noSettings, { keyChoice: 'skip', models: ['m1'] })
  assert.equal(second.submit('confirm').ok, true)
  const unavailable = await second.apply(noSettings)
  assert.equal(unavailable.kind, 'unavailable')
  if (unavailable.kind === 'unavailable') assert.equal(unavailable.error.key, 'provider.error.settingsUnavailable')

  const third = new ProviderWizard(snapshot())
  const early = await third.apply(new FakeHost())
  assert.equal(early.kind, 'refused')
  if (early.kind === 'refused') assert.equal(early.error.key, 'provider.error.invalidStep')
})

test('account mode returns a start-auth prompt and invalid choices stay on the current step', async () => {
  const host = new FakeHost(snapshot())
  const wizard = new ProviderWizard(host.view)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('bogus').ok, false)
  assert.equal(wizard.submit('account').ok, true)
  const prompt = await promptOf(wizard, host)
  assert.equal(prompt.kind, 'start-auth')
  assert.equal(wizard.isFinished, false)
  assert.equal(wizard.submit('anything').ok, false)
})

test('use-env accepts project-env and user-env credential sources consistently', async () => {
  for (const source of ['env', 'project-env', 'user-env']) {
    const host = new FakeHost(snapshot(), {
      credentialInfo: { OPENAI_API_KEY: { configured: true, source } },
    })
    const wizard = new ProviderWizard(host.view)
    assert.equal(wizard.submit('catalog').ok, true)
    await promptOf(wizard, host)
    assert.equal(wizard.submit('openai').ok, true)
    await promptOf(wizard, host)
    assert.equal(wizard.submit('').ok, true)
    const keyPrompt = await promptOf(wizard, host)
    assert.equal(keyPrompt.kind, 'choice')
    if (keyPrompt.kind === 'choice') {
      assert.equal(keyPrompt.initialId, 'use-env')
      assert.deepEqual(
        keyPrompt.items.map((item) => item.id),
        ['use-env', 'store', 'skip'],
      )
    }
    assert.equal(wizard.submit('use-existing').ok, false)
    assert.equal(wizard.submit('use-env').ok, true)
    assert.equal((await promptOf(wizard, host)).id, 'baseURL')
    assert.equal(wizard.submit('').ok, true)
    assert.equal((await promptOf(wizard, host)).id, 'discovery')
    assert.equal(wizard.submit('manual').ok, true)
    assert.equal((await promptOf(wizard, host)).kind, 'text')
    assert.equal(wizard.submit('m1').ok, true)
    const review = await promptOf(wizard, host)
    assert.equal(review.kind, 'review')
    assert.equal(wizard.submit('confirm').ok, true)
    const applied = await wizard.apply(host)
    assert.equal(applied.kind, 'applied')
    assert.equal(host.sets.length, 0)
    assert.deepEqual(host.mutations[0]?.ops, [
      { op: 'set', path: ['providers', 'openai'], value: { apiKeyEnv: 'OPENAI_API_KEY', models: [{ id: 'm1' }] } },
    ])
  }
})

test('no-auth custom discovery omits credentialRef and draft-key discovery stays scoped', async () => {
  const host = new FakeHost(snapshot(), {
    resolved: { MY_GATEWAY_API_KEY: undefined },
    credentialInfo: { MY_GATEWAY_API_KEY: { configured: false } },
  })
  const wizard = new ProviderWizard(host.view)
  assert.equal(wizard.submit('custom').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('my-gateway').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('none').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('https://gateway.example/v1').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('openai-completions').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('discover').ok, true)
  await promptOf(wizard, host)
  assert.equal((await wizard.discover(host)).ok, true)
  assert.equal('credentialRef' in (host.discoveryRequests[0]?.request ?? {}), false)
  assert.equal('apiKey' in (host.discoveryRequests[0]?.request ?? {}), false)
})

test('wizard apply forwards the abort signal and stops before writes when cancelled', async () => {
  const host = new FakeHost(snapshot(), {
    credentialInfo: { OPENAI_API_KEY: { configured: false } },
  })
  const wizard = new ProviderWizard(host.view)
  await toCatalogReview(wizard, host, { keyChoice: 'store', keyValue: 'custom-draft-credential', models: ['m1'] })
  assert.equal(wizard.submit('confirm').ok, true)
  const controller = new AbortController()
  const pending = wizard.apply(host, controller.signal)
  controller.abort()
  const result = await pending
  assert.equal(result.kind, 'refused')
  assert.equal(host.applySignals.at(-1), controller.signal)
  assert.equal(JSON.stringify(result).includes('custom-draft-credential'), false)
})
