/**
 * Pure provider add/edit/delete state machines and validation helpers.
 *
 * The UI answers one prompt at a time; the wizard owns validation, draft
 * secrets, review lines and the write / rollback order. Only `discover`,
 * `apply` and credential inspection touch the injected host.
 */
import {
  deriveKeyRef,
  redactSecretText,
  sharedKeyRefRoutes,
  PROVIDER_PROTOCOLS,
  type ProviderAdminHost,
  type ProviderDiscoveryOutcome,
  type ProviderProtocol,
  type ProviderRouteView,
  type ProviderSnapshot,
  type ProviderWriteOutcome,
} from './provider-admin.js'
import type { CredentialInfoLike, LlmDiscoveredModelLike } from './services.js'

export interface WizardError {
  readonly key: string
  readonly params?: Readonly<Record<string, string | number>>
}

export type WizardSubmitResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: WizardError }

export interface WizardChoiceItem {
  readonly id: string
  readonly labelKey: string
  readonly labelParams?: Readonly<Record<string, string | number>>
  readonly descriptionKey?: string
  readonly descriptionParams?: Readonly<Record<string, string | number>>
  readonly disabled?: boolean
  readonly active?: boolean
}

export interface WizardLine {
  readonly labelKey: string
  readonly value: string
  readonly muted?: boolean
}

export interface WizardModelItem {
  readonly id: string
  readonly labelKey: string
  readonly labelParams?: Readonly<Record<string, string | number>>
  readonly descriptionKey?: string
  readonly descriptionParams?: Readonly<Record<string, string | number>>
}

export type WizardPrompt =
  | {
      readonly kind: 'choice'
      readonly id: string
      readonly titleKey: string
      readonly hintKey?: string
      readonly items: readonly WizardChoiceItem[]
      readonly initialId?: string
      readonly searchable?: boolean
    }
  | {
      readonly kind: 'text'
      readonly id: string
      readonly titleKey: string
      readonly hintKey?: string
      readonly initialValue?: string
      readonly placeholderKey?: string
      readonly allowEmpty?: boolean
      readonly notice?: WizardError
    }
  | {
      readonly kind: 'secret'
      readonly id: 'apiKey'
      readonly titleKey: string
      readonly hintKey?: string
      readonly placeholderKey?: string
    }
  | {
      readonly kind: 'multiSelect'
      readonly id: 'models'
      readonly titleKey: string
      readonly hintKey?: string
      readonly items: readonly WizardModelItem[]
      readonly selected: readonly string[]
    }
  | {
      readonly kind: 'review'
      readonly id: 'review'
      readonly titleKey: string
      readonly lines: readonly WizardLine[]
      readonly warnings: readonly WizardError[]
    }
  | {
      readonly kind: 'discover'
      readonly id: 'discover'
      readonly titleKey: string
      readonly hintKey?: string
    }
  | {
      readonly kind: 'start-auth'
      readonly id: 'start-auth'
      readonly titleKey: string
      readonly hintKey?: string
    }

export type ProviderApplyResult =
  | { readonly kind: 'applied'; readonly route: string; readonly warnings: readonly WizardError[] }
  | { readonly kind: 'conflict'; readonly message?: string; readonly warnings: readonly WizardError[] }
  | {
      readonly kind: 'refused'
      readonly error: WizardError
      readonly message?: string
      readonly warnings: readonly WizardError[]
    }
  | {
      readonly kind: 'unavailable'
      readonly error: WizardError
      readonly message?: string
      readonly warnings: readonly WizardError[]
    }

export const ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
export const MAX_ROUTE_LENGTH = 64
export const MAX_API_KEY_BYTES = 8 * 1024

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u

function fail(key: string, params?: Readonly<Record<string, string | number>>): { readonly ok: false; readonly error: WizardError } {
  return { ok: false, error: { key, ...(params === undefined ? {} : { params }) } }
}

export function validateRouteId(value: string, taken: readonly string[]): WizardSubmitResult {
  const route = value.trim()
  if (route === '') return fail('provider.error.routeRequired')
  if (route.length > MAX_ROUTE_LENGTH || !ROUTE_PATTERN.test(route)) return fail('provider.error.routeInvalid')
  if (taken.includes(route)) return fail('provider.error.routeTaken', { route })
  return { ok: true }
}

export function validateDisplayName(value: string): WizardSubmitResult {
  if (CONTROL_CHARACTERS.test(value)) return fail('provider.error.displayNameInvalid')
  return { ok: true }
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLocaleLowerCase()
  return host === 'localhost' || host === '::1' || host === '[::1]' || /^127\./u.test(host)
}

