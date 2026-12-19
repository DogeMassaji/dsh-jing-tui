/**
 * Startup health check: wait for the hard DSH services before opening input.
 * @module dsh/service-health
 */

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
 * parameter, so callers adapt it with one cast in `plugin.ts`; keeping the
 * interface narrow is what makes the wait testable without a service tree.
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
