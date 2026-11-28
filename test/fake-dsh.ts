import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'

type Listener = (...args: never[]) => void

export class FakeAgent {
  readonly id: string
  status: 'idle' | 'running' = 'idle'
  readonly session: { id: string; seq: number }
  readonly followups: UserMessage[] = []
  readonly steers: UserMessage[] = []
  readonly cancels: Array<{ cause: unknown; options: unknown }> = []
  readonly listeners = new Map<string, Set<Listener>>()
  readonly selections: Array<Record<string, unknown>> = []
  currentModel: { provider: string; model: string; reasoningEffort?: string } | undefined = {
    provider: 'fake',
    model: 'fake-model',
  }
  readonly model = {
    current: () => this.currentModel,
    select: (selection: { provider: string; model: string; reasoningEffort?: string }) => {
      this.selections.push(selection as unknown as Record<string, unknown>)
      this.currentModel = selection
    },
  }

  constructor(id = 'session-test') {
    this.id = id
    this.session = { id, seq: 0 }
  }

  readonly ctx = {
    on: (name: string, listener: Listener) => {
      const set = this.listeners.get(name) ?? new Set<Listener>()
      set.add(listener)
      this.listeners.set(name, set)
      return () => {
        set.delete(listener)
        return set.size === 0
      }
    },
  }

  followup(message: UserMessage): void {
    this.followups.push(message)
  }

  steer(message: UserMessage): void {
    this.steers.push(message)
  }

  cancel(cause: unknown, options: unknown): void {
    this.cancels.push({ cause, options })
  }

  emitSession(event: SessionEvent): void {
    for (const listener of this.listeners.get('session/event') ?? []) {
      ;(listener as unknown as (session: unknown, event: SessionEvent) => void)(this.session, event)
    }
  }

  emitStream(frame: AssistantStreamFrame): void {
    for (const listener of this.listeners.get('agent/assistant-stream') ?? []) {
      ;(listener as unknown as (payload: { agent: FakeAgent; frame: AssistantStreamFrame }) => void)({
        agent: this,
        frame,
      })
    }
  }

  emitStatus(status: 'idle' | 'running'): void {
    this.status = status
    for (const listener of this.listeners.get('agent/status') ?? []) {
      ;(listener as unknown as (payload: { agent: FakeAgent; status: string }) => void)({ agent: this, status })
    }
  }


  emitApproval(request: unknown, next: () => Promise<unknown> = async () => 'unavailable'): Promise<unknown> | undefined {
    const listener = [...(this.listeners.get('approval/request') ?? [])][0]
    if (listener === undefined) return undefined
    return (listener as unknown as (req: unknown, next: () => Promise<unknown>) => Promise<unknown>)(request, next)
  }

  emitQuestion(request: unknown, next: () => Promise<unknown> = async () => { throw new Error('no answerer') }): Promise<unknown> | undefined {
    const listener = [...(this.listeners.get('user-questions/request') ?? [])][0]
    if (listener === undefined) return undefined
    return (listener as unknown as (req: unknown, next: () => Promise<unknown>) => Promise<unknown>)(request, next)
  }

  emitError(error: unknown): void {
    for (const listener of this.listeners.get('agent/error') ?? []) {
      ;(listener as unknown as (payload: { agent: FakeAgent; error: unknown }) => void)({ agent: this, error })
    }
  }

  asAgent(): Agent {
    return this as unknown as Agent
  }
}

export class FakeSessionQuery {
  readonly calls: string[] = []
  readonly pending = new Map<string, (events: SessionEvent[]) => void>()

  readSession(id: string): Promise<{ session: { id: string }; inheritedEventCount: number; events: SessionEvent[] }> {
    this.calls.push(id)
    return new Promise((resolve) => {
      this.pending.set(id, (events) => resolve({ session: { id }, inheritedEventCount: 0, events }))
    })
  }

  asQuery(): SessionQueryEngine {
    return this as unknown as SessionQueryEngine
  }
}
