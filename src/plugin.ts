import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { ProcessTerminal, TuiAltScreen } from '@earendil-works/pi-tui'
import { DefaultsStore } from './dsh/defaults.js'
import { createDshProviderAdminHost, redactSecretText } from './dsh/provider-admin.js'
import type { RuntimeServices } from './dsh/runtime.js'
import { DshRuntime } from './dsh/runtime.js'
import { gateStartup, SERVICE_WAIT_MS, type ServiceSource } from './dsh/service-health.js'
import type {
  PermissionPresetsLike,
  SessionPersistenceLike,
  SessionProjectionCacheLike,
  SessionProjectionsLike,
  SessionTitleLike,
} from './dsh/services.js'
import type { ContextPressureService } from './dsh/session-adapter.js'
import { reclaimUnusedSession } from './dsh/session-reclaim.js'
import { SessionStatusStore } from './dsh/session-status.js'
import type { ContextPressure } from './dsh/status-projector.js'
import { en } from './i18n/en.js'
import { I18n } from './i18n/index.js'
import { defaultDshHome } from './presets/definitions.js'
import { App } from './ui/app.js'
import { createSystemClipboardTextWriter } from './ui/clipboard-text.js'
import type { StartupBannerData } from './ui/startup-banner.js'
import { createTheme } from './ui/theme.js'
import { hostDshVersion, ownPackageVersion } from './version.js'

export { SERVICE_WAIT_MS } from './dsh/service-health.js'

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
 * `agents` is guaranteed by the readiness gate in `src/index.ts` (`apply`
 * waits for `agents` + `agentLoop` before calling {@link startPlugin}), but
 * every capability including it is read through `ctx.get` on each property
 * access: the warm-boot branch passes the plugin context without an `agents`
 * inject declaration, and reading `ctx.agents` there throws. DSH services also
 * finish their async init after this row starts, so the startup health check
 * can only gate input if a service that arrives during the wait is visible
 * afterwards. The cache, title and permission probes keep their own
 * late-arrival shape.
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
export function installSessionStatusEvents(ctx: Context, sessionStatus: SessionStatusStore): void {
  ctx.on('agent/status', ({ agent, status }) => {
    const sessionId = String(agent.session.id)
    sessionStatus.observe(sessionId, agent.session.header)
    sessionStatus.applyAgentStatus(sessionId, status)
  })
  ctx.on('session/event', (session, event) => {
    const sessionId = String(session.id)
    sessionStatus.observe(sessionId, session.header)
    sessionStatus.applySessionEvent(sessionId, event)
  })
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
  })
}

/** Localized diagnostic for a failed startup health check. */
export function startupMissingMessage(missing: readonly string[]): string {
  return en['error.missingServices'].replace('{services}', missing.join(', '))
}

class Lifecycle {
  private readonly ctx: Context
  private readonly config: Config | undefined
  private readonly startupAbort = new AbortController()
  /** One absolute budget for the whole activation, counted from apply(). */
  private readonly deadlineAt: number
  private app: App | undefined
  private tui: TuiAltScreen | undefined
  private disposed = false
  private exited = false
  private restoreStderr: (() => void) | undefined

  constructor(ctx: Context, config: Config | undefined) {
    this.ctx = ctx
    this.config = config
    this.deadlineAt = Date.now() + SERVICE_WAIT_MS
  }

  async start(): Promise<void> {
    if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
      this.failSync(new Error(en['error.noTty']))
      return
    }

    this.redirectStderr()
    const terminal = new ProcessTerminal()
    const clipboardText = createSystemClipboardTextWriter(terminal)
    const tui = new TuiAltScreen(terminal, false, undefined, {
      copySelection: (text) => clipboardText.write(text),
    })
    this.tui = tui

    const status = new SessionStatusStore()
    installSessionStatusEvents(this.ctx, status)
    const services = runtimeServices(this.ctx, this.config?.cwd ?? process.cwd(), status)
    const sessionsRoot = join(defaultDshHome(), 'sessions')
    const runtime = new DshRuntime(services, {
      reclaim: (sessionId) => reclaimUnusedSession(sessionId, { root: sessionsRoot }),
    })
    const app = new App({
      tui,
      terminal,
      runtime,
      i18n: new I18n(en),
      theme: createTheme(),
      clipboardText,
      banner: startupBanner(this.ctx),
      onExit: (code) => {
        this.exited = true
        const exit = (this.ctx as AppExitContext).appExit
        if (exit !== undefined) exit(code)
        else process.exitCode = code
      },
    })
    this.app = app
    // The workspace registry is a soft service; a boot session can be created
    // before it finishes storage init. When it arrives, account for whatever
    // this runtime queued in the meantime.
    this.ctx.inject(['workspaceRegistry'], () => {
      if (this.disposed) return
      void runtime
        .flushPendingAttachments()
        .then((warning) => {
          if (warning !== undefined) {
            console.warn(`[dsh-jing-tui] could not attach a pending session to its workspace: ${warning}`)
          }
        })
        .catch(() => {})
    })
    await startAppWithGate({
      app,
      ctx: this.ctx,
      ...(this.config?.sessionId === undefined ? {} : { sessionId: this.config.sessionId }),
      fail: (error) => this.fail(error, false),
      deadlineAt: this.deadlineAt,
      signal: this.startupAbort.signal,
    })
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.startupAbort.abort()
    try {
      await this.app?.dispose()
    } catch {
      // The terminal restore path must still run.
    } finally {
      if (!this.exited) this.tui?.stop({ preserveScreen: true })
      this.restoreStderr?.()
      this.restoreStderr = undefined
    }
  }

  /**
   * DSH components log to stderr. During fullscreen ownership that would tear
   * the frame, so append host logs to a file and restore the stream on exit.
   */
  private redirectStderr(): void {
    const root = process.env.DSH_HOME ?? join(homedir(), '.dsh')
    const logPath = join(root, 'logs', 'dsh-jing-tui.log')
    try {
      mkdirSync(join(root, 'logs'), { recursive: true })
    } catch {
      return
    }
    const original = process.stderr.write.bind(process.stderr)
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
    this.restoreStderr = () => {
      process.stderr.write = original
    }
  }

  private failSync(error: unknown): void {
    if (this.exited || this.disposed) return
    this.exited = true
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

  private async fail(error: unknown, withStack = true): Promise<void> {
    if (this.exited || this.disposed) return
    this.exited = true
    this.startupAbort.abort()
    try {
      await this.app?.dispose()
    } catch {
      // The terminal restore and diagnostic must still run.
    }
    try {
      this.tui?.stop({ preserveScreen: true })
    } catch {
      // Best effort.
    }
    this.restoreStderr?.()
    this.restoreStderr = undefined
    this.writeExitError(error, withStack)
  }
}

/**
 * Cordis entry. The plugin owns one terminal and one live session; disposal
 * restores the terminal before the host tears down the fiber.
 */
export function startPlugin(ctx: Context, config?: Config): void {
  ctx.effect(() => {
    const lifecycle = new Lifecycle(ctx, config)
    void lifecycle.start().catch(async (error: unknown) => {
      await lifecycle.dispose().catch(() => {})
      process.stderr.write(`dsh-jing-tui: ${errorMessage(error)}\n`)
      const exit = (ctx as AppExitContext).appExit
      if (exit !== undefined) exit(1)
      else process.exitCode = 1
    })
    return () => lifecycle.dispose()
  }, 'dsh-jing-tui')
}
