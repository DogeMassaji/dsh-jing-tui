import type { Context } from '@deepseek-ai/cordis'
import type { ErrorCode } from '../../../core/errors.js'
import { appError } from '../../../core/errors.js'
import type {
  AuthorizationFlowLike,
  AuthorizationLike,
  AuthorizationOutcomeLike,
  CredentialInfoLike,
  CredentialRecordInfoLike,
  CredentialsLike,
  DeepSeekAccountLike,
  DeepSeekClientMetadataLike,
  LlmConfigurableProviderLike,
  LlmLike,
  LlmProviderLike,
  SettingsLike,
} from '../../../core/ports/services.js'
import type {
  ProviderAuthorizationOutcome,
  ProviderDeepSeekAccountView,
  ProviderDescribeContext,
  ProviderDiscoveryRequest,
  ProviderFlowInput,
  ProviderHostEvent,
  ProviderNamespaceSnapshot,
  ProviderSnapshot,
} from '../../../core/provider/admin.js'
import {
  cleanViewText,
  deriveKeyRef,
  errorCode,
  errorMessage,
  isEnvironmentCredentialSource,
  joinProviderRoutes,
  mergeProviderSnapshot,
  profileOf,
  providerCapabilities,
  redactSecretText,
  stringField,
} from '../../../core/provider/admin.js'
import type {
  ProviderApplyOptions,
  ProviderApplyOutcome,
  ProviderGateway,
  ProviderLiveFlowState,
  ProviderPlan,
  ProviderPlanWarning,
  ProviderRecordDeleteResult,
} from '../../../core/provider/plan.js'
import { SecretRedactor } from '../../../core/security/redact.js'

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
export function createDshProviderAdminHost(ctx: Context): ProviderGateway {
  const seam = contextSeam(ctx)
  const redactor = new SecretRedactor()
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
  const clean = (value: string, knownSecrets: readonly string[] = []): string =>
    cleanViewText(redactor.redact(value, knownSecrets))

  interface AppliedCredential {
    readonly kind: 'write' | 'remove' | 'deleteRecord'
    readonly ref?: string
    readonly key?: string
    readonly shared: boolean
    readonly previous?: string
    /** Value this transaction wrote; rollback only touches the credential while it still matches. */
    readonly written?: string
    readonly hadPrevious: boolean
    readonly unknown: boolean
    readonly environment?: boolean
  }

  const applyPlan = async (plan: ProviderPlan, options: ProviderApplyOptions = {}): Promise<ProviderApplyOutcome> => {
    const warnings: ProviderPlanWarning[] = []
    const secrets = new Set<string>()
    const rememberSecret = (value: string | undefined): void => {
      if (value !== undefined && value !== '') secrets.add(value)
    }
    const rememberOpSecret = (op: NonNullable<ProviderPlan['beforeSettings']>[number]): void => {
      if (op.op === 'ensure' || op.op === 'replace') rememberSecret(op.value)
    }
    for (const op of plan.beforeSettings ?? []) rememberOpSecret(op)
    for (const op of plan.afterSettings ?? []) rememberOpSecret(op)
    const redactDetail = (value: string): string => clean(value, [...secrets])
    const pushWarning = (warning: ProviderPlanWarning): void => {
      if (
        warnings.some(
          (existing) => existing.code === warning.code && existing.ref === warning.ref && existing.key === warning.key,
        )
      ) {
        return
      }
      warnings.push(warning)
    }
    const finish = (kind: ProviderApplyOutcome['kind'], code?: ErrorCode, detail?: string): ProviderApplyOutcome => ({
      kind,
      ...(plan.route === undefined ? {} : { route: plan.route }),
      ...(code === undefined ? {} : { error: appError(code, detail) }),
      ...(detail === undefined || detail === '' ? {} : { detail }),
      warnings: [...warnings],
    })
    const cancelled = (): boolean => options.signal?.aborted === true
    const cancelledOutcome = (): ProviderApplyOutcome =>
      finish('refused', 'PROVIDER_WRITE_FAILED', 'operation was cancelled')

    try {
      if (cancelled()) return cancelledOutcome()

      const hasSettings = plan.settings !== undefined && plan.settings.ops.length > 0
      const settingsService = settings()
      if (hasSettings) {
        if (settingsService === undefined) return finish('unavailable', 'PROVIDER_SETTINGS_UNAVAILABLE')
        if (settingsService.writable !== true) return finish('refused', 'PROVIDER_SETTINGS_READ_ONLY')
      }

      const beforeOps = plan.beforeSettings ?? []
      const afterOps = plan.afterSettings ?? []
      const needsCredentials = beforeOps.length > 0 || afterOps.length > 0
      const credentialsService = credentials()
      if (needsCredentials && credentialsService === undefined) {
        return finish('unavailable', 'PROVIDER_CREDENTIALS_UNAVAILABLE')
      }

      const applied: AppliedCredential[] = []
      let didWork = false

      const currentValue = async (
        ref: string,
      ): Promise<
        { readonly ok: true; readonly value: string | undefined } | { readonly ok: false; readonly error: unknown }
      > => {
        if (credentialsService === undefined) return { ok: true, value: undefined }
        try {
          const hit = await credentialsService.resolve(ref)
          return { ok: true, value: hit?.value }
        } catch (error) {
          return { ok: false, error }
        }
      }

      const rollback = async (): Promise<void> => {
        if (credentialsService === undefined) return
        for (const entry of [...applied].reverse()) {
          if (entry.kind === 'write' && entry.ref !== undefined) {
            if (entry.unknown || entry.environment === true) {
              pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
            } else if (!entry.hadPrevious && entry.shared) {
              pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
            } else {
              const current = await currentValue(entry.ref)
              if (!current.ok) {
                pushWarning({
                  code: 'credentialMaybeChanged',
                  ref: entry.ref,
                  detail: redactDetail(errorMessage(current.error)),
                })
              } else if (current.value !== entry.written) {
                pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
              } else if (!entry.hadPrevious) {
                try {
                  await credentialsService.unset(entry.ref)
                } catch (error) {
                  pushWarning({
                    code: 'rollbackFailed',
                    ref: entry.ref,
                    detail: redactDetail(errorMessage(error)),
                  })
                }
              } else {
                try {
                  await credentialsService.set(entry.ref, entry.previous ?? '')
                } catch (error) {
                  pushWarning({
                    code: 'credentialMaybeChanged',
                    ref: entry.ref,
                    detail: redactDetail(errorMessage(error)),
                  })
                }
              }
            }
          } else if (entry.kind === 'remove' && entry.ref !== undefined) {
            if (entry.environment === true || entry.unknown) {
              pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
            } else if (entry.hadPrevious) {
              const current = await currentValue(entry.ref)
              if (!current.ok) {
                pushWarning({
                  code: 'credentialMaybeChanged',
                  ref: entry.ref,
                  detail: redactDetail(errorMessage(current.error)),
                })
              } else if (current.value !== undefined) {
                pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
              } else {
                try {
                  await credentialsService.set(entry.ref, entry.previous ?? '')
                } catch (error) {
                  pushWarning({
                    code: 'credentialMaybeChanged',
                    ref: entry.ref,
                    detail: redactDetail(errorMessage(error)),
                  })
                }
              }
            }
          } else if (entry.kind === 'deleteRecord') {
            pushWarning({
              code: 'credentialMaybeChanged',
              ...(entry.key === undefined ? {} : { key: entry.key }),
            })
          }
        }
        applied.length = 0
      }

      for (const op of beforeOps) {
        if (credentialsService === undefined) break
        if (cancelled()) {
          await rollback()
          return cancelledOutcome()
        }
        didWork = true
        if (op.op === 'deleteRecord') {
          try {
            await credentialsService.deleteRecord(op.key)
            applied.push({ kind: 'deleteRecord', key: op.key, shared: false, hadPrevious: false, unknown: false })
          } catch (error) {
            const detail = redactDetail(errorMessage(error))
            await rollback()
            return finish('refused', 'PROVIDER_CREDENTIAL_FAILED', detail)
          }
          if (cancelled()) {
            await rollback()
            return cancelledOutcome()
          }
          continue
        }
        if (op.op === 'remove') {
          let hadPrevious = false
          let previous: string | undefined
          let unknown = false
          let environment = false
          try {
            const hit = await credentialsService.resolve(op.ref)
            if (hit !== undefined) {
              hadPrevious = true
              previous = hit.value
              environment = isEnvironmentCredentialSource(hit.source)
              rememberSecret(previous)
            }
          } catch (error) {
            unknown = true
            pushWarning({ code: 'credentialReadFailed', ref: op.ref, detail: redactDetail(errorMessage(error)) })
          }
          if (cancelled()) {
            await rollback()
            return cancelledOutcome()
          }
          try {
            await credentialsService.unset(op.ref)
            applied.push({
              kind: 'remove',
              ref: op.ref,
              shared: op.shared,
              ...(previous === undefined ? {} : { previous }),
              hadPrevious,
              unknown,
              environment,
            })
          } catch (error) {
            const detail = redactDetail(errorMessage(error))
            await rollback()
            return finish('refused', 'PROVIDER_CREDENTIAL_FAILED', detail)
          }
          if (cancelled()) {
            await rollback()
            return cancelledOutcome()
          }
          continue
        }
        let hadPrevious = false
        let previous: string | undefined
        let unknown = false
        let environment = false
        try {
          const hit = await credentialsService.resolve(op.ref)
          if (hit !== undefined) {
            hadPrevious = true
            previous = hit.value
            environment = isEnvironmentCredentialSource(hit.source)
            rememberSecret(previous)
          } else if (op.op === 'replace') {
            unknown = true
          }
        } catch (error) {
          unknown = true
          pushWarning({ code: 'credentialReadFailed', ref: op.ref, detail: redactDetail(errorMessage(error)) })
        }
        if (cancelled()) {
          await rollback()
          return cancelledOutcome()
        }
        try {
          await credentialsService.set(op.ref, op.value)
          applied.push({
            kind: 'write',
            ref: op.ref,
            shared: op.shared,
            ...(previous === undefined ? {} : { previous }),
            written: op.value,
            hadPrevious,
            unknown,
            environment,
          })
        } catch (error) {
          const detail = redactDetail(errorMessage(error))
          await rollback()
          return finish('refused', 'PROVIDER_CREDENTIAL_FAILED', detail)
        }
        if (cancelled()) {
          await rollback()
          return cancelledOutcome()
        }
      }

      if (plan.settings !== undefined && plan.settings.ops.length > 0 && settingsService !== undefined) {
        if (cancelled()) {
          await rollback()
          return cancelledOutcome()
        }
        didWork = true
        try {
          await settingsService.mutate(plan.settings.ns, plan.settings.ops, plan.settings.expectedRevision)
        } catch (error) {
          const detail = redactDetail(errorMessage(error))
          await rollback()
          if (cancelled()) return cancelledOutcome()
          return isSettingsConflict(error)
            ? finish('conflict', 'PROVIDER_CONFLICT', detail)
            : finish('refused', 'PROVIDER_WRITE_FAILED', detail)
        }
      }

      for (const op of afterOps) {
        if (credentialsService === undefined) break
        if (cancelled()) break
        didWork = true
        if (op.op === 'deleteRecord') {
          try {
            await credentialsService.deleteRecord(op.key)
          } catch (error) {
            pushWarning({ code: 'credentialCleanupFailed', key: op.key, detail: redactDetail(errorMessage(error)) })
          }
          continue
        }
        if (op.op === 'remove') {
          try {
            await credentialsService.unset(op.ref)
          } catch (error) {
            pushWarning({ code: 'credentialCleanupFailed', ref: op.ref, detail: redactDetail(errorMessage(error)) })
          }
          continue
        }
        try {
          await credentialsService.set(op.ref, op.value)
        } catch (error) {
          pushWarning({
            code: 'credentialCleanupFailed',
            ref: op.ref,
            detail: redactDetail(errorMessage(error)),
          })
        }
      }

      return finish(didWork ? 'applied' : 'noop')
    } finally {
      secrets.clear()
    }
  }

  return {
    snapshot: describe,
    applyPlan,
    async describeCredential(ref) {
      const live = credentials()
      if (live === undefined) throw appError('PROVIDER_CREDENTIALS_UNAVAILABLE')
      try {
        return await live.describe(ref)
      } catch (error) {
        throw appError('PROVIDER_CREDENTIAL_READ_FAILED', clean(errorMessage(error)))
      }
    },
    async discoverModels(ns, request: ProviderDiscoveryRequest, signal) {
      const live = llm()
      if (typeof live?.discoverModels !== 'function') {
        return { kind: 'unavailable', message: '', error: appError('PROVIDER_DISCOVERY_UNAVAILABLE') }
      }
      let apiKey = request.apiKey
      if (apiKey === undefined && request.credentialRef !== undefined) {
        const liveCredentials = credentials()
        if (liveCredentials === undefined) {
          return { kind: 'unavailable', message: '', error: appError('PROVIDER_CREDENTIALS_UNAVAILABLE') }
        }
        try {
          const hit = await liveCredentials.resolve(request.credentialRef)
          if (hit === undefined) {
            return {
              kind: 'refused',
              message: '',
              error: appError('PROVIDER_CREDENTIALS_MISSING'),
            }
          }
          apiKey = hit.value
        } catch (error) {
          const message = clean(errorMessage(error))
          return {
            kind: 'refused',
            message,
            error: appError('PROVIDER_CREDENTIAL_READ_FAILED', message),
            detail: message,
          }
        }
      }
      const { credentialRef: _credentialRef, ...baseRequest } = request
      try {
        const models = await live.discoverModels(
          ns,
          apiKey === undefined ? baseRequest : { ...baseRequest, apiKey },
          signal,
        )
        return { kind: 'found', models }
      } catch (error) {
        const aborted = signal?.aborted === true
        const message = aborted ? 'aborted' : clean(errorMessage(error), apiKey === undefined ? [] : [apiKey])
        return {
          kind: 'refused',
          message,
          error: appError(aborted ? 'PROVIDER_DISCOVERY_ABORTED' : 'PROVIDER_DISCOVERY_FAILED', message),
          ...(aborted ? {} : { detail: message }),
        }
      }
    },
    async beginAuthorization(request) {
      const live = authorization()
      if (live === undefined) {
        return { kind: 'unavailable', message: '', error: appError('PROVIDER_AUTHORIZATION_UNAVAILABLE') }
      }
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
          const message = clean(errorMessage(error))
          return {
            kind: 'failed',
            message,
            ...(code === undefined ? {} : { code }),
            error: appError('PROVIDER_AUTHORIZATION_FAILED', message),
            detail: message,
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
    async listAuthorizationFlows(): Promise<readonly ProviderLiveFlowState[]> {
      const live = authorization()
      if (live === undefined) return []
      return live.list().map((flow) => ({ key: flow.key, inFlight: flow.inFlight }))
    },
    async deleteCredentialRecords(keys: readonly string[]): Promise<readonly ProviderRecordDeleteResult[]> {
      const live = credentials()
      if (live === undefined) {
        return keys.map((key) => ({
          key,
          deleted: false,
          code: 'PROVIDER_CREDENTIALS_UNAVAILABLE',
          error: '',
        }))
      }
      const results: ProviderRecordDeleteResult[] = []
      for (const key of keys) {
        try {
          await live.deleteRecord(key)
          results.push({ key, deleted: true })
        } catch (error) {
          results.push({ key, deleted: false, error: clean(errorMessage(error)) })
        }
      }
      return results
    },
    async deepSeekSignOut(metadata: DeepSeekClientMetadataLike) {
      const live = deepseekAccount()
      if (live === undefined) {
        return { kind: 'unavailable', message: '', error: appError('PROVIDER_ACCOUNT_UNAVAILABLE') }
      }
      try {
        await live.signOut(metadata)
        return { kind: 'ok' }
      } catch (error) {
        const message = clean(errorMessage(error))
        return {
          kind: 'refused',
          message,
          error: appError('PROVIDER_ACCOUNT_FAILED', message),
          detail: message,
        }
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
