import type { Context } from '@deepseek-ai/cordis'
import {
  CredentialResolveError,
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
import { appError } from '../../../core/errors.js'
import type { ErrorCode } from '../../../core/errors.js'
import type {
  ProviderApplyOptions,
  ProviderApplyOutcome,
  ProviderGateway,
  ProviderPlan,
  ProviderPlanWarning,
} from '../../../core/provider/plan.js'
import { SecretRedactor } from '../../../core/security/redact.js'
import type { ProviderAdminHost } from '../../../core/provider/admin.js'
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
export function createDshProviderAdminHost(ctx: Context): ProviderGateway & ProviderAdminHost {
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
    readonly hadPrevious: boolean
    readonly unknown: boolean
    readonly environment?: boolean
  }

  const applyPlan = async (plan: ProviderPlan, options: ProviderApplyOptions = {}): Promise<ProviderApplyOutcome> => {
    const warnings: ProviderPlanWarning[] = []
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
    const cancelled = (): boolean => options.signal !== undefined && options.signal.aborted
    if (cancelled()) {
      return finish('refused', 'PROVIDER_WRITE_FAILED', 'operation was cancelled')
    }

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

    const rollback = async (): Promise<void> => {
      if (credentialsService === undefined) return
      for (const entry of [...applied].reverse()) {
        if (entry.kind === 'write' && entry.ref !== undefined) {
          if (entry.unknown || entry.environment === true) {
            pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
          } else if (!entry.hadPrevious) {
            if (entry.shared) {
              pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
            } else {
              try {
                await credentialsService.unset(entry.ref)
              } catch (error) {
                pushWarning({
                  code: 'rollbackFailed',
                  ref: entry.ref,
                  detail: clean(errorMessage(error), [entry.previous ?? '']),
                })
              }
            }
          } else {
            try {
              await credentialsService.set(entry.ref, entry.previous ?? '')
            } catch (error) {
              pushWarning({
                code: 'credentialMaybeChanged',
                ref: entry.ref,
                detail: clean(errorMessage(error), [entry.previous ?? '']),
              })
            }
          }
        } else if (entry.kind === 'remove' && entry.ref !== undefined) {
          if (entry.hadPrevious) {
            try {
              await credentialsService.set(entry.ref, entry.previous ?? '')
            } catch {
              pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
            }
          } else if (entry.unknown) {
            pushWarning({ code: 'credentialMaybeChanged', ref: entry.ref })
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
        return finish('refused', 'PROVIDER_WRITE_FAILED', 'operation was cancelled')
      }
      didWork = true
      if (op.op === 'deleteRecord') {
        try {
          await credentialsService.deleteRecord(op.key)
          applied.push({ kind: 'deleteRecord', key: op.key, shared: false, hadPrevious: false, unknown: false })
        } catch (error) {
          const detail = clean(errorMessage(error))
          await rollback()
          return finish('refused', 'PROVIDER_CREDENTIAL_FAILED', detail)
        }
        continue
      }
      if (op.op === 'remove') {
        let hadPrevious = false
        let previous: string | undefined
        let unknown = false
        try {
          const hit = await credentialsService.resolve(op.ref)
          if (hit !== undefined) {
            hadPrevious = true
            previous = hit.value
          }
        } catch (error) {
          unknown = true
          void error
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
          })
        } catch (error) {
          const detail = clean(errorMessage(error))
          await rollback()
          return finish('refused', 'PROVIDER_CREDENTIAL_FAILED', detail)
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
        } else if (op.op === 'replace') {
          unknown = true
        }
      } catch {
        unknown = true
      }
      try {
        await credentialsService.set(op.ref, op.value)
        applied.push({
          kind: 'write',
          ref: op.ref,
          shared: op.shared,
          ...(previous === undefined ? {} : { previous }),
          hadPrevious,
          unknown,
          environment,
        })
      } catch (error) {
        const detail = clean(errorMessage(error), [op.value])
        await rollback()
        return finish('refused', 'PROVIDER_CREDENTIAL_FAILED', detail)
      }
    }

    if (plan.settings !== undefined && plan.settings.ops.length > 0 && settingsService !== undefined) {
      didWork = true
      try {
        await settingsService.mutate(plan.settings.ns, plan.settings.ops, plan.settings.expectedRevision)
      } catch (error) {
        const detail = clean(errorMessage(error))
        await rollback()
        return isSettingsConflict(error)
          ? finish('conflict', 'PROVIDER_CONFLICT', detail)
          : finish('refused', 'PROVIDER_WRITE_FAILED', detail)
      }
    }

    for (const op of afterOps) {
      if (credentialsService === undefined) break
      didWork = true
      if (op.op === 'deleteRecord') {
        try {
          await credentialsService.deleteRecord(op.key)
        } catch (error) {
          pushWarning({ code: 'credentialCleanupFailed', key: op.key, detail: clean(errorMessage(error)) })
        }
        continue
      }
      if (op.op === 'remove') {
        try {
          await credentialsService.unset(op.ref)
        } catch (error) {
          pushWarning({ code: 'credentialCleanupFailed', ref: op.ref, detail: clean(errorMessage(error)) })
        }
        continue
      }
      try {
        await credentialsService.set(op.ref, op.value)
      } catch (error) {
        pushWarning({
          code: 'credentialCleanupFailed',
          ref: op.ref,
          detail: clean(errorMessage(error), [op.value]),
        })
      }
    }

    return finish(didWork ? 'applied' : 'noop')
  }

  return {
    describe,
    snapshot: describe,
    applyPlan,
    async mutate(ns, ops, expectedRevision) {
      const live = settings()
      if (live === undefined) {
        return { kind: 'unavailable', message: '', error: appError('PROVIDER_SETTINGS_UNAVAILABLE') }
      }
      if (live.writable !== true) {
        return { kind: 'refused', message: '', error: appError('PROVIDER_SETTINGS_READ_ONLY') }
      }
      try {
        await live.mutate(ns, ops, expectedRevision)
        return { kind: 'written' }
      } catch (error) {
        const message = clean(errorMessage(error))
        return isSettingsConflict(error)
          ? { kind: 'conflict', message, error: appError('PROVIDER_CONFLICT', message), detail: message }
          : { kind: 'refused', message, error: appError('PROVIDER_WRITE_FAILED', message), detail: message }
      }
    },
    async setCredential(ref, value) {
      const live = credentials()
      if (live === undefined) {
        return { kind: 'unavailable', message: '', error: appError('PROVIDER_CREDENTIALS_UNAVAILABLE') }
      }
      try {
        await live.set(ref, value)
        return { kind: 'ok' }
      } catch (error) {
        const message = clean(errorMessage(error), [value])
        return {
          kind: 'refused',
          message,
          error: appError('PROVIDER_CREDENTIAL_FAILED', message),
          detail: message,
        }
      }
    },
    async removeCredential(ref) {
      const live = credentials()
      if (live === undefined) {
        return { kind: 'unavailable', message: '', error: appError('PROVIDER_CREDENTIALS_UNAVAILABLE') }
      }
      try {
        await live.unset(ref)
        return { kind: 'ok' }
      } catch (error) {
        const message = clean(errorMessage(error))
        return {
          kind: 'refused',
          message,
          error: appError('PROVIDER_CREDENTIAL_FAILED', message),
          detail: message,
        }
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
      if (live === undefined) {
        return { kind: 'unavailable', message: '', error: appError('PROVIDER_CREDENTIALS_UNAVAILABLE') }
      }
      try {
        await live.deleteRecord(key)
        return { kind: 'ok' }
      } catch (error) {
        const message = clean(errorMessage(error))
        return {
          kind: 'refused',
          message,
          error: appError('PROVIDER_CREDENTIAL_FAILED', message),
          detail: message,
        }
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
          apiKey = hit?.value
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
