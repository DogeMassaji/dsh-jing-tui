import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { createDshProviderAdminHost } from '../src/adapters/dsh/provider/admin.js'
import type {
  AuthorizationLike,
  CredentialInfoLike,
  CredentialsLike,
  DeepSeekAccountLike,
  LlmLike,
  LlmModelDiscoveryRequestLike,
  SettingsLike,
  SettingsNamespaceLike,
} from '../src/core/ports/services.js'
import type { ProviderPlanWarning } from '../src/core/provider/plan.js'
import { SecretRedactor } from '../src/core/security/redact.js'

interface Services {
  settings?: SettingsLike
  credentials?: CredentialsLike
  llm?: LlmLike
  authorization?: AuthorizationLike
  deepseekAccount?: DeepSeekAccountLike
}

function ctxWith(services: Services): Context {
  return {
    get: (name: string) => (services as Record<string, unknown>)[name],
  } as unknown as Context
}

function namespace(overrides: Partial<SettingsNamespaceLike> = {}): SettingsNamespaceLike {
  return {
    ns: 'llm-pi-ai',
    value: { providers: { openai: {} } },
    user: {},
    revision: 3,
    ...overrides,
  }
}

interface HarnessOptions {
  values?: Record<string, string>
  resolveThrows?: boolean
  resolveSource?: string
  mutateThrows?: Error
  unsetThrows?: Error
  setThrows?: Error
  deleteRecordThrows?: Error
  discoverThrows?: Error
  writable?: boolean
  withSettings?: boolean
  withCredentials?: boolean
  withLlm?: boolean
  onSet?: (ref: string, value: string, values: Map<string, string>) => void
  onMutate?: (values: Map<string, string>) => void
  onResolve?: (ref: string) => void
}

function harness(options: HarnessOptions = {}) {
  const values = new Map(Object.entries(options.values ?? {}))
  const events: string[] = []
  const mutations: Array<{ ns: string; ops: readonly unknown[]; revision: number | undefined }> = []
  const discoveryRequests: LlmModelDiscoveryRequestLike[] = []
  const services: Services = {}
  if (options.withSettings !== false) {
    services.settings = {
      writable: options.writable !== false,
      describe: () => [namespace()],
      mutate: async (ns, ops, revision) => {
        events.push(`mutate:${ns}`)
        mutations.push({ ns, ops, revision })
        options.onMutate?.(values)
        if (options.mutateThrows !== undefined) throw options.mutateThrows
      },
    }
  }
  if (options.withCredentials !== false) {
    services.credentials = {
      describe: async (ref): Promise<CredentialInfoLike> => ({ configured: values.has(ref) }),
      set: async (ref, value) => {
        events.push(`set:${ref}`)
        if (options.setThrows !== undefined) throw options.setThrows
        values.set(ref, value)
        options.onSet?.(ref, value, values)
      },
      unset: async (ref) => {
        events.push(`unset:${ref}`)
        if (options.unsetThrows !== undefined) throw options.unsetThrows
        values.delete(ref)
      },
      resolve: async (ref) => {
        events.push(`resolve:${ref}`)
        options.onResolve?.(ref)
        if (options.resolveThrows === true) throw new Error('vault failed sk-leak-1234')
        const value = values.get(ref)
        return value === undefined ? undefined : { value, source: options.resolveSource ?? 'stored' }
      },
      describeRecord: async () => ({ configured: false }),
      deleteRecord: async (key) => {
        events.push(`deleteRecord:${key}`)
        if (options.deleteRecordThrows !== undefined) throw options.deleteRecordThrows
      },
    }
  }
  if (options.withLlm !== false) {
    services.llm = {
      listProviders: () => [],
      listModels: async () => [],
      resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model }),
      discoverModels: async (_ns, request) => {
        discoveryRequests.push(request)
        if (options.discoverThrows !== undefined) throw options.discoverThrows
        return [{ id: 'm1', name: 'Model one' }]
      },
    }
  }
  const host = createDshProviderAdminHost(ctxWith(services))
  return { host, services, values, events, mutations, discoveryRequests }
}