export type BaseUrlValidation =
  | { readonly ok: true; readonly value?: string; readonly warning?: WizardError }
  | { readonly ok: false; readonly error: WizardError }

export function validateBaseURL(raw: string, required: boolean): BaseUrlValidation {
  const value = raw.trim()
  if (value === '') {
    return required ? fail('provider.error.baseUrlRequired') : { ok: true }
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return fail('provider.error.baseUrlInvalid')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return fail('provider.error.baseUrlInvalid')
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '') {
    return fail('provider.error.baseUrlInvalid')
  }
  const warning =
    url.protocol === 'http:' && !isLoopbackHost(url.hostname)
      ? { key: 'provider.warning.insecureHttp', params: { url: value } }
      : undefined
  return { ok: true, value, ...(warning === undefined ? {} : { warning }) }
}

export function validateProtocol(value: string): WizardSubmitResult {
  return (PROVIDER_PROTOCOLS as readonly string[]).includes(value)
    ? { ok: true }
    : fail('provider.error.protocolInvalid')
}

export function validateApiKey(raw: string): WizardSubmitResult {
  const value = raw.trim()
  if (value === '') return fail('provider.error.keyBlank')
  if (CONTROL_CHARACTERS.test(value)) return fail('provider.error.keyControl')
  if (Buffer.byteLength(value, 'utf8') > MAX_API_KEY_BYTES) return fail('provider.error.keyTooLong')
  return { ok: true }
}

export type ManualModelsResult =
  | { readonly ok: true; readonly ids?: readonly string[] }
  | { readonly ok: false; readonly error: WizardError }

