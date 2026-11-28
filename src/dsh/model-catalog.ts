import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  LlmLike,
  LlmModelLike,
  LlmReasoningEffortLike,
  LlmResolvedModelLike,
} from './services.js'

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
  now?: () => number
  concurrency?: number
}

interface CacheEntry {
  at: number
  rows: readonly ModelChoice[]
}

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

  constructor(options: ModelCatalogOptions) {
    this.options = options
  }

  get isAvailable(): boolean {
    return this.options.llm !== undefined
  }

  async list(signal?: AbortSignal): Promise<readonly ModelChoice[]> {
    const now = this.options.now?.() ?? Date.now()
    if (this.cached !== undefined && now - this.cached.at < (this.options.ttlMs ?? 30_000)) {
      return this.cached.rows
    }
    const llm = this.options.llm
    if (llm === undefined) return []

    let providers
    try {
      providers = llm.listProviders()
    } catch {
      return []
    }

    const groups: Array<{ provider: string; providerName: string; models: readonly LlmModelLike[] }> = []
    for (const provider of providers) {
      if (signal?.aborted === true) return []
      try {
        groups.push({
          provider: provider.id,
          providerName: provider.name,
          models: await llm.listModels(provider.id),
        })
      } catch {
        // One broken provider must not hide the rest of the catalog.
        groups.push({ provider: provider.id, providerName: provider.name, models: [] })
      }
    }

    const rows: ModelChoice[] = []
    for (const group of groups) {
      for (const model of group.models) {
        if (signal?.aborted === true) return []
        let resolved: LlmResolvedModelLike | undefined
        try {
          resolved = await llm.resolveModelInfo(group.provider, model.id)
        } catch {
          resolved = undefined
        }
        rows.push({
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
        })
      }
    }

    this.cached = { at: now, rows }
    return rows
  }

  invalidate(): void {
    this.cached = undefined
  }
}

/** Read the live agent's recorded or fallback selection. */
export function currentSelection(agent: Agent): ModelSelectionChoice | undefined {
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
export function applyModelSelection(agent: Agent, selection: ModelSelectionChoice): void {
  agent.model.select({
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: selection.reasoningEffort as never }),
  })
}

export function sameSelection(a: ModelSelectionChoice | undefined, b: ModelSelectionChoice | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.provider === b.provider && a.model === b.model && a.reasoningEffort === b.reasoningEffort
}
