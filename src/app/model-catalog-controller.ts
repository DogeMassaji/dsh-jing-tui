/**
 * Unified model catalog, default-model and effective-effort state.
 *
 * The controller owns the short-lived model directory cache and reads/modifies
 * the DSH global default model; TUI view-models stay free of this state.
 */
import type { AgentDefaultModelPort } from '../core/ports/session.js'
import type { LlmLike } from '../core/ports/services.js'
import {
  type ModelAgentLike,
  type ModelChoice,
  ModelCatalog,
  type ModelSelectionChoice,
  currentSelection,
} from '../core/provider/model-catalog.js'

export interface ModelCatalogControllerOptions {
  readonly llm: () => LlmLike | undefined
  readonly agentDefaultModel: () => AgentDefaultModelPort | undefined
  readonly currentAgent: () => ModelAgentLike | undefined
  readonly now: () => number
  readonly onEffectiveEffortChanged?: () => void
}

export class ModelCatalogController {
  private catalog: ModelCatalog | undefined
  private catalogLlm: LlmLike | undefined
  private effectiveEffortValue: string | undefined
  private effectiveEffortKey: string | undefined

  constructor(private readonly options: ModelCatalogControllerOptions) {}

  get effectiveEffort(): string | undefined {
    return this.effectiveEffortValue
  }

  /** Drop cached model rows after a provider or catalog change. */
  invalidate(): void {
    this.catalog?.invalidate()
  }

  /** List rows from the current LLM catalog; a late LLM service is picked up lazily. */
  async list(signal?: AbortSignal): Promise<readonly ModelChoice[]> {
    const llm = this.options.llm()
    if (llm === undefined) return []
    if (this.catalog === undefined || this.catalogLlm !== llm) {
      this.catalog = new ModelCatalog({ llm, now: this.options.now })
      this.catalogLlm = llm
    }
    return this.catalog.list(signal)
  }

  /**
   * Resolve the adapter default effort for the live model and keep it for the
   * status bar. This is display state only: the global default stays unset
   * until the user picks a model+effort in `/model`.
   */
  resolveEffectiveEffort(): void {
    const agent = this.options.currentAgent()
    const selection = agent === undefined ? undefined : currentSelection(agent)
    if (selection?.reasoningEffort !== undefined) {
      this.effectiveEffortValue = undefined
      this.effectiveEffortKey = undefined
      return
    }
    const provider = selection?.provider
    const model = selection?.model
    const llm = this.options.llm()
    if (provider === undefined || model === undefined || llm === undefined) {
      this.effectiveEffortValue = undefined
      this.effectiveEffortKey = undefined
      return
    }
    const key = `${provider}\u0000${model}`
    if (this.effectiveEffortKey === key) return
    this.effectiveEffortKey = key
    this.effectiveEffortValue = undefined
    void llm
      .resolveModelInfo(provider, model)
      .then((info) => {
        if (this.effectiveEffortKey !== key) return
        this.effectiveEffortValue = info.reasoning?.defaultEffort
        this.options.onEffectiveEffortChanged?.()
      })
      .catch(() => {
        if (this.effectiveEffortKey === key) this.effectiveEffortValue = undefined
      })
  }

  /** Complete default route, or undefined when the deployment names none. */
  defaultSelection(): ModelSelectionChoice | undefined {
    let global: ReturnType<AgentDefaultModelPort['currentSelection']> | undefined
    try {
      global = this.options.agentDefaultModel()?.currentSelection()
    } catch {
      global = undefined
    }
    if (global?.provider === undefined || global.model === undefined) return undefined
    return {
      provider: global.provider,
      model: global.model,
      ...(global.reasoningEffort === undefined ? {} : { reasoningEffort: global.reasoningEffort }),
    }
  }

  /** Route the effort picker: the live session's route, else the default. */
  currentSelection(): ModelSelectionChoice | undefined {
    const agent = this.options.currentAgent()
    if (agent !== undefined) return currentSelection(agent) ?? this.defaultSelection()
    return this.defaultSelection()
  }

  /** Persist a model route as the global default; failures surface as a notice. */
  async persistDefaultSelection(selection: ModelSelectionChoice): Promise<void> {
    const defaults = this.options.agentDefaultModel()
    if (defaults === undefined) return
    await defaults.saveSelection({
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort as never }),
    })
  }
}
