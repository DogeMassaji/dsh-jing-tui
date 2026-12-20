import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentDefaultModelPort } from '../src/core/ports/session.js'
import type { LlmLike } from '../src/core/ports/services.js'
import type { ModelAgentLike } from '../src/core/provider/model-catalog.js'
import { ModelCatalogController } from '../src/app/model-catalog-controller.js'

function agent(selection?: { provider: string; model: string; reasoningEffort?: string }): ModelAgentLike {
  return {
    model: {
      current: () => selection,
      select: () => {},
    },
  }
}

function llm(calls: string[] = []): LlmLike {
  return {
    listProviders: () => [{ id: 'p1', name: 'Provider 1' }],
    listModels: async (provider) => {
      calls.push(`models:${provider}`)
      return [{ provider, id: 'm1', name: 'Model 1' }]
    },
    resolveModelInfo: async (provider, model) => {
      calls.push(`resolve:${provider}/${model}`)
      return {
        provider,
        id: model,
        name: 'Model 1',
        context: { contextWindow: 1000 },
        reasoning: { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' },
      }
    },
  }
}

test('ModelCatalogController caches the catalog and invalidates it explicitly', async () => {
  const calls: string[] = []
  const live = llm(calls)
  const catalog = new ModelCatalogController({
    llm: () => live,
    agentDefaultModel: () => undefined,
    currentAgent: () => undefined,
    now: () => 1000,
  })
  const first = await catalog.list()
  assert.deepEqual(
    first.map((row) => row.model),
    ['m1'],
  )
  await catalog.list()
  assert.deepEqual(
    calls.filter((call) => call.startsWith('models:')),
    ['models:p1'],
  )
  catalog.invalidate()
  await catalog.list()
  assert.deepEqual(
    calls.filter((call) => call.startsWith('models:')),
    ['models:p1', 'models:p1'],
  )
})

test('ModelCatalogController picks up a late LLM service and returns empty without one', async () => {
  let available: LlmLike | undefined
  const catalog = new ModelCatalogController({
    llm: () => available,
    agentDefaultModel: () => undefined,
    currentAgent: () => undefined,
    now: () => 0,
  })
  assert.deepEqual(await catalog.list(), [])
  available = llm()
  assert.equal((await catalog.list()).length, 1)
})

test('ModelCatalogController resolves effective effort and ignores stale responses', async () => {
  let current: ModelAgentLike | undefined = agent({ provider: 'p1', model: 'm1' })
  let refreshCount = 0
  const calls: string[] = []
  const catalog = new ModelCatalogController({
    llm: () => llm(calls),
    agentDefaultModel: () => undefined,
    currentAgent: () => current,
    now: () => 0,
    onEffectiveEffortChanged: () => {
      refreshCount += 1
    },
  })
  catalog.resolveEffectiveEffort()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(catalog.effectiveEffort, 'low')
  assert.equal(refreshCount, 1)
  catalog.resolveEffectiveEffort()
  assert.deepEqual(
    calls.filter((call) => call.startsWith('resolve:')),
    ['resolve:p1/m1'],
  )

  current = agent({ provider: 'p1', model: 'm2', reasoningEffort: 'high' })
  catalog.resolveEffectiveEffort()
  assert.equal(catalog.effectiveEffort, undefined)
})

test('ModelCatalogController reads and persists the global default selection', async () => {
  const saved: Array<Record<string, unknown>> = []
  let global: ReturnType<AgentDefaultModelPort['currentSelection']> = {
    provider: 'p1',
    model: 'm1',
    reasoningEffort: 'low',
  }
  const defaults: AgentDefaultModelPort = {
    currentSelection: () => global,
    saveSelection: async (selection) => {
      saved.push(selection)
    },
  }
  let current: ModelAgentLike | undefined
  const catalog = new ModelCatalogController({
    llm: () => llm(),
    agentDefaultModel: () => defaults,
    currentAgent: () => current,
    now: () => 0,
  })
  assert.deepEqual(catalog.defaultSelection(), { provider: 'p1', model: 'm1', reasoningEffort: 'low' })
  assert.deepEqual(catalog.currentSelection(), { provider: 'p1', model: 'm1', reasoningEffort: 'low' })
  current = agent({ provider: 'p2', model: 'm2' })
  assert.deepEqual(catalog.currentSelection(), { provider: 'p2', model: 'm2' })

  await catalog.persistDefaultSelection({ provider: 'p2', model: 'm2', reasoningEffort: 'high' })
  assert.deepEqual(saved, [{ provider: 'p2', model: 'm2', reasoningEffort: 'high' }])

  global = undefined
  assert.equal(catalog.defaultSelection(), undefined)
  const throwing: AgentDefaultModelPort = {
    currentSelection: () => {
      throw new Error('offline')
    },
    saveSelection: async () => {},
  }
  const fallback = new ModelCatalogController({
    llm: () => llm(),
    agentDefaultModel: () => throwing,
    currentAgent: () => current,
    now: () => 0,
  })
  assert.equal(fallback.defaultSelection(), undefined)
  assert.deepEqual(fallback.currentSelection(), { provider: 'p2', model: 'm2' })
})
