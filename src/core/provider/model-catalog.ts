import type {
  LlmLike,
  LlmModelLike,
  LlmProviderLike,
  LlmReasoningEffortLike,
  LlmResolvedModelLike,
} from '../ports/services.js'

/** Minimal live-agent model face used by selection helpers. */
export interface ModelAgentLike {
  readonly model: {
    current(): { provider: string; model: string; reasoningEffort?: string } | undefined
    select(selection: { provider: string; model: string; reasoningEffort?: string }): void
  }
}

export interface ModelChoice {
  provider: string
  providerName: string
  model: string
  name: string
  description?: string
  contextWindow?: number
  efforts: readonly LlmReasoningEffortLike[]
  defaultEffort?: string
}

export interface ModelSelectionChoice {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface ModelCatalogOptions {
  llm?: LlmLike
  ttlMs?: number
  /** Injected clock; core never reads the wall clock directly. */
  now: () => number
  concurrency?: number
}

interface CacheEntry {
  at: number
  rows: readonly ModelChoice[]
}

/** Bound invalidation retries so a continuously changing host catalog cannot spin forever. */
const MAX_LIST_ATTEMPTS = 3

/**
 * Builds the model picker from the DSH LLM catalog.
 *
 * `listModels` supplies provider/model identity; `resolveModelInfo` adds the
 * context window and selectable reasoning efforts. A model whose metadata
 * lookup fails still appears, just without those extras. The catalog is cached
 * briefly so opening `/model` twice does not re-resolve every route.
 */
export class ModelCatalog {
  private readonly options: ModelCatalogOptions
  private cached: CacheEntry | undefined
  private generation = 0

  constructor(options: ModelCatalogOptions) {
    this.options = options
  }

  get isAvailable(): boolean {
    return this.options.llm !== undefined
  }

  /** Drop the cached model rows after a provider or catalog change. */
  invalidate(): void {
    this.generation += 1
    this.cached = undefined
  }

  async list(signal?: AbortSignal): Promise<readonly ModelChoice[]> {
    const aborted = (): boolean => signal?.aborted === true
    for (let attempt = 0; attempt < MAX_LIST_ATTEMPTS; attempt += 1) {
      if (aborted()) return []
      const generation = this.generation
      const now = this.options.now()
      if (this.cached !== undefined && now - this.cached.at < (this.options.ttlMs ?? 30_000)) {
        return this.cached.rows
      }
      const llm = this.options.llm
      if (llm === undefined) return []

      let providers: readonly LlmProviderLike[]
      try {
        providers = llm.listProviders()
      } catch {
        return []
      }

      const groups = await Promise.all(
        providers.map(async (provider) => {
          try {
            return {
              provider: provider.id,
              providerName: provider.name,
              models: await llm.listModels(provider.id),
            }
          } catch {
            // One broken provider must not hide the rest of the catalog.
            return { provider: provider.id, providerName: provider.name, models: [] as readonly LlmModelLike[] }
          }
        }),
      )
      // Invalidation means the host catalog changed while this read was in
      // flight (for example the first deepseek model listing). Retry against
      // the latest generation instead of reporting an empty catalog.
      if (aborted()) return []
      if (generation !== this.generation) continue
      const stale = (): boolean => aborted() || generation !== this.generation

      const pairs = groups.flatMap((group) => group.models.map((model) => ({ group, model })))
      const rows = new Array<ModelChoice>(pairs.length)
      let cursor = 0
      const worker = async (): Promise<void> => {
        while (true) {
          if (stale()) return
          const index = cursor
          cursor += 1
          const pair = pairs[index]
          if (pair === undefined) return
          let resolved: LlmResolvedModelLike | undefined
          try {
            resolved = await llm.resolveModelInfo(pair.group.provider, pair.model.id)
          } catch {
            resolved = undefined
          }
          const { group, model } = pair
          rows[index] = {
            provider: group.provider,
            providerName: group.providerName,
            model: model.id,
            name: model.name,
            ...(model.description === undefined ? {} : { description: model.description }),
            ...(resolved?.context === undefined ? {} : { contextWindow: resolved.context.contextWindow }),
            efforts: resolved?.reasoning?.efforts ?? [],
            ...(resolved?.reasoning?.defaultEffort === undefined
              ? {}
              : { defaultEffort: resolved.reasoning.defaultEffort }),
          }
        }
      }
      const concurrency = Math.max(1, Math.floor(this.options.concurrency ?? 4))
      await Promise.all(Array.from({ length: Math.min(concurrency, pairs.length) }, () => worker()))
      if (aborted()) return []
      if (generation !== this.generation) continue

      const complete = rows.filter((row): row is ModelChoice => row !== undefined)
      this.cached = { at: now, rows: complete }
      return complete
    }
    throw new Error('model catalog kept changing while it was being read')
  }
}

/** Read the live agent's recorded or fallback selection. */
export function currentSelection(agent: ModelAgentLike): ModelSelectionChoice | undefined {
  try {
    const selection = agent.model.current()
    if (selection === undefined) return undefined
    return {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    }
  } catch {
    return undefined
  }
}

/** Apply a selection to the current session; the next model step uses it. */
export function applyModelSelection(agent: ModelAgentLike, selection: ModelSelectionChoice): void {
  agent.model.select({
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort as never }),
  })
}

export function sameSelection(a: ModelSelectionChoice | undefined, b: ModelSelectionChoice | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.provider === b.provider && a.model === b.model && a.reasoningEffort === b.reasoningEffort
}