test('applyPlan writes a new key inside the gateway and rolls it back on settings conflict', async () => {
  const conflict = Object.assign(new Error('settings conflict'), { code: 'SETTINGS_CONFLICT' })
  const h = harness({ mutateThrows: conflict })
  const outcome = await h.host.applyPlan({
    kind: 'add',
    route: 'openai',
    settings: {
      ns: 'llm-pi-ai',
      expectedRevision: 3,
      ops: [{ op: 'set', path: ['providers', 'openai'], value: {} }],
    },
    beforeSettings: [{ op: 'ensure', ref: 'OPENAI_API_KEY', value: 'sk-new', shared: false }],
    afterSettings: [],
  })
  assert.equal(outcome.kind, 'conflict')
  assert.equal(outcome.error?.code, 'PROVIDER_CONFLICT')
  assert.equal(h.values.has('OPENAI_API_KEY'), false)
  assert.deepEqual(h.mutations[0]?.ops, [{ op: 'set', path: ['providers', 'openai'], value: {} }])
  assert.equal(JSON.stringify(outcome).includes('sk-new'), false)
})

test('applyPlan restores the old secret when settings mutation fails', async () => {
  const h = harness({
    values: { OPENAI_API_KEY: 'sk-old' },
    mutateThrows: new Error('write failed api_key=sk-old'),
  })
  const outcome = await h.host.applyPlan({
    kind: 'edit',
    route: 'openai',
    settings: {
      ns: 'llm-pi-ai',
      expectedRevision: 3,
      ops: [{ op: 'set', path: ['providers', 'openai'], value: { displayName: 'X' } }],
    },
    beforeSettings: [{ op: 'replace', ref: 'OPENAI_API_KEY', value: 'sk-new', shared: false }],
    afterSettings: [],
  })
  assert.equal(outcome.kind, 'refused')
  assert.equal(outcome.error?.code, 'PROVIDER_WRITE_FAILED')
  assert.equal(h.values.get('OPENAI_API_KEY'), 'sk-old')
  assert.equal(JSON.stringify(outcome).includes('sk-old'), false)
  assert.equal(JSON.stringify(outcome).includes('sk-new'), false)
})

test('applyPlan keeps shared and unreadable secrets on rollback and reports credentialMaybeChanged', async () => {
  const shared = harness({
    values: { OPENAI_API_KEY: 'sk-existing' },
    mutateThrows: Object.assign(new Error('conflict'), { code: 'SETTINGS_CONFLICT' }),
    resolveThrows: true,
  })
  const sharedOutcome = await shared.host.applyPlan({
    kind: 'edit',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'replace', ref: 'OPENAI_API_KEY', value: 'sk-new', shared: true }],
  })
  assert.equal(sharedOutcome.kind, 'conflict')
  assert.equal(shared.values.get('OPENAI_API_KEY'), 'sk-new')
  assert.ok(sharedOutcome.warnings.some((warning) => warning.code === 'credentialMaybeChanged'))

  const unreadable = harness({
    values: { OPENAI_API_KEY: 'sk-existing' },
    mutateThrows: Object.assign(new Error('conflict'), { code: 'SETTINGS_CONFLICT' }),
    resolveThrows: true,
  })
  const unreadableOutcome = await unreadable.host.applyPlan({
    kind: 'edit',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'replace', ref: 'OPENAI_API_KEY', value: 'sk-new', shared: false }],
  })
  assert.equal(unreadableOutcome.kind, 'conflict')
  assert.equal(unreadable.values.get('OPENAI_API_KEY'), 'sk-new')
  assert.ok(unreadableOutcome.warnings.some((warning) => warning.code === 'credentialMaybeChanged'))
})

