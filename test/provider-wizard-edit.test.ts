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
import { editMenuItems, ProviderEditWizard, type WizardPrompt } from '../src/core/provider/wizard.js'
import { applyPlanWithFake } from './fakes/provider-gateway.js'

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
    current: false,
    default: false,
    ...overrides,
  }
}

function snapshot(routes: ProviderRouteView[], overrides: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    routes,
    namespaces: [
      {
        ns: 'llm-pi-ai',
        value: {
          providers: {
            openai: {
              apiKeyEnv: 'OPENAI_API_KEY',
              headers: { 'X-Custom': 'keep-me' },
              timeoutMs: 12_345,
              retryPolicy: { mode: 'normal', maxRetries: 3 },
              imageOffloadCountQuantum: 7,
              models: [{ id: 'a', contextWindow: 100, unknownField: true }, { id: 'b' }],
            },
            custom: {
              displayName: 'Custom',
              api: 'openai-completions',
              baseURL: 'https://gateway.example/v1',
              models: [{ id: 'm1', compat: { keep: true } }],
            },
          },
        },
        user: { providers: {} },
        revision: 11,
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

class FakeHost implements ProviderGateway {
  readonly calls: string[] = []
  readonly mutations: Array<{ ns: string; ops: readonly unknown[]; revision: number | undefined }> = []
  readonly sets: Array<{ ref: string; value: string }> = []
  readonly removes: string[] = []
  readonly deletedRecords: string[] = []
  readonly discoveryRequests: LlmModelDiscoveryRequestLike[] = []
  readonly applySignals: Array<AbortSignal | undefined> = []
  mutateOutcome: ProviderWriteOutcome = { kind: 'written' }
  setOutcome: ProviderCredentialOutcome = { kind: 'ok' }
  removeOutcome: ProviderCredentialOutcome = { kind: 'ok' }
  deleteRecordOutcome: ProviderCredentialOutcome = { kind: 'ok' }
  discoverOutcome: ProviderDiscoveryOutcome = { kind: 'found', models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }
  resolved: Record<string, ResolvedCredentialLike | undefined> = {}
  credentialInfo: Record<string, CredentialInfoLike | undefined> = {}

  constructor(
    readonly view: ProviderSnapshot,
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
    if (this.removeOutcome.kind === 'ok') delete this.resolved[ref]
    return this.removeOutcome
  }

  async describeCredential(ref: string): Promise<CredentialInfoLike | undefined> {
    return this.credentialInfo[ref]
  }

  async resolveCredential(ref: string): Promise<ResolvedCredentialLike | undefined> {
    this.calls.push(`resolve:${ref}`)
    return this.resolved[ref]
  }

  async deleteRecord(key: string): Promise<ProviderCredentialOutcome> {
    this.calls.push(`deleteRecord:${key}`)
    this.deletedRecords.push(key)
    return this.deleteRecordOutcome
  }

  async discoverModels(_ns: string, request: LlmModelDiscoveryRequestLike): Promise<ProviderDiscoveryOutcome> {
    this.calls.push('discover')
    this.discoveryRequests.push(request)
    return this.discoverOutcome
  }

  async beginAuthorization(): Promise<ProviderAuthorizationOutcome> {
    return { kind: 'unavailable', message: 'unused' }
  }
}

async function promptOf(wizard: ProviderEditWizard, host: FakeHost): Promise<WizardPrompt> {
  const prompt = await wizard.prompt(host)
  assert.ok(prompt, 'expected prompt')
  return prompt
}

async function finish(
  wizard: ProviderEditWizard,
  host: FakeHost,
  value: string | readonly string[],
): Promise<Awaited<ReturnType<ProviderEditWizard['apply']>>> {
  await promptOf(wizard, host)
  assert.equal(wizard.submit(value).ok, true)
  return wizard.apply(host)
}

test('edit menu exposes profile fields for pi-ai routes and only key actions for native routes', () => {
  assert.deepEqual(
    editMenuItems(route()).map((item) => item.id),
    ['apiKey', 'models', 'displayName', 'delete'],
  )
  assert.deepEqual(
    editMenuItems(route({ declared: true })).map((item) => item.id),
    ['apiKey', 'baseURL', 'protocol', 'models', 'displayName', 'delete'],
  )
  const reset = editMenuItems(route({ baseConfigured: true, userConfigured: false }))
  assert.equal(reset.find((item) => item.id === 'delete')?.labelKey, 'provider.edit.resetInherited')
  assert.deepEqual(
    editMenuItems(route({ settingsPath: [], apiKeyEnv: 'DEEPSEEK_API_KEY' })).map((item) => item.id),
    ['apiKey'],
  )
  assert.deepEqual(editMenuItems(route({ settingsPath: [], apiKeyEnv: undefined })), [])
})

test('keep and keepEnvironment are no-ops and never touch credentials or settings', async () => {
  const view = snapshot([route()])
  const host = new FakeHost(view)
  const keep = new ProviderEditWizard(route(), view, 'apiKey')
  const prompt = await promptOf(keep, host)
  assert.equal(prompt.kind, 'choice')
  if (prompt.kind === 'choice') assert.equal(prompt.initialId, 'keep')
  assert.deepEqual(await finish(keep, host, 'keep'), { kind: 'noop', warnings: [] })
  assert.deepEqual(host.calls, [])

  const envHost = new FakeHost(
    snapshot([route({ auth: { source: 'env', configured: true, origin: 'env', envNames: ['OPENAI_API_KEY'] } })]),
  )
  const envWizard = new ProviderEditWizard(
    route({ auth: { source: 'env', configured: true, origin: 'env' } }),
    envHost.view,
    'apiKey',
  )
  const envPrompt = await promptOf(envWizard, envHost)
  if (envPrompt.kind === 'choice') assert.equal(envPrompt.initialId, 'keepEnvironment')
  assert.equal(envWizard.submit('keepEnvironment').ok, true)
  assert.deepEqual(await envWizard.apply(envHost), { kind: 'noop', warnings: [] })
  assert.deepEqual(envHost.calls, [])
})

test('replace writes only the credential when the profile already names apiKeyEnv', async () => {
  const view = snapshot([route()])
  const host = new FakeHost(view)
  host.resolved.OPENAI_API_KEY = { value: 'sk-old', source: 'stored' }
  const wizard = new ProviderEditWizard(route(), view, 'apiKey')
  assert.equal((await promptOf(wizard, host)).id, 'keyAction')
  assert.equal(wizard.submit('replace').ok, true)
  const secret = await promptOf(wizard, host)
  assert.equal(secret.kind, 'secret')
  assert.equal(wizard.submit(' sk-new ').ok, true)
  const result = await wizard.apply(host)
  assert.deepEqual(result, { kind: 'applied', warnings: [] })
  assert.deepEqual(host.sets, [{ ref: 'OPENAI_API_KEY', value: 'sk-new' }])
  assert.equal(host.mutations.length, 0)
  assert.equal(JSON.stringify(wizard).includes('sk-new'), false)
})

test('replace on an env source warns and shared references require confirmation', async () => {
  const other = route({ route: 'other', apiKeyEnv: 'OPENAI_API_KEY' })
  const envView = snapshot([route({ auth: { source: 'env', configured: true, origin: 'env' } }), other])
  const host = new FakeHost(envView)
  host.resolved.OPENAI_API_KEY = { value: 'env-value', source: 'env' }
  const wizard = new ProviderEditWizard(envView.routes[0]!, envView, 'apiKey')
  await promptOf(wizard, host)
  assert.equal(wizard.submit('replace').ok, true)
  await promptOf(wizard, host)
  assert.equal(wizard.submit('sk-new').ok, true)
  const confirm = await promptOf(wizard, host)
  assert.equal(confirm.kind, 'choice')
  if (confirm.kind === 'choice') {
    assert.equal(confirm.id, 'sharedConfirm')
    assert.ok(String(confirm.items[0]?.descriptionParams?.routes).includes('other'))
  }
  assert.equal(wizard.submit('cancel').ok, true)
  assert.equal(wizard.isCancelled, true)
  assert.equal((await wizard.apply(host)).kind, 'noop')
  assert.deepEqual(host.sets, [])

  const confirmedHost = new FakeHost(envView)
  confirmedHost.resolved.OPENAI_API_KEY = { value: 'env-value', source: 'env' }
  const second = new ProviderEditWizard(envView.routes[0]!, envView, 'apiKey')
  await promptOf(second, confirmedHost)
  second.submit('replace')
  await promptOf(second, confirmedHost)
  second.submit('sk-new')
  await promptOf(second, confirmedHost)
  second.submit('confirm')
  const result = await second.apply(confirmedHost)
  assert.equal(result.kind, 'applied')
  if (result.kind === 'applied') {
    assert.ok(result.warnings.some((warning) => warning.key === 'provider.warning.envOverridden'))
  }
})

test('replace adds apiKeyEnv to the profile and rolls back the credential on profile failure', async () => {
  const view = snapshot([
    route({
      apiKeyEnv: undefined,
      auth: { source: 'unknown', configured: false },
    }),
  ])
  const host = new FakeHost(view, {
    credentialInfo: { OPENAI_API_KEY: { configured: false } },
  })
  host.mutateOutcome = { kind: 'refused', message: 'write failed' }
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'apiKey')
  await promptOf(wizard, host)
  wizard.submit('replace')
  await promptOf(wizard, host)
  wizard.submit('sk-new')
  const result = await wizard.apply(host)
  assert.equal(result.kind, 'refused')
  assert.deepEqual(host.sets, [{ ref: 'OPENAI_API_KEY', value: 'sk-new' }])
  assert.deepEqual(host.removes, ['OPENAI_API_KEY'])
  assert.deepEqual(host.mutations[0], {
    ns: 'llm-pi-ai',
    ops: [{ op: 'set', path: ['providers', 'openai', 'apiKeyEnv'], value: 'OPENAI_API_KEY' }],
    revision: 11,
  })

  const storedView = snapshot([
    route({
      apiKeyEnv: undefined,
      auth: { source: 'unknown', configured: false },
    }),
  ])
  const storedHost = new FakeHost(storedView, {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'stored' } },
  })
  storedHost.resolved.OPENAI_API_KEY = { value: 'sk-old', source: 'stored' }
  storedHost.mutateOutcome = { kind: 'conflict', message: 'changed' }
  const second = new ProviderEditWizard(storedView.routes[0]!, storedView, 'apiKey')
  await promptOf(second, storedHost)
  second.submit('replace')
  await promptOf(second, storedHost)
  second.submit('sk-new')
  const conflict = await second.apply(storedHost)
  assert.equal(conflict.kind, 'conflict')
  assert.deepEqual(storedHost.sets, [
    { ref: 'OPENAI_API_KEY', value: 'sk-new' },
    { ref: 'OPENAI_API_KEY', value: 'sk-old' },
  ])
  assert.deepEqual(storedHost.removes, [])

  const successHost = new FakeHost(
    snapshot([
      route({
        apiKeyEnv: undefined,
        auth: { source: 'unknown', configured: false },
      }),
    ]),
    {
      credentialInfo: { OPENAI_API_KEY: { configured: false } },
    },
  )
  const third = new ProviderEditWizard(successHost.view.routes[0]!, successHost.view, 'apiKey')
  await promptOf(third, successHost)
  third.submit('replace')
  await promptOf(third, successHost)
  third.submit('sk-new')
  assert.equal((await third.apply(successHost)).kind, 'applied')
  assert.deepEqual(successHost.mutations[0]?.ops, [
    { op: 'set', path: ['providers', 'openai', 'apiKeyEnv'], value: 'OPENAI_API_KEY' },
  ])
})

