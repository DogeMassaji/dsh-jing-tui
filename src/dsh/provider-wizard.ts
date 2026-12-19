/**
 * Pure provider add/edit/delete state machines and validation helpers.
 *
 * The UI answers one prompt at a time; the wizard owns validation, draft
 * secrets, review lines and the write / rollback order. Only `discover`,
 * `apply` and credential inspection touch the injected host.
 */
import {
  deriveKeyRef,
  isEnvironmentCredentialSource,
  PROVIDER_PROTOCOLS,
  type ProviderAdminHost,
  type ProviderDiscoveryOutcome,
  type ProviderFlowView,
  type ProviderProtocol,
  type ProviderRouteView,
  type ProviderSettingsOp,
  type ProviderSnapshot,
  type ProviderWriteOutcome,
  redactSecretText,
  sharedKeyRefRoutes,
} from './provider-admin.js'
import type { CredentialInfoLike, LlmDiscoveredModelLike } from './services.js'

export interface WizardError {
  readonly key: string
  readonly params?: Readonly<Record<string, string | number>>
}

export type WizardSubmitResult = { readonly ok: true } | { readonly ok: false; readonly error: WizardError }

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
  /** Localized enum value key; preferred over {@link value} when present. */
  readonly valueKey?: string
  readonly valueParams?: Readonly<Record<string, string | number>>
  /** Raw external value (route, endpoint, display name); rendered sanitized. */
  readonly value?: string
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
const MAX_DISCOVERED_MODELS = 1000
const MAX_MODEL_ID_LENGTH = 256

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u

function fail(
  key: string,
  params?: Readonly<Record<string, string | number>>,
): { readonly ok: false; readonly error: WizardError } {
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
  if (host === 'localhost' || host === '::1' || host === '[::1]') return true
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)
  return match?.slice(1).every((part) => Number(part) <= 255) ?? false
}

