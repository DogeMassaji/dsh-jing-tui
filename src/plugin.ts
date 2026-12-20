import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { ProcessTerminal, type Terminal, TuiAltScreen } from '@earendil-works/pi-tui'
import { DefaultsStore } from './adapters/platform/preferences.js'
import { createDshProviderAdminHost } from './adapters/dsh/provider/admin.js'
import { createSystemClipboardPaste, writeClipboardImage } from './adapters/platform/clipboard.js'
import { readGitBranch } from './adapters/platform/git.js'
import { createImageCodec } from './adapters/platform/image-codec.js'
import { createSystemNonce } from './adapters/platform/nonce.js'
import { defaultOpenUrl } from './adapters/platform/open-url.js'
import { createImageLineCodec } from './core/text/sanitize.js'
import { redactSecretText } from './core/security/redact.js'
import type { RuntimeServices } from './adapters/dsh/session-host.js'
import { DshSessionHost } from './adapters/dsh/session-host.js'
import { gateStartup, SERVICE_WAIT_MS, type ServiceSource } from './plugin/capabilities.js'
import type {
  PermissionPresetsLike,
  SessionPersistenceLike,
  SessionProjectionCacheLike,
  SessionProjectionsLike,
  SessionTitleLike,
} from './core/ports/services.js'
import type { ContextPressureService } from './adapters/dsh/session-adapter.js'
import { reclaimUnusedSession } from './adapters/platform/session-reclaim.js'
import { SessionStatusStore } from './adapters/dsh/session-status.js'
import type { ContextPressure } from './core/transcript/status.js'
import { en } from './i18n/en.js'
import { I18n } from './i18n/index.js'
import { defaultDshHome } from './adapters/platform/paths.js'
import { App } from './ui/app.js'
import { type ClipboardTextWriter, createSystemClipboardTextWriter } from './ui/clipboard-text.js'
import type { StartupBannerData } from './ui/startup-banner.js'
import { createTheme } from './ui/theme.js'
import { hostDshVersion, ownPackageVersion } from './version.js'

export { SERVICE_WAIT_MS } from './plugin/capabilities.js'

const MAX_LOG_BYTES = 5 * 1024 * 1024

export interface Config {
  /** Attach to this live session, or resume it when it is not live. */
  sessionId?: string
  /** Working directory for a new session. Defaults to process.cwd(). */
  cwd?: string
}

interface AppExitContext extends Context {
  appExit?: (code: number) => void
}

export function sanitizeLog(text: string): string {
  return redactSecretText(text)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message
  return String(error)
}

/**
 * Version data for the startup banner. The host version is read from the
 * owning DSH manifest the launcher exposes as `profileContext.installAnchor`;
 * when it is unavailable the renderer falls back to `DSH --`.
 */
export function startupBanner(ctx: Context): StartupBannerData {
  const dshVersion = hostDshVersion(ctx.get('profileContext'))
  return {
    version: ownPackageVersion() ?? '--',
    ...(dshVersion === undefined ? {} : { dshVersion }),
  }
}

