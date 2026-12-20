import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import { parseSlashCommand } from '../../core/command/commands.js'
import type {
  CommandDescriptorLike,
  CommandGateway as CommandGatewayPort,
  GatewaySkill,
  RemoteCommandResult,
} from '../../core/ports/command.js'
import type { SkillCatalogLike } from './services.js'

export type { GatewaySkill, RemoteCommandResult } from '../../core/ports/command.js'

export interface CommandGatewayOptions {
  readonly agent: Agent
  readonly commands?: CommandRuntime
  readonly skills?: SkillCatalogLike
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Adapter over DSH's command runtime and skill catalog.
 *
 * It returns structured outcomes instead of writing notices; the command
 * router decides how failures and output surface in the UI.
 */
export class CommandGateway implements CommandGatewayPort {
  constructor(private readonly options: CommandGatewayOptions) {}

  /** Remote descriptors registered for the live agent, projected onto core DTOs. */
  descriptors(): readonly CommandDescriptorLike[] {
    const commands = this.options.commands
    if (commands === undefined) return []
    try {
      return commands.list(this.options.agent).map((descriptor) => ({
        name: descriptor.name,
        description: descriptor.description ?? '',
        ...(descriptor.input === undefined ? {} : { input: descriptor.input }),
      }))
    } catch {
      return []
    }
  }

  /** Whether `line` names a registered remote command. */
  handles(line: string): boolean {
    const parsed = parseSlashCommand(line)
    if (parsed === undefined) return false
    return this.descriptors().some((descriptor) => descriptor.name === parsed.name)
  }

  /** Execute one registered remote command line. */
  async execute(line: string, signal: AbortSignal): Promise<RemoteCommandResult> {
    const commands = this.options.commands
    if (commands === undefined || !this.handles(line)) return { kind: 'notRegistered' }
    try {
      const execution = await commands.execute(this.options.agent, line, [], signal)
      if (execution === undefined) return { kind: 'unknown' }
      if (execution.result.kind === 'error') return { kind: 'error', message: execution.result.text }
      const text = execution.result.text
      return text === undefined || text === '' ? { kind: 'success' } : { kind: 'success', text }
    } catch (error) {
      return { kind: 'error', message: errorMessage(error) }
    }
  }

  /** User-invocable skills from the latest catalog read; may throw on I/O. */
  async skills(): Promise<readonly GatewaySkill[]> {
    const catalog = this.options.skills
    if (catalog === undefined) return []
    const rows = await catalog.list()
    return rows
      .filter((row) => row.invocation?.userInvocable === true)
      .map((row) => ({ name: row.name, description: row.description }))
  }
}
