/** Default startup health-check budget, shared with the plugin readiness gate. */
export const DEFAULT_SERVICE_WAIT_MS = 10_000

/**
 * Services the input path cannot work without (SPEC §3).
 *
 * `agents` and `agentLoop` are also waited on by `apply` before the TUI
 * starts; they stay in this list so the health check re-validates the whole
 * input surface instead of trusting an earlier gate.
 */
export const HARD_SERVICES = [
  'agents',
  'agentLoop',
  'commands',
  'sessionQuery',
  'sessionProjectionCache',
  'sessionTitle',
  'agentDefaultModel',
  'llm',
  'tools',
  'tokenMeter',
] as const

/**
 * Services that only degrade one feature when missing.
 *
 * They never block input: `workspaceFiles` softens `@` completion,
 * `agentPresets` softens preset labels, `permissionPresets` softens
 * `/permission`.
 */
export const SOFT_SERVICES = ['workspaceFiles', 'agentPresets', 'permissionPresets'] as const

export type HardService = (typeof HARD_SERVICES)[number]

/**
 * The slice of a Cordis context the health check needs.
 *
 * A narrow interface keeps the timeout/callback paths testable without a real
 * service tree; `Context` satisfies it structurally.
 */
export interface ServiceSource {
  get(name: string): unknown
  inject(
    names: readonly string[],
    callback: () => void,
  ): { dispose(): unknown } | undefined
}

export interface WaitForServicesOptions {
  /** Services to require; defaults to {@link HARD_SERVICES}. */
  names?: readonly string[]
  /** Budget before reporting the still-missing services. */
  timeoutMs?: number
}

/** Names from `names` whose service is not injectable right now. */
export function missingServices(
  source: Pick<ServiceSource, 'get'>,
  names: readonly string[] = HARD_SERVICES,
): string[] {
  return names.filter((name) => source.get(name) === undefined)
}

/**
 * Resolve once every requested service is injectable, or with the names still
 * missing when the budget expires.
 *
 * An already-satisfied set resolves synchronously from a plain recheck and
 * never installs an injection callback, so a warm boot adds no timer or
 * microtask. Otherwise one `ctx.inject` callback races the timeout; whichever
 * settles first disposes the dependency fiber.
 *
 * @param source - context slice used for reads and the injection callback.
 * @param options - service names and timeout budget.
 * @returns the still-missing names; empty means all are ready.
 */
export function waitForServices(
  source: ServiceSource,
  options: WaitForServicesOptions = {},
): Promise<string[]> {
  const names = options.names ?? HARD_SERVICES
  const immediate = missingServices(source, names)
  if (immediate.length === 0) return Promise.resolve([])

  const timeoutMs = options.timeoutMs ?? DEFAULT_SERVICE_WAIT_MS
  return new Promise<string[]>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let fiber: { dispose(): unknown } | undefined

    const finish = (missing: string[]): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      // The fiber is an idle injection plugin once settled; release it.
      void fiber?.dispose()
      resolve(missing)
    }

    try {
      fiber = source.inject(names, () => finish(missingServices(source, names)))
      // A synchronous callback settles before the fiber is assigned.
      if (settled) void fiber?.dispose()
    } catch {
      // An unusable injection surface still reports the exact names.
      finish(missingServices(source, names))
      return
    }
    timer = setTimeout(() => finish(missingServices(source, names)), timeoutMs)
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
  timeoutMs?: number
}

/**
 * Run the startup gate: mount first, then wait for hard services, then begin.
 *
 * The orchestration is separate from the terminal so the "never begin on a
 * timeout" invariant can be tested without a TTY.
 *
 * @param gate - mounted app hooks plus the service source.
 */
export async function gateStartup(gate: StartupGate): Promise<void> {
  await gate.mount()
  const missing = await waitForServices(gate.source, { timeoutMs: gate.timeoutMs })
  if (missing.length > 0) {
    await gate.fail(missing)
    return
  }
  await gate.begin()
}

/** Build the diagnostic text for a failed health check. */
export function missingServicesMessage(missing: readonly string[]): string {
  return `missing DSH services: ${missing.join(', ')}`
}
