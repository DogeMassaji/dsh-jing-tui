import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { createDshProviderAdminHost } from '../src/adapters/dsh/provider/admin.js'
import type {
  AuthorizationFlowLike,
  AuthorizationLike,
  CredentialsLike,
  DeepSeekAccountLike,
  LlmLike,
  SettingsLike,
  SettingsNamespaceLike,
} from '../src/core/ports/services.js'
import {
  deriveKeyRef,
  flowRouteId,
  mergeProviderSnapshot,
  type ProviderSnapshot,
  providerCapabilities,
  redactSecretText,
  sharedKeyRefRoutes,
} from '../src/core/provider/admin.js'
import type { ProviderGateway } from '../src/core/provider/plan.js'

function namespace(view: {
  ns: string
  value?: unknown
  base?: unknown
  user?: unknown
  revision?: number
}): SettingsNamespaceLike {
  return {
    ns: view.ns,
    value: view.value ?? {},
    ...(view.base === undefined ? {} : { base: view.base }),
    ...(view.user === undefined ? {} : { user: view.user }),
    revision: view.revision ?? 1,
  }
}

test('derives conventional credential references and flow route ids', () => {
  assert.equal(deriveKeyRef('minimax-cn'), 'MINIMAX_CN_API_KEY')
  assert.equal(deriveKeyRef('my_gateway'), 'MY_GATEWAY_API_KEY')
  assert.equal(flowRouteId('llm-pi-ai/openai-codex'), 'openai-codex')
  assert.equal(flowRouteId('broken'), undefined)
  assert.equal(flowRouteId('/x'), undefined)
  assert.equal(flowRouteId('a/b/c'), undefined)
})

test('redacts credential assignments, bearer tokens, common secrets and explicit copies', () => {
  assert.equal(redactSecretText('api_key: sk-secret'), 'api_key: [redacted]')
  assert.equal(redactSecretText('Authorization=Bearer abc.def'), 'Authorization=[redacted]')
  assert.equal(redactSecretText('failed with sk-live-1234567890'), 'failed with [redacted]')
  assert.equal(redactSecretText('Bearer abc.def failed'), 'Bearer [redacted] failed')
  assert.equal(redactSecretText('token is my-secret-value', ['my-secret-value']), 'token is [redacted]')
  assert.equal(redactSecretText('ordinary line'), 'ordinary line')

  assert.equal(redactSecretText('{"api_key":"json-secret","model":"m"}'), '{"api_key":[redacted],"model":"m"}')
  assert.equal(redactSecretText("client_secret='quoted secret'"), 'client_secret=[redacted]')
  assert.equal(redactSecretText('Basic dXNlcjpwYXNz rejected'), 'Basic [redacted] rejected')
  assert.equal(redactSecretText('Token tok-123 failed'), 'Token [redacted] failed')
  assert.equal(redactSecretText('Authorization: Basic dXNlcjpwYXNz'), 'Authorization: [redacted]')
  assert.equal(redactSecretText('Authorization: Token tok-1234'), 'Authorization: [redacted]')
  assert.equal(redactSecretText('authorization: basic dXNlcjpwYXNz'), 'authorization: [redacted]')
  assert.equal(redactSecretText('authorization: token tok-1234'), 'authorization: [redacted]')
  assert.equal(
    redactSecretText('fetch https://alice:hunter2@example.com/path failed'),
    'fetch https://[redacted]@example.com/path failed',
  )
  assert.equal(
    redactSecretText('GET https://x.test/v1?api_key=qsecret&model=m'),
    'GET https://x.test/v1?api_key=[redacted]&model=m',
  )
  assert.equal(redactSecretText('leaked ghp_abcdefghijklmnop failed'), 'leaked [redacted] failed')
  assert.equal(redactSecretText('leaked xoxb-1234567890-abcdef failed'), 'leaked [redacted] failed')
})

