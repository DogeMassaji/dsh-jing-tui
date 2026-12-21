import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { LlmLike } from '../src/core/ports/services.js'
import {
  applyModelSelection,
  currentSelection,
  ModelCatalog,
  sameSelection,
} from '../src/core/provider/model-catalog.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { ModelModal } from '../src/ui/model-modal.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

class FakeLlm implements LlmLike {
  readonly calls: string[] = []
  failProvider: string | undefined
  failResolve: string | undefined

  listProviders(): readonly { id: string; name: string }[] {
    return [
      { id: 'p1', name: 'Provider one' },
      { id: 'p2', name: 'Provider two' },
    ]
  }

  async listModels(provider: string): Promise<readonly { provider: string; id: string; name: string }[]> {
    this.calls.push(`list:${provider}`)
    if (provider === this.failProvider) throw new Error('provider down')
    return provider === 'p1'
      ? [
          { provider, id: 'm1', name: 'Model one' },
          { provider, id: 'm2', name: 'Model two' },
        ]
      : [{ provider, id: 'm3', name: 'Model three' }]
  }

  async resolveModelInfo(
    provider: string,
    model: string,
  ): Promise<
    | never
    | {
        provider: string
        id: string
        name: string
        context: { contextWindow: number }
        reasoning: { efforts: { id: string; name: string }[]; defaultEffort: string }
      }
  > {
    if (model === this.failResolve) throw new Error('metadata down')
    return {
      provider,
      id: model,
      name: `resolved ${model}`,
      context: { contextWindow: 64_000 },
      reasoning: {
        efforts: [
          { id: 'low', name: 'Low' },
          { id: 'high', name: 'High' },
        ],
        defaultEffort: 'low',
      },
    } as never
  }
}

function agent(selection?: { provider: string; model: string; reasoningEffort?: string }): Agent {
  const calls: unknown[] = []
  const fake = {
    id: 's',
    model: {
      current: () => selection,
      select: (next: unknown) => calls.push(next),
    },
    selectionCalls: calls,
  }
  return fake as unknown as Agent
}

test('builds the catalog from the DSH LLM directory and caches it', async () => {
  const llm = new FakeLlm()
  let now = 1_000
  const catalog = new ModelCatalog({ llm, now: () => now, ttlMs: 30_000 })
  const rows = await catalog.list()
  assert.deepEqual(
    rows.map((row) => `${row.provider}/${row.model}`),
    ['p1/m1', 'p1/m2', 'p2/m3'],
  )
  assert.equal(rows[0]?.contextWindow, 64_000)
  assert.deepEqual(
    rows[0]?.efforts.map((effort) => effort.id),
    ['low', 'high'],
  )
  assert.equal(rows[0]?.defaultEffort, 'low')

  const calls = llm.calls.length
  await catalog.list()
  assert.equal(llm.calls.length, calls)
  now += 31_000
  await catalog.list()
  assert.ok(llm.calls.length > calls)
})

test('invalidate drops cached rows and re-reads the LLM catalog', async () => {
  const llm = new FakeLlm()
  const catalog = new ModelCatalog({ llm, now: () => 1_000, ttlMs: 300_000 })
  await catalog.list()
  const calls = llm.calls.length
  catalog.invalidate()
  await catalog.list()
  assert.ok(llm.calls.length > calls)
})

test('a broken provider or metadata lookup does not hide the rest', async () => {
  const llm = new FakeLlm()
  llm.failProvider = 'p2'
  llm.failResolve = 'm2'
  const catalog = new ModelCatalog({ llm, now: () => 1_000 })
  const rows = await catalog.list()
  assert.deepEqual(
    rows.map((row) => row.model),
    ['m1', 'm2'],
  )
  assert.equal(rows[1]?.contextWindow, undefined)
  assert.deepEqual(rows[1]?.efforts, [])
})

test('missing LLM service yields an empty catalog and reports unavailability', async () => {
  const catalog = new ModelCatalog({ now: () => 1_000 })
  assert.equal(catalog.isAvailable, false)
  assert.deepEqual(await catalog.list(), [])
})

test('applies and compares model selections through the agent', () => {
  const target = agent()
  const calls = (target as unknown as { selectionCalls: unknown[] }).selectionCalls
  applyModelSelection(target, { provider: 'p1', model: 'm1', reasoningEffort: 'high' })
  assert.deepEqual(calls, [{ provider: 'p1', model: 'm1', reasoningEffort: 'high' }])
  assert.equal(currentSelection(target), undefined)
  assert.equal(sameSelection({ provider: 'p', model: 'm' }, { provider: 'p', model: 'm' }), true)
  assert.equal(
    sameSelection({ provider: 'p', model: 'm' }, { provider: 'p', model: 'm', reasoningEffort: 'high' }),
    false,
  )
})

