/**
 * Startup health check: wait for the hard DSH services before opening input.
 * @module dsh/service-health
 */
import type { Context } from '@deepseek-ai/cordis'
import { createDshProviderAdminHost } from '../adapters/dsh/provider/admin.js'
import type { ContextPressureService } from '../adapters/dsh/session-adapter.js'
import type { RuntimeServices } from '../adapters/dsh/session-host.js'
import type { SessionStatusStore } from '../adapters/dsh/session-status.js'
import type { BackgroundTokenRateTracker } from '../adapters/dsh/background-token-rate.js'
import { DefaultsStore } from '../adapters/platform/preferences.js'
import { createSubagentModelSelectionSettings } from '../adapters/dsh/subagent-model-selection.js'
import type {
  LlmLike,
  PermissionPresetsLike,
  SessionPersistenceLike,
  SessionProjectionCacheLike,
  SessionProjectionsLike,
  SessionTitleLike,
  SettingsLike,
} from '../core/ports/services.js'
import type { BackgroundTokenRateSource } from '../core/ports/session.js'
import type { ContextPressure } from '../core/transcript/status.js'

/**
 * Startup budget shared by the plugin readiness gate and this health check.
 *
 * Kept here so `apply`, `Lifecycle` and tests cannot drift apart.
 */
export const SERVICE_WAIT_MS = 10_000

/**
 * Core services the input path cannot work without.
 *
 * Everything else — commands, history, titles, model catalog, tools, token
 * meter, presets, background rosters, attachments, provider administration,
 * approval/question surfaces — degrades its own feature when missing and never
 * blocks startup (functional catalog §14).
 */
export const HARD_SERVICES = ['agents', 'agentLoop'] as const

/**
 * Optional DSH capabilities that the TUI consumes with a degraded fallback.
 *
 * Listed by their real injection names; the preset host registers under
 * `jingTuiAgentPresets` rather than the UI's logical `agentPresets` label.
 * Provider administration's underlying services (`settings`, `credentials`,
 * `authorization`, `deepseekAccount`) degrade action by action.
 */
export const SOFT_SERVICES = [
  'commands',
  'sessionQuery',
  'sessionProjectionCache',
  'sessionTitle',
  'agentDefaultModel',
  'llm',
  'tools',
  'tokenMeter',
  'workspaceFiles',
  'workspaceRegistry',
  'permissionPresets',
  'jingTuiAgentPresets',
  'attachments',
  'jobs',
  'subagents',
  'agentTeams',
  'sessionPersistence',
  'settings',
  'credentials',
  'authorization',
  'deepseekAccount',
  'approval',
  'userQuestions',
] as const

/** Outcome of one readiness wait. */
export type StartupReadiness =
  { readonly kind: 'ready' } | { readonly kind: 'missing'; readonly missing: string[] } | { readonly kind: 'cancelled' }

/**
 * The slice of a Cordis context the health check needs.
 *
 * A real `Context` satisfies the members but not the narrowed `inject`
 * parameter, so callers adapt it with one cast in `plugin/lifecycle.ts`; keeping
 * the interface narrow is what makes the wait testable without a service tree.
 */
export interface ServiceSource {
  get(name: string): unknown
  inject(names: readonly string[], callback: () => void): { dispose(): unknown } | undefined
}

export interface WaitForServicesOptions {
  /** Services to require; defaults to {@link HARD_SERVICES}. */
  names?: readonly string[]
  /** Budget before reporting the still-missing services. */
  timeoutMs?: number
  /** Cancels the wait when the plugin unloads; resolves as `cancelled`. */
  signal?: AbortSignal
}

/** Names from `names` whose service is not injectable right now. */
export function missingServices(
  source: Pick<ServiceSource, 'get'>,
  names: readonly string[] = HARD_SERVICES,
): string[] {
  return names.filter((name) => source.get(name) === undefined)
}

/**
 * Resolve once every requested service is injectable, with the names still
 * missing on timeout, or as cancelled when the startup is torn down.
 *
 * An already-satisfied set resolves synchronously from a plain recheck and
 * never installs an injection callback, so a warm boot adds no timer or
 * microtask. Otherwise one `ctx.inject` callback races the timeout; whichever
 * settles first clears the timer and releases the dependency fiber.
 *
 * @param source - context slice used for reads and the injection callback.
 * @param options - service names, timeout budget and cancellation signal.
 * @returns a readiness outcome; only `ready` may open input.
 */