test('applyPlan treats rollback failures as rollbackFailed warnings', async () => {
  const h = harness({
    mutateThrows: Object.assign(new Error('conflict'), { code: 'SETTINGS_CONFLICT' }),
    unsetThrows: new Error('unset refused'),
  })
  const outcome = await h.host.applyPlan({
    kind: 'add',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'ensure', ref: 'OPENAI_API_KEY', value: 'sk-new', shared: false }],
  })
  assert.equal(outcome.kind, 'conflict')
  assert.ok(outcome.warnings.some((warning) => warning.code === 'rollbackFailed'))
})

test('applyPlan cleans up credentials after settings and reports cleanup failures', async () => {
  const h = harness({ deleteRecordThrows: new Error('record busy') })
  const outcome = await h.host.applyPlan({
    kind: 'delete',
    route: 'openai',
    settings: {
      ns: 'llm-pi-ai',
      expectedRevision: 3,
      ops: [{ op: 'unset', path: ['providers', 'openai'] }],
    },
    beforeSettings: [],
    afterSettings: [
      { op: 'remove', ref: 'OPENAI_API_KEY', shared: false },
      { op: 'deleteRecord', key: 'llm-pi-ai/openai-codex' },
      { op: 'deleteRecord', key: 'llm-pi-ai/openai-team' },
    ],
  })
  assert.equal(outcome.kind, 'applied')
  assert.equal(h.values.has('OPENAI_API_KEY'), false)
  assert.deepEqual(
    h.events.filter((event) => event.startsWith('deleteRecord:')),
    ['deleteRecord:llm-pi-ai/openai-codex', 'deleteRecord:llm-pi-ai/openai-team'],
  )
  assert.equal(outcome.warnings.filter((warning) => warning.code === 'credentialCleanupFailed').length, 2)
})

test('applyPlan classifies unavailable services and read-only settings without touching secrets', async () => {
  const noServices = harness({ withSettings: false, withCredentials: false })
  const unavailable = await noServices.host.applyPlan({
    kind: 'add',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'x'], value: {} }] },
  })
  assert.equal(unavailable.kind, 'unavailable')
  assert.equal(unavailable.error?.code, 'PROVIDER_SETTINGS_UNAVAILABLE')

  const noCreds = harness({ withCredentials: false })
  const credentialsUnavailable = await noCreds.host.applyPlan({
    kind: 'add',
    beforeSettings: [{ op: 'ensure', ref: 'X_API_KEY', value: 'secret', shared: false }],
  })
  assert.equal(credentialsUnavailable.kind, 'unavailable')
  assert.equal(credentialsUnavailable.error?.code, 'PROVIDER_CREDENTIALS_UNAVAILABLE')

  const readOnly = harness({ writable: false })
  const refused = await readOnly.host.applyPlan({
    kind: 'add',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'x'], value: {} }] },
    beforeSettings: [{ op: 'ensure', ref: 'X_API_KEY', value: 'secret', shared: false }],
  })
  assert.equal(refused.kind, 'refused')
  assert.equal(refused.error?.code, 'PROVIDER_SETTINGS_READ_ONLY')
  assert.equal(readOnly.values.size, 0)
})

test('discoverModels resolves credentialRef inside the adapter and never returns the secret', async () => {
  const h = harness({
    values: { OPENAI_API_KEY: 'sk-old-secret' },
    discoverThrows: new Error('upstream failed api_key=sk-old-secret'),
  })
  const outcome = await h.host.discoverModels('llm-pi-ai', {
    baseURL: 'https://gateway.example/v1',
    credentialRef: 'OPENAI_API_KEY',
  })
  assert.equal(outcome.kind, 'refused')
  assert.equal(outcome.error?.code, 'PROVIDER_DISCOVERY_FAILED')
  assert.deepEqual(h.discoveryRequests[0], {
    baseURL: 'https://gateway.example/v1',
    apiKey: 'sk-old-secret',
  })
  assert.equal(JSON.stringify(outcome).includes('sk-old-secret'), false)
  assert.match(String(outcome.detail), /\[redacted\]/u)

  const ok = harness()
  const found = await ok.host.discoverModels('llm-pi-ai', {
    baseURL: 'https://gateway.example/v1',
    apiKey: 'sk-draft',
  })
  assert.equal(found.kind, 'found')
  assert.deepEqual(ok.discoveryRequests[0], { baseURL: 'https://gateway.example/v1', apiKey: 'sk-draft' })
})

