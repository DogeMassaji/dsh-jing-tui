/**
 * Provider administration projection and host boundary.
 *
 * The TUI never touches DSH settings / credential / authorization services
 * directly: it reads a redacted snapshot and issues path-addressed commands
 * through {@link ProviderAdminHost}. The real host lazily probes the context on
 * every call so late-initialised services stay visible; tests inject a fake.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {
  AuthorizationFlowLike,
  AuthorizationInteractionLike,
  AuthorizationLike,
  AuthorizationOutcomeLike,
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
} from './services.js'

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

export type ProviderWriteOutcome =
  | { readonly kind: 'written' }
  | { readonly kind: 'conflict'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string }

export type ProviderCredentialOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'refused'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string }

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
  | { readonly kind: 'found'; readonly models: readonly LlmDiscoveredModelLike[] }
  | { readonly kind: 'refused'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string }

export type ProviderAuthorizationOutcome =
  | { readonly kind: 'authorized' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly message: string; readonly code?: string }
  | { readonly kind: 'unavailable'; readonly message: string }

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
  discoverModels(
    ns: string,
    request: LlmModelDiscoveryRequestLike,
    signal?: AbortSignal,
  ): Promise<ProviderDiscoveryOutcome>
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

const SECRET_KEYS =
  '(?:api[_-]?key|apiKey|access[_-]?token|accessToken|refresh[_-]?token|refreshToken|client[_-]?secret|clientSecret|token|secret|authorization|password|signature)'
const SECRET_ASSIGNMENT = new RegExp(
  `(["']?${SECRET_KEYS}["']?\\s*[:=]\\s*)(?:(?:Bearer|Basic|Token)\\s+)?(?:"[^"]*"|'[^']*'|[^\\s,;}&]+)`,
  'giu',
)
const SECRET_SCHEME = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{4,}/giu
const SECRET_URL_USERINFO = /(https?:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/giu
const SECRET_QUERY_PARAM =
  /([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|key|signature|sig|password)=)[^&#\s]*/giu