test('merges directory, active routes, profiles, credentials and flows without duplicates', () => {
  const snapshot = mergeProviderSnapshot({
    registered: [
      { id: 'openai', name: 'OpenAI' },
      { id: 'active-only', name: 'Active only' },
    ],
    directory: [
      {
        provider: 'openai',
        displayName: 'OpenAI',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'openai'],
        nativeAuth: { env: ['OPENAI_API_KEY'], oauth: true },
      },
      {
        provider: 'anthropic',
        displayName: 'Anthropic',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'anthropic'],
      },
      {
        provider: 'custom',
        displayName: 'Custom',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'custom'],
        declared: true,
        error: 'bad key api_key=sk-secret-1234',
      },
    ],
    namespaces: [
      namespace({
        ns: 'llm-pi-ai',
        value: {
          providers: {
            openai: { apiKeyEnv: 'OPENAI_API_KEY' },
            custom: {
              displayName: 'Custom',
              apiKeyEnv: 'CUSTOM_API_KEY',
              baseURL: 'https://gateway.example/v1',
              api: 'openai-completions',
            },
          },
        },
        base: { providers: { openai: { apiKeyEnv: 'OPENAI_API_KEY' } } },
        user: {
          providers: { openai: { apiKeyEnv: 'OPENAI_API_KEY' }, custom: { baseURL: 'https://gateway.example/v1' } },
        },
        revision: 4,
      }),
    ],
    writable: true,
    capabilities: {
      llm: true,
      settings: true,
      credentials: true,
      authorization: true,
      deepseekAccount: false,
      discovery: true,
    },
    credentialInfo: {
      OPENAI_API_KEY: { configured: true, source: 'env', masked: 'sk-...abcd' },
      CUSTOM_API_KEY: { configured: true, source: 'stored' },
      ACTIVE_ONLY_API_KEY: { configured: false },
    },
    flows: [
      {
        key: 'llm-pi-ai/openai-codex',
        label: 'ChatGPT',
        methods: [{ id: 'oauth', label: 'Sign in' }],
        inFlight: false,
      },
    ],
    recordInfo: { 'llm-pi-ai/openai-codex': { configured: true, kind: 'grant' } },
    account: { status: 'signed-out' },
    currentRoute: 'openai',
    defaultRoute: 'custom',
  })

  assert.deepEqual(
    snapshot.routes.map((route) => route.route),
    ['openai', 'anthropic', 'custom', 'active-only'],
  )
  const openai = snapshot.routes[0]
  assert.ok(openai)
  assert.equal(openai.active, true)
  assert.equal(openai.configurable, true)
  assert.equal(openai.auth.source, 'env')
  assert.equal(openai.auth.configured, true)
  assert.equal(openai.auth.origin, 'env')
  assert.deepEqual(openai.auth.envNames, ['OPENAI_API_KEY'])
  assert.equal(openai.current, true)
  assert.equal(openai.default, false)
  assert.equal(openai.baseConfigured, true)
  assert.equal(openai.userConfigured, true)

  const anthropic = snapshot.routes[1]
  assert.ok(anthropic)
  assert.equal(anthropic.active, false)
  assert.equal(anthropic.configured, false)
  assert.equal(anthropic.auth.configured, false)

  const custom = snapshot.routes[2]
  assert.ok(custom)
  assert.equal(custom.declared, true)
  assert.equal(custom.default, true)
  assert.equal(custom.auth.source, 'api-key')
  assert.equal(custom.auth.configured, true)
  assert.equal(custom.error?.includes('sk-secret'), false)
  assert.match(custom.error ?? '', /\[redacted\]/u)

  const activeOnly = snapshot.routes[3]
  assert.ok(activeOnly)
  assert.equal(activeOnly.configurable, false)
  assert.equal(activeOnly.active, true)

  assert.equal(snapshot.namespaces[0]?.revision, 4)
  assert.equal(snapshot.flows[0]?.route, 'openai-codex')
  assert.equal(snapshot.flows[0]?.configured, true)
  assert.deepEqual(snapshot.account, { status: 'signed-out' })
})

