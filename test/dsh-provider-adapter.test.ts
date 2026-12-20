import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { createDshProviderAdminHost } from '../src/adapters/dsh/provider/admin.js'
import type { ProviderAdminHost } from '../src/core/ports/provider.js'

function ctxWith(host: Record<string, unknown>): Context {
  return {
    get: (name: string) => host[name],
  } as unknown as Context
}

test('real provider host implements the core port and probes late services lazily', async () => {
  const services: Record<string, unknown> = {}
  const host: ProviderAdminHost = createDshProviderAdminHost(ctxWith(services))
  const before = await host.describe()
  assert.equal(before.capabilities.llm, false)
  assert.equal(before.capabilities.settings, false)
  assert.deepEqual(before.routes, [])

  services.llm = {
    listProviders: () => [{ id: 'openai', name: 'OpenAI' }],
    listModels: async () => [],
    resolveModelInfo: async (provider: string, model: string) => ({ provider, id: model, name: model }),
  }
  const after = await host.describe()
  assert.equal(after.capabilities.llm, true)
  assert.deepEqual(
    after.routes.map((route) => route.route),
    ['openai'],
  )
  assert.equal(after.routes[0]?.displayName, 'OpenAI')
})

test('provider host returns structured outcomes for unavailable services and redacts failures', async () => {
  const host = createDshProviderAdminHost(ctxWith({}))
  assert.deepEqual(await host.mutate('llm', [], undefined), {
    kind: 'unavailable',
    message: 'settings service is unavailable',
  })
  assert.deepEqual(await host.setCredential('OPENAI_API_KEY', 'secret'), {
    kind: 'unavailable',
    message: 'credential service is unavailable',
  })
  assert.deepEqual(await host.discoverModels('llm', {}), {
    kind: 'unavailable',
    message: 'model discovery is unavailable',
  })
  assert.deepEqual(
    await host.beginAuthorization({
      key: 'flow',
      interaction: { notify() {}, prompt: async () => '' },
    }),
    {
      kind: 'unavailable',
      message: 'authorization service is unavailable',
    },
  )
})
