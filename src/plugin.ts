import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ProcessTerminal, TuiAltScreen } from '@earendil-works/pi-tui'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentDefaultModelService, RuntimeServices } from './dsh/runtime.js'
import { DshRuntime } from './dsh/runtime.js'
import { I18n } from './i18n/index.js'
import { en } from './i18n/en.js'
import { App } from './ui/app.js'
import { createTheme } from './ui/theme.js'

export interface Config {
  /** Attach to this live session, or resume it when it is not live. */
  sessionId?: string
  /** Working directory for a new session. Defaults to process.cwd(). */
  cwd?: string
}

interface AppExitContext extends Context {
  appExit?: (code: number) => void
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message
  return String(error)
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
      this.fail(new Error('dsh-jing-tui needs an interactive terminal.'))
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
      cwd: this.config?.cwd ?? process.cwd(),
    }
    const runtime = new DshRuntime(services)
    const app = new App({
      tui,
      terminal,
      runtime,
      i18n: new I18n(en),
      theme: createTheme(),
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
        appendFileSync(logPath, typeof chunk === 'string' ? chunk : Buffer.from(chunk))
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