test('treats .env sources as environment credentials, falls back to native env for unconfigured flows and projects DeepSeek account state', () => {
  const snapshot = mergeProviderSnapshot({
    registered: [],
    directory: [
      {
        provider: 'openai',
        displayName: 'OpenAI',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'openai'],
        nativeAuth: { env: [], oauth: true },
      },
      {
        provider: 'codex',
        displayName: 'Codex',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'codex'],
        nativeAuth: { env: ['AWS_PROFILE'], oauth: true },
      },
      {
        provider: 'deepseek-account',
        displayName: 'DeepSeek account',
        settingsNs: 'llm-deepseek-account',
        settingsPath: [],
      },
    ],
    namespaces: [
      namespace({
        ns: 'llm-pi-ai',
        value: {
          providers: {
            openai: { apiKeyEnv: 'OPENAI_API_KEY' },
            codex: {},
          },
        },
      }),
    ],
    writable: true,
    capabilities: {
      llm: true,
      settings: true,
      credentials: true,
      authorization: true,
      deepseekAccount: true,
      discovery: true,
    },
    credentialInfo: {
      OPENAI_API_KEY: { configured: true, source: 'project-env' },
      AWS_PROFILE: { configured: true, source: 'env' },
    },
    flows: [
      { key: 'llm-pi-ai/codex', label: 'Codex', methods: [{ id: 'oauth', label: 'Sign in' }], inFlight: false },
      {
        key: 'deepseek-account-platform/default',
        label: 'DeepSeek',
        methods: [{ id: 'browser', label: 'DeepSeek' }],
        inFlight: false,
      },
    ],
    recordInfo: {
      'llm-pi-ai/codex': { configured: false },
      'deepseek-account-platform/default': { configured: true },
    },
    account: { status: 'credential-stored' },
  })

  const openai = snapshot.routes.find((route) => route.route === 'openai')
  assert.equal(openai?.auth.source, 'env')
  assert.equal(openai?.auth.configured, true)
  assert.equal(openai?.auth.origin, 'project-env')
  const codex = snapshot.routes.find((route) => route.route === 'codex')
  assert.equal(codex?.auth.source, 'env')
  assert.equal(codex?.auth.configured, true)
  assert.deepEqual(codex?.auth.envNames, ['AWS_PROFILE'])
  const account = snapshot.routes.find((route) => route.route === 'deepseek-account')
  assert.equal(account?.account, true)
  assert.equal(account?.auth.source, 'account')
  assert.equal(account?.auth.configured, true)
  const accountFlow = snapshot.flows.find((flow) => flow.key === 'deepseek-account-platform/default')
  assert.equal(accountFlow?.account, true)
  assert.equal(snapshot.flows.find((flow) => flow.key === 'llm-pi-ai/codex')?.account, undefined)
})

test('projects signed-in accounts, missing keys, native env and custom no-auth routes', () => {
  const snapshot = mergeProviderSnapshot({
    registered: [],
    directory: [
      {
        provider: 'codex',
        displayName: 'Codex',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'codex'],
        declared: false,
        nativeAuth: { env: [], oauth: true },
      },
      {
        provider: 'native',
        displayName: 'Native',
        settingsNs: 'llm-deepseek',
        settingsPath: [],
        nativeAuth: { env: ['DEEPSEEK_API_KEY'], oauth: false },
      },
      {
        provider: 'local',
        displayName: 'Local',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'local'],
        declared: true,
      },
    ],
    namespaces: [
      namespace({
        ns: 'llm-pi-ai',
        value: { providers: { local: { api: 'openai-completions', baseURL: 'http://localhost:1234/v1' } } },
      }),
      namespace({ ns: 'llm-deepseek', value: {} }),
    ],
    writable: true,
    capabilities: {
      llm: true,
      settings: true,
      credentials: true,
      authorization: true,
      deepseekAccount: false,
      discovery: true,
    },
    credentialInfo: {
      CODEX_API_KEY: { configured: false },
      DEEPSEEK_API_KEY: { configured: false },
    },
    flows: [{ key: 'llm-pi-ai/codex', label: 'Codex', methods: [{ id: 'oauth', label: 'Sign in' }], inFlight: false }],
    recordInfo: { 'llm-pi-ai/codex': { configured: true, kind: 'grant' } },
  })

  const codex = snapshot.routes.find((route) => route.route === 'codex')
  assert.equal(codex?.auth.source, 'account')
  assert.equal(codex?.auth.configured, true)
  assert.equal(codex?.auth.recordKey, 'llm-pi-ai/codex')

  const native = snapshot.routes.find((route) => route.route === 'native')
  assert.equal(native?.auth.source, 'env')
  assert.equal(native?.auth.configured, false)
  assert.deepEqual(native?.auth.envNames, ['DEEPSEEK_API_KEY'])

  const local = snapshot.routes.find((route) => route.route === 'local')
  assert.equal(local?.auth.source, 'none')
  assert.equal(local?.auth.configured, true)
})

