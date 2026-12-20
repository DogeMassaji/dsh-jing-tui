/**
 * Provider administration projection and host boundary.
 *
 * The TUI never touches DSH settings / credential / authorization services
 * directly: it reads a redacted snapshot and issues path-addressed commands
 * through {@link ProviderAdminHost}. The real host lazily probes the context on
 * every call so late-initialised services stay visible; tests inject a fake.
 */
import type { AppError } from '../errors.js'
import type {
  AuthorizationInteractionLike,
  AuthorizationLike,
  CredentialInfoLike,
  CredentialRecordInfoLike,
  CredentialsLike,
  DeepSeekAccountLike,
  DeepSeekClientMetadataLike,
  LlmConfigurableProviderLike,
  LlmDiscoveredModelLike,
  LlmLike,
  LlmModelDiscoveryRequestLike,
  LlmProviderLike,
  SettingsLike,
  SettingsPathOpLike,
} from '../ports/services.js'

export const PROVIDER_PROTOCOLS = ['openai-completions', 'openai-responses', 'anthropic-messages'] as const

export type ProviderProtocol = (typeof PROVIDER_PROTOCOLS)[number]

export type ProviderAuthSource = 'api-key' | 'account' | 'env' | 'none' | 'unknown'

export interface ProviderAuthView {
  readonly source: ProviderAuthSource
  readonly configured: boolean
  readonly origin?: string
  readonly envNames?: readonly string[]
  readonly recordKey?: string
}

/** Read-only projection of one provider route; never carries a secret value. */
export interface ProviderRouteView {
  readonly route: string
  readonly displayName: string
  readonly active: boolean
  readonly configurable: boolean
  readonly declared: boolean
  readonly settingsNs: string
  readonly settingsPath: readonly string[]
  readonly configured: boolean
  readonly userConfigured: boolean
  readonly baseConfigured: boolean
  readonly baseURL?: string
  readonly api?: string
  readonly defaultBaseURL?: string
  readonly apiKeyEnv?: string
  readonly auth: ProviderAuthView
  readonly error?: string
  /** True when this route is backed by the optional DeepSeek account service. */
  readonly account?: boolean
  readonly current: boolean
  readonly default: boolean
}

export interface ProviderNamespaceSnapshot {
  readonly ns: string
  readonly value: unknown
  readonly base?: unknown
  readonly user?: unknown
  readonly revision: number
}

export interface ProviderMethodView {
  readonly id: string
  readonly label: string
}

export interface ProviderFlowView {
  readonly key: string
  readonly label: string
  readonly methods: readonly ProviderMethodView[]
  readonly inFlight: boolean
  readonly configured: boolean
  readonly kind?: string
  readonly route?: string
  /** Backed by `ctx.deepseekAccount`; represented once by the DeepSeek account entry. */
  readonly account?: boolean
}

export interface ProviderDeepSeekAccountView {
  readonly status: 'signed-out' | 'credential-stored'
}

export interface ProviderCapabilities {
  readonly llm: boolean
  readonly settings: boolean
  readonly credentials: boolean
  readonly authorization: boolean
  readonly deepseekAccount: boolean
  readonly discovery: boolean
}

export interface ProviderSnapshot {
  readonly routes: readonly ProviderRouteView[]
  readonly namespaces: readonly ProviderNamespaceSnapshot[]
  readonly flows: readonly ProviderFlowView[]
  readonly account?: ProviderDeepSeekAccountView
  readonly writable: boolean
  readonly capabilities: ProviderCapabilities
  readonly credentialError?: string
  readonly settingsError?: string
}

export type ProviderSettingsOp = SettingsPathOpLike

export interface ProviderDiscoveryRequest extends LlmModelDiscoveryRequestLike {
  /** Reference to a stored credential the gateway resolves internally. */
  readonly credentialRef?: string
}

export type ProviderWriteOutcome =
  | { readonly kind: 'written' }
  | { readonly kind: 'conflict'; readonly message: string; readonly error?: AppError; readonly detail?: string }
  | { readonly kind: 'refused'; readonly message: string; readonly error?: AppError; readonly detail?: string }
  | { readonly kind: 'unavailable'; readonly message: string; readonly error?: AppError; readonly detail?: string }

export type ProviderCredentialOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'refused'; readonly message: string; readonly error?: AppError; readonly detail?: string }
  | { readonly kind: 'unavailable'; readonly message: string; readonly error?: AppError; readonly detail?: string }

/** Why a credential lookup could not produce a value. Missing is `undefined` from `resolveCredential`. */
export type CredentialResolveFailureKind = 'unavailable' | 'error'

