/**
 * One plugin activation: process lifecycle FSM, startup gate and shutdown
 * coordination. Terminal/stderr ownership lives in `terminal-host.ts`.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Terminal, TuiAltScreen } from '@earendil-works/pi-tui'
import { BackgroundTokenRateTracker } from '../adapters/dsh/background-token-rate.js'
import { SessionStatusStore } from '../adapters/dsh/session-status.js'
import type { TuiApp } from '../app/tui-app.js'
import { en } from '../i18n/en.js'
import type { ClipboardTextWriter } from '../ui/clipboard-text.js'
import {
  gateStartup,
  installBackgroundTokenRateEvents,
  installSessionStatusEvents,
  SERVICE_WAIT_MS,
  type ServiceSource,
  toDisposer,
} from './capabilities.js'
import { composeTui } from './compose.js'
import type { Config } from './config.js'
import {
  acquireTerminalLease,
  createTerminalSurface,
  installStderrLog,
  type StderrLease,
  stderrLogPath,
  type TerminalLease,
} from './terminal-host.js'

interface AppExitContext extends Context {
  appExit?: (code: number) => void
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message
  return String(error)
}

/** Diagnostic path used when the DSH agent services never become available. */
export function diagnoseMissingServices(ctx: Context): void {
  const exit = (ctx as AppExitContext).appExit
  process.stderr.write(`dsh-jing-tui: ${en['error.missingAgents']}\n`)
  if (exit !== undefined) exit(1)
  else process.exitCode = 1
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

let activeLifecycle: Lifecycle | undefined
let activationCounter = 0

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
  private app: TuiApp | undefined
  private terminalLease: TerminalLease | undefined
  private stderrLease: StderrLease | undefined
  private cleanup: Array<() => void> = []
  private shutdownPromise: Promise<void> | undefined
  private predecessor: Promise<void> | undefined
  private supersedePromise: Promise<void> | undefined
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
    // A newer activation waits for the old generation (and any older chain it
    // superseded) to finish releasing its session and terminal before preparing
    // any session. Otherwise a borrowed same-id agent could be claimed and then
    // disposed by the older generation.
    if (previous !== undefined && previous !== this) {
      this.predecessor = previous.supersede()
      await this.predecessor
    }
    if (!this.isCurrent()) return

    const env = this.deps.env ?? process.env
    this.stderrLease = installStderrLog(stderrLogPath(env), this.token)

    const surface = createTerminalSurface(this.deps)
    this.terminalLease = acquireTerminalLease(this.token, surface.stop)

    const backgroundTokenRates = new BackgroundTokenRateTracker()
    const status = new SessionStatusStore()
    this.cleanup.push(installBackgroundTokenRateEvents(this.ctx, backgroundTokenRates))
    this.cleanup.push(installSessionStatusEvents(this.ctx, status))
    const { runtime, app } = composeTui({
      ctx: this.ctx,
      ...(this.config === undefined ? {} : { config: this.config }),
      env,
      terminal: surface.terminal,
      tui: surface.tui,
      clipboardText: surface.clipboardText,
      status,
      backgroundTokenRates,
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
  private supersede(): Promise<void> {
    if (this.supersedePromise !== undefined) return this.supersedePromise
    this.superseded = true
    this.startupAbort.abort()
    this.supersedePromise = (this.predecessor ?? Promise.resolve())
      .then(() => this.beginShutdown())
      .then(() => undefined)
    return this.supersedePromise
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
