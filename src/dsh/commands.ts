import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandDescriptor, CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { I18n } from '../i18n/index.js'
import type { AgentPresetSummary, AgentPresetsLike } from './services.js'

export interface CommandItem {
  name: string
  description: string
  /** Placeholder for the command's free-form input, shown while it is empty. */
  inputHint?: string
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
  presets?: AgentPresetsLike
  /** True while the session has no open or completed turn. */
  /** False when the session already started; undefined when it cannot be determined. */
  isBlankSession?: () => boolean | undefined
  i18n: I18n
  host: CommandHost
}

export interface ParsedSlashCommand {
  name: string
  rawInput: string
}

const LOCAL = new Set(['new', 'resume', 'compact', 'help', 'quit', 'model', 'rename', 'preset'])

export function parseSlashCommand(line: string): ParsedSlashCommand | undefined {
  const match = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/u.exec(line.trim())
  if (match === null) return undefined
  return { name: match[1].toLowerCase(), rawInput: match[2] ?? '' }
}

export class CommandController {
  private readonly agent: Agent
  private readonly commands: CommandRuntime | undefined
  private readonly presets: AgentPresetsLike | undefined
  private readonly isBlankSession: (() => boolean | undefined) | undefined
  private readonly i18n: I18n
  private readonly host: CommandHost

  constructor(options: CommandControllerOptions) {
    this.agent = options.agent
    this.commands = options.commands
    this.presets = options.presets
    this.isBlankSession = options.isBlankSession
    this.i18n = options.i18n
    this.host = options.host
  }

  list(): CommandItem[] {
    const local: CommandItem[] = [
      { name: 'new', description: this.i18n.t('command.new.description') },
      { name: 'resume', description: this.i18n.t('command.resume.description') },
      { name: 'model', description: this.i18n.t('command.model.description') },
      {
        name: 'preset',
        description: this.i18n.t('command.preset.description'),
        inputHint: this.i18n.t('command.preset.hint'),
      },
      {
        name: 'rename',
        description: this.i18n.t('command.rename.description'),
        inputHint: this.i18n.t('command.rename.hint'),
      },
      { name: 'compact', description: this.i18n.t('command.compact.description') },
      { name: 'help', description: this.i18n.t('command.help.description') },
      { name: 'quit', description: this.i18n.t('command.quit.description') },
    ]
    const remote = this.remoteDescriptors().map((descriptor) => ({
      name: descriptor.name,
      description: descriptor.description,
      ...(descriptor.input === undefined ? {} : { inputHint: descriptor.input.hint }),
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
      case 'preset':
        await this.executePreset(parsed.rawInput)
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

  private async executePreset(rawInput: string): Promise<void> {
    const presets = this.presets
    if (presets === undefined) {
      this.host.notice('warn', 'command.preset.unavailable')
      return
    }

    await presets.ready?.()
    if (!presets.available) {
      this.host.notice('warn', 'command.preset.unavailableReason', {
        reason: presets.reason ?? this.i18n.t('command.preset.unknownReason'),
      })
      return
    }

    let rows: readonly AgentPresetSummary[]
    try {
      rows = await presets.list()
    } catch (error) {
      this.host.notice('warn', 'command.preset.unavailableReason', { reason: errorMessage(error) })
      return
    }

    const requested = rawInput.trim()
    if (requested === '') {
      await this.showPresetList(presets, rows)
      return
    }

    if (!rows.some((row) => row.id === requested)) {
      this.host.notice('warn', 'command.preset.unknown', {
        id: requested,
        available: rows.map((row) => row.id).join(', ') || this.i18n.t('command.preset.none'),
      })
      return
    }

    if (this.isBlankSession?.() === false) {
      this.host.notice('warn', 'command.preset.locked')
      return
    }

    try {
      const selected = await presets.select(this.agent, requested)
      this.host.notice('info', 'command.preset.selected', { id: selected || requested })
    } catch (error) {
      const code = errorCode(error)
      if (code === 'agent-preset/locked') this.host.notice('warn', 'command.preset.locked')
      else if (code === 'agent-preset/not-found') {
        this.host.notice('warn', 'command.preset.unknown', {
          id: requested,
          available: rows.map((row) => row.id).join(', ') || this.i18n.t('command.preset.none'),
        })
      } else {
        this.host.notice('error', 'command.preset.failed', { reason: errorMessage(error) })
      }
    }
  }

  private async showPresetList(
    presets: AgentPresetsLike,
    rows: readonly AgentPresetSummary[],
  ): Promise<void> {
    let defaultId: string | undefined
    let diagnostics: Awaited<ReturnType<AgentPresetsLike['diagnostics']>> = []
    try {
      defaultId = await presets.defaultId()
      diagnostics = await presets.diagnostics()
    } catch {
      // A list without a default marker is still useful.
    }

    const lines = [this.i18n.t('command.preset.listTitle')]
    for (const row of rows) {
      const suffix = [
        row.id === defaultId ? this.i18n.t('command.preset.defaultMark') : '',
        row.broken === undefined ? '' : this.i18n.t('command.preset.brokenMark', { reason: row.broken }),
      ].join('')
      lines.push(this.i18n.t('command.preset.listRow', {
        id: row.id,
        name: row.name ?? this.i18n.t('command.preset.unknownName'),
        suffix,
      }))
    }
    for (const diagnostic of diagnostics) {
      lines.push(this.i18n.t('command.preset.diagnosticRow', {
        id: diagnostic.id,
        reason: diagnostic.reason,
      }))
    }
    if (rows.length === 0 && diagnostics.length === 0) lines.push(this.i18n.t('command.preset.empty'))
    this.host.output(lines.join('\n'))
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

/** RemoteError carries a stable `code`; plain errors do not. */
function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

export function localCommand(name: string): boolean {
  return LOCAL.has(name)
}