export function waitForServices(
  source: ServiceSource,
  options: WaitForServicesOptions = {},
): Promise<StartupReadiness> {
  const names = options.names ?? HARD_SERVICES
  const signal = options.signal
  if (signal?.aborted === true) return Promise.resolve({ kind: 'cancelled' })

  const immediate = missingServices(source, names)
  if (immediate.length === 0) return Promise.resolve({ kind: 'ready' })

  const timeoutMs = options.timeoutMs ?? SERVICE_WAIT_MS
  return new Promise<StartupReadiness>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let fiber: { dispose(): unknown } | undefined

    const release = (): void => {
      try {
        // Disposal is best effort: a fiber already unloaded by the host must
        // not turn a settled startup into an unhandled rejection.
        void Promise.resolve(fiber?.dispose()).catch(() => {})
      } catch {
        // Ignore a fiber that refuses disposal during host teardown.
      }
    }

    const finish = (result: StartupReadiness): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      release()
      resolve(result)
    }

    const onAbort = (): void => finish({ kind: 'cancelled' })

    // The timer exists before injection: a synchronous callback (fake sources,
    // future Cordis implementations) must still be able to clear it.
    timer = setTimeout(() => {
      finish({ kind: 'missing', missing: missingServices(source, names) })
    }, timeoutMs)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted === true) {
      onAbort()
      return
    }

    try {
      fiber = source.inject(names, () => {
        const missing = missingServices(source, names)
        finish(missing.length === 0 ? { kind: 'ready' } : { kind: 'missing', missing })
      })
      // A synchronous callback settled before the fiber was assigned.
      if (settled) release()
    } catch {
      // An unusable injection surface still reports the exact names.
      finish({ kind: 'missing', missing: missingServices(source, names) })
    }
  })
}

export interface StartupGate {
  /** Paint the chrome and disable input before any service is awaited. */
  mount(): Promise<void> | void
  /** Open the initial session and enable input once every service is ready. */
  begin(): Promise<void> | void
  /** Report the missing services and exit; `begin` is never called. */
  fail(missing: readonly string[]): Promise<void> | void
  source: ServiceSource
  /** Fixed budget when no absolute deadline is given. */
  timeoutMs?: number
  /** Absolute deadline (ms since epoch) shared with the caller's startup budget. */
  deadlineAt?: number
  /** Injectable clock for the deadline calculation. */
  now?: () => number
  /** Cancels the gate when the plugin unloads or the UI quits. */
  signal?: AbortSignal
  /** Observable startup phase (`waitingCore` after mount, `opening` before begin). */
  onPhase?: (phase: 'waitingCore' | 'opening') => void
}

/**
 * Run the startup gate: mount first, then wait for hard services, then begin.
 *
 * The orchestration is separate from the terminal so the "never begin on a
 * timeout" invariant can be tested without a TTY. A cancelled wait returns
 * without calling either `begin` or `fail`.
 *
 * @param gate - mounted app hooks plus the service source.
 */
export async function gateStartup(gate: StartupGate): Promise<void> {
  await gate.mount()
  if (gate.signal?.aborted === true) return
  gate.onPhase?.('waitingCore')
  const now = gate.now ?? Date.now
  const timeoutMs = gate.deadlineAt === undefined ? gate.timeoutMs : Math.max(0, gate.deadlineAt - now())
  const readiness = await waitForServices(gate.source, {
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(gate.signal === undefined ? {} : { signal: gate.signal }),
  })
  if (readiness.kind === 'cancelled') return
  if (readiness.kind === 'missing') {
    await gate.fail(readiness.missing)
    return
  }
  gate.onPhase?.('opening')
  await gate.begin()
}

/**
 * Lazily forward the host permission-preset service to the TUI.
 *
 * The service finishes its own async init after this row starts, so every call
 * re-reads it instead of snapshotting at startup. A missing service yields
 * undefined so `/permission` can fall back to the remote command.
 */
export function permissionPresetsProbe(ctx: Context): PermissionPresetsLike {
  const service = (): PermissionPresetsLike | undefined =>
    ctx.get('permissionPresets') as PermissionPresetsLike | undefined
  return {
    current: (session) => service()?.current(session),
    catalog: () => service()?.catalog?.(),
    set: (session, name) => service()?.set?.(session, name),
  }
}

/**
 * Lazily forward the host projection cache to the TUI.
 *
 * The cache opens its storage domain asynchronously, so it can become
 * injectable after this row starts. Re-reading it per call keeps the zero-I/O
 * listing read exact: before the service arrives the picker only loses a
 * title, and from then on every row is named.
 */
export function projectionCacheProbe(ctx: Context): SessionProjectionCacheLike {
  const service = (): SessionProjectionCacheLike | undefined =>
    ctx.get('sessionProjectionCache') as SessionProjectionCacheLike | undefined
  return {
    cachedSnapshot: (header) => service()?.cachedSnapshot(header),
    cachedPredecessorTitle: (header) => service()?.cachedPredecessorTitle(header),
  }
}

