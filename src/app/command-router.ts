import type { NoticeService } from './notice-service.js'
import type { CommandGateway } from '../core/ports/command.js'
import { type CommandChoice, type CommandItem, parseSlashCommand } from '../core/command/commands.js'
import type { I18n, MessageKey } from '../i18n/index.js'

export interface LocalCommandInvocation {
  readonly rawInput: string
  readonly line: string
  readonly signal: AbortSignal
}

export type LocalCommandHandler = (invocation: LocalCommandInvocation) => Promise<void> | void

export interface CommandRouterBaseOptions {
  i18n: I18n
  notice: Pick<NoticeService, 'info' | 'warn' | 'error' | 'notice' | 'output'>
  handlers: ReadonlyMap<string, LocalCommandHandler> | Readonly<Record<string, LocalCommandHandler>>
}

export type CommandRouterOptions = CommandRouterBaseOptions & { gateway: CommandGateway }

interface LocalCommandDescriptor {
  readonly name: string
  readonly descriptionKey: MessageKey
  readonly inputHintKey?: MessageKey
}

/** Local commands in menu/help order; `/compact` is remote, `/help` is router-owned. */
const LOCAL_COMMANDS: readonly LocalCommandDescriptor[] = [
  { name: 'new', descriptionKey: 'command.new.description' },
  { name: 'resume', descriptionKey: 'command.resume.description' },
  { name: 'model', descriptionKey: 'command.model.description' },
  { name: 'effort', descriptionKey: 'command.effort.description' },
  { name: 'provider', descriptionKey: 'command.provider.description' },
  { name: 'login', descriptionKey: 'command.login.description' },
  { name: 'logout', descriptionKey: 'command.logout.description' },
  { name: 'permission', descriptionKey: 'command.permission.description', inputHintKey: 'command.permission.hint' },
  { name: 'preset', descriptionKey: 'command.preset.description', inputHintKey: 'command.preset.hint' },
  { name: 'settings', descriptionKey: 'command.settings.description' },
  { name: 'bg', descriptionKey: 'command.bg.description' },
  { name: 'tree', descriptionKey: 'command.tree.description' },
  { name: 'fork', descriptionKey: 'command.fork.description' },
  { name: 'jobs', descriptionKey: 'command.jobs.description' },
  { name: 'team', descriptionKey: 'command.team.description' },
  { name: 'subagents', descriptionKey: 'command.subagents.description' },
  { name: 'parent', descriptionKey: 'command.parent.description' },
  { name: 'rename', descriptionKey: 'command.rename.description', inputHintKey: 'command.rename.hint' },
  { name: 'compact', descriptionKey: 'command.compact.description' },
  { name: 'help', descriptionKey: 'command.help.description' },
  { name: 'quit', descriptionKey: 'command.quit.description' },
]

/**
 * Local command dispatcher with a name -> handler map plus remote command
 * forwarding. Handlers are supplied by controllers/shell at composition time.
 */
export class CommandRouter {
  private readonly i18n: I18n
  private readonly notice: Pick<NoticeService, 'info' | 'warn' | 'error' | 'notice' | 'output'>
  private readonly gateway: CommandGateway
  private readonly handlers: ReadonlyMap<string, LocalCommandHandler>
  private skillItems: readonly CommandItem[] = []
  private skillRefresh: Promise<void> | undefined

  constructor(options: CommandRouterOptions) {
    this.i18n = options.i18n
    this.notice = options.notice
    this.gateway = options.gateway
    this.handlers = options.handlers instanceof Map ? options.handlers : new Map(Object.entries(options.handlers))
    void this.refreshSkills()
  }

  list(): CommandItem[] {
    const local: CommandItem[] = LOCAL_COMMANDS.map((descriptor) => ({
      name: descriptor.name,
      description: this.i18n.t(descriptor.descriptionKey),
      ...(descriptor.inputHintKey === undefined ? {} : { inputHint: this.i18n.t(descriptor.inputHintKey) }),
    }))
    const remote = this.gateway.descriptors().map((descriptor) => {
      // DSH's /feedback command is about the harness itself; label it clearly
      // so it is not mistaken for feedback about the current project.
      const suffix = this.i18n.t('command.feedback.descriptionSuffix')
      const description =
        descriptor.name === 'feedback' && !descriptor.description.includes(suffix)
          ? `${descriptor.description.trim()} ${suffix}`.trim()
          : descriptor.description
      return {
        name: descriptor.name,
        description,
        ...(descriptor.input === undefined ? {} : { inputHint: descriptor.input.hint }),
      }
    })
    const seen = new Set(local.map((item) => item.name))
    return [...local, ...remote.filter((item) => !seen.has(item.name))]
  }

  suggestions(): CommandItem[] {
    const commands = this.list()
    if (this.skillItems.length === 0) return commands
    const seen = new Set(commands.map((item) => item.name))
    return [...commands, ...this.skillItems.filter((item) => !seen.has(item.name))]
  }

  /** Refresh user-invocable skills; failures keep the previous snapshot. */
  async refreshSkills(): Promise<void> {
    this.skillRefresh ??= this.loadSkills().finally(() => {
      this.skillRefresh = undefined
    })
    await this.skillRefresh
  }

  private async loadSkills(): Promise<void> {
    try {
      this.skillItems = await this.gateway.skills()
    } catch {
      // Discovery failures degrade to the last good snapshot.
    }
  }

  /** Execute a slash command; false lets the caller send it as a prompt. */
  async execute(line: string, signal: AbortSignal): Promise<boolean> {
    const parsed = parseSlashCommand(line)
    if (parsed === undefined) return false
    if (parsed.name === 'help') {
      this.notice.info('command.help.body', {
        commands: this.list()
          .map((item) => `/${item.name} ${item.description}`)
          .join(' · '),
      })
      return true
    }
    if (parsed.name === 'compact') return this.runRemote(line, signal)
    const handler = this.handlers.get(parsed.name)
    if (handler !== undefined) {
      await handler({ rawInput: parsed.rawInput, line, signal })
      return true
    }
    return this.runRemote(line, signal)
  }

  /**
   * Run one remote command line through the gateway, mapping structured results
   * to notices/output. Returns false when no remote command is registered.
   */
  async runRemote(line: string, signal: AbortSignal): Promise<boolean> {
    const result = await this.gateway.execute(line, signal)
    switch (result.kind) {
      case 'notRegistered':
        return false
      case 'unknown':
        this.notice.warn('command.unknown', { name: parseSlashCommand(line)?.name ?? '' })
        return true
      case 'error':
        this.notice.error('command.failed', { reason: result.message })
        return true
      case 'success':
        if (result.text !== undefined && result.text !== '') this.notice.output(result.text)
        return true
    }
  }
}

/** Keep the public choice types reachable from the router module too. */
export type { CommandChoice }