test('remove deletes only the credential and protects shared references', async () => {
  const view = snapshot([route()])
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'apiKey')
  await promptOf(wizard, host)
  wizard.submit('remove')
  assert.equal(wizard.canApply, true)
  const result = await wizard.apply(host)
  assert.deepEqual(result, { kind: 'applied', warnings: [] })
  assert.deepEqual(host.removes, ['OPENAI_API_KEY'])
  assert.equal(host.mutations.length, 0)

  const sharedView = snapshot([route(), route({ route: 'other', apiKeyEnv: 'OPENAI_API_KEY' })])
  const sharedHost = new FakeHost(sharedView)
  const shared = new ProviderEditWizard(sharedView.routes[0]!, sharedView, 'apiKey')
  const keyPrompt = await promptOf(shared, sharedHost)
  if (keyPrompt.kind === 'choice') {
    assert.equal(keyPrompt.items.find((item) => item.id === 'remove')?.disabled, true)
  }
  const blocked = shared.submit('remove')
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.equal(blocked.error.key, 'provider.error.sharedKeyRemoveBlocked')
  assert.equal((await promptOf(shared, sharedHost)).id, 'keyAction')
  assert.deepEqual(sharedHost.removes, [])
})

test('native route key edits use the explicit apiKeyEnv ref without touching profile fields', async () => {
  const native = route({
    route: 'deepseek-official',
    settingsNs: 'llm-deepseek',
    settingsPath: [],
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    auth: { source: 'api-key', configured: true, origin: 'env' },
  })
  const view = snapshot([native], {
    namespaces: [{ ns: 'llm-deepseek', value: { apiKeyEnv: 'DEEPSEEK_API_KEY' }, revision: 3 }],
  })
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(native, view, 'apiKey')
  await promptOf(wizard, host)
  wizard.submit('replace')
  await promptOf(wizard, host)
  wizard.submit('sk-native')
  assert.equal((await wizard.apply(host)).kind, 'applied')
  assert.deepEqual(host.sets, [{ ref: 'DEEPSEEK_API_KEY', value: 'sk-native' }])
  assert.equal(host.mutations.length, 0)
})