/**
 * Lazily forward the host title service so `/rename` still works when the
 * service finishes its own async init after this row starts.
 *
 * `available()` keeps the UI's "titles unavailable" degradation while the
 * service is missing; `rename` still throws if it disappears between that
 * check and the call, because a silent success would be a lie.
 */
export function sessionTitleProbe(ctx: Context): SessionTitleLike {
  const service = (): SessionTitleLike | undefined => ctx.get('sessionTitle') as SessionTitleLike | undefined
  return {
    available: () => service() !== undefined,
    rename: (session, title) => {
      const live = service()
      if (live === undefined) throw new Error('session title service is not available yet')
      return live.rename(session, title)
    },
  }
}

function finiteProjectionNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function projectedPressure(value: unknown): ContextPressure {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const record = value as Record<string, unknown>
  const pressureTokens = finiteProjectionNumber(record.pressureTokens)
  const projectedTokens = finiteProjectionNumber(record.projectedTokens)
  const contextWindow = finiteProjectionNumber(record.contextWindow)
  return {
    ...(pressureTokens === undefined ? {} : { pressureTokens }),
    ...(projectedTokens === undefined ? {} : { projectedTokens }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  }
}

/**
 * Read context occupancy from the token-meter projection, falling back to the
 * host meter's provider sample when the projection registry is unavailable.
 *
 * `tokenMeter.contextPressure()` exposes only the provider sample, which stays
 * stale after compaction; the projection's `projectedTokens` is the
 * next-request occupancy that accounts for surface replacements.
 */
export function contextPressureProbe(ctx: Context): ContextPressureService {
  const meter = (): ContextPressureService | undefined => ctx.get('tokenMeter') as ContextPressureService | undefined
  const projections = (): SessionProjectionsLike | undefined =>
    ctx.get('sessionProjections') as SessionProjectionsLike | undefined
  return {
    contextPressure: (session) => {
      let projected: ContextPressure = {}
      try {
        const view = projections()?.snapshot(session, ['contextPressure']).values.contextPressure
        projected = projectedPressure(view)
      } catch {
        // A broken projection read falls back to the provider sample.
      }
      if (Object.keys(projected).length > 0) return projected
      try {
        return meter()?.contextPressure(session) ?? {}
      } catch {
        return {}
      }
    },
  }
}

/**
 * Collect the host services the TUI consumes as a live view over the context.
 *
 * `agents` and `agentLoop` are awaited by the Lifecycle startup gate after the
 * shell mounts, and every capability including them is still read through
 * `ctx.get` on each property access: warm start hands the plugin context to
 * the lifecycle without an extra `agents` inject declaration, and reading
 * `ctx.agents` there throws. DSH services also finish their async init after
 * this row starts, so the startup health check can only gate input if a
 * service that arrives during the wait is visible afterwards. The cache, title
 * and permission probes keep their own late-arrival shape.
 */
export function runtimeServices(
  ctx: Context,
  cwd: string,
  sessionStatus?: SessionStatusStore,
  backgroundTokenRates?: BackgroundTokenRateSource,
): RuntimeServices {
  const sessionTitle = sessionTitleProbe(ctx)
  const sessionProjectionCache = projectionCacheProbe(ctx)
  const permissionPresets = permissionPresetsProbe(ctx)
  const contextPressure = contextPressureProbe(ctx)
  const defaults = new DefaultsStore()
  return {
    get agents(): RuntimeServices['agents'] {
      return ctx.get('agents') as RuntimeServices['agents']
    },
    get sessionQuery(): RuntimeServices['sessionQuery'] {
      return ctx.get('sessionQuery') as RuntimeServices['sessionQuery']
    },
    get sessionPersistence(): SessionPersistenceLike | undefined {
      return ctx.get('sessionPersistence') as SessionPersistenceLike | undefined
    },
    get commands(): RuntimeServices['commands'] {
      return ctx.get('commands') as RuntimeServices['commands']
    },
    get tools(): RuntimeServices['tools'] {
      return ctx.get('tools') as RuntimeServices['tools']
    },
    get tokenMeter(): RuntimeServices['tokenMeter'] {
      return ctx.get('tokenMeter') === undefined ? undefined : contextPressure
    },
    get agentDefaultModel(): RuntimeServices['agentDefaultModel'] {
      return ctx.get('agentDefaultModel') as RuntimeServices['agentDefaultModel']
    },
    get workspaceFiles(): RuntimeServices['workspaceFiles'] {
      return ctx.get('workspaceFiles') as RuntimeServices['workspaceFiles']
    },
    sessionTitle,
    sessionProjectionCache,
    get llm(): RuntimeServices['llm'] {
      return ctx.get('llm') as RuntimeServices['llm']
    },
    get attachments(): RuntimeServices['attachments'] {
      return ctx.get('attachments') as RuntimeServices['attachments']
    },
    get jobs(): RuntimeServices['jobs'] {
      return ctx.get('jobs') as RuntimeServices['jobs']
    },
    get agentPresets(): RuntimeServices['agentPresets'] {
      return ctx.get('jingTuiAgentPresets') as RuntimeServices['agentPresets']
    },
    get agentTeams(): RuntimeServices['agentTeams'] {
      return ctx.get('agentTeams') as RuntimeServices['agentTeams']
    },
    get subagents(): RuntimeServices['subagents'] {
      return ctx.get('subagents') as RuntimeServices['subagents']
    },
    get workspaceRegistry(): RuntimeServices['workspaceRegistry'] {
      return ctx.get('workspaceRegistry') as RuntimeServices['workspaceRegistry']
    },
    providerAdmin: createDshProviderAdminHost(ctx),
    subagentModelSelection: createSubagentModelSelectionSettings(
      () => ctx.get('settings') as SettingsLike | undefined,
      () => ctx.get('llm') as LlmLike | undefined,
    ),
    permissionPresets,
    defaults,
    ...(sessionStatus === undefined ? {} : { sessionStatus }),
    ...(backgroundTokenRates === undefined ? {} : { backgroundTokenRates }),
    cwd,
  }
}

/**
 * Feed the in-memory status view from the two lifecycle sources. `agent/status`
 * supplies the running/idle transition, while `session/event` carries the
 * settled turn outcome. Only live sessions emit these, which is exactly the
 * scope the pickers mark.
 */
export function installSessionStatusEvents(ctx: Context, sessionStatus: SessionStatusStore): () => void {
  const disposers: Array<() => void> = []
  const offStatus = ctx.on('agent/status', ({ agent, status }) => {
    const sessionId = String(agent.session.id)
    sessionStatus.observe(sessionId, agent.session.header)
    sessionStatus.applyAgentStatus(sessionId, status)
  })
  disposers.push(toDisposer(offStatus))
  const offEvent = ctx.on('session/event', (session, event) => {
    const sessionId = String(session.id)
    sessionStatus.observe(sessionId, session.header)
    sessionStatus.applySessionEvent(sessionId, event)
  })
  disposers.push(toDisposer(offEvent))
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}

/**
 * Feed the background token-rate tracker from every live agent stream. Root
 * listeners observe descendant scopes, so one subscription covers the current
 * session and every subagent under it.
 */
export function installBackgroundTokenRateEvents(ctx: Context, tracker: BackgroundTokenRateTracker): () => void {
  const disposers: Array<() => void> = []
  disposers.push(
    toDisposer(
      ctx.on('agent/created', ({ agent }) => {
        tracker.observeAgent(agent)
        return undefined
      }),
    ),
  )
  disposers.push(
    toDisposer(
      ctx.on('agent/status', ({ agent, status }) => {
        tracker.observeStatus(agent, status)
      }),
    ),
  )
  disposers.push(
    toDisposer(
      ctx.on('agent/assistant-stream', ({ agent, frame }) => {
        tracker.observeStream(agent, frame)
      }),
    ),
  )
  disposers.push(
    toDisposer(
      ctx.on('agent/disposed', ({ agent }) => {
        tracker.observeDisposed(agent)
      }),
    ),
  )
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}

/** Normalize the function/fiber values returned by Cordis `ctx.on` / `ctx.inject`. */
export function toDisposer(value: unknown): () => void {
  if (typeof value === 'function') {
    return () => {
      try {
        const result = (value as () => unknown)()
        if (result !== null && typeof result === 'object' && 'then' in result) {
          void Promise.resolve(result).catch(() => {})
        }
      } catch {
        // Disposal is best effort during host teardown.
      }
    }
  }
  if (value !== null && typeof value === 'object' && 'dispose' in value) {
    const disposable = value as { dispose?: unknown }
    if (typeof disposable.dispose === 'function') {
      const dispose = disposable.dispose as () => unknown
      return () => {
        try {
          const result = dispose()
          if (result !== null && typeof result === 'object' && 'then' in (result as object)) {
            void Promise.resolve(result).catch(() => {})
          }
        } catch {
          // Disposal is best effort during host teardown.
        }
      }
    }
  }
  return () => {}
}