test('shares credential references across routes without guessing secrets', () => {
  const snapshot: ProviderSnapshot = {
    routes: [
      {
        route: 'a',
        displayName: 'A',
        active: true,
        configurable: true,
        declared: false,
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'a'],
        configured: true,
        userConfigured: true,
        baseConfigured: false,
        apiKeyEnv: 'SHARED_API_KEY',
        auth: { source: 'api-key', configured: true },
        current: false,
        default: false,
      },
      {
        route: 'b',
        displayName: 'B',
        active: true,
        configurable: true,
        declared: false,
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'b'],
        configured: true,
        userConfigured: true,
        baseConfigured: false,
        apiKeyEnv: 'SHARED_API_KEY',
        auth: { source: 'api-key', configured: true },
        current: false,
        default: false,
      },
    ],
    namespaces: [],
    flows: [],
    writable: true,
    capabilities: {
      llm: true,
      settings: true,
      credentials: true,
      authorization: false,
      deepseekAccount: false,
      discovery: false,
    },
  }
  assert.deepEqual(
    sharedKeyRefRoutes(snapshot, 'SHARED_API_KEY', 'a').map((route) => route.route),
    ['b'],
  )
  assert.deepEqual(
    sharedKeyRefRoutes(snapshot, 'SHARED_API_KEY', 'b').map((route) => route.route),
    ['a'],
  )
  assert.deepEqual(sharedKeyRefRoutes(snapshot, 'OTHER', 'a'), [])
})

function fakeContext(host: Record<string, unknown>): Context {
  return {
    get: (name: string) => host[name],
    on: (name: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(name) ?? new Set()
      const wrapped = (...args: unknown[]) => listener(...args)
      list.add(wrapped)
      listeners.set(name, list)
      return () => {
        list.delete(wrapped)
      }
    },
  } as unknown as Context
}

const listeners = new Map<string, Set<(...args: unknown[]) => void>>()

