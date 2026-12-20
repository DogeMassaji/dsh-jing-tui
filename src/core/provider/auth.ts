/**
 * Provider authorization flow and DeepSeek account orchestration.
 *
 * Cancellation is expressed through the seam's cancel() or the request signal
 * so the authorization service settles a human dismissal as `cancelled`, never
 * as a system failure. Secrets only travel between the user's prompt surface
 * and the authorization flow; notices and errors are redacted first.
 */
import {
  cancelAuthorizationSafely,
  flowRouteId,
  type ProviderCredentialOutcome,
  type ProviderFlowView,
  type ProviderSnapshot,
  redactSecretText,
} from './admin.js'
import type { ProviderMessageKey } from './keys.js'
import type { ProviderGateway } from './plan.js'
import type {
  AuthorizationInteractionLike,
  AuthorizationNoticeLike,
  AuthorizationPromptLike,
  DeepSeekClientMetadataLike,
} from '../ports/services.js'

export interface AuthMessageError {
  readonly key: ProviderMessageKey
  readonly params?: Readonly<Record<string, string | number>>
}

export interface SanitizedNotice {
  readonly message: string
  readonly url?: string
  readonly code?: string
}

export interface AuthorizationPromptInput {
  readonly message: string
  readonly placeholder?: string
  readonly signal: AbortSignal
}

export interface AuthorizationSelectPromptInput extends AuthorizationPromptInput {
  readonly options: readonly {
    readonly id: string
    readonly label: string
    readonly description?: string
  }[]
}

/** Surface callbacks the App supplies; each returns undefined when declined. */
export interface AuthorizationSurface {
  notice(notice: SanitizedNotice): void
  promptText(input: AuthorizationPromptInput): Promise<string | undefined>
  promptSecret(input: AuthorizationPromptInput): Promise<string | undefined>
  promptSelect(input: AuthorizationSelectPromptInput): Promise<string | undefined>
}

export type ProviderAuthorizationResult =
  | {
      readonly kind: 'authorized'
      readonly route?: string
      readonly profile: 'existing' | 'created' | 'not-needed'
    }
  | {
      readonly kind: 'authorized-needs-enable'
      readonly route?: string
      readonly error: AuthMessageError
      readonly message: string
      readonly reasonKey?: ProviderMessageKey
      readonly reasonParams?: Readonly<Record<string, string | number>>
    }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly error: AuthMessageError; readonly message: string }
  | { readonly kind: 'unavailable'; readonly error: AuthMessageError; readonly message: string }

export type ProviderLogoutResult =
  | { readonly kind: 'ok'; readonly route?: string; readonly currentModelAffected: boolean }
  | { readonly kind: 'refused'; readonly error: AuthMessageError; readonly message?: string }
  | { readonly kind: 'unavailable'; readonly error: AuthMessageError; readonly message?: string }

