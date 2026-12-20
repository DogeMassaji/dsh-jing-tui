import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CredentialResolveError,
  type ProviderAdminHost,
  type ProviderDiscoveryOutcome,
  type ProviderRouteView,
  type ProviderSnapshot,
  type ProviderWriteOutcome,
} from '../src/core/provider/admin.js'
import { ProviderWizard } from '../src/core/provider/wizard.js'
import type { CredentialInfoLike } from '../src/core/ports/services.js'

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

class FailingHost implements ProviderAdminHost {
  readonly removes: string[] = []
  constructor(private readonly failure: unknown) {}

  async describe(): Promise<ProviderSnapshot> {
    return snapshot()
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

test('unavailable or throwing credential resolution never treats a key as missing during rollback', async () => {
  for (const failure of [
    new CredentialResolveError('unavailable', 'credential service is unavailable'),
    new CredentialResolveError('error', 'vault failed'),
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