test('display name, base URL and protocol edits send targeted path operations only', async () => {
  const view = snapshot([
    route(),
    route({
      route: 'custom',
      displayName: 'Custom',
      declared: true,
      settingsPath: ['providers', 'custom'],
      api: 'openai-completions',
      baseURL: 'https://gateway.example/v1',
      apiKeyEnv: undefined,
      auth: { source: 'none', configured: true },
    }),
  ])
  const host = new FakeHost(view)
  const rename = new ProviderEditWizard(view.routes[0]!, view, 'displayName')
  const text = await promptOf(rename, host)
  assert.equal(text.kind, 'text')
  if (text.kind === 'text') assert.equal(text.initialValue, 'OpenAI')
  assert.equal(rename.submit('bad\nname').ok, false)
  assert.equal(rename.submit('Renamed').ok, true)
  assert.equal((await rename.apply(host)).kind, 'applied')
  assert.deepEqual(host.mutations[0], {
    ns: 'llm-pi-ai',
    ops: [{ op: 'set', path: ['providers', 'openai', 'displayName'], value: 'Renamed' }],
    revision: 11,
  })

  const clear = new ProviderEditWizard(view.routes[0]!, view, 'displayName')
  await promptOf(clear, host)
  clear.submit('')
  host.mutations.length = 0
  assert.equal((await clear.apply(host)).kind, 'applied')
  assert.deepEqual(host.mutations[0]?.ops, [{ op: 'unset', path: ['providers', 'openai', 'displayName'] }])

  const custom = view.routes.find((item) => item.route === 'custom')!
  const baseURL = new ProviderEditWizard(custom, view, 'baseURL')
  await promptOf(baseURL, host)
  assert.equal(baseURL.submit('file:///tmp/x').ok, false)
  assert.equal(baseURL.submit('http://gateway.example/v2').ok, true)
  host.mutations.length = 0
  const baseResult = await baseURL.apply(host)
  assert.equal(baseResult.kind, 'applied')
  if (baseResult.kind === 'applied') {
    assert.ok(baseResult.warnings.some((warning) => warning.key === 'provider.warning.insecureHttp'))
  }
  assert.deepEqual(host.mutations[0], {
    ns: 'llm-pi-ai',
    ops: [{ op: 'set', path: ['providers', 'custom', 'baseURL'], value: 'http://gateway.example/v2' }],
    revision: 11,
  })

  const protocol = new ProviderEditWizard(custom, view, 'protocol')
  const choice = await promptOf(protocol, host)
  if (choice.kind === 'choice') assert.equal(choice.initialId, 'openai-completions')
  assert.equal(protocol.submit('bad').ok, false)
  assert.equal(protocol.submit('anthropic-messages').ok, true)
  host.mutations.length = 0
  assert.equal((await protocol.apply(host)).kind, 'applied')
  assert.deepEqual(host.mutations[0]?.ops, [
    { op: 'set', path: ['providers', 'custom', 'api'], value: 'anthropic-messages' },
  ])

  const invalid = new ProviderEditWizard(view.routes[0]!, view, 'baseURL')
  await promptOf(invalid, host)
  invalid.submit('https://example.com')
  assert.equal((await invalid.apply(host)).kind, 'refused')
})