test('model modal filters, cycles reasoning effort and applies the selection', () => {
  const target = agent({ provider: 'p1', model: 'm1', reasoningEffort: 'low' })
  const applied: unknown[] = []
  const modal = new ModelModal({
    rows: [
      {
        provider: 'p1',
        providerName: 'P1',
        model: 'm1',
        name: 'Model one',
        contextWindow: 64_000,
        efforts: [
          { id: 'low', name: 'Low' },
          { id: 'high', name: 'High' },
        ],
        defaultEffort: 'low',
      },
      { provider: 'p2', providerName: 'P2', model: 'm3', name: 'Model three', efforts: [] },
    ],
    current: target.model.current(),
    defaultSelection: { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
    i18n,
    theme,
    onApply: (_choice, selection) => applied.push(selection),
    onCancel: () => {},
  })
  const text = modal
    .render(80)
    .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
    .join('\n')
  assert.match(text, /p1\/m1/)
  // One row per model: identity and current/default tags; context and effort
  // moved to the second step or the focused hint.
  assert.match(text, /❯ p1\/m1 · Model one \[current\] \(default\)/u)
  assert.doesNotMatch(text, /❯ ·/u)
  assert.doesNotMatch(text, /ctx \d|effort (?:Low|High|default)/)
  assert.equal(text.split('\n').filter((line) => line.includes('Model three')).length, 1)
  const wide = modal
    .render(120)
    .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
    .join('\n')
  assert.match(wide, /❯ p1\/m1 · Model one \[current\] \(default\)/u)
  assert.match(wide, /   p2\/m3 · Model three/)
  for (const line of modal.render(120)) assert.ok(visibleWidth(line) <= 120)

  // Enter asks for the effort; the recorded effort is preselected.
  modal.handleInput('\r')
  const effortStep = modal
    .render(80)
    .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
    .join('\n')
  assert.match(effortStep, /Reasoning effort · p1\/m1/u)
  assert.match(effortStep, /❯ Low \[current\]/u)
  assert.match(effortStep, /High \(default\)/u)
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.deepEqual(applied[0], { provider: 'p1', model: 'm1', reasoningEffort: 'high' })

  const filtered: unknown[] = []
  const second = new ModelModal({
    rows: [
      { provider: 'p1', providerName: 'Alpha', model: 'm1', name: 'One', efforts: [] },
      { provider: 'p2', providerName: 'Beta', model: 'm2', name: 'Two', efforts: [] },
    ],
    current: agent().model.current(),
    i18n,
    theme,
    onApply: (_choice, selection) => filtered.push(selection),
    onCancel: () => {},
  })
  for (const char of 'beta') second.handleInput(char)
  second.handleInput('\r')
  assert.deepEqual(filtered[0], { provider: 'p2', model: 'm2' })
})

test('Enter opens an effort step that preselects the effective effort', () => {
  const applied: unknown[] = []
  const target = agent({ provider: 'p1', model: 'm1', reasoningEffort: 'high' })
  const modal = new ModelModal({
    rows: [
      {
        provider: 'p1',
        providerName: 'P1',
        model: 'm1',
        name: 'Model one',
        efforts: [
          { id: 'low', name: 'Low' },
          { id: 'high', name: 'High' },
        ],
        defaultEffort: 'low',
      },
      {
        provider: 'p2',
        providerName: 'P2',
        model: 'm2',
        name: 'Model two',
        efforts: [
          { id: 'low', name: 'Low' },
          { id: 'high', name: 'High' },
        ],
        defaultEffort: 'low',
      },
    ],
    current: target.model.current(),
    i18n,
    theme,
    onApply: (_choice, selection) => applied.push(selection),
    onCancel: () => {},
  })
  const text = (): string =>
    modal
      .render(120)
      .map((line) => stripTerminalSequences(line))
      .join('\n')
  assert.match(text(), /❯ p1\/m1 · Model one \[current\]/u)
  modal.handleInput('\r')
  // The session's recorded effort wins over the model's declared default.
  assert.match(text(), /❯ High \[current\]/u)

  // Esc goes back to the model list; the effort step is not a cancel.
  modal.handleInput('\u001b')
  assert.match(text(), /Model and reasoning/)
  assert.doesNotMatch(text(), /Reasoning effort/)

  modal.handleInput('\r')
  assert.match(text(), /❯ High/)
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.deepEqual(applied[0], { provider: 'p1', model: 'm1', reasoningEffort: 'low' })
})

test('the model search box draws a single prompt glyph', () => {
  const modal = new ModelModal({
    rows: [{ provider: 'p', providerName: 'P', model: 'm', name: 'Model', efforts: [] }],
    i18n,
    theme,
    onApply: () => {},
    onCancel: () => {},
  })
  const line = modal
    .render(80)
    .map((entry) => stripTerminalSequences(entry))
    .find((entry) => entry.includes('Search provider'))
  assert.ok(line !== undefined)
  assert.match(line, /^ > Search provider/u)
  assert.equal((line.match(/>/gu) ?? []).length, 1)
})

test('model modal cancels without applying the current selection', () => {
  const target = agent({ provider: 'p1', model: 'm1' })
  let applied = 0
  let cancelled = 0
  const modal = new ModelModal({
    rows: [{ provider: 'p1', providerName: 'P1', model: 'm1', name: 'Model one', efforts: [] }],
    current: target.model.current(),
    i18n,
    theme,
    onApply: () => {
      applied += 1
    },
    onCancel: () => {
      cancelled += 1
    },
  })
  modal.handleInput('\r')
  assert.equal(applied, 0)
  assert.equal(cancelled, 1)
})

test('model modal shows a loading state that can be replaced or cancelled', () => {
  let cancelled = 0
  const modal = new ModelModal({
    rows: [],
    current: undefined,
    i18n,
    theme,
    onApply: () => {},
    onCancel: () => {
      cancelled += 1
    },
  })
  assert.match(
    modal
      .render(80)
      .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
      .join('\n'),
    /Loading models/,
  )
  modal.setRows([{ provider: 'p', providerName: 'P', model: 'm', name: 'Model', efforts: [] }])
  assert.match(
    modal
      .render(80)
      .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
      .join('\n'),
    /p\/m/,
  )
  modal.handleInput('\u001b')
  assert.equal(cancelled, 1)
})

test('model modal search rows, tags, focused hints and effort descriptions follow the style rules', () => {
  const rows = [
    {
      provider: 'p1',
      providerName: 'P1',
      model: 'm1',
      name: 'Model one',
      description: 'Reasoning model',
      contextWindow: 128_000,
      efforts: [
        { id: 'low', name: 'Low', description: 'Fast replies' },
        { id: 'high', name: 'High', description: 'More reasoning effort' },
      ],
      defaultEffort: 'low',
    },
    { provider: 'p2', providerName: 'P2', model: 'm2', name: 'Model two', efforts: [] },
  ]
  const modal = new ModelModal({
    rows,
    current: { provider: 'p1', model: 'm1', reasoningEffort: 'low' },
    defaultSelection: { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
    i18n,
    theme,
    onApply: () => {},
    onCancel: () => {},
  })
  const rawRows = modal.render(120)
  const raw = rawRows.join('\n')
  const plain = rawRows.map((line) => stripTerminalSequences(line)).join('\n')
  const searchRow = rawRows.find((line) => stripTerminalSequences(line).startsWith(' > ')) ?? ''
  assert.ok(searchRow.startsWith(` ${theme.muted('> ')}`), 'search prompt is muted')
  assert.ok(searchRow.includes(theme.muted('S')), 'search placeholder is muted')
  assert.match(stripTerminalSequences(searchRow), /^ > Search provider or model/u)

  const selected = rawRows.find((line) => stripTerminalSequences(line).includes('p1/m1')) ?? ''
  assert.ok(selected.includes(theme.selected('❯ p1/m1 · Model one [current] (default)')))
  const unselected = rawRows.find((line) => stripTerminalSequences(line).includes('p2/m2')) ?? ''
  assert.ok(unselected.includes(theme.text('p2/m2')), 'unselected model id uses theme.text')
  assert.ok(unselected.includes(theme.muted(' · Model two')), 'unselected name is muted')
  assert.equal(unselected.includes('\u001b[1m'), false)
  assert.ok(raw.includes(theme.muted('Reasoning model · 128k context')), 'focused description and context are muted')
  assert.match(plain, /type to search · ↑\/↓ model · enter next · esc cancel/u)

  for (const char of 'p1') modal.handleInput(char)
  const typedSearch = modal.render(120).find((line) => stripTerminalSequences(line).startsWith(' > ')) ?? ''
  assert.match(stripTerminalSequences(typedSearch), /^ > p1/u)
  assert.ok(typedSearch.startsWith(` ${theme.muted('> ')}${theme.text('x').split('x')[0]}`))

  modal.handleInput('\r')
  const effortRows = modal.render(120)
  const effortRaw = effortRows.join('\n')
  const effortPlain = effortRows.map((line) => stripTerminalSequences(line)).join('\n')
  assert.ok(effortRaw.includes(theme.selected('❯ Low [current]')), 'selected effort is one selected span')
  assert.ok(effortRaw.includes(theme.muted('Fast replies')), 'focused effort description is muted in the hint')
  assert.match(effortPlain, /High \(default\)/u)
  const highRow = effortRows.find((line) => stripTerminalSequences(line).trimStart().startsWith('High')) ?? ''
  assert.ok(highRow.includes(theme.text('High')), 'unselected effort label uses theme.text')
  assert.ok(highRow.includes(theme.muted(' (default)')), 'unselected effort tag is muted')
  assert.match(effortPlain, /↑\/↓ select · enter apply · esc back/u)

  modal.handleInput('\u001b[B')
  const movedEffort = modal
    .render(120)
    .map((line) => stripTerminalSequences(line))
    .join('\n')
  assert.match(movedEffort, /More reasoning effort/u)
  assert.doesNotMatch(movedEffort, /Fast replies/u)

  const noColor = createTheme('256color', false)
  const plainModal = new ModelModal({
    rows,
    current: { provider: 'p1', model: 'm1', reasoningEffort: 'low' },
    i18n,
    theme: noColor,
    onApply: () => {},
    onCancel: () => {},
  })
  plainModal.focused = false
  for (const width of [20, 80, 120]) {
    for (const line of plainModal.render(width)) {
      assert.equal(line.includes('\u001b'), false, `model colourless at ${width}`)
      assert.ok(visibleWidth(line) <= width, `model width ${width}: ${visibleWidth(line)}`)
    }
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `model width ${width}: ${visibleWidth(line)}`)
    }
  }
})