/** Typed failure from `resolveCredential`; callers must not mistake it for a missing reference. */
export class CredentialResolveError extends Error {
  constructor(
    readonly kind: CredentialResolveFailureKind,
    message: string,
  ) {
    super(message)
    this.name = 'CredentialResolveError'
  }
}

export type ProviderDiscoveryOutcome =
  | {
      readonly kind: 'found'
      readonly models: readonly LlmDiscoveredModelLike[]
      readonly error?: AppError
      readonly detail?: string
    }
  | {
      readonly kind: 'refused'
      readonly message: string
      readonly error?: AppError
      readonly detail?: string
    }
  | {
      readonly kind: 'unavailable'
      readonly message: string
      readonly error?: AppError
      readonly detail?: string
    }

export type ProviderAuthorizationOutcome =
  | { readonly kind: 'authorized' }
  | { readonly kind: 'cancelled' }
  | {
      readonly kind: 'failed'
      readonly message: string
      readonly code?: string
      readonly error?: AppError
      readonly detail?: string
    }
  | { readonly kind: 'unavailable'; readonly message: string; readonly error?: AppError; readonly detail?: string }

export type ProviderHostEvent = 'credentials' | 'authorization' | 'settings' | 'llm'

export interface ProviderDescribeContext {
  readonly currentRoute?: string
  readonly defaultRoute?: string
}

/** The only provider data and action boundary the UI and wizards know. */
export interface ProviderAdminHost {
  describe(context?: ProviderDescribeContext): Promise<ProviderSnapshot>
  mutate(
    ns: string,
    ops: readonly ProviderSettingsOp[],
    expectedRevision: number | undefined,
  ): Promise<ProviderWriteOutcome>
  setCredential(ref: string, value: string): Promise<ProviderCredentialOutcome>
  removeCredential(ref: string): Promise<ProviderCredentialOutcome>
  /** Describe one reference without exposing its value; absent fakes treat it as unknown. */
  describeCredential?(ref: string): Promise<CredentialInfoLike | undefined>
  resolveCredential(ref: string): Promise<{ readonly value: string; readonly source?: string } | undefined>
  deleteRecord(key: string): Promise<ProviderCredentialOutcome>
  discoverModels(ns: string, request: ProviderDiscoveryRequest, signal?: AbortSignal): Promise<ProviderDiscoveryOutcome>
  beginAuthorization(request: {
    readonly key: string
    readonly method?: string
    readonly interaction: AuthorizationInteractionLike
    readonly signal?: AbortSignal
  }): Promise<ProviderAuthorizationOutcome>
  cancelAuthorization?(key: string): void | Promise<void>
  /** Wait until an in-flight authorization for this key has settled; false on timeout. */
  waitForAuthorizationSettled?(key: string, timeoutMs?: number): Promise<boolean>
  deepSeekSignOut?(metadata: DeepSeekClientMetadataLike): Promise<ProviderCredentialOutcome>
  subscribe?(listener: (event: ProviderHostEvent) => void): () => void
}

export interface ProviderFlowInput {
  readonly key: string
  readonly label: string
  readonly methods: readonly ProviderMethodView[]
  readonly inFlight: boolean
}

export interface ProviderMergeInput {
  readonly registered: readonly LlmProviderLike[]
  readonly directory: readonly LlmConfigurableProviderLike[]
  readonly namespaces: readonly ProviderNamespaceSnapshot[]
  readonly writable: boolean
  readonly capabilities: ProviderCapabilities
  readonly credentialInfo?: Readonly<Record<string, CredentialInfoLike>>
  readonly recordInfo?: Readonly<Record<string, CredentialRecordInfoLike>>
  readonly flows?: readonly ProviderFlowInput[]
  readonly account?: ProviderDeepSeekAccountView
  readonly credentialError?: string
  readonly settingsError?: string
  readonly currentRoute?: string
  readonly defaultRoute?: string
}

export function providerCapabilities(seams: {
  readonly llm?: LlmLike
  readonly settings?: SettingsLike
  readonly credentials?: CredentialsLike
  readonly authorization?: AuthorizationLike
  readonly deepseekAccount?: DeepSeekAccountLike
}): ProviderCapabilities {
  return {
    llm: seams.llm !== undefined,
    settings: seams.settings !== undefined,
    credentials: seams.credentials !== undefined,
    authorization: seams.authorization !== undefined,
    deepseekAccount: seams.deepseekAccount !== undefined,
    discovery: typeof seams.llm?.discoverModels === 'function',
  }
}