test('models edit preserves unknown entry fields and unsets a full catalog selection', async () => {
  const view = snapshot([
    route(),
    route({
      route: 'custom',
      declared: true,
      settingsPath: ['providers', 'custom'],
      api: 'openai-completions',
      baseURL: 'https://gateway.example/v1',
      apiKeyEnv: undefined,
      auth: { source: 'none', configured: true },
    }),
  ])
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'models')
  assert.equal((await promptOf(wizard, host)).id, 'discovery')
  assert.equal(wizard.submit('discover').ok, true)
  assert.equal((await promptOf(wizard, host)).kind, 'discover')
  assert.equal((await wizard.discover(host)).ok, true)
  const select = await promptOf(wizard, host)
  assert.equal(select.kind, 'multiSelect')
  if (select.kind === 'multiSelect') assert.deepEqual(select.selected, ['a', 'b'])
  assert.equal(wizard.submit(['a', 'c']).ok, true)
  assert.equal((await wizard.apply(host)).kind, 'applied')
  assert.deepEqual(host.mutations[0], {
    ns: 'llm-pi-ai',
    ops: [
      {
        op: 'set',
        path: ['providers', 'openai', 'models'],
        value: [{ id: 'a', contextWindow: 100, unknownField: true }, { id: 'c' }],
      },
    ],
    revision: 11,
  })
  assert.equal(host.discoveryRequests[0]?.provider, 'openai')
  assert.equal(host.discoveryRequests[0]?.baseURL, 'https://api.openai.com/v1')

  const fullHost = new FakeHost(view)
  const full = new ProviderEditWizard(view.routes[0]!, view, 'models')
  await promptOf(full, fullHost)
  full.submit('discover')
  await promptOf(full, fullHost)
  await full.discover(fullHost)
  const fullSelect = await promptOf(full, fullHost)
  assert.equal(fullSelect.kind, 'multiSelect')
  assert.equal(full.submit(['a', 'b', 'c']).ok, true)
  assert.equal((await full.apply(fullHost)).kind, 'applied')
  assert.deepEqual(fullHost.mutations[0]?.ops, [{ op: 'unset', path: ['providers', 'openai', 'models'] }])

  const custom = view.routes.find((item) => item.route === 'custom')!
  const customHost = new FakeHost(view)
  customHost.discoverOutcome = { kind: 'found', models: [] }
  const customWizard = new ProviderEditWizard(custom, view, 'models')
  await promptOf(customWizard, customHost)
  customWizard.submit('discover')
  await promptOf(customWizard, customHost)
  const discovery = await customWizard.discover(customHost)
  assert.equal(discovery.ok, false)
  const manual = await promptOf(customWizard, customHost)
  assert.equal(manual.kind, 'text')
  if (manual.kind === 'text') assert.equal(manual.notice?.key, 'provider.error.discoveryEmpty')
  assert.equal(customWizard.submit('m1,,m2').ok, false)
  assert.equal(customWizard.submit('m1, m2').ok, true)
  assert.equal((await customWizard.apply(customHost)).kind, 'applied')
  assert.deepEqual(customHost.mutations[0]?.ops, [
    {
      op: 'set',
      path: ['providers', 'custom', 'models'],
      value: [{ id: 'm1', compat: { keep: true } }, { id: 'm2' }],
    },
  ])
})