test('model modal budgets wrapped hints under maxRows and uses its own no-match copy', () => {
  const rows = [
    {
      provider: 'p1',
      providerName: 'P1',
      model: 'm1',
      name: 'Model one',
      description:
        'A long model description that wraps across several lines on a narrow terminal and must be trimmed before the keys disappear.',
      contextWindow: 128_000,
      efforts: [],
    },
    ...Array.from({ length: 9 }, (_, index) => ({
      provider: 'p1',
      providerName: 'P1',
      model: `m${index + 2}`,
      name: `Model ${index + 2}`,
      efforts: [],
    })),
  ]
  const modal = new ModelModal({
    rows,
    i18n,
    theme,
    maxRows: () => 12,
    onApply: () => {},
    onCancel: () => {},
  })
  const rendered = modal.render(40)
  assert.ok(rendered.length <= 12, `modal exceeds budget: ${rendered.length}`)
  const text = rendered.map((line) => stripTerminalSequences(line)).join('\n')
  assert.match(text, /type to search/u, 'key hints survive description trimming')
  assert.match(text, /128k context/u)
  for (const line of rendered) assert.ok(visibleWidth(line) <= 40)

  const empty = new ModelModal({
    rows,
    i18n,
    theme,
    onApply: () => {},
    onCancel: () => {},
  })
  for (const char of 'zzz') empty.handleInput(char)
  assert.match(
    empty
      .render(80)
      .map((line) => stripTerminalSequences(line))
      .join('\n'),
    /No matching models\./u,
  )

  const errorModal = new ModelModal({
    rows: [],
    i18n,
    theme,
    maxRows: () => 10,
    onApply: () => {},
    onCancel: () => {},
  })
  errorModal.setError('The model catalog is unavailable because a very long reason keeps wrapping here.')
  const errorRows = errorModal.render(40)
  assert.ok(errorRows.length <= 10, `error state exceeds budget: ${errorRows.length}`)
})

