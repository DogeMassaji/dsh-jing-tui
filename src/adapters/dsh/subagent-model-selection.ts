import type {
  LlmLike,
  SettingsLike,
  SettingsNamespaceLike,
  SettingsPathOpLike,
  SubagentModelSelectionSettingsLike,
} from './services.js'

/** Profile entry id of the TUI bundle's own optional host row. */
export const TUI_SUBAGENT_MODEL_SELECTION_NS = 'dsh-jing-tui-subagent-model-selection-settings'
/** Profile entry id of the official web/desktop row in mixed profiles. */
export const OFFICIAL_SUBAGENT_MODEL_SELECTION_NS = 'subagent-model-selection-settings'

interface AllowedModelRoute {
  readonly provider: string
  readonly model: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Keep only exact non-empty route pairs and drop duplicates. */
function parseRoutes(value: unknown): AllowedModelRoute[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const routes: AllowedModelRoute[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const provider = typeof entry.provider === 'string' ? entry.provider.trim() : ''
    const model = typeof entry.model === 'string' ? entry.model.trim() : ''
    if (provider === '' || model === '') continue
    const key = `${provider}\0${model}`
    if (seen.has(key)) continue
    seen.add(key)
    routes.push({ provider, model })
  }
  return routes
}

function selectionNamespace(settings: SettingsLike): SettingsNamespaceLike | undefined {
  const views = settings.describe()
  for (const ns of [TUI_SUBAGENT_MODEL_SELECTION_NS, OFFICIAL_SUBAGENT_MODEL_SELECTION_NS]) {
    const view = views.find((entry) => entry.ns === ns)
    if (view !== undefined) return view
  }
  return undefined
}

/** Every provider/model pair currently advertised by the host catalog. */
async function catalogRoutes(llm: LlmLike | undefined): Promise<AllowedModelRoute[]> {
  if (llm === undefined) return []
  let providers: readonly { readonly id: string }[]
  try {
    providers = llm.listProviders()
  } catch {
    return []
  }
  const seen = new Set<string>()
  const routes: AllowedModelRoute[] = []
  for (const provider of providers) {
    if (typeof provider.id !== 'string' || provider.id === '') continue
    let models: readonly { readonly id: string }[]
    try {
      models = await llm.listModels(provider.id)
    } catch {
      // One broken provider must not hide the rest of the catalog.
      continue
    }
    for (const model of models) {
      if (typeof model.id !== 'string' || model.id === '') continue
      const key = `${provider.id}\0${model.id}`
      if (seen.has(key)) continue
      seen.add(key)
      routes.push({ provider: provider.id, model: model.id })
    }
  }
  return routes
}

/**
 * Lazy structural adapter over the host settings and LLM services. Services
 * are probed on every call so late-arriving or reloaded instances stay live.
 */
export function createSubagentModelSelectionSettings(
  settings: () => SettingsLike | undefined,
  llm: () => LlmLike | undefined,
): SubagentModelSelectionSettingsLike {
  const resolve = (): { service: SettingsLike; view: SettingsNamespaceLike } => {
    const service = settings()
    if (service === undefined || service.writable !== true) {
      throw new Error('Subagent model selection settings are unavailable')
    }
    const view = selectionNamespace(service)
    if (view === undefined) throw new Error('Subagent model selection settings are unavailable')
    return { service, view }
  }
  return {
    read() {
      try {
        const { view } = resolve()
        const value = isRecord(view.value) ? view.value : undefined
        return { enabled: value?.enabled === true }
      } catch {
        return undefined
      }
    },
    async setEnabled(enabled) {
      const { service, view } = resolve()
      const ops: SettingsPathOpLike[] = [{ op: 'set', path: ['enabled'], value: enabled }]
      if (enabled) {
        const value = isRecord(view.value) ? view.value : {}
        if (parseRoutes(value.allowedModels).length === 0) {
          const routes = await catalogRoutes(llm())
          if (routes.length === 0) {
            throw new Error('No models are available to allow for subagent selection')
          }
          ops.push({ op: 'set', path: ['allowedModels'], value: routes })
        }
      }
      await service.mutate(view.ns, ops, view.revision)
    },
  }
}
