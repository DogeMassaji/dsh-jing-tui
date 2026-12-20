import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandDescriptor, CommandRuntime } from '@deepseek-ai/dsh-commands'
import { parseSlashCommand } from '../../core/command/commands.js'
import type { SkillCatalogLike } from './services.js'

/** One user-invocable skill offered by the live agent's skill catalog. */
export interface GatewaySkill {
  readonly name: string
  readonly description: string
}

/** Structured outcome of one remote command execution. */
export type RemoteCommandResult =
  | { readonly kind: 'success'; readonly text?: string }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'notRegistered' }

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
export class CommandGateway {
  constructor(private readonly options: CommandGatewayOptions) {}

  /** Remote descriptors registered for the live agent. */
  descriptors(): readonly CommandDescriptor[] {
    const commands = this.options.commands
    if (commands === undefined) return []
    try {
      return commands.list(this.options.agent)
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