test('applyPlan never restores an environment-sourced secret into managed storage', async () => {
  const h = harness({
    values: { OPENAI_API_KEY: 'env-secret' },
    resolveSource: 'env',
    mutateThrows: Object.assign(new Error('conflict'), { code: 'SETTINGS_CONFLICT' }),
  })
  const outcome = await h.host.applyPlan({
    kind: 'edit',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'remove', ref: 'OPENAI_API_KEY', shared: false }],
  })
  assert.equal(outcome.kind, 'conflict')
  assert.equal(
    h.events.some((event) => event === 'set:OPENAI_API_KEY'),
    false,
  )
  assert.ok(outcome.warnings.some((warning) => warning.code === 'credentialMaybeChanged'))
})

test('applyPlan reports credential read failures even when the transaction succeeds', async () => {
  const h = harness({ resolveThrows: true })
  const outcome = await h.host.applyPlan({
    kind: 'edit',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'replace', ref: 'OPENAI_API_KEY', value: 'sk-new', shared: false }],
  })
  assert.equal(outcome.kind, 'applied')
  assert.ok(outcome.warnings.some((warning) => warning.code === 'credentialReadFailed'))
  assert.equal(h.values.get('OPENAI_API_KEY'), 'sk-new')
})

test('discoverModels rejects a missing credential reference with a structured error', async () => {
  const h = harness()
  const outcome = await h.host.discoverModels('llm-pi-ai', { credentialRef: 'MISSING_API_KEY' })
  assert.equal(outcome.kind, 'refused')
  assert.equal(outcome.error?.code, 'PROVIDER_CREDENTIALS_MISSING')
  assert.deepEqual(h.discoveryRequests, [])
})

test('describeCredential exposes unavailable and read failures instead of swallowing them', async () => {
  const noServices = harness({ withCredentials: false })
  await assert.rejects(
    async () => {
      await noServices.host.describeCredential?.('OPENAI_API_KEY')
    },
    (error: unknown) => (error as { code?: string }).code === 'PROVIDER_CREDENTIALS_UNAVAILABLE',
  )
  const h = harness({ values: { OPENAI_API_KEY: 'sk-old' } })
  h.services.credentials = {
    ...(h.services.credentials as NonNullable<typeof h.services.credentials>),
    describe: async () => {
      throw new Error('vault offline api_key=sk-leak-1234')
    },
  }
  await assert.rejects(
    async () => {
      await h.host.describeCredential?.('OPENAI_API_KEY')
    },
    (error: unknown) =>
      (error as { code?: string; detail?: string }).code === 'PROVIDER_CREDENTIAL_READ_FAILED' &&
      String((error as { detail?: string }).detail).includes('sk-leak') === false,
  )
})

test('SecretRedactor accepts known secrets in addition to common credential shapes', () => {
  const redactor = new SecretRedactor(['custom-secret'])
  assert.equal(
    redactor.redact('custom-secret and api_key=sk-live-1234567890', ['second-secret']),
    '[redacted] and api_key=[redacted]',
  )
  assert.equal(redactor.redact('second-secret', ['second-secret']), '[redacted]')
})

test('applyPlan abort leaves credentials and settings untouched', async () => {
  const h = harness()
  const controller = new AbortController()
  controller.abort()
  const outcome = await h.host.applyPlan(
    {
      kind: 'add',
      settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'x'], value: {} }] },
      beforeSettings: [{ op: 'ensure', ref: 'X_API_KEY', value: 'sk-new', shared: false }],
    },
    { signal: controller.signal },
  )
  assert.equal(outcome.kind, 'refused')
  assert.deepEqual(h.events, [])
})

