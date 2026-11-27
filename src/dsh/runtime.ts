import { randomUUID } from 'node:crypto'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { ContextPressureService } from './session-adapter.js'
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
  cwd?: string
}

export interface RuntimeSession {
  agent: Agent
  owned: boolean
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
    this.cwd = services.cwd ?? process.cwd()
  }

  get agent(): Agent | undefined {
    return this.handle?.agent
  }

  get isOwned(): boolean {
    return this.owned
  }

  async open(sessionId?: string): Promise<RuntimeSession> {
    await this.closeCurrent()
    if (sessionId !== undefined) {
      const live = this.agents.get(sessionId as SessionId)
      if (live !== undefined) {
        this.handle = { agent: live, dispose: async () => {} }
        this.owned = false
        return { agent: live, owned: false }
      }
      const handle = await this.agents.resume({
        resumeSessionId: sessionId as SessionId,
        ...(this.agentOptions() === undefined ? {} : { agentOptions: this.agentOptions() }),
      })
      this.handle = handle
      this.owned = true
      return { agent: handle.agent, owned: true }
    }

    const handle = await this.agents.create({
      sessionId: `session-${randomUUID()}` as SessionId,
      meta: { cwd: this.cwd },
      ...(this.agentOptions() === undefined ? {} : { agentOptions: this.agentOptions() }),
    })
    this.handle = handle
    this.owned = true
    return { agent: handle.agent, owned: true }
  }

  async newSession(): Promise<RuntimeSession> {
    return this.open()
  }

  async resume(sessionId: string): Promise<RuntimeSession> {
    return this.open(sessionId)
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