const SECRET_TOKEN =
  /\b(?:sk-[A-Za-z0-9._-]{4,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/gu

/** Redact common credential shapes and any explicit secret copies from text. */
export function redactSecretText(text: string, extraSecrets: readonly string[] = []): string {
  let out = text.replace(SECRET_ASSIGNMENT, '$1[redacted]')
  out = out.replace(SECRET_SCHEME, (_match, scheme: string) => `${scheme} [redacted]`)
  out = out.replace(SECRET_URL_USERINFO, '$1[redacted]@')
  out = out.replace(SECRET_QUERY_PARAM, '$1[redacted]')
  out = out.replace(SECRET_TOKEN, '[redacted]')
  for (const secret of extraSecrets) {
    if (secret.length === 0) continue
    out = out.split(secret).join('[redacted]')
  }
  return out
}

function cleanViewText(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value
  for (const segment of path) {
    if (!isRecord(current)) return undefined
    current = current[segment]
  }
  return current
}

function hasPath(value: unknown, path: readonly string[]): boolean {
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

function stringField(record: unknown, key: string): string | undefined {
  if (!isRecord(record)) return undefined
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function profileOf(namespace: ProviderNamespaceSnapshot | undefined, settingsPath: readonly string[]): unknown {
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

function deriveAuth(args: {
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

interface ProviderContextSeam {
  get(name: string): unknown
  on?(name: string, listener: (...args: never[]) => void): unknown
}

function contextSeam(ctx: Context): ProviderContextSeam {
  const seam = ctx as unknown as ProviderContextSeam
  const get = seam.get.bind(seam)
  return {
    get: (name: string) => get(name),
    ...(typeof seam.on === 'function' ? { on: seam.on.bind(seam) } : {}),
  }
}

function service<T>(ctx: ProviderContextSeam, name: string): T | undefined {
  try {
    return ctx.get(name) as T | undefined
  } catch {
    return undefined
  }
}

function isSettingsConflict(error: unknown): boolean {
  return errorCode(error) === 'SETTINGS_CONFLICT' || errorCode(error) === 'settings/conflict'
}

/** Real host implementation over the live Cordis context; every call probes lazily. */
export function createDshProviderAdminHost(ctx: Context): ProviderAdminHost {
  const seam = contextSeam(ctx)
  const settings = (): SettingsLike | undefined => service<SettingsLike>(seam, 'settings')
  const credentials = (): CredentialsLike | undefined => service<CredentialsLike>(seam, 'credentials')
  const authorization = (): AuthorizationLike | undefined => service<AuthorizationLike>(seam, 'authorization')
  const deepseekAccount = (): DeepSeekAccountLike | undefined => service<DeepSeekAccountLike>(seam, 'deepseekAccount')
  const llm = (): LlmLike | undefined => service<LlmLike>(seam, 'llm')

  const describe = async (context: ProviderDescribeContext = {}): Promise<ProviderSnapshot> => {
    const llmService = llm()
    const settingsService = settings()
    const credentialsService = credentials()
    const authorizationService = authorization()
    const accountService = deepseekAccount()
    const capabilities = providerCapabilities({
      ...(llmService === undefined ? {} : { llm: llmService }),
      ...(settingsService === undefined ? {} : { settings: settingsService }),
      ...(credentialsService === undefined ? {} : { credentials: credentialsService }),
      ...(authorizationService === undefined ? {} : { authorization: authorizationService }),
      ...(accountService === undefined ? {} : { deepseekAccount: accountService }),
    })

    let registered: readonly LlmProviderLike[] = []
    if (llmService !== undefined) {
      try {
        registered = llmService.listProviders()
      } catch {
        registered = []
      }
    }
    let directory: readonly LlmConfigurableProviderLike[] = []
    if (typeof llmService?.listConfigurableProviders === 'function') {
      try {
        directory = llmService.listConfigurableProviders()
      } catch {
        directory = []
      }
    }

    let writable = false
    let namespaces: ProviderNamespaceSnapshot[] = []
    let settingsError: string | undefined
    if (settingsService !== undefined) {
      try {
        writable = settingsService.writable === true
        const views = settingsService.describe({ redactSecrets: true })
        namespaces = views.map((view) => ({
          ns: view.ns,
          value: view.value,
          ...(view.base === undefined ? {} : { base: view.base }),
          ...(view.user === undefined ? {} : { user: view.user }),
          revision: view.revision,
        }))
      } catch (error) {
        settingsError = cleanViewText(redactSecretText(errorMessage(error)))
      }
    }

    const namespaceMap = new Map(namespaces.map((view) => [view.ns, view]))
    const refs = new Set<string>()
    for (const { entry } of joinProviderRoutes(registered, directory)) {
      const namespace = entry.settingsNs === '' ? undefined : namespaceMap.get(entry.settingsNs)
      const profile = profileOf(namespace, entry.settingsPath)
      const apiKeyEnv = stringField(profile, 'apiKeyEnv')
      if (apiKeyEnv !== undefined) refs.add(apiKeyEnv)
      else refs.add(deriveKeyRef(entry.provider))
      for (const name of entry.nativeAuth?.env ?? []) refs.add(name)
    }

    const credentialInfo: Record<string, CredentialInfoLike> = {}
    let credentialError: string | undefined
    if (credentialsService !== undefined) {
      await Promise.all(
        [...refs].map(async (ref) => {
          try {
            const info = await credentialsService.describe(ref)
            credentialInfo[ref] = info
          } catch (error) {
            credentialError ??= cleanViewText(redactSecretText(errorMessage(error)))
          }
        }),
      )
    }

    let flows: ProviderFlowInput[] = []
    if (authorizationService !== undefined) {
      try {
        flows = authorizationService.list().map((flow: AuthorizationFlowLike) => ({
          key: flow.key,
          label: flow.label,
          methods: flow.methods.map((method) => ({ id: method.id, label: method.label })),
          inFlight: flow.inFlight,
        }))
      } catch {
        flows = []
      }
    }
    const recordInfo: Record<string, CredentialRecordInfoLike> = {}
    if (credentialsService !== undefined) {
      await Promise.all(
        flows.map(async (flow) => {
          try {
            const info = await credentialsService.describeRecord(flow.key)
            recordInfo[flow.key] = info
          } catch (error) {
            credentialError ??= cleanViewText(redactSecretText(errorMessage(error)))
          }
        }),
      )
    }

    let account: ProviderDeepSeekAccountView | undefined
    if (accountService !== undefined) {
      try {
        const state = await accountService.getState()
        account = { status: state.status }
      } catch {
        account = undefined
      }
    }

    return mergeProviderSnapshot({
      registered,
      directory,
      namespaces,
      writable,
      capabilities,
      credentialInfo,
      recordInfo,
      flows,
      ...(account === undefined ? {} : { account }),
      ...(credentialError === undefined ? {} : { credentialError }),
      ...(settingsError === undefined ? {} : { settingsError }),
      ...(context.currentRoute === undefined ? {} : { currentRoute: context.currentRoute }),
      ...(context.defaultRoute === undefined ? {} : { defaultRoute: context.defaultRoute }),
    })
  }

  const pendingAuthorization = new Map<string, Promise<ProviderAuthorizationOutcome>>()

  return {
    describe,
    async mutate(ns, ops, expectedRevision) {
      const live = settings()
      if (live === undefined) return { kind: 'unavailable', message: 'settings service is unavailable' }
      if (live.writable !== true) return { kind: 'refused', message: 'settings are read-only' }
      try {
        await live.mutate(ns, ops, expectedRevision)
        return { kind: 'written' }
      } catch (error) {
        const message = cleanViewText(redactSecretText(errorMessage(error)))
        return isSettingsConflict(error) ? { kind: 'conflict', message } : { kind: 'refused', message }
      }
    },
    async setCredential(ref, value) {
      const live = credentials()
      if (live === undefined) return { kind: 'unavailable', message: 'credential service is unavailable' }
      try {
        await live.set(ref, value)
        return { kind: 'ok' }
      } catch (error) {
        return {
          kind: 'refused',
          message: cleanViewText(redactSecretText(errorMessage(error), [value])),
        }
      }
    },
    async removeCredential(ref) {
      const live = credentials()
      if (live === undefined) return { kind: 'unavailable', message: 'credential service is unavailable' }
      try {
        await live.unset(ref)
        return { kind: 'ok' }
      } catch (error) {
        return { kind: 'refused', message: cleanViewText(redactSecretText(errorMessage(error))) }
      }
    },
    async describeCredential(ref) {
      const live = credentials()
      if (live === undefined) return undefined
      try {
        return await live.describe(ref)
      } catch {
        return undefined
      }
    },
    async resolveCredential(ref) {
      const live = credentials()
      if (live === undefined) {
        throw new CredentialResolveError('unavailable', 'credential service is unavailable')
      }
      try {
        const hit = await live.resolve(ref)
        return hit === undefined
          ? undefined
          : { value: hit.value, ...(hit.source === undefined ? {} : { source: hit.source }) }
      } catch (error) {
        throw new CredentialResolveError('error', cleanViewText(redactSecretText(errorMessage(error))))
      }
    },
    async deleteRecord(key) {
      const live = credentials()
      if (live === undefined) return { kind: 'unavailable', message: 'credential service is unavailable' }
      try {
        await live.deleteRecord(key)
        return { kind: 'ok' }
      } catch (error) {
        return { kind: 'refused', message: cleanViewText(redactSecretText(errorMessage(error))) }
      }
    },
    async discoverModels(ns, request, signal) {
      const live = llm()
      if (typeof live?.discoverModels !== 'function') {
        return { kind: 'unavailable', message: 'model discovery is unavailable' }
      }
      try {
        const models = await live.discoverModels(ns, request, signal)
        return { kind: 'found', models }
      } catch (error) {
        const message = cleanViewText(
          redactSecretText(errorMessage(error), request.apiKey === undefined ? [] : [request.apiKey]),
        )
        return { kind: 'refused', message: signal?.aborted === true ? 'aborted' : message }
      }
    },
    async beginAuthorization(request) {
      const live = authorization()
      if (live === undefined) return { kind: 'unavailable', message: 'authorization service is unavailable' }
      const key = request.key
      const run = (async (): Promise<ProviderAuthorizationOutcome> => {
        try {
          const outcome: AuthorizationOutcomeLike = await live.begin({
            key,
            ...(request.method === undefined ? {} : { method: request.method }),
            interaction: request.interaction,
            ...(request.signal === undefined ? {} : { signal: request.signal }),
          })
          return outcome.status === 'authorized' ? { kind: 'authorized' } : { kind: 'cancelled' }
        } catch (error) {
          const code = errorCode(error)
          return {
            kind: 'failed',
            message: cleanViewText(redactSecretText(errorMessage(error))),
            ...(code === undefined ? {} : { code }),
          }
        }
      })()
      pendingAuthorization.set(key, run)
      void run.then(
        () => {
          if (pendingAuthorization.get(key) === run) pendingAuthorization.delete(key)
        },
        () => {
          if (pendingAuthorization.get(key) === run) pendingAuthorization.delete(key)
        },
      )
      return run
    },
    cancelAuthorization(key) {
      try {
        authorization()?.cancel?.(key)
      } catch {
        // Cancellation is idempotent and must not throw into the UI.
      }
    },
    async waitForAuthorizationSettled(key, timeoutMs = 2_000) {
      const deadline = Date.now() + Math.max(0, timeoutMs)
      while (true) {
        if (!pendingAuthorization.has(key)) {
          const live = authorization()
          if (live === undefined) return true
          try {
            const flow = live.list().find((candidate) => candidate.key === key)
            if (flow?.inFlight !== true) return true
          } catch {
            return false
          }
        }
        const remaining = deadline - Date.now()
        if (remaining <= 0) return false
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.min(25, remaining))
          timer.unref?.()
        })
      }
    },
    async deepSeekSignOut(metadata: DeepSeekClientMetadataLike) {
      const live = deepseekAccount()
      if (live === undefined) return { kind: 'unavailable', message: 'DeepSeek account service is unavailable' }
      try {
        await live.signOut(metadata)
        return { kind: 'ok' }
      } catch (error) {
        return { kind: 'refused', message: cleanViewText(redactSecretText(errorMessage(error))) }
      }
    },
    subscribe(listener) {
      const on = seam.on
      if (on === undefined) return () => {}
      const names: readonly [string, ProviderHostEvent][] = [
        ['credentials/reference-updated', 'credentials'],
        ['credentials/record-updated', 'credentials'],
        ['authorization/settled', 'authorization'],
        ['settings/document-updated', 'settings'],
        ['llm/adapters-updated', 'llm'],
        ['llm/models-updated', 'llm'],
        ['deepseek-account/signed-out', 'credentials'],
      ]
      const disposers: Array<() => void> = []
      for (const [name, event] of names) {
        try {
          const disposer = on(name, () => {
            listener(event)
          })
          if (typeof disposer === 'function') disposers.push(disposer as () => void)
        } catch {
          // An older composition may not declare every event; skip it.
        }
      }
      return () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            // Listener disposal is best effort.
          }
        }
      }
    },
  }
}