test('plan warning types stay code-based', () => {
  const warnings: ProviderPlanWarning[] = [{ code: 'credentialMaybeChanged', ref: 'X' }]
  assert.equal(warnings[0]?.code, 'credentialMaybeChanged')
})

test('rollback does not overwrite a credential another transaction changed (CAS)', async () => {
  const conflict = Object.assign(new Error('settings conflict'), { code: 'SETTINGS_CONFLICT' })
  const overwrite = harness({
    values: { OPENAI_API_KEY: 'old-custom-credential' },
    mutateThrows: conflict,
    onMutate: (values) => {
      values.set('OPENAI_API_KEY', 'other-custom-credential')
    },
  })
  const replaced = await overwrite.host.applyPlan({
    kind: 'edit',
    route: 'openai',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'replace', ref: 'OPENAI_API_KEY', value: 'new-custom-credential', shared: false }],
  })
  assert.equal(replaced.kind, 'conflict')
  assert.equal(overwrite.values.get('OPENAI_API_KEY'), 'other-custom-credential')
  assert.ok(replaced.warnings.some((warning) => warning.code === 'credentialMaybeChanged'))
  assert.equal(
    overwrite.events.filter((event) => event === 'set:OPENAI_API_KEY').length,
    1,
    'rollback must not restore the old key over another transaction',
  )

  const added = harness({
    mutateThrows: conflict,
    onMutate: (values) => {
      values.set('NEW_API_KEY', 'other-custom-credential')
    },
  })
  const created = await added.host.applyPlan({
    kind: 'add',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'ensure', ref: 'NEW_API_KEY', value: 'new-custom-credential', shared: false }],
  })
  assert.equal(created.kind, 'conflict')
  assert.equal(added.values.get('NEW_API_KEY'), 'other-custom-credential')
  assert.equal(added.events.includes('unset:NEW_API_KEY'), false)
  assert.ok(created.warnings.some((warning) => warning.code === 'credentialMaybeChanged'))

  const removed = harness({
    values: { OPENAI_API_KEY: 'old-custom-credential' },
    mutateThrows: conflict,
    onMutate: (values) => {
      values.set('OPENAI_API_KEY', 'other-custom-credential')
    },
  })
  const deletion = await removed.host.applyPlan({
    kind: 'edit',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'remove', ref: 'OPENAI_API_KEY', shared: false }],
  })
  assert.equal(deletion.kind, 'conflict')
  assert.equal(removed.values.get('OPENAI_API_KEY'), 'other-custom-credential')
  assert.equal(removed.events.filter((event) => event === 'set:OPENAI_API_KEY').length, 0)
  assert.ok(deletion.warnings.some((warning) => warning.code === 'credentialMaybeChanged'))
})