test('delete asks for credential cleanup, defaults to keeping keys and writes profile first', async () => {
  const view = snapshot([route()], {
    flows: [
      {
        key: 'llm-pi-ai/openai',
        label: 'OpenAI',
        methods: [{ id: 'oauth', label: 'Sign in' }],
        inFlight: false,
        configured: true,
        kind: 'grant',
        route: 'openai',
      },
    ],
  })
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'delete')
  const confirm = await promptOf(wizard, host)
  assert.equal(confirm.kind, 'choice')
  if (confirm.kind === 'choice') assert.equal(confirm.id, 'deleteConfirm')
  assert.equal(wizard.submit('confirm').ok, true)
  const cleanup = await promptOf(wizard, host)
  assert.equal(cleanup.kind, 'choice')
  if (cleanup.kind === 'choice') {
    assert.equal(cleanup.initialId, 'keep')
    assert.deepEqual(
      cleanup.items.map((item) => item.id),
      ['keep', 'removeKey', 'removeRecord', 'removeKeyAndRecord'],
    )
  }
  assert.equal(wizard.submit('keep').ok, true)
  const result = await wizard.apply(host)
  assert.deepEqual(result, { kind: 'applied', warnings: [] })
  assert.deepEqual(host.mutations[0], {
    ns: 'llm-pi-ai',
    ops: [{ op: 'unset', path: ['providers', 'openai'] }],
    revision: 11,
  })
  assert.deepEqual(host.removes, [])
  assert.deepEqual(host.deletedRecords, [])

  const removeHost = new FakeHost(view)
  const removing = new ProviderEditWizard(view.routes[0]!, view, 'delete')
  await promptOf(removing, removeHost)
  removing.submit('confirm')
  await promptOf(removing, removeHost)
  removing.submit('removeKeyAndRecord')
  removeHost.mutations.length = 0
  assert.equal((await removing.apply(removeHost)).kind, 'applied')
  assert.deepEqual(
    removeHost.calls.filter(
      (call) => call === 'mutate' || call.startsWith('remove:') || call.startsWith('deleteRecord:'),
    ),
    ['mutate', 'remove:OPENAI_API_KEY', 'deleteRecord:llm-pi-ai/openai'],
  )

  const failHost = new FakeHost(view)
  failHost.removeOutcome = { kind: 'refused', message: 'unset refused api_key=sk-secret-9999' }
  failHost.deleteRecordOutcome = { kind: 'refused', message: 'delete refused' }
  const failing = new ProviderEditWizard(view.routes[0]!, view, 'delete')
  await promptOf(failing, failHost)
  failing.submit('confirm')
  await promptOf(failing, failHost)
  failing.submit('removeKeyAndRecord')
  const partial = await failing.apply(failHost)
  assert.equal(partial.kind, 'applied')
  if (partial.kind === 'applied') {
    assert.equal(
      partial.warnings.filter((warning) => warning.key === 'provider.warning.credentialCleanupFailed').length,
      2,
    )
    assert.equal(JSON.stringify(partial).includes('sk-secret'), false)
  }
})