test('real host reports capabilities, absent services and late-initialized data', async () => {
  listeners.clear()
  const host: Record<string, unknown> = {}
  const admin = createDshProviderAdminHost(fakeContext(host))
  const absent = await admin.snapshot()
  assert.equal(absent.writable, false)
  assert.deepEqual(absent.capabilities, {
    llm: false,
    settings: false,
    credentials: false,
    authorization: false,
    deepseekAccount: false,
    discovery: false,
  })
  assert.deepEqual(absent.routes, [])
  assert.equal(
    (
      await admin.applyPlan({
        kind: 'edit',
        settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['x'], value: 1 }] },
      })
    ).kind,
    'unavailable',
  )
  assert.equal(
    (
      await admin.applyPlan({
        kind: 'edit',
        beforeSettings: [{ op: 'ensure', ref: 'X_API_KEY', value: 'x', shared: false }],
      })
    ).kind,
    'unavailable',
  )
  assert.equal((await admin.discoverModels('llm-pi-ai', { baseURL: 'https://x' })).kind, 'unavailable')
  assert.equal(
    (
      await admin.beginAuthorization({
        key: 'llm-pi-ai/x',
        interaction: { notify: () => {}, prompt: async () => '' },
      })
    ).kind,
    'unavailable',
  )

  host.llm = {
    listProviders: () => [{ id: 'p1', name: 'P1' }],
    listConfigurableProviders: () => [
      { provider: 'p1', displayName: 'P1', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'p1'] },
    ],
    listModels: async () => [],
    resolveModelInfo: async (provider: string, model: string) => ({ provider, id: model, name: model }),
    discoverModels: async () => [{ id: 'm1', name: 'Model one' }],
  } satisfies LlmLike
  host.settings = {
    writable: true,
    describe: () => [namespace({ ns: 'llm-pi-ai', value: { providers: { p1: {} } }, revision: 2 })],
    mutate: async () => {},
  } satisfies SettingsLike
  host.credentials = {
    describe: async (ref: string) => ({ configured: ref === 'P1_API_KEY', source: 'stored' }),
    set: async () => {},
    unset: async () => {},
    resolve: async () => ({ value: 'old', source: 'stored' }),
    describeRecord: async () => ({ configured: false }),
    deleteRecord: async () => {},
  } satisfies CredentialsLike

  const live = await admin.snapshot({ currentRoute: 'p1' })
  assert.equal(live.writable, true)
  assert.equal(live.capabilities.discovery, true)
  assert.equal(live.routes.length, 1)
  assert.equal(live.routes[0]?.auth.source, 'api-key')
  assert.equal(live.routes[0]?.auth.configured, true)
  assert.equal(live.routes[0]?.current, true)
  const discovery = await admin.discoverModels('llm-pi-ai', { baseURL: 'https://x', credentialRef: 'P1_API_KEY' })
  assert.equal(discovery.kind, 'found')
})