/** Derive the conventional credential reference for a provider route. */
export function deriveKeyRef(route: string): string {
  return `${route.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}

/** Request cancellation without letting an async rejection escape as unhandled. */
export function cancelAuthorizationSafely(
  host: Pick<ProviderAdminHost, 'cancelAuthorization'>,
  key: string,
): Promise<void> {
  try {
    return Promise.resolve(host.cancelAuthorization?.(key)).then(
      () => {},
      () => {},
    )
  } catch {
    return Promise.resolve()
  }
}

/** Credential sources that are ambient environment values rather than managed keys. */
export function isEnvironmentCredentialSource(source: string | undefined): boolean {
  return source === 'env' || source === 'project-env' || source === 'user-env'
}

/** Owning route id encoded as the second segment of a CredentialKey. */
export function flowRouteId(key: string): string | undefined {
  const slash = key.indexOf('/')
  if (slash <= 0 || slash === key.length - 1) return undefined
  const id = key.slice(slash + 1)
  return id.includes('/') ? undefined : id
}

/** Every other route whose resolved profile names this credential reference. */
export function sharedKeyRefRoutes(
  snapshot: Pick<ProviderSnapshot, 'routes'>,
  ref: string,
  excludeRoute: string,
): readonly ProviderRouteView[] {
  return snapshot.routes.filter((route) => route.route !== excludeRoute && route.apiKeyEnv === ref)
}

export { redactSecretText } from '../security/redact.js'
import { redactSecretText } from '../security/redact.js'

export function cleanViewText(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value
  for (const segment of path) {
    if (!isRecord(current)) return undefined
    current = current[segment]
  }
  return current
}

export function hasPath(value: unknown, path: readonly string[]): boolean {
  if (value === undefined) return false
  if (path.length === 0) return true
  let current: unknown = value
  for (let index = 0; index < path.length; index += 1) {
    if (!isRecord(current)) return false
    const segment = path[index]
    if (segment === undefined || !Object.hasOwn(current, segment)) return false
    current = current[segment]
  }
  return true
}

export function stringField(record: unknown, key: string): string | undefined {
  if (!isRecord(record)) return undefined
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function profileOf(namespace: ProviderNamespaceSnapshot | undefined, settingsPath: readonly string[]): unknown {
  if (namespace === undefined) return undefined
  if (settingsPath.length === 0) return namespace.value
  return getPath(namespace.value, settingsPath)
}

/** Join directory entries with active routes that no directory declared. */
export function joinProviderRoutes(
  registered: readonly LlmProviderLike[],
  directory: readonly LlmConfigurableProviderLike[],
): readonly {
  readonly entry: LlmConfigurableProviderLike
  readonly active: boolean
  readonly configurable: boolean
}[] {
  const registeredById = new Map(registered.map((provider) => [provider.id, provider]))
  const declared = new Set(directory.map((entry) => entry.provider))
  const rows = directory.map((entry) => ({
    entry,
    active: registeredById.has(entry.provider),
    configurable: true,
  }))
  for (const provider of registered) {
    if (declared.has(provider.id)) continue
    rows.push({
      entry: {
        provider: provider.id,
        displayName: provider.name,
        settingsNs: '',
        settingsPath: [],
      },
      active: true,
      configurable: false,
    })
  }
  return rows
}

export function deriveAuth(args: {
  readonly route: string
  readonly profile: unknown
  readonly apiKeyEnv: string | undefined
  readonly declared: boolean
  readonly entry: LlmConfigurableProviderLike
  readonly credentialInfo: Readonly<Record<string, CredentialInfoLike>> | undefined
  readonly recordInfo: Readonly<Record<string, CredentialRecordInfoLike>> | undefined
  readonly flow: ProviderFlowInput | undefined
}): ProviderAuthView {
  const { route, profile, apiKeyEnv, declared, entry, credentialInfo, recordInfo, flow } = args
  const infoFor = (ref: string): CredentialInfoLike | undefined => credentialInfo?.[ref]
  if (apiKeyEnv !== undefined) {
    const info = infoFor(apiKeyEnv)
    const isEnv = isEnvironmentCredentialSource(info?.source)
    return {
      source: isEnv ? 'env' : 'api-key',
      configured: info?.configured === true,
      ...(info?.source === undefined ? {} : { origin: info.source }),
      ...(isEnv ? { envNames: [apiKeyEnv] } : {}),
    }
  }
  if (flow !== undefined) {
    const record = recordInfo?.[flow.key]
    if (record?.configured === true) {
      return {
        source: 'account',
        configured: true,
        origin: 'stored',
        recordKey: flow.key,
      }
    }
  }
  const derived = deriveKeyRef(route)
  const derivedInfo = infoFor(derived)
  if (derivedInfo?.configured === true) {
    const isEnv = isEnvironmentCredentialSource(derivedInfo.source)
    return {
      source: isEnv ? 'env' : 'api-key',
      configured: true,
      ...(derivedInfo.source === undefined ? {} : { origin: derivedInfo.source }),
      ...(isEnv ? { envNames: [derived] } : {}),
    }
  }
  const envNames = entry.nativeAuth?.env ?? []
  const configuredEnv = envNames.find((name) => infoFor(name)?.configured === true)
  if (configuredEnv !== undefined) {
    const info = infoFor(configuredEnv)
    return {
      source: 'env',
      configured: true,
      ...(info?.source === undefined ? {} : { origin: info.source }),
      envNames,
    }
  }
  if (flow !== undefined) {
    return { source: 'account', configured: false, recordKey: flow.key }
  }
  if (envNames.length > 0) {
    return { source: 'env', configured: false, envNames }
  }
  if (declared) {
    return { source: 'none', configured: profile !== undefined }
  }
  return { source: 'unknown', configured: false }
}

/** Pure projection merging all provider sources into one redacted snapshot. */
export function mergeProviderSnapshot(input: ProviderMergeInput): ProviderSnapshot {
  const namespaces = new Map(input.namespaces.map((view) => [view.ns, view]))
  const flows = input.flows ?? []
  const flowByRoute = new Map<string, ProviderFlowInput>()
  for (const flow of flows) {
    const route = flowRouteId(flow.key)
    if (route !== undefined && !flowByRoute.has(route)) flowByRoute.set(route, flow)
  }

  const routes: ProviderRouteView[] = joinProviderRoutes(input.registered, input.directory).map(
    ({ entry, active, configurable }) => {
      const route = entry.provider
      const settingsNs = entry.settingsNs
      const settingsPath = entry.settingsPath
      const namespace = settingsNs === '' ? undefined : namespaces.get(settingsNs)
      const profile = profileOf(namespace, settingsPath)
      const apiKeyEnv = stringField(profile, 'apiKeyEnv')
      const declared = entry.declared === true
      const userConfigured =
        namespace !== undefined &&
        (settingsPath.length === 0 ? namespace.user !== undefined : hasPath(namespace.user, settingsPath))
      const baseConfigured =
        namespace !== undefined &&
        (settingsPath.length === 0 ? namespace.base !== undefined : hasPath(namespace.base, settingsPath))
      const configured = namespace !== undefined && (settingsPath.length === 0 || profile !== undefined)
      const baseURL = stringField(profile, 'baseURL') ?? entry.defaultBaseURL
      const api = stringField(profile, 'api')
      const flow = flowByRoute.get(route)
      const isAccountRoute = route === 'deepseek-account' || settingsNs === 'llm-deepseek-account'
      let auth = deriveAuth({
        route,
        profile,
        apiKeyEnv,
        declared,
        entry,
        credentialInfo: input.credentialInfo,
        recordInfo: input.recordInfo,
        flow,
      })
      if (input.account !== undefined && isAccountRoute) {
        auth = {
          source: 'account',
          configured: input.account.status === 'credential-stored',
          origin: 'stored',
        }
      }
      const error = entry.error === undefined ? undefined : cleanViewText(redactSecretText(entry.error))
      return {
        route,
        displayName: entry.displayName === '' ? route : entry.displayName,
        active,
        configurable,
        declared,
        settingsNs,
        settingsPath: [...settingsPath],
        configured,
        userConfigured,
        baseConfigured,
        ...(baseURL === undefined ? {} : { baseURL }),
        ...(api === undefined ? {} : { api }),
        ...(entry.defaultBaseURL === undefined ? {} : { defaultBaseURL: entry.defaultBaseURL }),
        ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
        auth,
        ...(error === undefined || error === '' ? {} : { error }),
        ...(isAccountRoute ? { account: true } : {}),
        current: input.currentRoute === route,
        default: input.defaultRoute === route,
      }
    },
  )

  const flowViews: ProviderFlowView[] = flows.map((flow) => {
    const record = input.recordInfo?.[flow.key]
    const route = flowRouteId(flow.key)
    return {
      key: flow.key,
      label: flow.label,
      methods: flow.methods,
      inFlight: flow.inFlight,
      configured: record?.configured === true,
      ...(record?.kind === undefined ? {} : { kind: record.kind }),
      ...(route === undefined ? {} : { route }),
      ...(flow.key.startsWith('deepseek-account-platform/') ? { account: true } : {}),
    }
  })

  return {
    routes,
    namespaces: input.namespaces,
    flows: flowViews,
    ...(input.account === undefined ? {} : { account: input.account }),
    writable: input.writable,
    capabilities: input.capabilities,
    ...(input.credentialError === undefined ? {} : { credentialError: input.credentialError }),
    ...(input.settingsError === undefined ? {} : { settingsError: input.settingsError }),
  }
}