test('an invalidated in-flight request retries and never writes stale rows over a newer cache', async () => {
  let releaseOld: ((models: readonly { provider: string; id: string; name: string }[]) => void) | undefined
  let calls = 0
  const llm: LlmLike = {
    listProviders: () => [{ id: 'p1', name: 'Provider one' }],
    listModels: (provider) => {
      calls += 1
      if (calls === 1) {
        return new Promise((resolve) => {
          releaseOld = resolve
        })
      }
      return Promise.resolve([{ provider, id: 'new-model', name: 'New model' }])
    },
    resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model }),
  }
  let now = 1_000
  const catalog = new ModelCatalog({ llm, now: () => now, ttlMs: 300_000 })
  const stale = catalog.list()
  assert.ok(releaseOld !== undefined)
  catalog.invalidate()
  const fresh = await catalog.list()
  assert.deepEqual(
    fresh.map((row) => row.model),
    ['new-model'],
  )
  releaseOld?.([{ provider: 'p1', id: 'old-model', name: 'Old model' }])
  assert.deepEqual(
    (await stale).map((row) => row.model),
    ['new-model'],
    'the invalidated request retries and reads the fresh cache',
  )
  now += 1_000
  const cached = await catalog.list()
  assert.deepEqual(
    cached.map((row) => row.model),
    ['new-model'],
  )
  assert.equal(calls, 2, 'the fresh cache is served without re-reading the old request')

  catalog.invalidate()
  const invalidatedOnly = catalog.list()
  catalog.invalidate()
  assert.deepEqual(
    (await invalidatedOnly).map((row) => row.model),
    ['new-model'],
    'invalidation without a newer caller still retries instead of returning an empty catalog',
  )
  assert.equal(calls, 4)
})

