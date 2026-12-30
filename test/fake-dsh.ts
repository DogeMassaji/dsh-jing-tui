import type { Agent, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { AgentPresetDiagnostic, AgentPresetSummary, AgentPresetsLike } from '../src/core/ports/services.js'

type Listener = (...args: never[]) => void

export class FakeAgent {
  readonly id: string
  status: 'idle' | 'running' = 'idle'
  /** Durable live log used by fork preparation; emitSession appends here. */
  readonly log: SessionEvent[] = []
  readonly session: {
    id: string
    seq: number
    header: { cwd?: string; agentPreset?: string; parentSession?: string; origin?: string }
    snapshotEvents(): readonly SessionEvent[]
  }
  readonly inbox: {
    nextTurn: UserMessage[]
    nextStep: UserMessage[]
    remove(messageId: MessageId): boolean
  }
  /** Test seam: mirror steer/followup into the inbox and emit DSH events. */
  mirrorInbox = false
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

  constructor(id = 'session-test', preset?: string) {
    this.id = id
    this.session = {
      id,
      seq: 0,
      header: { ...(preset === undefined ? {} : { agentPreset: preset }) },
      snapshotEvents: () => this.log,
    }
    this.inbox = {
      nextTurn: [],
      nextStep: [],
      remove: (messageId) => this.removeInboxMessage(messageId),
    }
  }

  readonly services = new Map<string, unknown>()

  readonly ctx = {
    get: (name: string) => this.services.get(name),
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
    if (this.mirrorInbox) {
      this.inbox.nextTurn.push(message)
      this.emitInboxInserted(message)
    }
  }

  steer(message: UserMessage): void {
    this.steers.push(message)
    if (this.mirrorInbox) {
      this.inbox.nextStep.push(message)
      this.emitInboxInserted(message)
    }
  }

  cancel(cause: unknown, options: unknown): void {
    this.cancels.push({ cause, options })
  }

  /** Test seam: place a message in the inbox and publish the insertion event. */
  acceptInbox(message: UserMessage, target: 'next-step' | 'next-turn' = 'next-step'): void {
    if (target === 'next-step') this.inbox.nextStep.push(message)
    else this.inbox.nextTurn.push(message)
    this.emitInboxInserted(message)
  }

  /** Test seam: simulate DSH consuming a message at a step boundary. */
  claimInbox(messageId: MessageId): void {
    const message = this.takeInboxMessage(messageId)
    if (message === undefined) return
    for (const listener of this.listeners.get('agent/inbox/claimed') ?? []) {
      ;(listener as unknown as (payload: unknown) => void)({
        agent: this,
        message,
        turn: 1,
      })
    }
  }

  private removeInboxMessage(messageId: MessageId): boolean {
    const message = this.takeInboxMessage(messageId)
    if (message === undefined) return false
    this.emitInboxDiscarded(message)
    return true
  }

  private takeInboxMessage(messageId: MessageId): UserMessage | undefined {
    for (const list of [this.inbox.nextStep, this.inbox.nextTurn]) {
      const index = list.findIndex((message) => message.id === messageId)
      if (index >= 0) return list.splice(index, 1)[0]
    }
    return undefined
  }

  emitInboxInserted(message: UserMessage): void {
    for (const listener of this.listeners.get('agent/inbox/inserted') ?? []) {
      ;(listener as unknown as (payload: unknown) => void)({ agent: this, message })
    }
  }

  emitInboxDiscarded(message: UserMessage): void {
    for (const listener of this.listeners.get('agent/inbox/discarded') ?? []) {
      ;(listener as unknown as (payload: unknown) => void)({ agent: this, message })
    }
  }

  emitSession(event: SessionEvent): void {
    this.log.push(event)
    this.session.seq = this.log.length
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

  emitApproval(
    request: unknown,
    next: () => Promise<unknown> = async () => 'unavailable',
  ): Promise<unknown> | undefined {
    const listener = [...(this.listeners.get('approval/request') ?? [])][0]
    if (listener === undefined) return undefined
    return (listener as unknown as (req: unknown, next: () => Promise<unknown>) => Promise<unknown>)(request, next)
  }

  emitQuestion(
    request: unknown,
    next: () => Promise<unknown> = async () => {
      throw new Error('no answerer')
    },
  ): Promise<unknown> | undefined {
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
  readonly disposals: string[] = []
  readonly reads: string[] = []
  readonly projectionModes: Array<string | undefined> = []
  readonly pending = new Map<string, (events: SessionEvent[]) => void>()
  /** When set, `observeSession` rejects instead of resolving a cut. */
  fail: Error | undefined
  /** When set, reading the cut's events throws (lazy materialization failure). */
  eventsError: Error | undefined

  observeSession(id: string, options?: { projectionMode?: string }): Promise<unknown> {
    this.calls.push(id)
    this.projectionModes.push(options?.projectionMode)
    if (this.fail !== undefined) return Promise.reject(this.fail)
    return new Promise((resolve) => {
      this.pending.set(id, (events) => {
        const owner = this
        const disposals = this.disposals
        const observation = {
          source: 'live',
          header: { id },
          inheritedEventCount: 0,
          get events(): readonly SessionEvent[] {
            if (owner.eventsError !== undefined) throw owner.eventsError
            return [...events]
          },
          cursor: events.at(-1)?.seq ?? -1,
          retain() {
            return observation
          },
          [Symbol.dispose]: () => {
            disposals.push(id)
          },
        }
        resolve(observation)
      })
    })
  }

  readSession(id: string): Promise<never> {
    this.reads.push(id)
    throw new Error('the adapter must hydrate from the live cut, not the log')
  }

  asQuery(): SessionQueryEngine {
    return this as unknown as SessionQueryEngine
  }
}

/** In-memory preset registry for command and runtime integration tests. */
export class FakePresetRegistry implements AgentPresetsLike {
  available = true
  reason: string | undefined
  readonly rows: AgentPresetSummary[]
  readonly diagnosticsList: AgentPresetDiagnostic[]
  readonly mounts: Array<{ ctx: unknown; id: string | undefined }> = []
  readonly selects: Array<{ agent: Agent; id: string }> = []
  readonly default: string | undefined
  selectError: unknown

  constructor(rows: AgentPresetSummary[], options: { default?: string; diagnostics?: AgentPresetDiagnostic[] } = {}) {
    this.rows = rows
    this.default = options.default ?? rows[0]?.id
    this.diagnosticsList = options.diagnostics ?? []
  }

  async ready(): Promise<void> {}

  async list(): Promise<readonly AgentPresetSummary[]> {
    return this.rows
  }

  async resolve(id?: string): Promise<AgentPresetSummary> {
    const wanted = id ?? this.default
    const found = this.rows.find((row) => row.id === wanted)
    if (found === undefined) throw new Error(`unknown preset: ${String(wanted)}`)
    return found
  }

  async select(agent: Agent, id: string): Promise<string> {
    if (this.selectError !== undefined) throw this.selectError
    this.selects.push({ agent, id })
    return id
  }

  async mount(agentCtx: unknown, id?: string): Promise<unknown> {
    this.mounts.push({ ctx: agentCtx, id })
    return { id }
  }

  async defaultId(): Promise<string | undefined> {
    return this.default
  }

  async diagnostics(): Promise<readonly AgentPresetDiagnostic[]> {
    return this.diagnosticsList
  }
}
