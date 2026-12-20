import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { createDshProviderAdminHost } from '../src/adapters/dsh/provider/admin.js'
import type { ProviderGateway } from '../src/core/ports/provider.js'

function ctxWith(host: Record<string, unknown>): Context {
  return {
    get: (name: string) => host[name],
  } as unknown as Context
}

test('real provider host implements the core port and probes late services lazily', async () => {
  const services: Record<string, unknown> = {}
  const host: ProviderGateway = createDshProviderAdminHost(ctxWith(services))
  const before = await host.snapshot()
  assert.equal(before.capabilities.llm, false)
  assert.equal(before.capabilities.settings, false)
  assert.deepEqual(before.routes, [])

  services.llm = {
    listProviders: () => [{ id: 'openai', name: 'OpenAI' }],
    listModels: async () => [],
    resolveModelInfo: async (provider: string, model: string) => ({ provider, id: model, name: model }),
  }
  const after = await host.snapshot()
  assert.equal(after.capabilities.llm, true)
  assert.deepEqual(
    after.routes.map((route) => route.route),
    ['openai'],
  )
  assert.equal(after.routes[0]?.displayName, 'OpenAI')
})

test('provider gateway returns structured unavailable outcomes without fixed UI sentences', async () => {
  const host = createDshProviderAdminHost(ctxWith({}))
  const noop = await host.applyPlan({ kind: 'edit' })
  assert.equal(noop.kind, 'noop')
  const write = await host.applyPlan({
    kind: 'edit',
    settings: { ns: 'llm-pi-ai', expectedRevision: 1, ops: [{ op: 'unset', path: ['providers', 'openai'] }] },
  })
  assert.equal(write.kind, 'unavailable')
  assert.equal(write.error?.code, 'PROVIDER_SETTINGS_UNAVAILABLE')

  const credentials = await host.applyPlan({
    kind: 'edit',
    beforeSettings: [{ op: 'remove', ref: 'OPENAI_API_KEY', shared: false }],
  })
  assert.equal(credentials.kind, 'unavailable')
  assert.equal(credentials.error?.code, 'PROVIDER_CREDENTIALS_UNAVAILABLE')

  const discovery = await host.discoverModels('llm', {})
  assert.equal(discovery.kind, 'unavailable')
  if (discovery.kind === 'unavailable') assert.equal(discovery.error?.code, 'PROVIDER_DISCOVERY_UNAVAILABLE')

  const auth = await host.beginAuthorization({
    key: 'flow',
    interaction: { notify() {}, prompt: async () => '' },
  })
  assert.equal(auth.kind, 'unavailable')
  if (auth.kind === 'unavailable') assert.equal(auth.error?.code, 'PROVIDER_AUTHORIZATION_UNAVAILABLE')
})