test('an invalidation during the first listing retries instead of returning an empty catalog', async () => {
  let catalog: ModelCatalog | undefined
  let calls = 0
  const llm: LlmLike = {
    listProviders: () => [{ id: 'p1', name: 'Provider one' }],
    listModels: async (provider) => {
      calls += 1
      if (calls === 1) catalog?.invalidate()
      return [{ provider, id: calls === 1 ? 'stale-model' : 'fresh-model', name: 'Model' }]
    },
    resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model }),
  }
  catalog = new ModelCatalog({ llm, now: () => 1_000, ttlMs: 300_000 })
  const rows = await catalog.list()
  assert.deepEqual(
    rows.map((row) => row.model),
    ['fresh-model'],
  )
  assert.equal(calls, 2)
  assert.deepEqual(
    (await catalog.list()).map((row) => row.model),
    ['fresh-model'],
    'the retried rows are cached',
  )
})

test('an invalidation during metadata resolution retries without caching the stale rows', async () => {
  let catalog: ModelCatalog | undefined
  let listCalls = 0
  let metadataCalls = 0
  const llm: LlmLike = {
    listProviders: () => [{ id: 'p1', name: 'Provider one' }],
    listModels: async (provider) => {
      listCalls += 1
      return [{ provider, id: listCalls === 1 ? 'stale-model' : 'fresh-model', name: 'Model' }]
    },
    resolveModelInfo: async (provider, model) => {
      metadataCalls += 1
      if (metadataCalls === 1) catalog?.invalidate()
      return { provider, id: model, name: model }
    },
  }
  catalog = new ModelCatalog({ llm, now: () => 1_000, ttlMs: 300_000 })
  const rows = await catalog.list()
  assert.deepEqual(
    rows.map((row) => row.model),
    ['fresh-model'],
  )
  assert.equal(listCalls, 2)
  assert.equal(metadataCalls, 2)
  assert.deepEqual(
    (await catalog.list()).map((row) => row.model),
    ['fresh-model'],
    'the retried rows are cached instead of the invalidated metadata',
  )
})

test('an aborted read returns an empty catalog without further I/O', async () => {
  let listProvidersCalls = 0
  let listModelsCalls = 0
  let metadataCalls = 0
  const controller = new AbortController()
  const llm: LlmLike = {
    listProviders: () => {
      listProvidersCalls += 1
      return [{ id: 'p1', name: 'Provider one' }]
    },
    listModels: async (provider) => {
      listModelsCalls += 1
      controller.abort()
      return [{ provider, id: 'm1', name: 'Model' }]
    },
    resolveModelInfo: async (provider, model) => {
      metadataCalls += 1
      return { provider, id: model, name: model }
    },
  }
  const catalog = new ModelCatalog({ llm, now: () => 0 })
  assert.deepEqual(await catalog.list(controller.signal), [])
  assert.equal(listModelsCalls, 1)
  assert.equal(metadataCalls, 0)

  const preAborted = new AbortController()
  preAborted.abort()
  assert.deepEqual(await catalog.list(preAborted.signal), [])
  assert.equal(listProvidersCalls, 1)
  assert.equal(listModelsCalls, 1)
  assert.equal(metadataCalls, 0)
})

test('continuous invalidation stops after a bounded number of retries', async () => {
  let catalog: ModelCatalog | undefined
  let calls = 0
  const llm: LlmLike = {
    listProviders: () => [{ id: 'p1', name: 'Provider one' }],
    listModels: async (provider) => {
      calls += 1
      catalog?.invalidate()
      return [{ provider, id: `m${calls}`, name: 'Model' }]
    },
    resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model }),
  }
  catalog = new ModelCatalog({ llm, now: () => 0 })
  await assert.rejects(catalog.list(), /model catalog kept changing/u)
  assert.equal(calls, 3)
})
