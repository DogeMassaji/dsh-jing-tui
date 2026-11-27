import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { applySessionEvent, emptyTranscriptState } from './transcript-fold.js'
import { createToolResolvers, type ToolRegistryLike } from './tool-presenters.js'
import {
  applyStreamFrame,
  createStreamDraft,
  draftSettled,
  hasVisibleDraft,
  type StreamDraft,
} from './stream-draft.js'
import {
  applyStatusEvent,
  createStatusState,
  markCancelling,
  markIdle,
  markRunning,
  setContext,
  setModel,
  snapshotStatus,
  type StatusSnapshot,
  type StatusState,
} from './status-projector.js'
import type { TranscriptState } from './types.js'

export interface ContextPressureService {
  contextPressure(session: Agent['session']): { pressureTokens?: number; contextWindow?: number }
}

export interface SessionInteractions {
  close(): void
}

export interface SessionAdapterOptions {
  agent: Agent
  tools?: ToolRegistryLike
  sessionQuery?: SessionQueryEngine
  tokenMeter?: ContextPressureService
  interactions?: SessionInteractions
  defaultModel?: string
  clock?: () => number
  onState: (state: TranscriptState) => void
  onDraft: (draft: StreamDraft | undefined) => void
  onStatus: (status: StatusSnapshot) => void
}

/**
 * Projects one live DSH agent into terminal state.
 *
 * Subscription starts before the snapshot so a commit between the two is
 * buffered and replayed; seq is the only de-duplication key.
 */
export class SessionAdapter {
  private readonly agent: Agent
  private readonly options: SessionAdapterOptions
  private readonly clock: () => number
  private transcript: TranscriptState = emptyTranscriptState()
  private draft: StreamDraft = createStreamDraft()
  private status: StatusState = createStatusState()
  private unsubscribers: Array<() => void> = []
  private buffer: SessionEvent[] = []
  private hydrated = false
  private emitting = true
  private stopped = false
  private noticeSeq = 0
  private interactions?: SessionInteractions

  constructor(options: SessionAdapterOptions) {
    this.options = options
    this.agent = options.agent
    this.clock = options.clock ?? Date.now
    this.interactions = options.interactions
    this.refreshModel()
  }

  get sessionId(): string {
    return this.agent.id
  }

  get state(): TranscriptState {
    return this.transcript
  }

  get currentDraft(): StreamDraft {
    return this.draft
  }

  get currentStatus(): StatusSnapshot {
    return snapshotStatus(this.status, this.clock())
  }

  setInteractions(interactions: SessionInteractions): void {
    this.interactions = interactions
  }

  /** Subscribe first, then read the durable log, then replay buffered events. */
  async load(): Promise<void> {
    const sessionQuery = this.options.sessionQuery
    this.subscribe()
    if (sessionQuery === undefined) {
      this.hydrated = true
      this.applyBuffered()
      this.pushNotice('warn', 'error.noSessionQuery')
      this.emit()
      return
    }

    let snapshot
    try {
      snapshot = await sessionQuery.readSession(this.agent.id)
    } catch (error) {
      if (this.stopped) return
      this.hydrated = true
      this.applyBuffered()
      this.pushNotice('error', 'error.session', { reason: errorMessage(error) })
      this.emit()
      return
    }
    if (this.stopped) return

    for (const event of snapshot.events) this.accept(event, false)
    this.hydrated = true
    this.applyBuffered()
    this.refreshContext()
    this.emit()
  }

  send(text: string): void {
    const message = createUserMessage(text)
    if (this.agent.status === 'running') this.agent.steer(message)
    else this.agent.followup(message)
  }

  cancel(): void {
    this.status = markCancelling(markRunning(this.status))
    this.agent.cancel({ kind: 'user' }, { keepInbox: true })
    this.emit()
  }

  shutdown(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.status.phase === 'running' || this.status.phase === 'cancelling' || this.agent.status === 'running') {
      try {
        this.agent.cancel({ kind: 'user' }, { keepInbox: true })
      } catch {
        // The agent may already be gone; disposal still proceeds.
      }
    }
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    this.unsubscribers = []
    this.interactions?.close()
    this.buffer = []
    this.emitting = false
  }

  private subscribe(): void {
    const onSession = (session: { id: string }, event: SessionEvent): void => {
      if (this.stopped || session.id !== this.agent.id) return
      if (!this.hydrated) {
        this.buffer.push(event)
        return
      }
      this.accept(event, true)
    }
    this.unsubscribers.push(this.agent.ctx.on('session/event', onSession))

    this.unsubscribers.push(
      this.agent.ctx.on('agent/assistant-stream', (payload) => {
        if (this.stopped || payload.agent !== this.agent) return
        this.draft = applyStreamFrame(this.draft, payload.frame)
        this.options.onDraft(hasVisibleDraft(this.draft) ? this.draft : undefined)
      }),
    )

    this.unsubscribers.push(
      this.agent.ctx.on('agent/status', (payload) => {
        if (this.stopped || payload.agent !== this.agent) return
        if (payload.status === 'idle' && (this.status.phase === 'running' || this.status.phase === 'cancelling')) {
          this.status = markIdle(this.status, this.clock())
        }
        this.options.onStatus(this.currentStatus)
      }),
    )

    this.unsubscribers.push(
      this.agent.ctx.on('agent/error', (payload) => {
        if (this.stopped || payload.agent !== this.agent) return
        this.pushNotice('error', 'error.agent', { reason: errorMessage(payload.error) })
        this.emit()
      }),
    )
  }

  private applyBuffered(): void {
    const buffered = [...this.buffer].sort((a, b) => a.seq - b.seq)
    this.buffer = []
    for (const event of buffered) this.accept(event, false)
  }

  private accept(event: SessionEvent, emit: boolean): void {
    if (this.stopped) return
    this.transcript = applySessionEvent(
      this.transcript,
      event,
      createToolResolvers(this.options.tools, this.agent),
    )
    this.status = applyStatusEvent(this.status, event)
    if (event.type === 'assistant/message') {
      this.draft = draftSettled(this.draft, event.data.turn, event.data.step)
    }
    if (event.type === 'turn/end') this.refreshContext()
    this.options.onState(this.transcript)
    this.options.onDraft(hasVisibleDraft(this.draft) ? this.draft : undefined)
    if (emit) this.options.onStatus(this.currentStatus)
  }

  private refreshContext(): void {
    try {
      this.status = setContext(this.status, this.options.tokenMeter?.contextPressure(this.agent.session))
    } catch {
      // Context pressure is presentation-only; a projection failure must not
      // interrupt the transcript.
    }
  }

  private refreshModel(): void {
    try {
      const selection = this.agent.model.current()
      this.status = setModel(this.status, selection?.model ?? this.options.defaultModel)
    } catch {
      // Leave the model unknown.
    }
  }

  private pushNotice(
    level: 'info' | 'warn' | 'error',
    messageKey: string,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    this.noticeSeq += 1
    this.transcript = {
      ...this.transcript,
      entries: [
        ...this.transcript.entries,
        {
          kind: 'notice',
          key: `local-notice:${this.noticeSeq}`,
          seq: -this.noticeSeq,
          level,
          messageKey,
          ...(params === undefined ? {} : { params }),
        },
      ],
    }
  }

  private emit(): void {
    if (!this.emitting || this.stopped) return
    this.options.onState(this.transcript)
    this.options.onDraft(hasVisibleDraft(this.draft) ? this.draft : undefined)
    this.options.onStatus(this.currentStatus)
  }
}

function createUserMessage(text: string): UserMessage {
  return {
    id: `msg-${randomUUID()}` as MessageId,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