/** Display form of an endpoint URL: query and fragment never enter visible text. */
export function displayEndpoint(value: string): string {
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname}`
  } catch {
    return redactSecretText(value)
  }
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
      ? { key: 'provider.warning.insecureHttp', params: { url: displayEndpoint(value) } }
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
  { readonly ok: true; readonly ids?: readonly string[] } | { readonly ok: false; readonly error: WizardError }

export function parseManualModelIds(raw: string): ManualModelsResult {
  const text = raw.trim()
  if (text === '') return { ok: true, ids: [] }
  const ids: string[] = []
  const seen = new Set<string>()
  for (const part of text.split(/[\n,]/u)) {
    const id = part.trim()
    if (id === '') return fail('provider.error.modelIdEmpty')
    if (CONTROL_CHARACTERS.test(id)) return fail('provider.error.modelIdInvalid')
    if (id.length > MAX_MODEL_ID_LENGTH) {
      return fail('provider.error.modelIdTooLong', { max: MAX_MODEL_ID_LENGTH })
    }
    if (!seen.has(id)) {
      if (ids.length >= MAX_DISCOVERED_MODELS) {
        return fail('provider.error.tooManyModels', { max: MAX_DISCOVERED_MODELS })
      }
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

/**
 * The namespace that owns a catalogue of single-route profiles. Only routes
 * with a non-empty profile path belong to such an adapter; native whole-section
 * routes never lend their namespace to a custom pi-ai-shaped route.
 */
function customSettingsNs(snapshot: ProviderSnapshot): string | undefined {
  const profileRoute = snapshot.routes.find(
    (route) => route.configurable && route.settingsNs !== '' && route.settingsPath.length > 0,
  )
  return profileRoute?.settingsNs
}

export function protocolLabelKey(protocol: string): string {
  return protocol === 'openai-completions'
    ? 'provider.protocol.openaiCompletions'
    : protocol === 'openai-responses'
      ? 'provider.protocol.openaiResponses'
      : 'provider.protocol.anthropicMessages'
}

function normalizeDiscoveredModels(raw: readonly LlmDiscoveredModelLike[]): {
  readonly models: readonly LlmDiscoveredModelLike[]
  readonly rejected: number
} {
  const seen = new Set<string>()
  const models: LlmDiscoveredModelLike[] = []
  let rejected = 0
  for (const model of raw) {
    const id = typeof model.id === 'string' ? model.id.trim() : ''
    if (id === '' || id.length > MAX_MODEL_ID_LENGTH || CONTROL_CHARACTERS.test(id) || seen.has(id)) {
      if (id === '' || id.length > MAX_MODEL_ID_LENGTH || CONTROL_CHARACTERS.test(id)) rejected += 1
      continue
    }
    if (models.length >= MAX_DISCOVERED_MODELS) {
      rejected += 1
      continue
    }
    seen.add(id)
    models.push(id === model.id ? model : { ...model, id })
  }
  return { models, rejected }
}

type ResolvedExistingCredential =
  | { readonly kind: 'found'; readonly value: string; readonly source?: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unknown'; readonly reason: string }

/**
 * Read an existing credential without mistaking a broken service for a missing
 * one. A missing reference is safe to treat as new; an unavailable or throwing
 * service must stay "unknown" so rollback never deletes a key it could not read.
 */
async function resolveExistingCredential(host: ProviderAdminHost, ref: string): Promise<ResolvedExistingCredential> {
  try {
    const hit = await host.resolveCredential(ref)
    if (hit === undefined) return { kind: 'missing' }
    return { kind: 'found', value: hit.value, ...(hit.source === undefined ? {} : { source: hit.source }) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { kind: 'unknown', reason: redactSecretText(message) }
  }
}

function unknownOrNewKeyWrite(
  knownConfigured: boolean,
  knownUnconfigured: boolean,
  shared: boolean,
): { readonly kind: 'new'; readonly shared: boolean } | { readonly kind: 'unknown-existing' } {
  if (knownUnconfigured && !knownConfigured) return { kind: 'new', shared }
  return { kind: 'unknown-existing' }
}

function discoveryError(outcome: ProviderDiscoveryOutcome, signal: AbortSignal | undefined, rejected = 0): WizardError {
  if (signal?.aborted === true || (outcome.kind === 'refused' && outcome.message === 'aborted')) {
    return { key: 'provider.error.discoveryAborted' }
  }
  if (outcome.kind === 'unavailable') return { key: 'provider.error.discoveryUnavailable' }
  if (outcome.kind === 'found') {
    if (rejected > 0) return { key: 'provider.error.discoveryInvalid' }
    return { key: 'provider.error.discoveryEmpty' }
  }
  return { key: 'provider.error.discoveryFailed', params: { reason: redactSecretText(outcome.message) } }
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
      (route) =>
        route.configurable &&
        route.settingsNs !== '' &&
        route.settingsPath.length > 0 &&
        !route.active &&
        !route.configured &&
        !route.declared,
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
            {
              id: 'catalog',
              labelKey: 'provider.wizard.mode.catalog',
              descriptionKey: 'provider.wizard.mode.catalogDescription',
            },
            {
              id: 'custom',
              labelKey: 'provider.wizard.mode.custom',
              descriptionKey: custom
                ? 'provider.wizard.mode.customDescription'
                : 'provider.wizard.mode.customUnavailable',
              ...(custom ? {} : { disabled: true }),
            },
            {
              id: 'account',
              labelKey: 'provider.wizard.mode.account',
              descriptionKey: 'provider.wizard.mode.accountDescription',
            },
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
        const isEnv = configured && isEnvironmentCredentialSource(info?.source)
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
        const initialId = isEnv
          ? 'use-env'
          : configured
            ? 'use-existing'
            : this.draft.mode === 'custom'
              ? 'store'
              : 'skip'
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
          hintKey:
            this.draft.mode === 'custom'
              ? 'provider.wizard.endpoint.customHint'
              : 'provider.wizard.endpoint.catalogHint',
          allowEmpty: this.draft.mode !== 'custom',
          placeholderKey:
            this.draft.mode === 'custom'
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
            labelKey: protocolLabelKey(protocol),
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
            {
              id: 'discover',
              labelKey: 'provider.wizard.discovery.discover',
              descriptionKey: 'provider.wizard.discovery.discoverDescription',
            },
            {
              id: 'manual',
              labelKey: 'provider.wizard.discovery.manual',
              descriptionKey: 'provider.wizard.discovery.manualDescription',
            },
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
    const endpointRaw = draft.baseURL ?? source?.baseURL ?? source?.defaultBaseURL
    const endpoint = endpointRaw === undefined ? '' : displayEndpoint(endpointRaw)
    const protocol = draft.api ?? (draft.mode === 'catalog' ? 'catalog' : '—')
    const modelCount = draft.modelIds?.length ?? 0
    const modelsKey = draft.mode === 'catalog' && draft.modelsMode === 'all' ? 'provider.review.value.all' : undefined
    const credentialKey =
      draft.keyMode === 'store' || draft.keyMode === 'existing'
        ? 'provider.review.value.stored'
        : draft.keyMode === 'env'
          ? 'provider.review.value.env'
          : draft.keyMode === 'skip'
            ? 'provider.review.value.ambient'
            : 'provider.review.value.none'
    const protocolKey =
      draft.api !== undefined
        ? protocolLabelKey(draft.api)
        : draft.mode === 'catalog'
          ? 'provider.review.value.catalog'
          : 'provider.review.value.unset'
    const lines: WizardLine[] = [
      { labelKey: 'provider.review.route', value: route },
      { labelKey: 'provider.review.displayName', value: draft.displayName ?? route },
      endpoint === ''
        ? { labelKey: 'provider.review.endpoint', valueKey: 'provider.review.value.unset', muted: true }
        : { labelKey: 'provider.review.endpoint', value: endpoint, muted: true },
      { labelKey: 'provider.review.protocol', valueKey: protocolKey, ...(protocol === '—' ? { value: protocol } : {}) },
      modelsKey === undefined
        ? { labelKey: 'provider.review.models', value: String(modelCount) }
        : { labelKey: 'provider.review.models', valueKey: modelsKey },
      { labelKey: 'provider.review.credential', valueKey: credentialKey },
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
      this.draft.keyMode === 'store' &&
      isEnvironmentCredentialSource(this.draft.keyInfo?.source) &&
      this.draft.keyRef !== undefined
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
    this.draft.modelsMode = ids.length === all.length && ids.every((id) => all.includes(id)) ? 'all' : 'selected'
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
      const resolved = await resolveExistingCredential(host, ref)
      apiKey = resolved.kind === 'found' ? resolved.value : undefined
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
    if (outcome.kind === 'found') {
      const normalized = normalizeDiscoveredModels(outcome.models)
      if (normalized.models.length > 0) {
        this.draft.discovered = normalized.models
        this.step = 'models'
        return { ok: true }
      }
      const error = discoveryError(outcome, signal, normalized.rejected)
      this.draft.manualReason = error
      this.step = 'manualModels'
      return { ok: false, error }
    }
    const error = discoveryError(outcome, signal)
    this.draft.manualReason = error
    this.step = 'manualModels'
    return { ok: false, error }
  }

  private clearSecret(): void {
    this.draft.keyValue = undefined
  }

  /** Drop any draft secret while leaving the current step cancelled by the caller. */
  cancel(): void {
    this.clearSecret()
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
        ? (draft.keyRef ?? deriveKeyRef(route))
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
      | { readonly kind: 'unknown-existing' }
      | undefined
    if (draft.keyMode === 'store') {
      const ref = draft.keyRef ?? deriveKeyRef(route)
      const value = draft.keyValue
      if (value === undefined || value === '') {
        return { kind: 'refused', error: { key: 'provider.error.keyBlank' }, warnings }
      }
      keyRef = ref
      const shared = sharedKeyRefRoutes(this.snapshot, ref, route).length > 0
      const described = await host.describeCredential?.(ref)
      const knownConfigured = draft.keyInfo?.configured === true || described?.configured === true
      const knownUnconfigured =
        described?.configured === false || (described === undefined && draft.keyInfo?.configured === false)
      const before = await resolveExistingCredential(host, ref)
      const stored = await host.setCredential(ref, value)
      if (stored.kind !== 'ok') {
        this.clearSecret()
        const reason = redactSecretText(stored.message)
        const error: WizardError =
          stored.kind === 'unavailable'
            ? { key: 'provider.error.credentialsUnavailable' }
            : { key: 'provider.error.credentialFailed', params: { reason } }
        return {
          kind: stored.kind === 'unavailable' ? 'unavailable' : 'refused',
          error,
          message: reason,
          warnings,
        }
      }
      if (before.kind === 'missing') {
        keyWrite = unknownOrNewKeyWrite(knownConfigured, knownUnconfigured, shared)
      } else if (before.kind === 'unknown') {
        keyWrite = { kind: 'unknown-existing' }
      } else if (isEnvironmentCredentialSource(before.source)) {
        keyWrite = { kind: 'env-replaced' }
      } else {
        keyWrite = { kind: 'replaced', oldValue: before.value }
      }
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
        } else if (keyWrite.kind === 'env-replaced' || keyWrite.kind === 'unknown-existing') {
          rollbackWarnings.push({ key: 'provider.warning.keyMayHaveChanged' })
        } else if (keyWrite.kind === 'new' && keyWrite.shared) {
          rollbackWarnings.push({ key: 'provider.warning.keyMayHaveChanged' })
        }
      }
      this.clearSecret()
      const allWarnings = [...warnings, ...rollbackWarnings]
      const reason = redactSecretText(written.message)
      if (written.kind === 'conflict') {
        return { kind: 'conflict', message: reason, warnings: allWarnings }
      }
      if (written.kind === 'unavailable') {
        return {
          kind: 'unavailable',
          error: { key: 'provider.error.settingsUnavailable' },
          message: reason,
          warnings: allWarnings,
        }
      }
      return {
        kind: 'refused',
        error: { key: 'provider.error.writeFailed', params: { reason } },
        message: reason,
        warnings: allWarnings,
      }
    }

    this.clearSecret()
    this.step = 'done'
    return { kind: 'applied', route, warnings }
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

export type ProviderEditAction = 'apiKey' | 'baseURL' | 'protocol' | 'models' | 'displayName' | 'delete'

export interface ProviderEditMenuItem {
  readonly id: ProviderEditAction
  readonly labelKey: string
  readonly descriptionKey?: string
  readonly disabled?: boolean
}

/** A profile route addresses one route object inside a settings namespace. */
export function isProfileRoute(route: ProviderRouteView): boolean {
  return route.settingsPath.length > 0
}

/** Menu entries for one provider route; native routes only get credential actions. */
export function editMenuItems(route: ProviderRouteView): readonly ProviderEditMenuItem[] {
  if (!isProfileRoute(route)) {
    return route.apiKeyEnv === undefined
      ? []
      : [{ id: 'apiKey', labelKey: 'provider.edit.apiKey', descriptionKey: 'provider.edit.apiKeyDescription' }]
  }
  const items: ProviderEditMenuItem[] = [
    { id: 'apiKey', labelKey: 'provider.edit.apiKey', descriptionKey: 'provider.edit.apiKeyDescription' },
  ]
  if (route.declared) {
    items.push(
      { id: 'baseURL', labelKey: 'provider.edit.baseURL', descriptionKey: 'provider.edit.baseURLDescription' },
      { id: 'protocol', labelKey: 'provider.edit.protocol', descriptionKey: 'provider.edit.protocolDescription' },
    )
  }
  items.push(
    { id: 'models', labelKey: 'provider.edit.models', descriptionKey: 'provider.edit.modelsDescription' },
    {
      id: 'displayName',
      labelKey: 'provider.edit.displayName',
      descriptionKey: 'provider.edit.displayNameDescription',
    },
    {
      id: 'delete',
      labelKey: route.baseConfigured ? 'provider.edit.resetInherited' : 'provider.edit.delete',
      descriptionKey: route.baseConfigured
        ? 'provider.edit.resetInheritedDescription'
        : 'provider.edit.deleteDescription',
    },
  )
  return items
}

export type ProviderEditApplyResult =
  | { readonly kind: 'applied'; readonly warnings: readonly WizardError[] }
  | { readonly kind: 'noop'; readonly warnings: readonly WizardError[] }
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

type EditStep =
  | 'keyAction'
  | 'secret'
  | 'sharedConfirm'
  | 'baseURL'
  | 'protocol'
  | 'displayName'
  | 'discovery'
  | 'discovering'
  | 'models'
  | 'manualModels'
  | 'deleteConfirm'
  | 'credentialCleanup'
  | 'ready'
  | 'cancelled'
  | 'done'

type DeleteCleanup = 'keep' | 'removeKey' | 'removeRecord' | 'removeKeyAndRecord'

function modelIdsFrom(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const id =
      typeof entry === 'string' ? entry : isRecord(entry) && typeof entry.id === 'string' ? entry.id : undefined
    if (id !== undefined && id !== '' && !seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}

/** Edit or delete one provider route with path-addressed operations only. */
export class ProviderEditWizard {
  private step: EditStep
  private keyAction: 'keep' | 'keepEnvironment' | 'replace' | 'remove' | undefined
  private keyValue: string | undefined
  private warnings: WizardError[] = []
  private baseURLValue: string | undefined
  private baseURLWarning: WizardError | undefined
  private apiValue: ProviderProtocol | undefined
  private displayNameValue: string | undefined
  private deleteCleanup: DeleteCleanup = 'keep'
  private sharedConfirmed = false
  private discovered: readonly LlmDiscoveredModelLike[] | undefined
  private modelIds: readonly string[] | undefined
  private modelsAll = false
  private manualReason: WizardError | undefined
  private readonly flows: readonly ProviderFlowView[]
  private readonly resetOnly: boolean
  private readonly keyRef: string

  constructor(
    private readonly route: ProviderRouteView,
    private readonly snapshot: ProviderSnapshot,
    private readonly action: ProviderEditAction,
  ) {
    this.flows = snapshot.flows.filter((flow) => flow.route === route.route)
    this.resetOnly = action === 'delete' && route.baseConfigured
    this.keyRef = route.apiKeyEnv ?? deriveKeyRef(route.route)
    switch (action) {
      case 'apiKey':
        this.step = 'keyAction'
        break
      case 'baseURL':
        this.step = 'baseURL'
        break
      case 'protocol':
        this.step = 'protocol'
        break
      case 'displayName':
        this.step = 'displayName'
        break
      case 'models':
        this.step = 'discovery'
        break
      case 'delete':
        this.step = 'deleteConfirm'
        break
    }
  }

  get canApply(): boolean {
    return this.step === 'ready'
  }

  get isCancelled(): boolean {
    return this.step === 'cancelled'
  }

  get isFinished(): boolean {
    return this.step === 'done'
  }

  cancel(): void {
    this.keyValue = undefined
  }

  private sharedRoutes(ref: string): readonly string[] {
    return sharedKeyRefRoutes(this.snapshot, ref, this.route.route).map((route) => route.route)
  }

  private existingProfile(): unknown {
    const namespace = this.snapshot.namespaces.find((view) => view.ns === this.route.settingsNs)
    if (namespace === undefined) return undefined
    if (this.route.settingsPath.length === 0) return namespace.value
    let current: unknown = namespace.value
    for (const segment of this.route.settingsPath) {
      if (!isRecord(current)) return undefined
      current = current[segment]
    }
    return current
  }

  private existingModelIds(): readonly string[] {
    const profile = this.existingProfile()
    return isRecord(profile) ? modelIdsFrom(profile.models) : []
  }

  private existingModels(): unknown {
    const profile = this.existingProfile()
    return isRecord(profile) ? profile.models : undefined
  }

  private modelPromptItems(): readonly WizardModelItem[] {
    const discovered = this.discovered ?? []
    const seen = new Set(discovered.map((model) => model.id))
    const items: WizardModelItem[] = discovered.map((model) => ({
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
    }))
    for (const id of this.existingModelIds()) {
      if (seen.has(id)) continue
      seen.add(id)
      items.push({ id, labelKey: 'provider.wizard.models.item', labelParams: { id, name: id } })
    }
    return items
  }

  async prompt(_host: ProviderAdminHost): Promise<WizardPrompt | undefined> {
    switch (this.step) {
      case 'keyAction': {
        const env = this.route.auth.source === 'env'
        const shared = this.sharedRoutes(this.keyRef)
        return {
          kind: 'choice',
          id: 'keyAction',
          titleKey: 'provider.edit.key.title',
          hintKey: 'provider.edit.key.hint',
          initialId: env ? 'keepEnvironment' : 'keep',
          items: [
            env
              ? {
                  id: 'keepEnvironment',
                  labelKey: 'provider.edit.key.keepEnvironment',
                  descriptionKey: 'provider.edit.key.keepEnvironmentDescription',
                }
              : { id: 'keep', labelKey: 'provider.edit.key.keep', descriptionKey: 'provider.edit.key.keepDescription' },
            {
              id: 'replace',
              labelKey: 'provider.edit.key.replace',
              descriptionKey: 'provider.edit.key.replaceDescription',
            },
            shared.length > 0
              ? {
                  id: 'remove',
                  labelKey: 'provider.edit.key.remove',
                  descriptionKey: 'provider.edit.key.removeSharedDescription',
                  descriptionParams: { routes: shared.join(', ') },
                  disabled: true,
                }
              : {
                  id: 'remove',
                  labelKey: 'provider.edit.key.remove',
                  descriptionKey: 'provider.edit.key.removeDescription',
                },
          ],
        }
      }
      case 'secret':
        return {
          kind: 'secret',
          id: 'apiKey',
          titleKey: 'provider.edit.apiKey.title',
          hintKey: 'provider.edit.apiKey.hint',
          placeholderKey: 'provider.wizard.apiKey.placeholder',
        }
      case 'sharedConfirm': {
        const routes = this.sharedRoutes(this.keyRef).join(', ')
        return {
          kind: 'choice',
          id: 'sharedConfirm',
          titleKey: 'provider.edit.sharedTitle',
          hintKey: 'provider.edit.sharedHint',
          searchable: false,
          items: [
            {
              id: 'confirm',
              labelKey: 'provider.edit.sharedConfirm',
              descriptionKey: 'provider.edit.sharedConfirmDescription',
              descriptionParams: { routes },
            },
            { id: 'cancel', labelKey: 'provider.edit.sharedCancel' },
          ],
        }
      }
      case 'baseURL':
        return {
          kind: 'text',
          id: 'baseURL',
          titleKey: 'provider.edit.baseURL.title',
          hintKey: 'provider.edit.baseURL.hint',
          allowEmpty: false,
          initialValue: this.route.baseURL === undefined ? '' : this.route.baseURL.trim(),
          placeholderKey: 'provider.wizard.endpoint.customPlaceholder',
        }
      case 'protocol':
        return {
          kind: 'choice',
          id: 'protocol',
          titleKey: 'provider.edit.protocol.title',
          hintKey: 'provider.edit.protocol.hint',
          ...(this.route.api === undefined ? {} : { initialId: this.route.api }),
          items: PROVIDER_PROTOCOLS.map((protocol) => ({
            id: protocol,
            labelKey: protocolLabelKey(protocol),
          })),
        }
      case 'displayName':
        return {
          kind: 'text',
          id: 'displayName',
          titleKey: 'provider.edit.displayName.title',
          hintKey: 'provider.edit.displayName.hint',
          allowEmpty: true,
          initialValue: this.route.displayName === this.route.route ? '' : this.route.displayName,
        }
      case 'discovery':
        return {
          kind: 'choice',
          id: 'discovery',
          titleKey: 'provider.edit.models.discoveryTitle',
          hintKey: 'provider.edit.models.discoveryHint',
          searchable: false,
          items: [
            {
              id: 'discover',
              labelKey: 'provider.wizard.discovery.discover',
              descriptionKey: 'provider.wizard.discovery.discoverDescription',
            },
            {
              id: 'manual',
              labelKey: 'provider.wizard.discovery.manual',
              descriptionKey: 'provider.wizard.discovery.manualDescription',
            },
          ],
        }
      case 'discovering':
        return {
          kind: 'discover',
          id: 'discover',
          titleKey: 'provider.wizard.discovery.running',
          hintKey: 'provider.wizard.discovery.runningHint',
        }
      case 'models': {
        const existing = this.existingModelIds()
        const items = this.modelPromptItems()
        const selected =
          existing.length > 0
            ? existing.filter((id) => items.some((item) => item.id === id))
            : items.map((item) => item.id)
        return {
          kind: 'multiSelect',
          id: 'models',
          titleKey: 'provider.edit.models.title',
          hintKey: 'provider.edit.models.hint',
          items,
          selected,
        }
      }
      case 'manualModels':
        return {
          kind: 'text',
          id: 'models',
          titleKey: 'provider.wizard.models.manualTitle',
          hintKey: 'provider.wizard.models.manualHint',
          placeholderKey: 'provider.wizard.models.manualPlaceholder',
          ...(this.manualReason === undefined ? {} : { notice: this.manualReason }),
        }
      case 'deleteConfirm':
        return {
          kind: 'choice',
          id: 'deleteConfirm',
          titleKey: this.resetOnly ? 'provider.edit.resetTitle' : 'provider.edit.deleteTitle',
          hintKey: this.resetOnly ? 'provider.edit.resetHint' : 'provider.edit.deleteHint',
          searchable: false,
          items: [
            { id: 'confirm', labelKey: this.resetOnly ? 'provider.edit.resetConfirm' : 'provider.edit.deleteConfirm' },
            { id: 'cancel', labelKey: 'provider.edit.deleteCancel' },
          ],
        }
      case 'credentialCleanup': {
        const hasKey = this.route.apiKeyEnv !== undefined
        const hasRecord = this.flows.length > 0
        const items: WizardChoiceItem[] = [
          {
            id: 'keep',
            labelKey: 'provider.edit.cleanup.keep',
            descriptionKey: 'provider.edit.cleanup.keepDescription',
          },
        ]
        if (hasKey) items.push({ id: 'removeKey', labelKey: 'provider.edit.cleanup.removeKey' })
        if (hasRecord) items.push({ id: 'removeRecord', labelKey: 'provider.edit.cleanup.removeRecord' })
        if (hasKey && hasRecord) {
          items.push({ id: 'removeKeyAndRecord', labelKey: 'provider.edit.cleanup.removeBoth' })
        }
        return {
          kind: 'choice',
          id: 'credentialCleanup',
          titleKey: 'provider.edit.cleanupTitle',
          hintKey: 'provider.edit.cleanupHint',
          initialId: 'keep',
          items,
        }
      }
      case 'ready':
      case 'cancelled':
      case 'done':
        return undefined
    }
  }

  submit(answer: string | readonly string[]): WizardSubmitResult {
    if (typeof answer !== 'string') {
      if (this.step !== 'models') return fail('provider.error.invalidStep')
      return this.submitModels(answer)
    }
    switch (this.step) {
      case 'keyAction':
        if (answer === 'keep' || answer === 'keepEnvironment') {
          this.keyAction = answer
          this.step = 'ready'
          return { ok: true }
        }
        if (answer === 'replace') {
          this.keyAction = 'replace'
          this.step = 'secret'
          return { ok: true }
        }
        if (answer === 'remove') {
          const shared = this.sharedRoutes(this.keyRef)
          if (shared.length > 0) return fail('provider.error.sharedKeyRemoveBlocked', { routes: shared.join(', ') })
          this.keyAction = 'remove'
          this.step = 'ready'
          return { ok: true }
        }
        return fail('provider.error.invalidChoice')
      case 'secret': {
        const validation = validateApiKey(answer)
        if (!validation.ok) return validation
        this.keyAction = 'replace'
        this.keyValue = answer.trim()
        if (this.route.auth.source === 'env' || isEnvironmentCredentialSource(this.route.auth.origin)) {
          this.warnings.push({ key: 'provider.warning.envOverridden', params: { ref: this.keyRef } })
        }
        if (this.sharedRoutes(this.keyRef).length > 0) {
          this.step = 'sharedConfirm'
        } else {
          this.step = 'ready'
        }
        return { ok: true }
      }
      case 'sharedConfirm':
        if (answer === 'confirm') {
          this.sharedConfirmed = true
          this.step = 'ready'
          return { ok: true }
        }
        if (answer === 'cancel') {
          this.keyValue = undefined
          this.step = 'cancelled'
          return { ok: true }
        }
        return fail('provider.error.invalidChoice')
      case 'baseURL': {
        const validation = validateBaseURL(answer, true)
        if (!validation.ok) return validation
        this.baseURLValue = validation.value
        this.baseURLWarning = validation.warning
        this.step = 'ready'
        return { ok: true }
      }
      case 'protocol': {
        const validation = validateProtocol(answer)
        if (!validation.ok) return validation
        this.apiValue = answer as ProviderProtocol
        this.step = 'ready'
        return { ok: true }
      }
      case 'displayName': {
        const validation = validateDisplayName(answer)
        if (!validation.ok) return validation
        this.displayNameValue = answer.trim() === '' ? undefined : answer.trim()
        this.step = 'ready'
        return { ok: true }
      }
      case 'discovery':
        if (answer === 'manual') {
          this.step = 'manualModels'
          return { ok: true }
        }
        if (answer === 'discover') {
          this.step = 'discovering'
          return { ok: true }
        }
        return fail('provider.error.invalidChoice')
      case 'manualModels': {
        const parsed = parseManualModelIds(answer)
        if (!parsed.ok) return parsed
        if (parsed.ids === undefined || parsed.ids.length === 0) return fail('provider.error.modelsRequired')
        this.modelIds = parsed.ids
        this.modelsAll = false
        this.step = 'ready'
        return { ok: true }
      }
      case 'deleteConfirm':
        if (answer === 'confirm') {
          this.step = this.resetOnly ? 'ready' : 'credentialCleanup'
          return { ok: true }
        }
        if (answer === 'cancel') {
          this.step = 'cancelled'
          return { ok: true }
        }
        return fail('provider.error.invalidChoice')
      case 'credentialCleanup': {
        if (
          answer !== 'keep' &&
          answer !== 'removeKey' &&
          answer !== 'removeRecord' &&
          answer !== 'removeKeyAndRecord'
        ) {
          return fail('provider.error.invalidChoice')
        }
        if (answer === 'removeKey' && this.route.apiKeyEnv === undefined) return fail('provider.error.invalidChoice')
        if ((answer === 'removeRecord' || answer === 'removeKeyAndRecord') && this.flows.length === 0) {
          return fail('provider.error.invalidChoice')
        }
        this.deleteCleanup = answer
        if (
          (answer === 'removeKey' || answer === 'removeKeyAndRecord') &&
          this.route.apiKeyEnv !== undefined &&
          this.sharedRoutes(this.route.apiKeyEnv).length > 0
        ) {
          this.step = 'sharedConfirm'
        } else {
          this.step = 'ready'
        }
        return { ok: true }
      }
      case 'models':
      case 'discovering':
      case 'ready':
      case 'cancelled':
      case 'done':
        return fail('provider.error.invalidStep')
    }
  }

  private submitModels(selected: readonly string[]): WizardSubmitResult {
    if (this.step !== 'models') return fail('provider.error.invalidStep')
    const items = this.modelPromptItems()
    const known = new Set(items.map((item) => item.id))
    const ids = [...new Set(selected)]
    if (ids.length === 0) return fail('provider.error.modelsRequired')
    if (ids.some((id) => !known.has(id))) return fail('provider.error.invalidChoice')
    const discoveredIds = (this.discovered ?? []).map((model) => model.id)
    this.modelIds = ids
    this.modelsAll =
      this.route.declared !== true &&
      discoveredIds.length > 0 &&
      ids.length === discoveredIds.length &&
      ids.every((id) => discoveredIds.includes(id))
    this.step = 'ready'
    return { ok: true }
  }

  async discover(host: ProviderAdminHost, signal?: AbortSignal): Promise<WizardSubmitResult> {
    if (this.step !== 'discovering') return fail('provider.error.invalidStep')
    const resolved = await resolveExistingCredential(host, this.keyRef)
    const apiKey = resolved.kind === 'found' ? resolved.value : undefined
    const request = {
      provider: this.route.route,
      ...(this.route.baseURL === undefined ? {} : { baseURL: this.route.baseURL }),
      ...(this.route.api === undefined ? {} : { api: this.route.api }),
      ...(apiKey === undefined || apiKey === '' ? {} : { apiKey }),
    }
    const outcome: ProviderDiscoveryOutcome =
      this.route.settingsNs === ''
        ? { kind: 'unavailable', message: 'settings namespace unavailable' }
        : await host.discoverModels(this.route.settingsNs, request, signal)
    if (outcome.kind === 'found') {
      const normalized = normalizeDiscoveredModels(outcome.models)
      if (normalized.models.length > 0) {
        this.discovered = normalized.models
        this.step = 'models'
        return { ok: true }
      }
      const error = discoveryError(outcome, signal, normalized.rejected)
      this.manualReason = error
      this.step = 'manualModels'
      return { ok: false, error }
    }
    const error = discoveryError(outcome, signal)
    this.manualReason = error
    this.step = 'manualModels'
    return { ok: false, error }
  }

  private settingsGuard(): { kind: 'ok'; ns: string; revision: number; writable: boolean } | ProviderEditApplyResult {
    if (this.snapshot.capabilities.settings !== true) {
      return { kind: 'unavailable', error: { key: 'provider.error.settingsUnavailable' }, warnings: [...this.warnings] }
    }
    if (this.snapshot.writable !== true) {
      return { kind: 'refused', error: { key: 'provider.error.readOnly' }, warnings: [...this.warnings] }
    }
    const ns = this.snapshot.namespaces.find((view) => view.ns === this.route.settingsNs)
    if (ns === undefined) {
      return { kind: 'unavailable', error: { key: 'provider.error.settingsUnavailable' }, warnings: [...this.warnings] }
    }
    return { kind: 'ok', ns: ns.ns, revision: ns.revision, writable: true }
  }

  private mapWriteOutcome(
    written: ProviderWriteOutcome,
    warnings: readonly WizardError[],
  ): ProviderEditApplyResult | undefined {
    if (written.kind === 'written') return undefined
    if (written.kind === 'conflict') {
      return { kind: 'conflict', message: redactSecretText(written.message), warnings }
    }
    if (written.kind === 'unavailable') {
      return {
        kind: 'unavailable',
        error: { key: 'provider.error.settingsUnavailable' },
        message: redactSecretText(written.message),
        warnings,
      }
    }
    const reason = redactSecretText(written.message)
    return {
      kind: 'refused',
      error: { key: 'provider.error.writeFailed', params: { reason } },
      message: reason,
      warnings,
    }
  }

  private mapCredentialOutcome(
    outcome: Awaited<ReturnType<ProviderAdminHost['removeCredential']>>,
    warnings: readonly WizardError[],
  ): ProviderEditApplyResult | undefined {
    if (outcome.kind === 'ok') return undefined
    if (outcome.kind === 'unavailable') {
      return {
        kind: 'unavailable',
        error: { key: 'provider.error.credentialsUnavailable' },
        message: redactSecretText(outcome.message),
        warnings,
      }
    }
    const reason = redactSecretText(outcome.message)
    return {
      kind: 'refused',
      error: { key: 'provider.error.credentialFailed', params: { reason } },
      message: reason,
      warnings,
    }
  }

  async apply(host: ProviderAdminHost): Promise<ProviderEditApplyResult> {
    if (this.step === 'cancelled') return { kind: 'noop', warnings: [] }
    if (this.step !== 'ready') {
      return { kind: 'refused', error: { key: 'provider.error.invalidStep' }, warnings: [] }
    }
    switch (this.action) {
      case 'apiKey':
        return this.applyApiKey(host)
      case 'displayName':
        return this.applyProfileField(
          host,
          this.displayNameValue === undefined
            ? { op: 'unset', path: ['displayName'] }
            : { op: 'set', path: ['displayName'], value: this.displayNameValue },
        )
      case 'baseURL': {
        if (this.route.declared !== true) {
          return { kind: 'refused', error: { key: 'provider.error.invalidStep' }, warnings: [] }
        }
        const warnings = [...this.warnings, ...(this.baseURLWarning === undefined ? [] : [this.baseURLWarning])]
        if (this.baseURLValue === undefined) {
          return { kind: 'refused', error: { key: 'provider.error.baseUrlRequired' }, warnings }
        }
        return this.applyProfileField(host, { op: 'set', path: ['baseURL'], value: this.baseURLValue }, warnings)
      }
      case 'protocol': {
        if (this.route.declared !== true) {
          return { kind: 'refused', error: { key: 'provider.error.invalidStep' }, warnings: [] }
        }
        if (this.apiValue === undefined) {
          return { kind: 'refused', error: { key: 'provider.error.protocolInvalid' }, warnings: [] }
        }
        return this.applyProfileField(host, { op: 'set', path: ['api'], value: this.apiValue })
      }
      case 'models':
        return this.applyModels(host)
      case 'delete':
        return this.applyDelete(host)
    }
  }

  private async applyProfileField(
    host: ProviderAdminHost,
    op: { op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] },
    warnings: readonly WizardError[] = this.warnings,
  ): Promise<ProviderEditApplyResult> {
    if (this.route.settingsPath.length === 0) {
      return { kind: 'refused', error: { key: 'provider.error.invalidStep' }, warnings }
    }
    const guard = this.settingsGuard()
    if (guard.kind !== 'ok') return guard
    const written = await host.mutate(
      guard.ns,
      [{ ...op, path: [...this.route.settingsPath, ...op.path] }],
      guard.revision,
    )
    const mapped = this.mapWriteOutcome(written, warnings)
    if (mapped !== undefined) return mapped
    this.step = 'done'
    return { kind: 'applied', warnings }
  }

  private async applyModels(host: ProviderAdminHost): Promise<ProviderEditApplyResult> {
    if (this.route.settingsPath.length === 0) {
      return { kind: 'refused', error: { key: 'provider.error.invalidStep' }, warnings: [...this.warnings] }
    }
    if (this.modelIds === undefined || this.modelIds.length === 0) {
      return { kind: 'refused', error: { key: 'provider.error.modelsRequired' }, warnings: [...this.warnings] }
    }
    const guard = this.settingsGuard()
    if (guard.kind !== 'ok') return guard
    const existing = this.existingModels()
    let op: ProviderSettingsOp
    if (this.route.declared !== true && this.modelsAll) {
      op = { op: 'unset', path: [...this.route.settingsPath, 'models'] }
    } else {
      const models =
        this.route.declared !== true
          ? buildModelsValue(existing, this.modelIds, {
              allCatalogIds: (this.discovered ?? []).map((model) => model.id),
            })
          : buildModelsValue(existing, this.modelIds)
      op =
        models === undefined
          ? { op: 'unset', path: [...this.route.settingsPath, 'models'] }
          : { op: 'set', path: [...this.route.settingsPath, 'models'], value: models }
    }
    const written = await host.mutate(guard.ns, [op], guard.revision)
    const mapped = this.mapWriteOutcome(written, [...this.warnings])
    if (mapped !== undefined) return mapped
    this.step = 'done'
    return { kind: 'applied', warnings: [...this.warnings] }
  }

  private async applyApiKey(host: ProviderAdminHost): Promise<ProviderEditApplyResult> {
    const warnings = [...this.warnings]
    if (this.keyAction === 'keep' || this.keyAction === 'keepEnvironment') {
      return { kind: 'noop', warnings }
    }
    if (this.keyAction === 'remove') {
      const shared = this.sharedRoutes(this.keyRef)
      if (shared.length > 0) {
        this.keyValue = undefined
        return {
          kind: 'refused',
          error: { key: 'provider.error.sharedKeyRemoveBlocked', params: { routes: shared.join(', ') } },
          warnings,
        }
      }
      const outcome = await host.removeCredential(this.keyRef)
      const mapped = this.mapCredentialOutcome(outcome, warnings)
      if (mapped !== undefined) return mapped
      this.step = 'done'
      return { kind: 'applied', warnings }
    }
    if (this.keyAction === 'replace') {
      if (this.keyValue === undefined) {
        return { kind: 'refused', error: { key: 'provider.error.keyBlank' }, warnings }
      }
      const ref = this.keyRef
      const shared = this.sharedRoutes(ref)
      if (shared.length > 0 && !this.sharedConfirmed) {
        return { kind: 'refused', error: { key: 'provider.error.confirmRequired' }, warnings }
      }
      const needsProfileWrite = this.route.apiKeyEnv === undefined
      let guard: { kind: 'ok'; ns: string; revision: number; writable: boolean } | undefined
      if (needsProfileWrite) {
        if (this.route.settingsPath.length === 0) {
          return { kind: 'refused', error: { key: 'provider.error.invalidStep' }, warnings }
        }
        const checked = this.settingsGuard()
        if (checked.kind !== 'ok') return checked
        guard = checked
      }
      const described = await host.describeCredential?.(ref)
      const knownConfigured = this.route.auth.configured || described?.configured === true
      const knownUnconfigured = described?.configured === false
      const before = await resolveExistingCredential(host, ref)
      const stored = await host.setCredential(ref, this.keyValue)
      if (stored.kind !== 'ok') {
        this.keyValue = undefined
        const mapped = this.mapCredentialOutcome(stored, warnings)
        if (mapped !== undefined) return mapped
      }
      const keyWrite =
        before.kind === 'missing'
          ? unknownOrNewKeyWrite(knownConfigured, knownUnconfigured, shared.length > 0)
          : before.kind === 'unknown'
            ? { kind: 'unknown-existing' as const }
            : isEnvironmentCredentialSource(before.source)
              ? { kind: 'env-replaced' as const }
              : { kind: 'replaced' as const, oldValue: before.value }
      if (needsProfileWrite && guard !== undefined) {
        const written = await host.mutate(
          guard.ns,
          [{ op: 'set', path: [...this.route.settingsPath, 'apiKeyEnv'], value: ref }],
          guard.revision,
        )
        if (written.kind !== 'written') {
          const rollbackWarnings: WizardError[] = []
          if (keyWrite.kind === 'new' && !keyWrite.shared) {
            const rollback = await host.removeCredential(ref)
            if (rollback.kind !== 'ok') rollbackWarnings.push({ key: 'provider.warning.rollbackFailed' })
          } else if (keyWrite.kind === 'replaced') {
            const restore = await host.setCredential(ref, keyWrite.oldValue)
            if (restore.kind !== 'ok') rollbackWarnings.push({ key: 'provider.warning.keyMayHaveChanged' })
          } else {
            rollbackWarnings.push({ key: 'provider.warning.keyMayHaveChanged' })
          }
          const allWarnings = [...warnings, ...rollbackWarnings]
          const mapped = this.mapWriteOutcome(written, allWarnings)
          this.keyValue = undefined
          if (mapped !== undefined) return mapped
        }
      }
      this.keyValue = undefined
      this.step = 'done'
      return { kind: 'applied', warnings }
    }
    this.keyValue = undefined
    return { kind: 'refused', error: { key: 'provider.error.invalidStep' }, warnings }
  }

  private async applyDelete(host: ProviderAdminHost): Promise<ProviderEditApplyResult> {
    if (this.route.settingsPath.length === 0) {
      return { kind: 'refused', error: { key: 'provider.error.invalidStep' }, warnings: [...this.warnings] }
    }
    const removeKey =
      !this.resetOnly &&
      this.route.apiKeyEnv !== undefined &&
      (this.deleteCleanup === 'removeKey' || this.deleteCleanup === 'removeKeyAndRecord')
    const removeRecord =
      !this.resetOnly &&
      this.flows.length > 0 &&
      (this.deleteCleanup === 'removeRecord' || this.deleteCleanup === 'removeKeyAndRecord')
    if (
      removeKey &&
      this.route.apiKeyEnv !== undefined &&
      this.sharedRoutes(this.route.apiKeyEnv).length > 0 &&
      !this.sharedConfirmed
    ) {
      return { kind: 'refused', error: { key: 'provider.error.confirmRequired' }, warnings: [...this.warnings] }
    }
    const guard = this.settingsGuard()
    if (guard.kind !== 'ok') return guard
    const written = await host.mutate(guard.ns, [{ op: 'unset', path: [...this.route.settingsPath] }], guard.revision)
    const mapped = this.mapWriteOutcome(written, [...this.warnings])
    if (mapped !== undefined) return mapped
    const warnings = [...this.warnings]
    if (removeKey && this.route.apiKeyEnv !== undefined) {
      const cleanup = await host.removeCredential(this.route.apiKeyEnv)
      if (cleanup.kind !== 'ok') {
        warnings.push({
          key: 'provider.warning.credentialCleanupFailed',
          params: { reason: redactSecretText(cleanup.message) },
        })
      }
    }
    if (removeRecord) {
      for (const flow of this.flows) {
        const cleanup = await host.deleteRecord(flow.key)
        if (cleanup.kind !== 'ok') {
          warnings.push({
            key: 'provider.warning.credentialCleanupFailed',
            params: { reason: redactSecretText(cleanup.message) },
          })
        }
      }
    }
    this.step = 'done'
    return { kind: 'applied', warnings }
  }
}
