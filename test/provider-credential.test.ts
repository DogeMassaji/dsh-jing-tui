import assert from 'node:assert/strict'
import test from 'node:test'
import type { CredentialInfoLike } from '../src/core/ports/services.js'
import type {
  ProviderDiscoveryOutcome,
  ProviderRouteView,
  ProviderSnapshot,
  ProviderWriteOutcome,
} from '../src/core/provider/admin.js'
import type { ProviderApplyOutcome, ProviderGateway, ProviderPlan } from '../src/core/provider/plan.js'
import { ProviderWizard } from '../src/core/provider/wizard.js'
import { applyPlanWithFake } from './fakes/provider-gateway.js'

function snapshot(): ProviderSnapshot {
  const route: ProviderRouteView = {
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
    auth: { source: 'unknown', configured: false },
    current: false,
    default: false,
  }
  return {
    routes: [route],
    namespaces: [{ ns: 'llm-pi-ai', value: { providers: {} }, user: {}, revision: 3 }],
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
  }
}

class FailingHost implements ProviderGateway {
  readonly removes: string[] = []
  constructor(private readonly failure: unknown) {}

  async describe(): Promise<ProviderSnapshot> {
    return snapshot()
  }

  async snapshot(): Promise<ProviderSnapshot> {
    return snapshot()
  }

  async applyPlan(plan: ProviderPlan): Promise<ProviderApplyOutcome> {
    return applyPlanWithFake(this, plan)
  }
  async mutate(): Promise<ProviderWriteOutcome> {
    return { kind: 'refused', message: 'write failed' }
  }
  async setCredential(): Promise<{ kind: 'ok' }> {
    return { kind: 'ok' }
  }
  async removeCredential(ref: string): Promise<{ kind: 'ok' }> {
    this.removes.push(ref)
    return { kind: 'ok' }
  }
  async describeCredential(): Promise<CredentialInfoLike | undefined> {
    return { configured: true, source: 'stored' }
  }
  async resolveCredential(): Promise<undefined> {
    throw this.failure
  }
  async deleteRecord(): Promise<{ kind: 'ok' }> {
    return { kind: 'ok' }
  }
  async discoverModels(): Promise<ProviderDiscoveryOutcome> {
    return { kind: 'unavailable', message: 'unused' }
  }
  async beginAuthorization(): Promise<{ kind: 'unavailable'; message: string }> {
    return { kind: 'unavailable', message: 'unused' }
  }
}

async function addProviderWithStoreKey(host: FailingHost): Promise<Awaited<ReturnType<ProviderWizard['apply']>>> {
  const wizard = new ProviderWizard(snapshot())
  assert.equal(wizard.submit('catalog').ok, true)
  assert.equal(wizard.submit('openai').ok, true)
  assert.equal(wizard.submit('').ok, true)
  assert.equal(wizard.submit('store').ok, true)
  assert.equal(wizard.submit('sk-new').ok, true)
  assert.equal(wizard.submit('').ok, true)
  assert.equal(wizard.submit('manual').ok, true)
  assert.equal(wizard.submit('m1').ok, true)
  assert.equal(wizard.submit('confirm').ok, true)
  return wizard.apply(host)
}

test('applyPlanWithFake mirrors rollback and shared-reference semantics', async () => {
  const values = new Map<string, string>()
  const removed: string[] = []
  const sets: Array<{ ref: string; value: string }> = []
  const host = {
    async mutate() {
      return { kind: 'refused' as const, message: 'write failed' }
    },
    async setCredential(ref: string, value: string) {
      sets.push({ ref, value })
      values.set(ref, value)
      return { kind: 'ok' as const }
    },
    async removeCredential(ref: string) {
      removed.push(ref)
      values.delete(ref)
      return { kind: 'ok' as const }
    },
    async resolveCredential(ref: string) {
      const value = values.get(ref)
      return value === undefined ? undefined : { value, source: 'stored' }
    },
    async deleteRecord() {
      return { kind: 'ok' as const }
    },
  }

  const shared = await applyPlanWithFake(host, {
    kind: 'add',
    settings: { ns: 'llm', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'x'], value: {} }] },
    beforeSettings: [{ op: 'replace', ref: 'SHARED_KEY', value: 'new', shared: true }],
  })
  assert.equal(shared.kind, 'refused')
  assert.equal(values.get('SHARED_KEY'), 'new')
  assert.ok(shared.warnings.some((warning) => warning.code === 'credentialMaybeChanged'))

  values.clear()
  sets.length = 0
  removed.length = 0
  const plain = await applyPlanWithFake(host, {
    kind: 'add',
    settings: { ns: 'llm', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'x'], value: {} }] },
    beforeSettings: [{ op: 'ensure', ref: 'PLAIN_KEY', value: 'new', shared: false }],
  })
  assert.equal(plain.kind, 'refused')
  assert.deepEqual(removed, ['PLAIN_KEY'])
  assert.equal(values.has('PLAIN_KEY'), false)
  assert.deepEqual(sets, [{ ref: 'PLAIN_KEY', value: 'new' }])
})