test('real host classifies writes, redacts errors and forwards authorization/account seams', async () => {
  listeners.clear()
  const host: Record<string, unknown> = {}
  const guard = new Error('api_key=sk-secret-9999')
  let writable = true
  let mutateError: unknown
  const mutations: Array<readonly unknown[]> = []
  host.settings = {
    get writable() {
      return writable
    },
    describe: () => [namespace({ ns: 'llm-pi-ai', value: { providers: {} }, revision: 1 })],
    mutate: async (_ns: string, ops: readonly unknown[]) => {
      if (mutateError !== undefined) throw mutateError
      mutations.push(ops)
    },
  } satisfies SettingsLike
  const values: Array<{ ref: string; value: string }> = []
  const removed: string[] = []
  const recordsDeleted: string[] = []
  let credentialError: unknown
  host.credentials = {
    describe: async () => ({ configured: false }),
    set: async (ref: string, value: string) => {
      if (credentialError !== undefined) throw credentialError
      values.push({ ref, value })
    },
    unset: async (ref: string) => {
      removed.push(ref)
    },
    resolve: async () => undefined,
    describeRecord: async () => ({ configured: true, kind: 'grant' }),
    deleteRecord: async (key: string) => {
      recordsDeleted.push(key)
    },
  } satisfies CredentialsLike
  let authorizationCancel: string | undefined
  let beginResult: 'authorized' | 'cancelled' = 'authorized'
  host.authorization = {
    list: () => [
      {
        key: 'llm-pi-ai/codex',
        label: 'Codex',
        methods: [{ id: 'oauth', label: 'Sign in' }],
        inFlight: false,
      } satisfies AuthorizationFlowLike,
    ],
    begin: async () => ({ status: beginResult }),
    cancel: (key: string) => {
      authorizationCancel = key
    },
  } satisfies AuthorizationLike
  host.deepseekAccount = {
    getState: async () => ({ status: 'credential-stored' }),
    signOut: async () => {},
  } satisfies DeepSeekAccountLike

  const admin: ProviderGateway = createDshProviderAdminHost(fakeContext(host))
  const before = await admin.snapshot()
  assert.equal(before.flows[0]?.configured, true)
  assert.deepEqual(before.account, { status: 'credential-stored' })

  const settingsOp = [{ op: 'set' as const, path: ['providers', 'p'], value: {} }]
  assert.equal(
    (await admin.applyPlan({ kind: 'edit', settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: settingsOp } })).kind,
    'applied',
  )
  assert.deepEqual(mutations[0], settingsOp)

  mutateError = Object.assign(new Error('conflict api_key=sk-secret-9999'), { code: 'SETTINGS_CONFLICT' })
  const conflict = await admin.applyPlan({
    kind: 'edit',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: settingsOp },
  })
  assert.equal(conflict.kind, 'conflict')
  assert.equal(conflict.detail?.includes('sk-secret'), false)
  assert.match(conflict.detail ?? '', /\[redacted\]/u)
  mutateError = guard
  assert.equal(
    (
      await admin.applyPlan({
        kind: 'edit',
        settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: settingsOp },
      })
    ).kind,
    'refused',
  )
  writable = false
  assert.equal(
    (
      await admin.applyPlan({
        kind: 'edit',
        settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: settingsOp },
      })
    ).kind,
    'refused',
  )
  writable = true
  mutateError = undefined

  credentialError = new Error('rejected sk-secret-9999 and secret-value')
  const setFailed = await admin.applyPlan({
    kind: 'edit',
    beforeSettings: [{ op: 'ensure', ref: 'P_API_KEY', value: 'secret-value', shared: false }],
  })
  assert.equal(setFailed.kind, 'refused')
  assert.equal(setFailed.detail?.includes('secret-value'), false)
  assert.equal(setFailed.detail?.includes('sk-secret'), false)
  credentialError = undefined
  assert.equal(
    (
      await admin.applyPlan({
        kind: 'edit',
        beforeSettings: [{ op: 'ensure', ref: 'P_API_KEY', value: 'secret-value', shared: false }],
      })
    ).kind,
    'applied',
  )
  assert.deepEqual(values, [{ ref: 'P_API_KEY', value: 'secret-value' }])
  assert.equal(
    (
      await admin.applyPlan({
        kind: 'edit',
        beforeSettings: [{ op: 'remove', ref: 'P_API_KEY', shared: false }],
      })
    ).kind,
    'applied',
  )
  assert.deepEqual(removed, ['P_API_KEY'])
  assert.equal(
    (
      await admin.applyPlan({
        kind: 'delete',
        beforeSettings: [{ op: 'deleteRecord', key: 'llm-pi-ai/codex' }],
      })
    ).kind,
    'applied',
  )
  assert.deepEqual(recordsDeleted, ['llm-pi-ai/codex'])

  const interaction = { notify: () => {}, prompt: async () => '' }
  assert.deepEqual(await admin.beginAuthorization({ key: 'llm-pi-ai/codex', method: 'oauth', interaction }), {
    kind: 'authorized',
  })
  beginResult = 'cancelled'
  assert.deepEqual(await admin.beginAuthorization({ key: 'llm-pi-ai/codex', interaction }), { kind: 'cancelled' })
  admin.cancelAuthorization?.('llm-pi-ai/codex')
  assert.equal(authorizationCancel, 'llm-pi-ai/codex')
  assert.deepEqual(await admin.deepSeekSignOut?.({ version: '1', locale: 'en', timezoneOffsetSeconds: 0 }), {
    kind: 'ok',
  })
})

test('real host subscription forwards credential, authorization, settings and llm events', async () => {
  listeners.clear()
  const host: Record<string, unknown> = {}
  const admin = createDshProviderAdminHost(fakeContext(host))
  const seen: string[] = []
  const dispose = admin.subscribe?.((event) => seen.push(event))
  assert.ok(dispose)
  for (const name of [
    'credentials/reference-updated',
    'credentials/record-updated',
    'authorization/settled',
    'settings/document-updated',
    'llm/adapters-updated',
    'llm/models-updated',
    'deepseek-account/signed-out',
  ]) {
    for (const listener of listeners.get(name) ?? []) listener()
  }
  assert.deepEqual(seen, ['credentials', 'credentials', 'authorization', 'settings', 'llm', 'llm', 'credentials'])
  dispose()
  for (const listener of listeners.get('deepseek-account/signed-out') ?? []) listener()
  assert.equal(seen.length, 7)
})