test('apply abort at async boundaries rolls back and never writes settings', async () => {
  const controller = new AbortController()
  const beforeSet = harness({
    values: { OPENAI_API_KEY: 'old-custom-credential' },
    onResolve: () => controller.abort(),
  })
  const skipped = await beforeSet.host.applyPlan(
    {
      kind: 'edit',
      route: 'openai',
      settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
      beforeSettings: [{ op: 'replace', ref: 'OPENAI_API_KEY', value: 'new-custom-credential', shared: false }],
    },
    { signal: controller.signal },
  )
  assert.equal(skipped.kind, 'refused')
  assert.equal(skipped.detail, 'operation was cancelled')
  assert.equal(
    beforeSet.events.some((event) => event.startsWith('set:')),
    false,
  )
  assert.equal(
    beforeSet.events.some((event) => event.startsWith('mutate:')),
    false,
  )

  const midController = new AbortController()
  const mid = harness({
    onSet: (ref) => {
      if (ref === 'FIRST_API_KEY') midController.abort()
    },
  })
  const midOutcome = await mid.host.applyPlan(
    {
      kind: 'add',
      settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
      beforeSettings: [
        { op: 'ensure', ref: 'FIRST_API_KEY', value: 'first-custom-credential', shared: false },
        { op: 'ensure', ref: 'SECOND_API_KEY', value: 'second-custom-credential', shared: false },
      ],
    },
    { signal: midController.signal },
  )
  assert.equal(midOutcome.kind, 'refused')
  assert.equal(midOutcome.detail, 'operation was cancelled')
  assert.equal(mid.values.has('FIRST_API_KEY'), false)
  assert.equal(mid.values.has('SECOND_API_KEY'), false)
  assert.equal(mid.events.includes('set:SECOND_API_KEY'), false)
  assert.equal(
    mid.events.some((event) => event.startsWith('mutate:')),
    false,
  )

  const mutateController = new AbortController()
  const mutateError = Object.assign(new Error('mutate raced api_key=sk-secret-9999'), { code: 'SETTINGS_CONFLICT' })
  const duringMutate = harness({
    values: { OPENAI_API_KEY: 'old-custom-credential' },
    mutateThrows: mutateError,
    onMutate: () => mutateController.abort(),
  })
  const mutateOutcome = await duringMutate.host.applyPlan(
    {
      kind: 'edit',
      settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
      beforeSettings: [{ op: 'replace', ref: 'OPENAI_API_KEY', value: 'new-custom-credential', shared: false }],
    },
    { signal: mutateController.signal },
  )
  assert.equal(mutateOutcome.kind, 'refused')
  assert.equal(mutateOutcome.detail, 'operation was cancelled')
  assert.equal(duringMutate.values.get('OPENAI_API_KEY'), 'old-custom-credential')
})

test('apply redacts old, new and cleanup custom secrets across every diagnostic path', async () => {
  const error = new Error('save failed old-custom-credential new-custom-credential cleanup-custom-credential')
  const h = harness({
    values: { OPENAI_API_KEY: 'old-custom-credential' },
    mutateThrows: error,
  })
  const outcome = await h.host.applyPlan({
    kind: 'edit',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'replace', ref: 'OPENAI_API_KEY', value: 'new-custom-credential', shared: false }],
    afterSettings: [{ op: 'ensure', ref: 'CLEANUP_API_KEY', value: 'cleanup-custom-credential', shared: false }],
  })
  assert.equal(outcome.kind, 'refused')
  const serialized = JSON.stringify(outcome)
  assert.equal(serialized.includes('old-custom-credential'), false)
  assert.equal(serialized.includes('new-custom-credential'), false)
  assert.equal(serialized.includes('cleanup-custom-credential'), false)
  assert.match(serialized, /\[redacted\]/u)

  const readFailure = harness({
    resolveThrows: true,
    onResolve: () => {},
  })
  readFailure.services.credentials = {
    ...(readFailure.services.credentials as CredentialsLike),
    resolve: async () => {
      throw new Error('resolve failed cleanup-custom-credential')
    },
  }
  const cleanupWarning = await readFailure.host.applyPlan({
    kind: 'edit',
    beforeSettings: [{ op: 'ensure', ref: 'NEW_API_KEY', value: 'cleanup-custom-credential', shared: false }],
  })
  assert.equal(cleanupWarning.kind, 'applied')
  const warning = cleanupWarning.warnings.find((candidate) => candidate.code === 'credentialReadFailed')
  assert.equal(JSON.stringify(warning).includes('cleanup-custom-credential'), false)
  assert.match(String(warning?.detail), /\[redacted\]/u)

  // The known-secret set is cleared when an attempt finishes.
  const next = harness({ mutateThrows: new Error('later failure old-custom-credential') })
  const nextOutcome = await next.host.applyPlan({
    kind: 'edit',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'b'], value: {} }] },
  })
  assert.equal(nextOutcome.kind, 'refused')
  assert.match(String(nextOutcome.detail), /old-custom-credential/u)
})