test('delete stops before credential cleanup when the profile write fails', async () => {
  const view = snapshot([route()])
  const host = new FakeHost(view)
  host.mutateOutcome = { kind: 'conflict', message: 'changed elsewhere' }
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'delete')
  await promptOf(wizard, host)
  wizard.submit('confirm')
  await promptOf(wizard, host)
  wizard.submit('removeKey')
  const result = await wizard.apply(host)
  assert.equal(result.kind, 'conflict')
  assert.deepEqual(host.removes, [])
  assert.equal(host.calls.includes('mutate'), true)
  assert.equal(
    host.calls.some((call) => call.startsWith('remove:')),
    false,
  )
})

test('shared references on delete require confirmation before any cleanup', async () => {
  const view = snapshot([route(), route({ route: 'other', apiKeyEnv: 'OPENAI_API_KEY' })])
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'delete')
  await promptOf(wizard, host)
  wizard.submit('confirm')
  await promptOf(wizard, host)
  wizard.submit('removeKey')
  const shared = await promptOf(wizard, host)
  assert.equal(shared.kind, 'choice')
  if (shared.kind === 'choice') assert.equal(shared.id, 'sharedConfirm')
  assert.equal(wizard.submit('cancel').ok, true)
  assert.equal((await wizard.apply(host)).kind, 'noop')
  assert.deepEqual(host.mutations, [])
})