test('provider capabilities reflect present seams and discovery support', () => {
  const llm: LlmLike = {
    listProviders: () => [],
    listModels: async () => [],
    resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model }),
    discoverModels: async () => [],
  }
  assert.deepEqual(providerCapabilities({ llm }), {
    llm: true,
    settings: false,
    credentials: false,
    authorization: false,
    deepseekAccount: false,
    discovery: true,
  })
})

test('credential resolution failures stay internal and distinguish missing from unavailable', async () => {
  const host: Record<string, unknown> = {}
  const admin = createDshProviderAdminHost(fakeContext(host))
  const unavailable = await admin.applyPlan({
    kind: 'add',
    beforeSettings: [{ op: 'ensure', ref: 'X_API_KEY', value: 'secret', shared: false }],
  })
  assert.equal(unavailable.kind, 'unavailable')
  assert.equal(unavailable.error?.code, 'PROVIDER_CREDENTIALS_UNAVAILABLE')

  const values: string[] = []
  host.credentials = {
    describe: async () => ({ configured: false }),
    set: async (ref: string, value: string) => {
      values.push(`${ref}=${value}`)
    },
    unset: async () => {},
    resolve: async () => undefined,
    describeRecord: async () => ({ configured: false }),
    deleteRecord: async () => {},
  } satisfies CredentialsLike
  const written = await admin.applyPlan({
    kind: 'add',
    beforeSettings: [{ op: 'ensure', ref: 'X_API_KEY', value: 'secret', shared: false }],
  })
  assert.equal(written.kind, 'applied')
  assert.deepEqual(values, ['X_API_KEY=secret'])

  host.credentials = {
    ...(host.credentials as CredentialsLike),
    resolve: async () => {
      throw new Error('vault offline api_key=sk-leak-1234')
    },
  }
  host.llm = {
    listProviders: () => [],
    listModels: async () => [],
    resolveModelInfo: async (provider: string, model: string) => ({ provider, id: model, name: model }),
    discoverModels: async () => [],
  } satisfies LlmLike
  const discovery = await admin.discoverModels('llm-pi-ai', { credentialRef: 'X_API_KEY' })
  assert.equal(discovery.kind, 'refused')
  assert.equal(discovery.error?.code, 'PROVIDER_CREDENTIAL_READ_FAILED')
  assert.equal(JSON.stringify(discovery).includes('sk-leak'), false)
  assert.match(String(discovery.detail), /\[redacted\]/u)
})

test('real host waits for an in-flight authorization to settle and bounds the wait', async () => {
  const host: Record<string, unknown> = {}
  let inFlight = true
  let release: (() => void) | undefined
  host.authorization = {
    list: () => [{ key: 'llm-pi-ai/codex', label: 'Codex', methods: [], inFlight }],
    begin: () =>
      new Promise((resolve) => {
        release = () => {
          inFlight = false
          resolve({ status: 'cancelled' })
        }
      }),
    cancel: () => {
      release?.()
    },
  } satisfies AuthorizationLike
  const admin = createDshProviderAdminHost(fakeContext(host))
  assert.equal(await admin.waitForAuthorizationSettled?.('llm-pi-ai/missing', 20), true)

  const began = admin.beginAuthorization({
    key: 'llm-pi-ai/codex',
    interaction: { notify: () => {}, prompt: async () => '' },
  })
  const waiting = admin.waitForAuthorizationSettled?.('llm-pi-ai/codex', 200)
  admin.cancelAuthorization?.('llm-pi-ai/codex')
  assert.equal(await waiting, true)
  assert.equal((await began).kind, 'cancelled')

  inFlight = true
  release = undefined
  host.authorization = {
    ...(host.authorization as AuthorizationLike),
    begin: () => new Promise(() => {}),
    cancel: () => {},
  } satisfies AuthorizationLike
  assert.equal(await admin.waitForAuthorizationSettled?.('llm-pi-ai/codex', 5), false)
})

