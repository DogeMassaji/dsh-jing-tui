import { randomUUID } from 'node:crypto'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { ContextPressureService } from './session-adapter.js'
import type {
  JobsLike,
  LlmLike,
  SessionTitleLike,
  SubagentsLike,
  WorkspaceFilesLike,
} from './services.js'
import type { ToolRegistryLike } from './tool-presenters.js'

export interface AgentRegistryLike {
  create(options: {
    sessionId: SessionId
    meta?: { cwd?: string }
    agentOptions?: AgentOptions
  }): Promise<AgentHandle>
  resume(options: { resumeSessionId: SessionId; agentOptions?: AgentOptions }): Promise<AgentHandle>
  get(id: SessionId): Agent | undefined
}

export interface AgentDefaultModelService {
  currentSelection(): {
    provider?: string
    model?: string
    reasoningEffort?: AgentOptions['reasoningEffort']
  }
}

export interface RuntimeServices {
  agents: AgentRegistryLike
  sessionQuery?: SessionQueryEngine
  commands?: CommandRuntime
  tools?: ToolRegistryLike
  tokenMeter?: ContextPressureService
  agentDefaultModel?: AgentDefaultModelService
  workspaceFiles?: WorkspaceFilesLike
  subagents?: SubagentsLike
  jobs?: JobsLike
  sessionTitle?: SessionTitleLike
  llm?: LlmLike
  cwd?: string
}

export interface RuntimeSession {
  agent: Agent
  owned: boolean
}

export interface PreparedSession extends RuntimeSession {
  handle: AgentHandle
}

/**
 * Owns the live AgentHandle and the optional DSH services used by the TUI.
 * A handle returned by create/resume is owned; a live agent obtained with
 * agents.get() is borrowed and is never disposed by this runtime.
 */
export class DshRuntime {
  readonly agents: AgentRegistryLike
  readonly sessionQuery: SessionQueryEngine | undefined
  readonly commands: CommandRuntime | undefined
  readonly tools: ToolRegistryLike | undefined
  readonly tokenMeter: ContextPressureService | undefined
  readonly agentDefaultModel: AgentDefaultModelService | undefined
  readonly workspaceFiles: WorkspaceFilesLike | undefined
  readonly subagents: SubagentsLike | undefined
  readonly jobs: JobsLike | undefined
  readonly sessionTitle: SessionTitleLike | undefined
  readonly llm: LlmLike | undefined
  readonly cwd: string
  private handle: AgentHandle | undefined
  private owned = false

  constructor(services: RuntimeServices) {
    this.agents = services.agents
    this.sessionQuery = services.sessionQuery
    this.commands = services.commands
    this.tools = services.tools
    this.tokenMeter = services.tokenMeter
    this.agentDefaultModel = services.agentDefaultModel
    this.workspaceFiles = services.workspaceFiles
    this.subagents = services.subagents
    this.jobs = services.jobs
    this.sessionTitle = services.sessionTitle
    this.llm = services.llm
    this.cwd = services.cwd ?? process.cwd()
  }

  get agent(): Agent | undefined {
    return this.handle?.agent
  }

  /** Root session id of the live agent, used to scope Dock queries. */
  get rootSessionId(): string | undefined {
    return this.handle?.agent.id
  }

  get isOwned(): boolean {
    return this.owned
  }

  /**
   * Prepare a session without disturbing the current one. Callers can load
   * the new transcript first and only then commit, so a failed /new or
   * /resume never destroys the live session.
   */
  async prepare(sessionId?: string): Promise<PreparedSession> {
    if (sessionId !== undefined) {
      const live = this.agents.get(sessionId as SessionId)
      if (live !== undefined) {
        return { agent: live, owned: false, handle: { agent: live, dispose: async () => {} } }
      }
      const handle = await this.agents.resume({
        resumeSessionId: sessionId as SessionId,
        ...(this.agentOptions() === undefined ? {} : { agentOptions: this.agentOptions() }),
      })
      return { agent: handle.agent, owned: true, handle }
    }

    const handle = await this.agents.create({
      sessionId: `session-${randomUUID()}` as SessionId,
      meta: { cwd: this.cwd },
      ...(this.agentOptions() === undefined ? {} : { agentOptions: this.agentOptions() }),
    })
    return { agent: handle.agent, owned: true, handle }
  }

  async commit(prepared: PreparedSession): Promise<void> {
    const previous = this.handle
    const previousOwned = this.owned
    this.handle = prepared.handle
    this.owned = prepared.owned
    if (previous !== undefined && previousOwned) {
      try {
        await previous.dispose()
      } catch (error) {
        // Keep the old session live when the new handle cannot be committed.
        this.handle = previous
        this.owned = previousOwned
        throw error
      }
    }
  }

  async rollback(prepared: PreparedSession): Promise<void> {
    if (prepared.owned) await prepared.handle.dispose()
  }

  async open(sessionId?: string): Promise<RuntimeSession> {
    const prepared = await this.prepare(sessionId)
    await this.commit(prepared)
    return { agent: prepared.agent, owned: prepared.owned }
  }

  async newSession(): Promise<RuntimeSession> {
    return this.open()
  }

  async resume(sessionId: string): Promise<RuntimeSession> {
    return this.open(sessionId)
  }

  defaultModel(): string | undefined {
    try {
      return this.agentDefaultModel?.currentSelection()?.model
    } catch {
      return undefined
    }
  }

  async closeCurrent(): Promise<void> {
    const handle = this.handle
    const owned = this.owned
    this.handle = undefined
    this.owned = false
    if (handle !== undefined && owned) await handle.dispose()
  }

  async dispose(): Promise<void> {
    await this.closeCurrent()
  }

  private agentOptions(): AgentOptions | undefined {
    try {
      const selection = this.agentDefaultModel?.currentSelection()
      if (selection === undefined) return undefined
      return {
        ...(selection.provider === undefined ? {} : { provider: selection.provider }),
        ...(selection.model === undefined ? {} : { model: selection.model }),
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      }
    } catch {
      return undefined
    }
  }
}
