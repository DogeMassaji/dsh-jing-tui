import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ProcessTerminal, TuiAltScreen } from '@earendil-works/pi-tui'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentDefaultModelService, RuntimeServices } from './dsh/runtime.js'
import type {
  AgentPresetsLike,
  LlmLike,
  PermissionPresetsLike,
  SessionProjectionCacheLike,
  SessionTitleLike,
  WorkspaceFilesLike,
} from './dsh/services.js'
import { DshRuntime } from './dsh/runtime.js'
import { I18n } from './i18n/index.js'
import { en } from './i18n/en.js'
import { App } from './ui/app.js'
import type { StartupBannerData } from './ui/startup-banner.js'
import { createTheme } from './ui/theme.js'
import { hostDshVersion, ownPackageVersion } from './version.js'

export const SERVICE_WAIT_MS = 10_000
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
  return text.replace(
    /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|authorization|password)\s*[:=]\s*)(?:Bearer\s+)?([^\s,;}]+)/giu,
    '$1[redacted]',
  )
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

class Lifecycle {
  private readonly ctx: Context
  private readonly config: Config | undefined
  private app: App | undefined
  private tui: TuiAltScreen | undefined
  private disposed = false
  private exited = false
  private restoreStderr: (() => void) | undefined

  constructor(ctx: Context, config: Config | undefined) {
    this.ctx = ctx
    this.config = config
  }

  async start(): Promise<void> {
    if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
      this.fail(new Error(en['error.noTty']))
      return
    }

    this.redirectStderr()
    const terminal = new ProcessTerminal()
    const tui = new TuiAltScreen(terminal)
    this.tui = tui

    const services: RuntimeServices = {
      agents: this.ctx.agents,
      ...(this.ctx.get('sessionQuery') === undefined ? {} : { sessionQuery: this.ctx.get('sessionQuery') }),
      ...(this.ctx.get('commands') === undefined ? {} : { commands: this.ctx.get('commands') }),
      ...(this.ctx.get('tools') === undefined ? {} : { tools: this.ctx.get('tools') }),
      ...(this.ctx.get('tokenMeter') === undefined ? {} : { tokenMeter: this.ctx.get('tokenMeter') }),
      ...(this.ctx.get('agentDefaultModel') === undefined
        ? {}
        : { agentDefaultModel: this.ctx.get('agentDefaultModel') as AgentDefaultModelService }),
      ...(this.ctx.get('workspaceFiles') === undefined
        ? {}
        : { workspaceFiles: this.ctx.get('workspaceFiles') as WorkspaceFilesLike }),
      ...(this.ctx.get('sessionTitle') === undefined
        ? {}
        : { sessionTitle: this.ctx.get('sessionTitle') as SessionTitleLike }),
      ...(this.ctx.get('sessionProjectionCache') === undefined
        ? {}
        : { sessionProjectionCache: this.ctx.get('sessionProjectionCache') as SessionProjectionCacheLike }),
      ...(this.ctx.get('llm') === undefined ? {} : { llm: this.ctx.get('llm') as LlmLike }),
      ...(this.ctx.get('jingTuiAgentPresets') === undefined
        ? {}
        : { agentPresets: this.ctx.get('jingTuiAgentPresets') as AgentPresetsLike }),
      permissionPresets: permissionPresetsProbe(this.ctx),
      cwd: this.config?.cwd ?? process.cwd(),
    }
    const runtime = new DshRuntime(services)
    const app = new App({
      tui,
      terminal,
      runtime,
      i18n: new I18n(en),
      theme: createTheme(),
      banner: startupBanner(this.ctx),
      onExit: (code) => {
        this.exited = true
        const exit = (this.ctx as AppExitContext).appExit
        if (exit !== undefined) exit(code)
        else process.exitCode = code
      },
    })
    this.app = app
    await app.start(this.config?.sessionId)
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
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
    const write = ((chunk: string | Uint8Array, encoding?: BufferEncoding | (() => void), callback?: () => void): boolean => {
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

  private fail(error: unknown): void {
    if (this.exited) return
    this.exited = true
    this.restoreStderr?.()
    this.restoreStderr = undefined
    try {
      this.tui?.stop({ preserveScreen: true })
    } catch {
      // Best effort.
    }
    process.stderr.write(`dsh-jing-tui: ${errorMessage(error)}\n`)
    const exit = (this.ctx as AppExitContext).appExit
    if (exit !== undefined) exit(1)
    else process.exitCode = 1
  }
}

/**
 * Cordis entry. The plugin owns one terminal and one live session; disposal
 * restores the terminal before the host tears down the fiber.
 */
export function startPlugin(ctx: Context, config?: Config): void {
  ctx.effect(() => {
    const lifecycle = new Lifecycle(ctx, config)
    void lifecycle.start().catch((error: unknown) => {
      lifecycle.dispose().catch(() => {})
      process.stderr.write(`dsh-jing-tui: ${errorMessage(error)}\n`)
      const exit = (ctx as AppExitContext).appExit
      if (exit !== undefined) exit(1)
      else process.exitCode = 1
    })
    return () => lifecycle.dispose()
  }, 'dsh-jing-tui')
}
