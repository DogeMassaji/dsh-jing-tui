import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandDescriptor, CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { I18n } from '../i18n/index.js'

export interface CommandItem {
  name: string
  description: string
}

export interface CommandHost {
  newSession(): Promise<void>
  resumeSession(): Promise<void>
  chooseModel(): Promise<void>
  renameSession(title: string): Promise<void>
  quit(): void
  notice(level: 'info' | 'warn' | 'error', messageKey: string, params?: Readonly<Record<string, string | number>>): void
  output(text: string): void
}

export interface CommandControllerOptions {
  agent: Agent
  commands?: CommandRuntime
  i18n: I18n
  host: CommandHost
}

export interface ParsedSlashCommand {
  name: string
  rawInput: string
}

const LOCAL = new Set(['new', 'resume', 'compact', 'help', 'quit', 'model', 'rename'])

export function parseSlashCommand(line: string): ParsedSlashCommand | undefined {
  const match = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/u.exec(line.trim())
  if (match === null) return undefined
  return { name: match[1].toLowerCase(), rawInput: match[2] ?? '' }
}

export class CommandController {
  private readonly agent: Agent
  private readonly commands: CommandRuntime | undefined
  private readonly i18n: I18n
  private readonly host: CommandHost

  constructor(options: CommandControllerOptions) {
    this.agent = options.agent
    this.commands = options.commands
    this.i18n = options.i18n
    this.host = options.host
  }

  list(): CommandItem[] {
    const local: CommandItem[] = [
      { name: 'new', description: this.i18n.t('command.new.description') },
      { name: 'resume', description: this.i18n.t('command.resume.description') },
      { name: 'model', description: this.i18n.t('command.model.description') },
      { name: 'rename', description: this.i18n.t('command.rename.description') },
      { name: 'compact', description: this.i18n.t('command.compact.description') },
      { name: 'help', description: this.i18n.t('command.help.description') },
      { name: 'quit', description: this.i18n.t('command.quit.description') },
    ]
    const remote = this.remoteDescriptors().map((descriptor) => ({
      name: descriptor.name,
      description: descriptor.description,
    }))
    const seen = new Set(local.map((item) => item.name))
    return [...local, ...remote.filter((item) => !seen.has(item.name))]
  }

  /** Execute a slash command. Returns false when the line is not a command. */
  async execute(line: string, signal: AbortSignal): Promise<boolean> {
    const parsed = parseSlashCommand(line)
    if (parsed === undefined) return false

    switch (parsed.name) {
      case 'new':
        await this.host.newSession()
        return true
      case 'resume':
        await this.host.resumeSession()
        return true
      case 'model':
        await this.host.chooseModel()
        return true
      case 'rename':
        await this.host.renameSession(parsed.rawInput)
        return true
      case 'help':
        this.host.notice('info', 'command.help.body')
        return true
      case 'quit':
        this.host.quit()
        return true
      case 'compact':
        await this.executeRemote(line, signal)
        return true
      default:
        await this.executeRemote(line, signal)
        return true
    }
  }

  private async executeRemote(line: string, signal: AbortSignal): Promise<void> {
    const parsed = parseSlashCommand(line)
    if (parsed === undefined) return
    if (this.commands === undefined) {
      this.host.notice('warn', 'error.noCommands')
      return
    }
    if (!this.remoteDescriptors().some((descriptor) => descriptor.name === parsed.name)) {
      this.host.notice('warn', 'command.unknown', { name: parsed.name })
      return
    }
    try {
      const execution = await this.commands.execute(this.agent, line, [], signal)
      if (execution === undefined) {
        this.host.notice('warn', 'command.unknown', { name: parsed.name })
        return
      }
      if (execution.result.kind === 'error') {
        this.host.notice('error', 'command.failed', { reason: execution.result.text })
      } else if (execution.result.text !== undefined && execution.result.text !== '') {
        this.host.output(execution.result.text)
      }
    } catch (error) {
      this.host.notice('error', 'command.failed', { reason: errorMessage(error) })
    }
  }

  private remoteDescriptors(): readonly CommandDescriptor[] {
    if (this.commands === undefined) return []
    try {
      return this.commands.list(this.agent)
    } catch {
      return []
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function localCommand(name: string): boolean {
  return LOCAL.has(name)
}
