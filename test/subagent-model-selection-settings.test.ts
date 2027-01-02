import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createSubagentModelSelectionSettings,
  OFFICIAL_SUBAGENT_MODEL_SELECTION_NS,
  TUI_SUBAGENT_MODEL_SELECTION_NS,
} from '../src/adapters/dsh/subagent-model-selection.js'
import type { LlmLike, SettingsLike, SettingsNamespaceLike, SettingsPathOpLike } from '../src/core/ports/services.js'

interface Mutation {
  readonly ns: string
  readonly ops: readonly SettingsPathOpLike[]
  readonly expectedRevision: number | undefined
}

function namespace(ns: string, value: Record<string, unknown>, revision = 7): SettingsNamespaceLike {
  return { ns, value, revision }
}

function settingsStub(
  views: readonly SettingsNamespaceLike[],
  options: { writable?: boolean; mutateError?: Error } = {},
): { service: SettingsLike; mutations: Mutation[] } {
  const mutations: Mutation[] = []
  const service: SettingsLike = {
    writable: options.writable ?? true,
    describe: () => views,
    mutate: async (ns, ops, expectedRevision) => {
      if (options.mutateError !== undefined) throw options.mutateError
      mutations.push({ ns, ops, expectedRevision })
    },
  }
  return { service, mutations }
}

function llmStub(
  providers: readonly { id: string; models: readonly string[] }[],
  brokenProviders: readonly string[] = [],
): LlmLike {
  return {
    listProviders: () => providers.map((provider) => ({ id: provider.id, name: provider.id })),
    listModels: async (provider) => {
      if (brokenProviders.includes(provider)) throw new Error('provider offline')
      const row = providers.find((entry) => entry.id === provider)
      return (row?.models ?? []).map((id) => ({ provider, id, name: id }))
    },
    resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model }),
  }
}

test('the host switch reads the TUI namespace, falls back to the official one, and defaults off', () => {
  const unset = namespace(TUI_SUBAGENT_MODEL_SELECTION_NS, { enabled: false, allowedModels: [] })
  const { service } = settingsStub([unset])
  assert.deepEqual(
    createSubagentModelSelectionSettings(
      () => service,
      () => undefined,
    ).read(),
    { enabled: false },
  )

  const official = namespace(OFFICIAL_SUBAGENT_MODEL_SELECTION_NS, { enabled: true, allowedModels: [] }, 4)
  const fallback = settingsStub([official])
  assert.deepEqual(
    createSubagentModelSelectionSettings(
      () => fallback.service,
      () => undefined,
    ).read(),
    { enabled: true },
  )

  assert.equal(
    createSubagentModelSelectionSettings(
      () => undefined,
      () => undefined,
    ).read(),
    undefined,
  )
  assert.equal(
    createSubagentModelSelectionSettings(
      () => settingsStub([official], { writable: false }).service,
      () => undefined,
    ).read(),
    undefined,
  )
  assert.equal(
    createSubagentModelSelectionSettings(
      () => settingsStub([]).service,
      () => undefined,
    ).read(),
    undefined,
  )
})

test('enabling fills allowed models from the live catalog when none are configured', async () => {
  const view = namespace(TUI_SUBAGENT_MODEL_SELECTION_NS, { enabled: false, allowedModels: [] }, 9)
  const { service, mutations } = settingsStub([view])
  const control = createSubagentModelSelectionSettings(
    () => service,
    () =>
      llmStub(
        [
          { id: 'provider-a', models: ['model-1', 'model-2', 'model-1'] },
          { id: 'provider-b', models: ['model-3'] },
        ],
        ['provider-b'],
      ),
  )
  await control.setEnabled(true)
  assert.deepEqual(mutations, [
    {
      ns: TUI_SUBAGENT_MODEL_SELECTION_NS,
      ops: [
        { op: 'set', path: ['enabled'], value: true },
        {
          op: 'set',
          path: ['allowedModels'],
          value: [
            { provider: 'provider-a', model: 'model-1' },
            { provider: 'provider-a', model: 'model-2' },
          ],
        },
      ],
      expectedRevision: 9,
    },
  ])
})

test('enabling keeps an existing route list and disabling preserves it', async () => {
  const saved = [{ provider: 'provider-a', model: 'model-1' }]
  const view = namespace(TUI_SUBAGENT_MODEL_SELECTION_NS, { enabled: false, allowedModels: saved }, 3)
  const { service, mutations } = settingsStub([view])
  const control = createSubagentModelSelectionSettings(
    () => service,
    () => llmStub([{ id: 'provider-b', models: ['model-2'] }]),
  )
  await control.setEnabled(true)
  await control.setEnabled(false)
  assert.deepEqual(mutations, [
    {
      ns: TUI_SUBAGENT_MODEL_SELECTION_NS,
      ops: [{ op: 'set', path: ['enabled'], value: true }],
      expectedRevision: 3,
    },
    {
      ns: TUI_SUBAGENT_MODEL_SELECTION_NS,
      ops: [{ op: 'set', path: ['enabled'], value: false }],
      expectedRevision: 3,
    },
  ])
})

test('enabling without any advertised models fails without mutating, and mutate errors propagate', async () => {
  const view = namespace(TUI_SUBAGENT_MODEL_SELECTION_NS, { enabled: false, allowedModels: [] }, 2)
  const empty = settingsStub([view])
  const emptyControl = createSubagentModelSelectionSettings(
    () => empty.service,
    () => llmStub([]),
  )
  await assert.rejects(() => emptyControl.setEnabled(true), /No models are available/u)
  assert.deepEqual(empty.mutations, [])

  const failing = settingsStub([view], { mutateError: new Error('SETTINGS_CONFLICT') })
  const failingControl = createSubagentModelSelectionSettings(
    () => failing.service,
    () => llmStub([{ id: 'provider-a', models: ['model-1'] }]),
  )
  await assert.rejects(() => failingControl.setEnabled(false), /SETTINGS_CONFLICT/u)
})

test('setEnabled reports unavailable settings before attempting a write', async () => {
  const disabled = createSubagentModelSelectionSettings(
    () => settingsStub([], { writable: false }).service,
    () => undefined,
  )
  await assert.rejects(() => disabled.setEnabled(true), /unavailable/u)
  const missing = createSubagentModelSelectionSettings(
    () => settingsStub([]).service,
    () => undefined,
  )
  await assert.rejects(() => missing.setEnabled(false), /unavailable/u)
})