test('unavailable or throwing credential resolution never treats a key as missing during rollback', async () => {
  for (const failure of [
    new Error('credential service is unavailable'),
    new Error('vault failed'),
    new Error('unexpected failure'),
  ]) {
    const host = new FailingHost(failure)
    const result = await addProviderWithStoreKey(host)
    assert.equal(result.kind, 'refused')
    if (result.kind === 'refused') {
      assert.ok(
        result.warnings.some((warning) => warning.key === 'provider.warning.keyMayHaveChanged'),
        'rollback reports that the key may have changed',
      )
      assert.equal(
        result.warnings.some((warning) => warning.key === 'provider.warning.rollbackFailed'),
        false,
      )
    }
    assert.deepEqual(host.removes, [], 'a key that could not be read is never removed')
  }
})

test('applyPlanWithFake mirrors CAS rollback, abort boundaries and full secret-set redaction', async () => {
  const values = new Map<string, string>([['OLD_API_KEY', 'old-custom-credential']])
  const sets: Array<{ ref: string; value: string }> = []
  const removed: string[] = []
  let mutateCalls = 0
  const host = {
    async mutate() {
      mutateCalls += 1
      values.set('OLD_API_KEY', 'other-custom-credential')
      return {
        kind: 'refused' as const,
        message: 'failed old-custom-credential new-custom-credential cleanup-custom-credential',
      }
    },
    async setCredential(ref: string, value: string) {
      sets.push({ ref, value })
      values.set(ref, value)
      return { kind: 'ok' as const }
    },
    async removeCredential(ref: string) {
      removed.push(ref)
      values.delete(ref)
      return { kind: 'ok' as const }
    },
    async resolveCredential(ref: string) {
      const value = values.get(ref)
      return value === undefined ? undefined : { value, source: 'stored' }
    },
    async deleteRecord() {
      return { kind: 'ok' as const }
    },
  }
  const outcome = await applyPlanWithFake(host, {
    kind: 'edit',
    route: 'openai',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
    beforeSettings: [{ op: 'replace', ref: 'OLD_API_KEY', value: 'new-custom-credential', shared: false }],
    afterSettings: [{ op: 'ensure', ref: 'CLEANUP_API_KEY', value: 'cleanup-custom-credential', shared: false }],
  })
  assert.equal(outcome.kind, 'refused')
  assert.equal(mutateCalls, 1)
  assert.equal(values.get('OLD_API_KEY'), 'other-custom-credential')
  assert.deepEqual(sets, [{ ref: 'OLD_API_KEY', value: 'new-custom-credential' }])
  assert.ok(outcome.warnings.some((warning) => warning.code === 'credentialMaybeChanged'))
  const serialized = JSON.stringify(outcome)
  assert.equal(serialized.includes('old-custom-credential'), false)
  assert.equal(serialized.includes('new-custom-credential'), false)
  assert.equal(serialized.includes('cleanup-custom-credential'), false)

  const abortController = new AbortController()
  const abortedValues = new Map<string, string>()
  let abortedMutates = 0
  const abortHost = {
    async mutate() {
      abortedMutates += 1
      return { kind: 'written' as const }
    },
    async setCredential(ref: string, value: string) {
      abortedValues.set(ref, value)
      if (ref === 'FIRST_API_KEY') abortController.abort()
      return { kind: 'ok' as const }
    },
    async removeCredential(ref: string) {
      abortedValues.delete(ref)
      return { kind: 'ok' as const }
    },
    async resolveCredential(ref: string) {
      const value = abortedValues.get(ref)
      return value === undefined ? undefined : { value, source: 'stored' }
    },
    async deleteRecord() {
      return { kind: 'ok' as const }
    },
  }
  const aborted = await applyPlanWithFake(
    abortHost,
    {
      kind: 'add',
      settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'set', path: ['providers', 'a'], value: {} }] },
      beforeSettings: [
        { op: 'ensure', ref: 'FIRST_API_KEY', value: 'first-custom-credential', shared: false },
        { op: 'ensure', ref: 'SECOND_API_KEY', value: 'second-custom-credential', shared: false },
      ],
    },
    { signal: abortController.signal },
  )
  assert.equal(aborted.kind, 'refused')
  assert.equal(aborted.detail, 'operation was cancelled')
  assert.equal(abortedValues.size, 0)
  assert.equal(abortedMutates, 0)
})