export function parseManualModelIds(raw: string): ManualModelsResult {
  const text = raw.trim()
  if (text === '') return { ok: true, ids: [] }
  const ids: string[] = []
  const seen = new Set<string>()
  for (const part of text.split(/[\n,]/u)) {
    const id = part.trim()
    if (id === '') return fail('provider.error.modelIdEmpty')
    if (CONTROL_CHARACTERS.test(id)) return fail('provider.error.modelIdInvalid')
    if (!seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return { ok: true, ids }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Build the stored `models` value for selected ids. Existing entries keep their
 * unknown fields; newly added ids become `{ id }`. Selecting the complete
 * catalog omits the field (returns undefined) so the route keeps its catalog.
 */
export function buildModelsValue(
  existing: unknown,
  selectedIds: readonly string[],
  options: { readonly allCatalogIds?: readonly string[] } = {},
): readonly unknown[] | undefined {
  const selected = [...new Set(selectedIds)]
  if (options.allCatalogIds !== undefined && options.allCatalogIds.length > 0) {
    const all = new Set(options.allCatalogIds)
    if (selected.length === all.size && selected.every((id) => all.has(id))) return undefined
  }
  const previous = new Map<string, unknown>()
  if (Array.isArray(existing)) {
    for (const entry of existing) {
      if (typeof entry === 'string') {
        if (!previous.has(entry)) previous.set(entry, { id: entry })
        continue
      }
      if (isRecord(entry) && typeof entry.id === 'string') previous.set(entry.id, entry)
    }
  }
  return selected.map((id) => {
    const prior = previous.get(id)
    return isRecord(prior) ? prior : { id }
  })
}

export interface AddProfileInput {
  readonly route: string
  readonly displayName?: string
  readonly baseURL?: string
  readonly api?: ProviderProtocol
  readonly apiKeyEnv?: string
  readonly models?: readonly unknown[]
}

/** Build a minimal new profile containing only fields the wizard declared. */
export function buildAddProfile(input: AddProfileInput): Record<string, unknown> {
  const profile: Record<string, unknown> = {}
  if (input.displayName !== undefined && input.displayName !== '') profile.displayName = input.displayName
  if (input.baseURL !== undefined && input.baseURL !== '') profile.baseURL = input.baseURL
  if (input.api !== undefined) profile.api = input.api
  if (input.apiKeyEnv !== undefined && input.apiKeyEnv !== '') profile.apiKeyEnv = input.apiKeyEnv
  if (input.models !== undefined) profile.models = input.models
  return profile
}

function customSettingsNs(snapshot: ProviderSnapshot): string | undefined {
  const routes = snapshot.routes.filter((route) => route.settingsNs !== '')
  const piAi = routes.find((route) => route.settingsNs === 'llm-pi-ai')
  return piAi?.settingsNs ?? routes[0]?.settingsNs
}

type AddStep =
  | 'mode'
  | 'catalogRoute'
  | 'customRoute'
  | 'displayName'
  | 'key'
  | 'secret'
  | 'endpoint'
  | 'protocol'
  | 'discovery'
  | 'discovering'
  | 'models'
  | 'manualModels'
  | 'review'
  | 'ready'
  | 'startAuth'
  | 'done'

type KeyMode = 'store' | 'env' | 'existing' | 'skip' | 'none'

interface AddDraft {
  mode?: 'catalog' | 'custom' | 'account'
  sourceRoute?: ProviderRouteView
  route?: string
  displayName?: string
  settingsNs?: string
  settingsPath?: string[]
  keyMode?: KeyMode
  keyValue?: string
  keyRef?: string
  keyInfo?: CredentialInfoLike
  keyInfoResolved?: boolean
  baseURL?: string
  baseWarning?: WizardError
  api?: ProviderProtocol
  discovered?: readonly LlmDiscoveredModelLike[]
  modelIds?: readonly string[]
  modelsMode?: 'all' | 'selected' | 'manual'
  manualReason?: WizardError
}

/** Add-provider state machine: mode → route → name → key → endpoint → models → review. */
export class ProviderWizard {
  private readonly snapshot: ProviderSnapshot
  private draft: AddDraft = {}
  private step: AddStep = 'mode'
  private applied = false

  constructor(snapshot: ProviderSnapshot) {
    this.snapshot = snapshot
  }

  get route(): string | undefined {
    return this.draft.route
  }

  get canApply(): boolean {
    return this.step === 'ready'
  }

  get isFinished(): boolean {
    return this.step === 'done'
  }

  private takenRoutes(): string[] {
    return this.snapshot.routes.map((route) => route.route)
  }

  private catalogCandidates(): readonly ProviderRouteView[] {
    return this.snapshot.routes.filter(
      (route) => route.configurable && !route.active && !route.configured && !route.declared,
    )
  }

  private keyRef(): string | undefined {
    return this.draft.route === undefined ? undefined : deriveKeyRef(this.draft.route)
  }

  async prompt(host: ProviderAdminHost): Promise<WizardPrompt | undefined> {
    switch (this.step) {
      case 'mode': {
        const custom = customSettingsNs(this.snapshot) !== undefined
        return {
          kind: 'choice',
          id: 'mode',
          titleKey: 'provider.wizard.mode.title',
          hintKey: 'provider.wizard.mode.hint',
          items: [
            { id: 'catalog', labelKey: 'provider.wizard.mode.catalog', descriptionKey: 'provider.wizard.mode.catalogDescription' },
            {
              id: 'custom',
              labelKey: 'provider.wizard.mode.custom',
              descriptionKey: custom
                ? 'provider.wizard.mode.customDescription'
                : 'provider.wizard.mode.customUnavailable',
              ...(custom ? {} : { disabled: true }),
            },
            { id: 'account', labelKey: 'provider.wizard.mode.account', descriptionKey: 'provider.wizard.mode.accountDescription' },
          ],
        }
      }
      case 'catalogRoute':
        return {
          kind: 'choice',
          id: 'route',
          titleKey: 'provider.wizard.route.catalogTitle',
          hintKey: 'provider.wizard.route.catalogHint',
          items: this.catalogCandidates().map((route) => ({
            id: route.route,
            labelKey: 'provider.wizard.route.catalogItem',
            labelParams: { route: route.route, name: route.displayName },
          })),
        }
      case 'customRoute':
        return {
          kind: 'text',
          id: 'route',
          titleKey: 'provider.wizard.route.customTitle',
          hintKey: 'provider.wizard.route.customHint',
          placeholderKey: 'provider.wizard.route.customPlaceholder',
        }
      case 'displayName':
        return {
          kind: 'text',
          id: 'displayName',
          titleKey: 'provider.wizard.displayName.title',
          hintKey: 'provider.wizard.displayName.hint',
          allowEmpty: true,
          ...(this.draft.displayName === undefined ? {} : { initialValue: this.draft.displayName }),
        }
      case 'key': {
        if (this.draft.keyInfoResolved !== true) {
          const ref = this.keyRef()
          try {
            this.draft.keyInfo = ref === undefined ? undefined : await host.describeCredential?.(ref)
          } catch {
            this.draft.keyInfo = undefined
          }
          this.draft.keyInfoResolved = true
        }
        const ref = this.keyRef()
        if (ref === undefined) return undefined
        const info = this.draft.keyInfo
        const configured = info?.configured === true
        const isEnv = configured && info?.source === 'env'
        const items: WizardChoiceItem[] = []
        if (isEnv) {
          items.push({
            id: 'use-env',
            labelKey: 'provider.wizard.key.useEnv',
            labelParams: { ref },
            descriptionKey: 'provider.wizard.key.useEnvDescription',
          })
        } else if (configured) {
          items.push({
            id: 'use-existing',
            labelKey: 'provider.wizard.key.useExisting',
            labelParams: { ref },
            descriptionKey: 'provider.wizard.key.useExistingDescription',
          })
        }
        items.push({
          id: 'store',
          labelKey: configured ? 'provider.wizard.key.replace' : 'provider.wizard.key.enter',
          labelParams: { ref },
        })
        if (this.draft.mode === 'custom') {
          items.push({
            id: 'none',
            labelKey: 'provider.wizard.key.noAuth',
            descriptionKey: 'provider.wizard.key.noAuthDescription',
          })
        } else {
          items.push({
            id: 'skip',
            labelKey: 'provider.wizard.key.skip',
            descriptionKey: 'provider.wizard.key.skipDescription',
          })
        }
        const initialId = isEnv ? 'use-env' : configured ? 'use-existing' : this.draft.mode === 'custom' ? 'store' : 'skip'
        return {
          kind: 'choice',
          id: 'key',
          titleKey: 'provider.wizard.key.title',
          hintKey: 'provider.wizard.key.hint',
          items,
          initialId,
        }
      }
      case 'secret':
        return {
          kind: 'secret',
          id: 'apiKey',
          titleKey: 'provider.wizard.apiKey.title',
          hintKey: 'provider.wizard.apiKey.hint',
          placeholderKey: 'provider.wizard.apiKey.placeholder',
        }
      case 'endpoint':
        return {
          kind: 'text',
          id: 'baseURL',
          titleKey: 'provider.wizard.endpoint.title',
          hintKey: this.draft.mode === 'custom'
            ? 'provider.wizard.endpoint.customHint'
            : 'provider.wizard.endpoint.catalogHint',
          allowEmpty: this.draft.mode !== 'custom',
          placeholderKey: this.draft.mode === 'custom'
            ? 'provider.wizard.endpoint.customPlaceholder'
            : 'provider.wizard.endpoint.catalogPlaceholder',
          ...(this.draft.baseURL === undefined ? {} : { initialValue: this.draft.baseURL }),
        }
      case 'protocol':
        return {
          kind: 'choice',
          id: 'protocol',
          titleKey: 'provider.wizard.protocol.title',
          hintKey: 'provider.wizard.protocol.hint',
          items: PROVIDER_PROTOCOLS.map((protocol) => ({
            id: protocol,
            labelKey: `provider.protocol.${protocol === 'openai-completions' ? 'openaiCompletions' : protocol === 'openai-responses' ? 'openaiResponses' : 'anthropicMessages'}`,
          })),
        }
      case 'discovery':
        return {
          kind: 'choice',
          id: 'discovery',
          titleKey: 'provider.wizard.discovery.title',
          hintKey: 'provider.wizard.discovery.hint',
          searchable: false,
          items: [
            { id: 'discover', labelKey: 'provider.wizard.discovery.discover', descriptionKey: 'provider.wizard.discovery.discoverDescription' },
            { id: 'manual', labelKey: 'provider.wizard.discovery.manual', descriptionKey: 'provider.wizard.discovery.manualDescription' },
          ],
        }
      case 'discovering':
        return {
          kind: 'discover',
          id: 'discover',
          titleKey: 'provider.wizard.discovery.running',
          hintKey: 'provider.wizard.discovery.runningHint',
        }
      case 'models':
        return {
          kind: 'multiSelect',
          id: 'models',
          titleKey: 'provider.wizard.models.title',
          hintKey: 'provider.wizard.models.hint',
          items: (this.draft.discovered ?? []).map((model) => ({
            id: model.id,
            labelKey: 'provider.wizard.models.item',
            labelParams: {
              id: model.id,
              name: model.name ?? model.id,
              ...(model.contextWindow === undefined ? {} : { context: model.contextWindow }),
            },
            ...(model.name === undefined || model.name === model.id
              ? {}
              : { descriptionKey: 'provider.wizard.models.itemDescription', descriptionParams: { name: model.name } }),
          })),
          selected: (this.draft.discovered ?? []).map((model) => model.id),
        }
      case 'manualModels':
        return {
          kind: 'text',
          id: 'models',
          titleKey: 'provider.wizard.models.manualTitle',
          hintKey: 'provider.wizard.models.manualHint',
          placeholderKey: 'provider.wizard.models.manualPlaceholder',
          ...(this.draft.manualReason === undefined ? {} : { notice: this.draft.manualReason }),
        }
      case 'review':
        return this.reviewPrompt()
      case 'ready':
      case 'done':
        return undefined
      case 'startAuth':
        return {
          kind: 'start-auth',
          id: 'start-auth',
          titleKey: 'provider.wizard.account.title',
          hintKey: 'provider.wizard.account.hint',
        }
    }
  }

  private reviewPrompt(): WizardPrompt {
    const draft = this.draft
    const route = draft.route ?? ''
    const source = draft.sourceRoute
    const endpoint = draft.baseURL ?? source?.baseURL ?? source?.defaultBaseURL ?? '—'
    const protocol = draft.api ?? (draft.mode === 'catalog' ? 'catalog' : '—')
    const modelCount = draft.modelIds?.length ?? 0
    const modelsLabel = draft.mode === 'catalog' && draft.modelsMode === 'all'
      ? 'all'
      : String(modelCount)
    const credential = draft.keyMode === 'store'
      ? 'stored'
      : draft.keyMode === 'env'
        ? 'env'
        : draft.keyMode === 'existing'
          ? 'existing'
          : draft.keyMode === 'skip'
            ? 'ambient'
            : 'none'
    const lines: WizardLine[] = [
      { labelKey: 'provider.review.route', value: route },
      { labelKey: 'provider.review.displayName', value: draft.displayName ?? route },
      { labelKey: 'provider.review.endpoint', value: endpoint, muted: true },
      { labelKey: 'provider.review.protocol', value: protocol },
      { labelKey: 'provider.review.models', value: modelsLabel },
      { labelKey: 'provider.review.credential', value: credential },
    ]
    const warnings = this.collectWarnings()
    return {
      kind: 'review',
      id: 'review',
      titleKey: 'provider.wizard.review.title',
      lines,
      warnings,
    }
  }

  private collectWarnings(): WizardError[] {
    const warnings: WizardError[] = []
    if (this.draft.baseWarning !== undefined) warnings.push(this.draft.baseWarning)
    if (
      this.draft.keyMode === 'store'
      && this.draft.keyInfo?.source === 'env'
      && this.draft.keyRef !== undefined
    ) {
      warnings.push({ key: 'provider.warning.envOverridden', params: { ref: this.draft.keyRef } })
    }
    if (this.draft.mode === 'custom' && (this.draft.keyMode === 'none' || this.draft.keyMode === 'skip')) {
      warnings.push({ key: 'provider.warning.noAuth' })
    }
    return warnings
  }

  submit(answer: string | readonly string[]): WizardSubmitResult {
    if (typeof answer !== 'string') {
      if (this.step !== 'models') return fail('provider.error.invalidStep')
      return this.submitModels(answer)
    }
    switch (this.step) {
      case 'mode': {
        if (answer === 'catalog') {
          this.draft.mode = 'catalog'
          this.step = 'catalogRoute'
          return { ok: true }
        }
        if (answer === 'custom') {
          if (customSettingsNs(this.snapshot) === undefined) return fail('provider.error.customUnavailable')
          this.draft.mode = 'custom'
          this.draft.settingsNs = customSettingsNs(this.snapshot)
          this.step = 'customRoute'
          return { ok: true }
        }
        if (answer === 'account') {
          this.draft.mode = 'account'
          this.step = 'startAuth'
          return { ok: true }
        }
        return fail('provider.error.invalidChoice')
      }
      case 'catalogRoute': {
        const route = this.catalogCandidates().find((candidate) => candidate.route === answer)
        if (route === undefined) return fail('provider.error.routeUnavailable')
        this.draft.sourceRoute = route
        this.draft.route = route.route
        this.draft.settingsNs = route.settingsNs
        this.draft.settingsPath = [...route.settingsPath]
        this.draft.displayName = route.displayName === route.route ? undefined : route.displayName
        this.step = 'displayName'
        return { ok: true }
      }
      case 'customRoute': {
        const validation = validateRouteId(answer, this.takenRoutes())
        if (!validation.ok) return validation
        const route = answer.trim()
        const settingsNs = customSettingsNs(this.snapshot)
        if (settingsNs === undefined) return fail('provider.error.customUnavailable')
        this.draft.route = route
        this.draft.settingsNs = settingsNs
        this.draft.settingsPath = ['providers', route]
        this.step = 'displayName'
        return { ok: true }
      }
      case 'displayName': {
        const validation = validateDisplayName(answer)
        if (!validation.ok) return validation
        this.draft.displayName = answer.trim() === '' ? undefined : answer.trim()
        this.step = 'key'
        return { ok: true }
      }
      case 'key': {
        const ref = this.keyRef()
        if (ref === undefined) return fail('provider.error.invalidStep')
        if (answer === 'store') {
          this.step = 'secret'
          return { ok: true }
        }
        if (answer === 'use-env') {
          if (this.draft.keyInfo?.source !== 'env' || this.draft.keyInfo.configured !== true) {
            return fail('provider.error.invalidChoice')
          }
          this.draft.keyMode = 'env'
          this.draft.keyRef = ref
          this.step = 'endpoint'
          return { ok: true }
        }
        if (answer === 'use-existing') {
          if (this.draft.keyInfo?.configured !== true || this.draft.keyInfo.source === 'env') {
            return fail('provider.error.invalidChoice')
          }
          this.draft.keyMode = 'existing'
          this.draft.keyRef = ref
          this.step = 'endpoint'
          return { ok: true }
        }
        if (answer === 'skip' && this.draft.mode !== 'custom') {
          this.draft.keyMode = 'skip'
          this.draft.keyRef = undefined
          this.step = 'endpoint'
          return { ok: true }
        }
        if (answer === 'none' && this.draft.mode === 'custom') {
          this.draft.keyMode = 'none'
          this.draft.keyRef = undefined
          this.step = 'endpoint'
          return { ok: true }
        }
        return fail('provider.error.invalidChoice')
      }
      case 'secret': {
        const validation = validateApiKey(answer)
        if (!validation.ok) return validation
        const ref = this.keyRef()
        if (ref === undefined) return fail('provider.error.invalidStep')
        const trimmed = answer.trim()
        this.draft.keyMode = 'store'
        this.draft.keyValue = trimmed
        this.draft.keyRef = ref
        this.step = 'endpoint'
        return { ok: true }
      }
      case 'endpoint': {
        const required = this.draft.mode === 'custom'
        const validation = validateBaseURL(answer, required)
        if (!validation.ok) return validation
        this.draft.baseURL = validation.value
        this.draft.baseWarning = validation.warning
        this.step = required ? 'protocol' : 'discovery'
        return { ok: true }
      }
      case 'protocol': {
        const validation = validateProtocol(answer)
        if (!validation.ok) return validation
        this.draft.api = answer as ProviderProtocol
        this.step = 'discovery'
        return { ok: true }
      }
      case 'discovery': {
        if (answer === 'manual') {
          this.step = 'manualModels'
          return { ok: true }
        }
        if (answer === 'discover') {
          this.step = 'discovering'
          return { ok: true }
        }
        return fail('provider.error.invalidChoice')
      }
      case 'manualModels': {
        const parsed = parseManualModelIds(answer)
        if (!parsed.ok) return parsed
        if (parsed.ids === undefined || parsed.ids.length === 0) return fail('provider.error.modelsRequired')
        this.draft.modelIds = parsed.ids
        this.draft.modelsMode = 'manual'
        this.step = 'review'
        return { ok: true }
      }
      case 'review': {
        if (answer === 'confirm') {
          this.step = 'ready'
          return { ok: true }
        }
        return fail('provider.error.invalidChoice')
      }
      case 'discovering':
      case 'models':
      case 'ready':
      case 'startAuth':
      case 'done':
        return fail('provider.error.invalidStep')
    }
  }

  private submitModels(selected: readonly string[]): WizardSubmitResult {
    if (this.step !== 'models') return fail('provider.error.invalidStep')
    const discovered = this.draft.discovered ?? []
    const known = new Set(discovered.map((model) => model.id))
    const ids = [...new Set(selected)]
    if (ids.length === 0) return fail('provider.error.modelsRequired')
    if (ids.some((id) => !known.has(id))) return fail('provider.error.invalidChoice')
    this.draft.modelIds = ids
    const all = discovered.map((model) => model.id)
    this.draft.modelsMode = ids.length === all.length && ids.every((id) => all.includes(id))
      ? 'all'
      : 'selected'
    this.step = 'review'
    return { ok: true }
  }

  /** Run discovery against the draft endpoint; failure falls back to manual models. */
  async discover(host: ProviderAdminHost, signal?: AbortSignal): Promise<WizardSubmitResult> {
    if (this.step !== 'discovering') return fail('provider.error.invalidStep')
    const ref = this.keyRef()
    let apiKey: string | undefined
    if (this.draft.keyMode === 'store') apiKey = this.draft.keyValue
    else if ((this.draft.keyMode === 'env' || this.draft.keyMode === 'existing') && ref !== undefined) {
      try {
        apiKey = (await host.resolveCredential(ref))?.value
      } catch {
        apiKey = undefined
      }
    }
    const request = {
      ...(this.draft.mode === 'catalog' && this.draft.route !== undefined ? { provider: this.draft.route } : {}),
      ...(this.draft.baseURL === undefined ? {} : { baseURL: this.draft.baseURL }),
      ...(this.draft.mode === 'custom' && this.draft.api !== undefined ? { api: this.draft.api } : {}),
      ...(apiKey === undefined || apiKey === '' ? {} : { apiKey }),
    }
    let outcome: ProviderDiscoveryOutcome
    if (this.draft.settingsNs === undefined) {
      outcome = { kind: 'unavailable', message: 'settings namespace unavailable' }
    } else {
      outcome = await host.discoverModels(this.draft.settingsNs, request, signal)
    }
    if (outcome.kind === 'found' && outcome.models.length > 0) {
      const seen = new Set<string>()
      const models: LlmDiscoveredModelLike[] = []
      for (const model of outcome.models) {
        if (!seen.has(model.id)) {
          seen.add(model.id)
          models.push(model)
        }
      }
      this.draft.discovered = models
      this.step = 'models'
      return { ok: true }
    }
    let error: WizardError
    if (signal?.aborted === true || (outcome.kind === 'refused' && outcome.message === 'aborted')) {
      error = { key: 'provider.error.discoveryAborted' }
    } else if (outcome.kind === 'unavailable') {
      error = { key: 'provider.error.discoveryUnavailable' }
    } else if (outcome.kind === 'found') {
      error = { key: 'provider.error.discoveryEmpty' }
    } else {
      error = { key: 'provider.error.discoveryFailed', params: { reason: redactSecretText(outcome.message) } }
    }
    this.draft.manualReason = error
    this.step = 'manualModels'
    return { ok: false, error }
  }

  private clearSecret(): void {
    this.draft.keyValue = undefined
  }

  /** Apply the reviewed draft in the documented key → profile → rollback order. */
  async apply(host: ProviderAdminHost): Promise<ProviderApplyResult> {
    if (this.step !== 'ready') {
      return {
        kind: 'refused',
        error: { key: 'provider.error.invalidStep' },
        warnings: [],
      }
    }
    const draft = this.draft
    const route = draft.route
    const settingsNs = draft.settingsNs
    const settingsPath = draft.settingsPath
    const warnings = this.collectWarnings()
    if (route === undefined || settingsNs === undefined || settingsPath === undefined) {
      return { kind: 'refused', error: { key: 'provider.error.invalidStep' }, warnings }
    }
    if (this.snapshot.capabilities.settings !== true) {
      return {
        kind: 'unavailable',
        error: { key: 'provider.error.settingsUnavailable' },
        warnings,
      }
    }
    if (this.snapshot.writable !== true) {
      return { kind: 'refused', error: { key: 'provider.error.readOnly' }, warnings }
    }
    const namespace = this.snapshot.namespaces.find((view) => view.ns === settingsNs)
    if (namespace === undefined) {
      return {
        kind: 'unavailable',
        error: { key: 'provider.error.settingsUnavailable' },
        warnings,
      }
    }

    const routeView = this.snapshot.routes.find((candidate) => candidate.route === route)
    const custom = draft.mode === 'custom'
    if (custom) {
      if (draft.baseURL === undefined || draft.api === undefined) {
        return { kind: 'refused', error: { key: 'provider.error.baseUrlRequired' }, warnings }
      }
      if (draft.modelIds === undefined || draft.modelIds.length === 0) {
        return { kind: 'refused', error: { key: 'provider.error.modelsRequired' }, warnings }
      }
    }
    let models: readonly unknown[] | undefined
    if (custom) {
      models = buildModelsValue(undefined, draft.modelIds ?? [])
    } else if (draft.modelsMode === 'all') {
      models = undefined
    } else if (draft.modelIds !== undefined) {
      const existingProfile = this.profileFor(routeView, namespace.value)
      const existingModels = isRecord(existingProfile) ? existingProfile.models : undefined
      const catalogIds = (draft.discovered ?? []).map((model) => model.id)
      models = buildModelsValue(existingModels, draft.modelIds, {
        ...(catalogIds.length === 0 ? {} : { allCatalogIds: catalogIds }),
      })
    }
    const apiKeyEnv =
      draft.keyMode === 'env' || draft.keyMode === 'existing' || draft.keyMode === 'store'
        ? draft.keyRef ?? deriveKeyRef(route)
        : undefined
    const profile = buildAddProfile({
      route,
      ...(draft.displayName === undefined ? {} : { displayName: draft.displayName }),
      ...(draft.baseURL === undefined ? {} : { baseURL: draft.baseURL }),
      ...(draft.api === undefined ? {} : { api: draft.api }),
      ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
      ...(models === undefined ? {} : { models }),
    })

    let keyRef: string | undefined
    let keyWrite:
      | { readonly kind: 'new'; readonly shared: boolean }
      | { readonly kind: 'replaced'; readonly oldValue: string }
      | { readonly kind: 'env-replaced' }
      | undefined
    if (draft.keyMode === 'store') {
      const ref = draft.keyRef ?? deriveKeyRef(route)
      const value = draft.keyValue
      if (value === undefined || value === '') {
        return { kind: 'refused', error: { key: 'provider.error.keyBlank' }, warnings }
      }
      keyRef = ref
      const shared = sharedKeyRefRoutes(this.snapshot, ref, route).length > 0
      const before = await host.resolveCredential(ref)
      const stored = await host.setCredential(ref, value)
      if (stored.kind !== 'ok') {
        this.clearSecret()
        const error: WizardError = stored.kind === 'unavailable'
          ? { key: 'provider.error.credentialsUnavailable' }
          : { key: 'provider.error.credentialFailed', params: { reason: stored.message } }
        return {
          kind: stored.kind === 'unavailable' ? 'unavailable' : 'refused',
          error,
          ...(stored.kind === 'unavailable' ? {} : { message: stored.message }),
          warnings,
        }
      }
      if (before === undefined) keyWrite = { kind: 'new', shared }
      else if (before.source === 'env') keyWrite = { kind: 'env-replaced' }
      else keyWrite = { kind: 'replaced', oldValue: before.value }
    }

    const written: ProviderWriteOutcome = await host.mutate(
      settingsNs,
      [{ op: 'set', path: [...settingsPath], value: profile }],
      namespace.revision,
    )
    if (written.kind !== 'written') {
      const rollbackWarnings: WizardError[] = []
      if (keyWrite !== undefined && keyRef !== undefined) {
        if (keyWrite.kind === 'new' && !keyWrite.shared) {
          const rollback = await host.removeCredential(keyRef)
          if (rollback.kind !== 'ok') rollbackWarnings.push({ key: 'provider.warning.rollbackFailed' })
        } else if (keyWrite.kind === 'replaced') {
          const restore = await host.setCredential(keyRef, keyWrite.oldValue)
          if (restore.kind !== 'ok') rollbackWarnings.push({ key: 'provider.warning.keyMayHaveChanged' })
        } else if (keyWrite.kind === 'env-replaced') {
          rollbackWarnings.push({ key: 'provider.warning.keyMayHaveChanged' })
        } else if (keyWrite.kind === 'new' && keyWrite.shared) {
          rollbackWarnings.push({ key: 'provider.warning.keyMayHaveChanged' })
        }
      }
      this.clearSecret()
      const allWarnings = [...warnings, ...rollbackWarnings]
      if (written.kind === 'conflict') {
        return { kind: 'conflict', message: written.message, warnings: allWarnings }
      }
      if (written.kind === 'unavailable') {
        return {
          kind: 'unavailable',
          error: { key: 'provider.error.settingsUnavailable' },
          message: written.message,
          warnings: allWarnings,
        }
      }
      return {
        kind: 'refused',
        error: { key: 'provider.error.writeFailed', params: { reason: written.message } },
        message: written.message,
        warnings: allWarnings,
      }
    }

    this.clearSecret()
    this.step = 'done'
    this.applied = true
    return { kind: 'applied', route, warnings }
  }

  /** Whether apply completed; kept for callers that do not read the result. */
  get hasApplied(): boolean {
    return this.applied
  }

  private profileFor(route: ProviderRouteView | undefined, section: unknown): unknown {
    if (route === undefined) return undefined
    if (route.settingsPath.length === 0) return section
    let current: unknown = section
    for (const segment of route.settingsPath) {
      if (!isRecord(current)) return undefined
      current = current[segment]
    }
    return current
  }
}