function cleanAuthText(value: string, extraSecrets: readonly string[] = []): string {
  return redactSecretText(value, extraSecrets)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function sanitizeAuthorizationNotice(notice: AuthorizationNoticeLike): SanitizedNotice {
  return {
    message: cleanAuthText(notice.message),
    ...(notice.url === undefined ? {} : { url: cleanAuthText(notice.url) }),
    ...(notice.code === undefined ? {} : { code: cleanAuthText(notice.code) }),
  }
}

function abortError(): Error {
  const error = new Error('authorization was cancelled')
  error.name = 'AbortError'
  return error
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

function linkAbort(
  primary: AbortSignal,
  secondary: AbortSignal,
): {
  readonly signal: AbortSignal
  readonly dispose: () => void
} {
  const controller = new AbortController()
  const abort = (): void => {
    if (!controller.signal.aborted) controller.abort()
  }
  if (primary.aborted || secondary.aborted) abort()
  const onPrimary = (): void => abort()
  const onSecondary = (): void => abort()
  if (!primary.aborted) primary.addEventListener('abort', onPrimary, { once: true })
  if (!secondary.aborted) secondary.addEventListener('abort', onSecondary, { once: true })
  return {
    signal: controller.signal,
    dispose: () => {
      primary.removeEventListener('abort', onPrimary)
      secondary.removeEventListener('abort', onSecondary)
    },
  }
}

/** One interactive authorization attempt for a single flow. */
export class ProviderAuthorizationAttempt {
  private readonly cancelController = new AbortController()
  private readonly requestController = new AbortController()
  private readonly externalSignal: AbortSignal | undefined
  private readonly onExternalAbort: (() => void) | undefined
  private cancelled = false
  private lastSecret: string | undefined

  constructor(
    private readonly host: ProviderGateway,
    private readonly flow: ProviderFlowView,
    private readonly method: string | undefined,
    private readonly surface: AuthorizationSurface,
    options: { readonly signal?: AbortSignal } = {},
  ) {
    this.externalSignal = options.signal
    if (options.signal !== undefined) {
      this.onExternalAbort = () => {
        this.cancel()
      }
      if (options.signal.aborted) {
        this.cancel()
      } else {
        options.signal.addEventListener('abort', this.onExternalAbort, { once: true })
      }
    }
  }

  /** Test seam: whether a prompted secret is still retained for error redaction. */
  hasRetainedSecret(): boolean {
    return this.lastSecret !== undefined
  }

  /** Cancel the attempt; prefer the seam's cancel() and fall back to aborting. */
  cancel(): void {
    if (this.cancelled) return
    this.cancelled = true
    this.cancelController.abort()
    // Abort our own request signal too: a wrapper that exposes cancel() may
    // still lack a working underlying cancel, and both paths are idempotent.
    this.requestController.abort()
    void cancelAuthorizationSafely(this.host, this.flow.key)
  }

  private async ask(prompt: AuthorizationPromptLike): Promise<string> {
    if (this.cancelled) throw abortError()
    const linked = linkAbort(this.cancelController.signal, prompt.signal ?? new AbortController().signal)
    let answer: string | undefined
    try {
      const placeholder = prompt.kind === 'select' ? undefined : prompt.placeholder
      const input: AuthorizationPromptInput = {
        message: cleanAuthText(prompt.message),
        ...(placeholder === undefined ? {} : { placeholder: cleanAuthText(placeholder) }),
        signal: linked.signal,
      }
      const waiting =
        prompt.kind === 'text'
          ? this.surface.promptText(input)
          : prompt.kind === 'secret'
            ? this.surface.promptSecret(input)
            : this.surface.promptSelect({
                ...input,
                options: prompt.options.map((option) => ({
                  id: option.id,
                  label: cleanAuthText(option.label),
                  ...(option.description === undefined ? {} : { description: cleanAuthText(option.description) }),
                })),
              })
      const raced = new Promise<string | undefined>((resolve, reject) => {
        const onAbort = (): void => reject(abortError())
        if (linked.signal.aborted) onAbort()
        else linked.signal.addEventListener('abort', onAbort, { once: true })
        Promise.resolve(waiting).then(
          (value) => {
            linked.signal.removeEventListener('abort', onAbort)
            resolve(value)
          },
          (error: unknown) => {
            linked.signal.removeEventListener('abort', onAbort)
            reject(error)
          },
        )
      })
      answer = await raced
    } catch (error) {
      linked.dispose()
      throw error
    }
    if (answer === undefined) {
      this.cancel()
      linked.dispose()
      throw abortError()
    }
    if (prompt.kind === 'secret') this.lastSecret = answer
    linked.dispose()
    return answer
  }

  private interaction(): AuthorizationInteractionLike {
    return {
      notify: (notice) => {
        try {
          this.surface.notice(sanitizeAuthorizationNotice(notice))
        } catch {
          // Notice rendering must not break the flow.
        }
      },
      prompt: (prompt) => this.ask(prompt),
    }
  }

  async run(): Promise<ProviderAuthorizationResult> {
    try {
      return await this.runAttempt()
    } finally {
      this.lastSecret = undefined
      if (this.externalSignal !== undefined && this.onExternalAbort !== undefined) {
        this.externalSignal.removeEventListener('abort', this.onExternalAbort)
      }
    }
  }

  private async runAttempt(): Promise<ProviderAuthorizationResult> {
    if (this.cancelled) return { kind: 'cancelled' }
    const interaction = this.interaction()
    let outcome: Awaited<ReturnType<ProviderGateway['beginAuthorization']>>
    try {
      outcome = await this.host.beginAuthorization({
        key: this.flow.key,
        ...(this.method === undefined ? {} : { method: this.method }),
        interaction,
        signal: this.requestController.signal,
      })
    } catch (error) {
      if (this.cancelled) return { kind: 'cancelled' }
      const code = errorCode(error)
      const extra = this.lastSecret === undefined ? [] : [this.lastSecret]
      const message = cleanAuthText(errorMessage(error), extra)
      return {
        kind: 'failed',
        error:
          code === 'ALREADY_IN_FLIGHT'
            ? { key: 'provider.error.authorizationInFlight' }
            : { key: 'provider.error.authorizationFailed', params: { reason: message } },
        message,
      }
    }
    if (this.cancelled || outcome.kind === 'cancelled') return { kind: 'cancelled' }
    if (outcome.kind === 'unavailable') {
      const message = cleanAuthText(outcome.message)
      return {
        kind: 'unavailable',
        error: { key: 'provider.error.authorizationUnavailable' },
        message,
      }
    }
    if (outcome.kind === 'failed') {
      const extra = this.lastSecret === undefined ? [] : [this.lastSecret]
      const message = cleanAuthText(outcome.message, extra)
      return {
        kind: 'failed',
        error:
          outcome.code === 'ALREADY_IN_FLIGHT'
            ? { key: 'provider.error.authorizationInFlight' }
            : { key: 'provider.error.authorizationFailed', params: { reason: message } },
        message,
      }
    }
    return this.activateProfile()
  }

  private async activateProfile(): Promise<ProviderAuthorizationResult> {
    const routeId = flowRouteId(this.flow.key)
    let snapshot: ProviderSnapshot
    try {
      snapshot = await this.host.snapshot()
    } catch (error) {
      return {
        kind: 'authorized-needs-enable',
        ...(routeId === undefined ? {} : { route: routeId }),
        error: { key: 'provider.error.profileNotEnabled' },
        message: cleanAuthText(errorMessage(error)),
      }
    }
    if (routeId === undefined) return { kind: 'authorized', profile: 'not-needed' }
    const route = snapshot.routes.find((candidate) => candidate.route === routeId)
    if (route === undefined) {
      return { kind: 'authorized', route: routeId, profile: 'not-needed' }
    }
    if (route.settingsPath.length === 0) {
      return { kind: 'authorized', route: routeId, profile: 'not-needed' }
    }
    if (route.configured) {
      return { kind: 'authorized', route: routeId, profile: 'existing' }
    }
    const namespace = snapshot.namespaces.find((view) => view.ns === route.settingsNs)
    if (namespace === undefined) {
      return {
        kind: 'authorized-needs-enable',
        route: routeId,
        error: { key: 'provider.error.profileNotEnabled' },
        message: '',
        reasonKey: 'provider.error.settingsUnavailable',
      }
    }
    if (snapshot.capabilities.settings !== true || snapshot.writable !== true) {
      return {
        kind: 'authorized-needs-enable',
        route: routeId,
        error: { key: 'provider.error.profileNotEnabled' },
        message: '',
        reasonKey: 'provider.error.readOnly',
      }
    }
    const enabled = await this.host.applyPlan({
      kind: 'edit',
      route: routeId,
      settings: {
        ns: namespace.ns,
        expectedRevision: namespace.revision,
        ops: [{ op: 'set', path: [...route.settingsPath], value: {} }],
      },
    })
    if (enabled.kind !== 'applied' && enabled.kind !== 'noop') {
      const reason = cleanAuthText(enabled.detail ?? enabled.error?.detail ?? '')
      if (enabled.kind === 'conflict' || enabled.error?.code === 'PROVIDER_CONFLICT') {
        return {
          kind: 'authorized-needs-enable',
          route: routeId,
          error: { key: 'provider.error.profileNotEnabled' },
          message: '',
          reasonKey: 'provider.error.conflict',
        }
      }
      if (enabled.error?.code === 'PROVIDER_SETTINGS_READ_ONLY') {
        return {
          kind: 'authorized-needs-enable',
          route: routeId,
          error: { key: 'provider.error.profileNotEnabled' },
          message: '',
          reasonKey: 'provider.error.readOnly',
        }
      }
      if (enabled.kind === 'unavailable' || enabled.error?.code === 'PROVIDER_SETTINGS_UNAVAILABLE') {
        return {
          kind: 'authorized-needs-enable',
          route: routeId,
          error: { key: 'provider.error.profileNotEnabled' },
          message: '',
          reasonKey: 'provider.error.settingsUnavailable',
        }
      }
      return {
        kind: 'authorized-needs-enable',
        route: routeId,
        error: { key: 'provider.error.profileNotEnabled' },
        message: '',
        reasonKey: 'provider.error.writeFailed',
        reasonParams: { reason },
      }
    }
    return { kind: 'authorized', route: routeId, profile: 'created' }
  }
}

/** Cancel in-flight attempts, remove every flow record for a route and keep profiles. */
export async function logoutProviderFlows(
  host: ProviderGateway,
  flows: readonly ProviderFlowView[],
  options: { readonly currentRoute?: string; readonly cancelTimeoutMs?: number } = {},
): Promise<ProviderLogoutResult> {
  const unique = [...new Map(flows.map((flow) => [flow.key, flow])).values()]
  const first = unique[0]
  if (first === undefined) {
    return {
      kind: 'refused',
      error: { key: 'provider.error.logoutFailed', params: { reason: '' } },
      message: '',
    }
  }
  for (const flow of unique) {
    if (!flow.inFlight) continue
    try {
      await host.cancelAuthorization?.(flow.key)
    } catch (error) {
      const reason = cleanAuthText(errorMessage(error))
      return {
        kind: 'refused',
        error: { key: 'provider.error.logoutCancelFailed', params: { reason } },
        message: reason,
      }
    }
    if (typeof host.waitForAuthorizationSettled !== 'function') {
      return {
        kind: 'refused',
        error: { key: 'provider.error.logoutCancelPending' },
        message: '',
      }
    }
    let settled: boolean
    try {
      settled = await host.waitForAuthorizationSettled(flow.key, options.cancelTimeoutMs ?? 2_000)
    } catch (error) {
      const reason = cleanAuthText(errorMessage(error))
      return {
        kind: 'refused',
        error: { key: 'provider.error.logoutCancelFailed', params: { reason } },
        message: reason,
      }
    }
    if (!settled) {
      return {
        kind: 'refused',
        error: { key: 'provider.error.logoutCancelPending' },
        message: '',
      }
    }
  }
  let outcome: Awaited<ReturnType<ProviderGateway['applyPlan']>>
  try {
    outcome = await host.applyPlan({
      kind: 'delete',
      ...(first.route === undefined ? {} : { route: first.route }),
      beforeSettings: unique.map((flow) => ({ op: 'deleteRecord', key: flow.key })),
    })
  } catch (error) {
    const message = cleanAuthText(errorMessage(error))
    return {
      kind: 'refused',
      error: { key: 'provider.error.logoutFailed', params: { reason: message } },
      message,
    }
  }
  const affected = unique.some((flow) => flow.route !== undefined && flow.route === options.currentRoute)
  if (outcome.kind === 'applied' || outcome.kind === 'noop') {
    return {
      kind: 'ok',
      ...(first.route === undefined ? {} : { route: first.route }),
      currentModelAffected: affected,
    }
  }
  const message = cleanAuthText(outcome.detail ?? outcome.error?.detail ?? '')
  if (outcome.kind === 'unavailable') {
    return {
      kind: 'unavailable',
      error: { key: 'provider.error.credentialsUnavailable' },
      message,
    }
  }
  return {
    kind: 'refused',
    error: { key: 'provider.error.logoutFailed', params: { reason: message } },
    message,
  }
}

/** Single-flow compatibility wrapper around {@link logoutProviderFlows}. */
export async function logoutProviderFlow(
  host: ProviderGateway,
  flow: ProviderFlowView,
  options: { readonly currentRoute?: string; readonly cancelTimeoutMs?: number } = {},
): Promise<ProviderLogoutResult> {
  return logoutProviderFlows(host, [flow], options)
}

/** Build the client metadata sent with DeepSeek account operations. */
export function deepSeekClientMetadata(options: {
  readonly version: string
  readonly locale?: string
  /** Injected clock; core never reads the wall clock directly. */
  readonly now: Date
}): DeepSeekClientMetadataLike {
  const now = options.now
  return {
    version: options.version,
    locale: options.locale ?? 'en',
    timezoneOffsetSeconds: -now.getTimezoneOffset() * 60,
  }
}

/** Sign out of the optional DeepSeek account service. */
export async function logoutDeepSeekAccount(
  host: ProviderGateway,
  metadata: DeepSeekClientMetadataLike,
): Promise<ProviderLogoutResult> {
  if (typeof host.deepSeekSignOut !== 'function') {
    return {
      kind: 'unavailable',
      error: { key: 'provider.error.deepseekUnavailable' },
      message: '',
    }
  }
  let outcome: ProviderCredentialOutcome
  try {
    outcome = await host.deepSeekSignOut(metadata)
  } catch (error) {
    const message = cleanAuthText(errorMessage(error))
    return {
      kind: 'refused',
      error: { key: 'provider.error.logoutFailed', params: { reason: message } },
      message,
    }
  }
  if (outcome.kind === 'unavailable') {
    return {
      kind: 'unavailable',
      error: { key: 'provider.error.deepseekUnavailable' },
      message: cleanAuthText(outcome.message),
    }
  }
  if (outcome.kind === 'ok') return { kind: 'ok', currentModelAffected: false }
  const message = cleanAuthText(outcome.message)
  return {
    kind: 'refused',
    error: { key: 'provider.error.logoutFailed', params: { reason: message } },
    message,
  }
}

/** Best-effort system opener; failures never break the authorization UI. */