/** Diagnostic path used when the DSH agent services never become available. */
export function diagnoseMissingServices(ctx: Context): void {
  const exit = (ctx as AppExitContext).appExit
  process.stderr.write(`dsh-jing-tui: ${en['error.missingAgents']}\n`)
  if (exit !== undefined) exit(1)
  else process.exitCode = 1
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
export function runtimeServices(ctx: Context, cwd: string, sessionStatus?: SessionStatusStore): RuntimeServices {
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
    permissionPresets,
    defaults,
    ...(sessionStatus === undefined ? {} : { sessionStatus }),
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

/** Normalize the function/fiber values returned by Cordis `ctx.on` / `ctx.inject`. */
function toDisposer(value: unknown): () => void {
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

/** The app surface the startup gate drives; kept narrow for tests. */
export interface StartupApp {
  mount(): Promise<void>
  begin(sessionId?: string): Promise<void>
}

/**
 * Mount the TUI, wait for every hard DSH service, then open the first session.
 *
 * A failed health check reports the exact missing names through `fail` and
 * never calls `begin`, so the input path cannot start half-wired.
 *
 * @param options - app hooks, context, optional session id and failure sink.
 */
export async function startAppWithGate(options: {
  app: StartupApp
  ctx: Context
  sessionId?: string
  fail: (error: Error) => void | Promise<void>
  timeoutMs?: number
  deadlineAt?: number
  now?: () => number
  signal?: AbortSignal
  onPhase?: (phase: 'waitingCore' | 'opening') => void
}): Promise<void> {
  await gateStartup({
    mount: () => options.app.mount(),
    begin: () => options.app.begin(options.sessionId),
    fail: (missing) => options.fail(new Error(startupMissingMessage(missing))),
    source: options.ctx as unknown as ServiceSource,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.deadlineAt === undefined ? {} : { deadlineAt: options.deadlineAt }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.onPhase === undefined ? {} : { onPhase: options.onPhase }),
  })
}

/** Localized diagnostic for a failed startup health check. */
export function startupMissingMessage(missing: readonly string[]): string {
  return en['error.missingServices'].replace('{services}', missing.join(', '))
}

export interface LifecycleDeps {
  /** Inject the clock used for the startup budget and lock tests. */
  readonly now?: () => number
  /** Whether startup may enter the terminal UI; defaults to stdin/stdout TTY checks. */
  readonly isTTY?: () => boolean
  /** Environment used to resolve `$DSH_HOME` for logs and session reclaim. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Test seam for the terminal implementation. */
  readonly createTerminal?: () => Terminal
  /** Test seam for the alternate-screen TUI. */
  readonly createTui?: (terminal: Terminal, clipboardText: ClipboardTextWriter) => TuiAltScreen
}

interface StderrLease {
  release(): void
}

interface TerminalLease {
  release(): void
}

let activeLifecycle: Lifecycle | undefined
let activationCounter = 0
let activeStderr:
  | {
      readonly token: symbol
      readonly original: typeof process.stderr.write
      readonly wrapper: typeof process.stderr.write
    }
  | undefined
let activeTerminal: { readonly token: symbol; readonly stop: () => void } | undefined

/**
 * Install the host stderr log redirection under a per-activation lease.
 *
 * A newer activation takes over the original stream; an older generation's
 * release is a no-op because it no longer owns the installed wrapper, so it can
 * never overwrite the new owner's stderr.
 */
function installStderrLog(logPath: string, token: symbol): StderrLease | undefined {
  try {
    mkdirSync(join(logPath, '..'), { recursive: true })
  } catch {
    return undefined
  }
  const current = process.stderr.write
  const original = activeStderr !== undefined && current === activeStderr.wrapper ? activeStderr.original : current
  const write = ((
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | (() => void),
    callback?: () => void,
  ): boolean => {
    try {
      const text = sanitizeLog(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      try {
        if (statSync(logPath).size > MAX_LOG_BYTES) renameSync(logPath, `${logPath}.1`)
      } catch {
        // Missing file or race: append will create it.
      }
      appendFileSync(logPath, text, { mode: 0o600 })
      chmodSync(logPath, 0o600)
    } catch {
      // Logging must never break the TUI.
    }
    if (typeof encoding === 'function') encoding()
    else callback?.()
    return true
  }) as typeof process.stderr.write
  process.stderr.write = write
  activeStderr = { token, original, wrapper: write }
  let released = false
  return {
    release() {
      if (released) return
      released = true
      if (activeStderr?.token !== token) return
      if (process.stderr.write === write) process.stderr.write = original
      activeStderr = undefined
    },
  }
}

/** Acquire terminal ownership; only the current lease owner may stop the TUI. */
function acquireTerminalLease(token: symbol, stop: () => void): TerminalLease {
  activeTerminal = { token, stop }
  let released = false
  return {
    release() {
      if (released) return
      released = true
      if (activeTerminal?.token !== token) return
      activeTerminal = undefined
      try {
        stop()
      } catch {
        // Terminal restoration is best effort.
      }
    },
  }
}

export type LifecycleState = 'mounting' | 'waitingCore' | 'opening' | 'ready' | 'stopping' | 'disposed' | 'failed'

const NEXT_LIFECYCLE_STATE: Readonly<Record<LifecycleState, readonly LifecycleState[]>> = {
  mounting: ['waitingCore', 'opening', 'stopping', 'disposed', 'failed'],
  waitingCore: ['opening', 'stopping', 'disposed', 'failed'],
  opening: ['ready', 'stopping', 'disposed', 'failed'],
  ready: ['stopping', 'disposed', 'failed'],
  stopping: ['disposed', 'failed'],
  disposed: [],
  failed: [],
}

/**
 * One plugin activation: owns the terminal, stderr redirection, runtime and
 * App. Every activation gets a generation/token; a superseded or disposed
 * generation cannot begin a session or restore resources owned by a newer one.
 */
export class Lifecycle {
  readonly generation: number
  private readonly ctx: Context
  private readonly config: Config | undefined
  private readonly deps: LifecycleDeps
  private readonly token = Symbol('dsh-jing-tui-lifecycle')
  private readonly startupAbort = new AbortController()
  /** One absolute budget for the whole activation, counted from construction/apply. */
  private readonly deadlineAt: number
  private app: App | undefined
  private terminalLease: TerminalLease | undefined
  private stderrLease: StderrLease | undefined
  private cleanup: Array<() => void> = []
  private shutdownPromise: Promise<void> | undefined
  private started = false
  private disposed = false
  private disposeRequested = false
  private superseded = false
  private failed = false
  private exited = false
  private phase: LifecycleState = 'mounting'
  private shutdownOutcome: 'disposed' | 'failed' = 'disposed'

  constructor(ctx: Context, config: Config | undefined, deps: LifecycleDeps = {}) {
    this.ctx = ctx
    this.config = config
    this.deps = deps
    this.generation = ++activationCounter
    this.deadlineAt = (deps.now ?? Date.now)() + SERVICE_WAIT_MS
  }

  /** Explicit process lifecycle state; never owns session switching. */
  get state(): LifecycleState {
    return this.phase
  }

  private enter(next: LifecycleState): void {
    if (this.phase === next) return
    if (!NEXT_LIFECYCLE_STATE[this.phase].includes(next)) return
    this.phase = next
  }

  isCurrent(): boolean {
    return !this.disposed && !this.superseded && !this.startupAbort.signal.aborted && activeLifecycle === this
  }

  async start(): Promise<void> {
    if (this.disposed || this.started) return
    this.started = true
    const isTTY = this.deps.isTTY ?? ((): boolean => process.stdin.isTTY === true && process.stdout.isTTY === true)
    if (!isTTY()) {
      this.failSync(new Error(en['error.noTty']))
      return
    }

    const previous = activeLifecycle
    activeLifecycle = this
    if (previous !== undefined && previous !== this) previous.supersede()
    if (!this.isCurrent()) return

    const env = this.deps.env ?? process.env
    const logPath = join(env.DSH_HOME ?? join(homedir(), '.dsh'), 'logs', 'dsh-jing-tui.log')
    this.stderrLease = installStderrLog(logPath, this.token)

    const terminal = this.deps.createTerminal?.() ?? new ProcessTerminal()
    const clipboardText = createSystemClipboardTextWriter(terminal)
    const tui =
      this.deps.createTui?.(terminal, clipboardText) ??
      new TuiAltScreen(terminal, false, undefined, {
        copySelection: (text) => clipboardText.write(text),
      })
    this.terminalLease = acquireTerminalLease(this.token, () => tui.stop({ preserveScreen: true }))

    const status = new SessionStatusStore()
    this.cleanup.push(installSessionStatusEvents(this.ctx, status))
    const services = runtimeServices(this.ctx, this.config?.cwd ?? process.cwd(), status)
    const sessionsRoot = join(defaultDshHome(env), 'sessions')
    const runtime = new DshSessionHost(services, {
      reclaim: (sessionId) => reclaimUnusedSession(sessionId, { root: sessionsRoot }),
    })
    const app = new App({
      tui,
      terminal,
      runtime,
      i18n: new I18n(en),
      theme: createTheme(),
      clipboardText,
      clipboard: createSystemClipboardPaste(),
      pasteDirectory: tmpdir(),
      writeClipboardImage,
      readGitBranch,
      imageCodec: createImageCodec(),
      imageLineCodec: createImageLineCodec(createSystemNonce().next()),
      openUrl: defaultOpenUrl,
      banner: startupBanner(this.ctx),
      onExit: (code) => this.handleExit(code),
      releaseTerminal: () => this.terminalLease?.release(),
    })
    this.app = app
    // The workspace registry is a soft service; a boot session can be created
    // before it finishes storage init. When it arrives, account for whatever
    // this runtime queued in the meantime.
    try {
      const injection = this.ctx.inject(['workspaceRegistry'], () => {
        if (!this.isCurrent()) return
        void runtime
          .flushPendingAttachments()
          .then((warning) => {
            if (warning !== undefined) {
              console.warn(`[dsh-jing-tui] could not attach a pending session to its workspace: ${warning}`)
            }
          })
          .catch(() => {})
      })
      this.cleanup.push(toDisposer(injection))
    } catch {
      // An unusable injection surface still leaves the startup gate intact.
    }
    if (!this.isCurrent()) {
      await this.dispose()
      return
    }

    const guardedApp: StartupApp = {
      mount: async () => {
        if (!this.isCurrent()) return
        await app.mount()
      },
      begin: async (sessionId) => {
        if (!this.isCurrent()) return
        await app.begin(sessionId)
      },
    }
    await startAppWithGate({
      app: guardedApp,
      ctx: this.ctx,
      ...(this.config?.sessionId === undefined ? {} : { sessionId: this.config.sessionId }),
      fail: (error) => this.fail(error, false),
      deadlineAt: this.deadlineAt,
      ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
      signal: this.startupAbort.signal,
      onPhase: (phase) => this.enter(phase),
    })
    if (this.isCurrent() && this.phase === 'opening') this.enter('ready')
  }

  /** Supersede this activation when a newer one starts in the same process. */
  private supersede(): void {
    if (this.superseded) return
    this.superseded = true
    this.startupAbort.abort()
    void this.beginShutdown()
  }

  /** Stop this activation; concurrent callers await the same cleanup promise. */
  dispose(): Promise<void> {
    this.disposeRequested = true
    return this.beginShutdown()
  }

  private beginShutdown(outcome: 'disposed' | 'failed' = 'disposed'): Promise<void> {
    if (this.shutdownPromise === undefined) {
      this.shutdownOutcome = outcome
      this.enter('stopping')
      this.shutdownPromise = this.runShutdown()
    }
    return this.shutdownPromise
  }

  private async runShutdown(): Promise<void> {
    this.disposed = true
    this.startupAbort.abort()
    try {
      await this.app?.dispose()
    } catch {
      // Terminal/stderr release and listener cleanup still run.
    }
    for (const cleanup of this.cleanup.reverse()) {
      try {
        cleanup()
      } catch {
        // Each subscription/injection cleanup is independent.
      }
    }
    this.cleanup = []
    this.terminalLease?.release()
    this.terminalLease = undefined
    this.stderrLease?.release()
    this.stderrLease = undefined
    if (activeLifecycle === this) activeLifecycle = undefined
    this.enter('stopping')
    this.enter(this.shutdownOutcome)
  }

  private handleExit(code: number): void {
    if (this.exited || this.superseded || activeLifecycle !== this) return
    this.exited = true
    this.terminalLease?.release()
    this.terminalLease = undefined
    this.stderrLease?.release()
    this.stderrLease = undefined
    for (const cleanup of this.cleanup.reverse()) {
      try {
        cleanup()
      } catch {
        // Host exit cleanup is best effort.
      }
    }
    this.cleanup = []
    if (activeLifecycle === this) activeLifecycle = undefined
    this.enter(this.phase === 'failed' ? 'failed' : 'disposed')
    const exit = (this.ctx as AppExitContext).appExit
    if (exit !== undefined) exit(code)
    else process.exitCode = code
  }

  private failSync(error: unknown): void {
    if (this.exited || this.failed) return
    this.failed = true
    this.exited = true
    this.enter('failed')
    this.writeExitError(error, false)
  }

  private writeExitError(error: unknown, withStack: boolean): void {
    // A failed health check is an expected startup outcome: print one line,
    // not the stack that produced the error object.
    const text = withStack || !(error instanceof Error) ? errorMessage(error) : error.message
    process.stderr.write(`dsh-jing-tui: ${text}\n`)
    const exit = (this.ctx as AppExitContext).appExit
    if (exit !== undefined) exit(1)
    else process.exitCode = 1
  }

  /** Clean up and report a fatal startup failure only if this generation owns the UI. */
  async fail(error: unknown, withStack = true): Promise<void> {
    if (this.exited || this.failed || this.disposed || this.disposeRequested) return
    this.failed = true
    const wasOwner = !this.superseded && activeLifecycle === this
    await this.beginShutdown('failed')
    if (!wasOwner || this.exited || this.disposeRequested || this.superseded) return
    this.exited = true
    this.writeExitError(error, withStack)
  }
}

/**
 * Cordis entry. The plugin owns one terminal and one live session; disposal
 * restores the terminal before the host tears down the fiber.
 */
export function startPlugin(ctx: Context, config?: Config, deps: LifecycleDeps = {}): void {
  ctx.effect(() => {
    const lifecycle = new Lifecycle(ctx, config, deps)
    void lifecycle.start().catch((error: unknown) => {
      void lifecycle.fail(error)
    })
    return () => lifecycle.dispose()
  }, 'dsh-jing-tui')
}