test('real host exposes live authorization state and per-record delete outcomes', async () => {
  const host: Record<string, unknown> = {}
  let inFlight = false
  host.authorization = {
    list: () => [{ key: 'llm-pi-ai/codex', label: 'Codex', methods: [], inFlight }],
    begin: async () => ({ status: 'cancelled' }),
    cancel: () => {},
  } satisfies AuthorizationLike
  const admin = createDshProviderAdminHost(fakeContext(host))
  assert.deepEqual(await admin.listAuthorizationFlows?.(), [{ key: 'llm-pi-ai/codex', inFlight: false }])
  inFlight = true
  assert.deepEqual(await admin.listAuthorizationFlows?.(), [{ key: 'llm-pi-ai/codex', inFlight: true }])

  const noCredentials = await admin.deleteCredentialRecords?.(['a/b', 'c/d'])
  assert.deepEqual(noCredentials, [
    { key: 'a/b', deleted: false, code: 'PROVIDER_CREDENTIALS_UNAVAILABLE', error: '' },
    { key: 'c/d', deleted: false, code: 'PROVIDER_CREDENTIALS_UNAVAILABLE', error: '' },
  ])

  const deleted: string[] = []
  host.credentials = {
    describe: async () => ({ configured: false }),
    set: async () => {},
    unset: async () => {},
    resolve: async () => undefined,
    describeRecord: async () => ({ configured: false }),
    deleteRecord: async (key: string) => {
      deleted.push(key)
      if (key === 'c/d') throw new Error('record busy api_key=sk-secret-9999')
    },
  } satisfies CredentialsLike
  const results = await admin.deleteCredentialRecords?.(['a/b', 'c/d'])
  assert.deepEqual(deleted, ['a/b', 'c/d'])
  assert.equal(results?.[0]?.deleted, true)
  assert.equal(results?.[1]?.deleted, false)
  assert.equal(String(results?.[1]?.error).includes('sk-secret'), false)
  assert.match(String(results?.[1]?.error), /\[redacted\]/u)
})

test('projects the strongest auth state across all flows of one route while keeping every flow', () => {
  const snapshot = mergeProviderSnapshot({
    registered: [],
    directory: [
      {
        provider: 'codex',
        displayName: 'Codex',
        settingsNs: 'llm-pi-ai',
        settingsPath: ['providers', 'codex'],
      },
    ],
    namespaces: [namespace({ ns: 'llm-pi-ai', value: { providers: { codex: {} } } })],
    writable: true,
    capabilities: {
      llm: true,
      settings: true,
      credentials: true,
      authorization: true,
      deepseekAccount: false,
      discovery: true,
    },
    flows: [
      { key: 'llm-pi-ai/codex', label: 'First', methods: [], inFlight: true },
      { key: 'llm-other/codex', label: 'Second', methods: [], inFlight: false },
    ],
    recordInfo: {
      'llm-pi-ai/codex': { configured: false },
      'llm-other/codex': { configured: true, kind: 'grant' },
    },
  })
  const codex = snapshot.routes.find((route) => route.route === 'codex')
  assert.equal(codex?.auth.source, 'account')
  assert.equal(codex?.auth.configured, true)
  assert.equal(codex?.auth.recordKey, 'llm-other/codex')
  assert.equal(snapshot.flows.length, 2)
  assert.equal(snapshot.flows[0]?.inFlight, true)
  assert.equal(snapshot.flows[0]?.configured, false)
  assert.equal(snapshot.flows[1]?.configured, true)
  assert.equal(snapshot.flows[1]?.route, 'codex')
})