test('reset to inherited unsets the user layer, keeps base active and skips credential cleanup', async () => {
  const baseRoute = route({ baseConfigured: true, userConfigured: false })
  const view = snapshot([baseRoute])
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(baseRoute, view, 'delete')
  const confirm = await promptOf(wizard, host)
  if (confirm.kind === 'choice') {
    assert.equal(confirm.titleKey, 'provider.edit.resetTitle')
  }
  assert.equal(wizard.submit('confirm').ok, true)
  assert.equal(wizard.canApply, true)
  const next = await wizard.prompt(host)
  assert.equal(next, undefined)
  const result = await wizard.apply(host)
  assert.deepEqual(result, { kind: 'applied', warnings: [] })
  assert.deepEqual(host.mutations[0]?.ops, [{ op: 'unset', path: ['providers', 'openai'] }])
  assert.deepEqual(host.removes, [])
})

test('edit apply refuses read-only settings and invalid step answers', async () => {
  const readOnlyView = snapshot([route()], { writable: false })
  const readOnlyHost = new FakeHost(readOnlyView)
  const wizard = new ProviderEditWizard(readOnlyView.routes[0]!, readOnlyView, 'displayName')
  await promptOf(wizard, readOnlyHost)
  wizard.submit('New name')
  const refused = await wizard.apply(readOnlyHost)
  assert.equal(refused.kind, 'refused')
  if (refused.kind === 'refused') assert.equal(refused.error.key, 'provider.error.readOnly')

  const noSettings = snapshot([route()], {
    capabilities: {
      llm: true,
      settings: false,
      credentials: true,
      authorization: false,
      deepseekAccount: false,
      discovery: false,
    },
  })
  const host = new FakeHost(noSettings)
  const second = new ProviderEditWizard(noSettings.routes[0]!, noSettings, 'displayName')
  await promptOf(second, host)
  second.submit('New name')
  const unavailable = await second.apply(host)
  assert.equal(unavailable.kind, 'unavailable')

  const third = new ProviderEditWizard(noSettings.routes[0]!, noSettings, 'displayName')
  const early = await third.apply(host)
  assert.equal(early.kind, 'refused')
  assert.equal(third.submit('x').ok, true)
  assert.equal(third.submit('y').ok, false)
})

test('edit key failures and shared-confirm cancellation drop the secret draft', async () => {
  const view = snapshot([
    route({ auth: { source: 'env', configured: true, origin: 'env' } }),
    route({ route: 'other', apiKeyEnv: 'OPENAI_API_KEY' }),
  ])
  const host = new FakeHost(view, {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'env' } },
    resolved: { OPENAI_API_KEY: { value: 'env-value', source: 'env' } },
  })
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'apiKey')
  await promptOf(wizard, host)
  wizard.submit('replace')
  await promptOf(wizard, host)
  wizard.submit('sk-cancel-secret')
  await promptOf(wizard, host)
  assert.equal(wizard.submit('cancel').ok, true)
  assert.equal(JSON.stringify(wizard).includes('sk-cancel-secret'), false)
  assert.deepEqual(host.sets, [])

  const failingHost = new FakeHost(
    snapshot([route({ apiKeyEnv: undefined, auth: { source: 'unknown', configured: false } })]),
    {
      credentialInfo: { OPENAI_API_KEY: { configured: false } },
    },
  )
  failingHost.setOutcome = { kind: 'refused', message: 'set rejected' }
  const failing = new ProviderEditWizard(failingHost.view.routes[0]!, failingHost.view, 'apiKey')
  await promptOf(failing, failingHost)
  failing.submit('replace')
  await promptOf(failing, failingHost)
  failing.submit('sk-fail-secret')
  const result = await failing.apply(failingHost)
  assert.equal(result.kind, 'refused')
  assert.equal(JSON.stringify(failing).includes('sk-fail-secret'), false)
  assert.equal(JSON.stringify(result).includes('sk-fail-secret'), false)
})

