import type { Context } from '@deepseek-ai/cordis'
import {
  CredentialResolveError,
  cleanViewText,
  deriveKeyRef,
  errorCode,
  errorMessage,
  joinProviderRoutes,
  mergeProviderSnapshot,
  profileOf,
  providerCapabilities,
  redactSecretText,
  stringField,
} from '../../../core/provider/admin.js'
import type {
  ProviderAdminHost,
  ProviderAuthorizationOutcome,
  ProviderDeepSeekAccountView,
  ProviderDescribeContext,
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