test('replacing an unreadable existing key on a profile without apiKeyEnv does not delete it', async () => {
  const view = snapshot([
    route({ apiKeyEnv: undefined, auth: { source: 'api-key', configured: true, origin: 'stored' } }),
  ])
  const host = new FakeHost(view, {
    credentialInfo: { OPENAI_API_KEY: { configured: true, source: 'stored' } },
  })
  host.mutateOutcome = { kind: 'refused', message: 'write failed' }
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'apiKey')
  await promptOf(wizard, host)
  wizard.submit('replace')
  await promptOf(wizard, host)
  wizard.submit('sk-new')
  const result = await wizard.apply(host)
  assert.equal(result.kind, 'refused')
  if (result.kind === 'refused') {
    assert.ok(result.warnings.some((warning) => warning.key === 'provider.warning.keyMayHaveChanged'))
  }
  assert.deepEqual(host.removes, [])
})

test('editing a base URL prefills the raw endpoint including its query string', async () => {
  const endpoint = 'https://gateway.example/v1?api-version=2024-01-01&tenant=acme'
  const custom = route({
    route: 'custom',
    displayName: 'Custom',
    declared: true,
    settingsPath: ['providers', 'custom'],
    api: 'openai-completions',
    baseURL: endpoint,
    apiKeyEnv: undefined,
    auth: { source: 'none', configured: true },
  })
  const view = snapshot([custom])
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(custom, view, 'baseURL')
  const prompt = await promptOf(wizard, host)
  assert.equal(prompt.kind, 'text')
  if (prompt.kind === 'text') assert.equal(prompt.initialValue, endpoint)
  assert.equal(wizard.submit(endpoint).ok, true)
  assert.equal((await wizard.apply(host)).kind, 'applied')
  assert.deepEqual(host.mutations[0]?.ops, [{ op: 'set', path: ['providers', 'custom', 'baseURL'], value: endpoint }])
})

test('deleting a route removes every credential record for all of its flows', async () => {
  const makeFlow = (key: string, routeId: string): ProviderSnapshot['flows'][number] => ({
    key,
    label: routeId,
    methods: [{ id: 'oauth', label: 'Sign in' }],
    inFlight: false,
    configured: true,
    route: routeId,
  })
  const openaiFlows = [makeFlow('llm-pi-ai/openai', 'openai'), makeFlow('llm-pi-ai/openai-device', 'openai')]
  const otherFlow = makeFlow('llm-pi-ai/other', 'other')
  const view = snapshot([route()], { flows: [...openaiFlows, otherFlow] })
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'delete')
  await promptOf(wizard, host)
  assert.equal(wizard.submit('confirm').ok, true)
  const cleanup = await promptOf(wizard, host)
  assert.equal(cleanup.kind, 'choice')
  if (cleanup.kind === 'choice') {
    assert.ok(cleanup.items.some((item) => item.id === 'removeRecord'))
  }
  assert.equal(wizard.submit('removeRecord').ok, true)
  const result = await wizard.apply(host)
  assert.equal(result.kind, 'applied')
  assert.deepEqual(host.deletedRecords, ['llm-pi-ai/openai', 'llm-pi-ai/openai-device'])
})

test('edit discovery on a no-auth route omits credentialRef', async () => {
  const local = route({
    route: 'local',
    displayName: 'Local',
    declared: true,
    settingsPath: ['providers', 'local'],
    api: 'openai-completions',
    baseURL: 'https://gateway.example/v1',
    apiKeyEnv: undefined,
    auth: { source: 'none', configured: true },
  })
  const view = snapshot([local])
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(local, view, 'models')
  assert.equal((await promptOf(wizard, host)).id, 'discovery')
  assert.equal(wizard.submit('discover').ok, true)
  assert.equal((await promptOf(wizard, host)).kind, 'discover')
  assert.equal((await wizard.discover(host)).ok, true)
  assert.equal(host.discoveryRequests[0]?.provider, 'local')
  assert.equal('credentialRef' in (host.discoveryRequests[0] ?? {}), false)
})

test('edit apply forwards the abort signal and skips writes when cancelled first', async () => {
  const view = snapshot([route()])
  const host = new FakeHost(view)
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'displayName')
  await promptOf(wizard, host)
  assert.equal(wizard.submit('Renamed').ok, true)
  const controller = new AbortController()
  controller.abort()
  const result = await wizard.apply(host, controller.signal)
  assert.equal(result.kind, 'refused')
  assert.equal(host.applySignals.at(-1), controller.signal)
  assert.deepEqual(host.mutations, [])
})
