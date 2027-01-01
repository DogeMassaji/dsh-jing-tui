/**
 * Read-only SessionFeed over a cold subagent's durable history.
 *
 * The snapshot is folded with the same pure transcript fold as a live
 * SessionAdapter, but it never subscribes to an Agent or creates one. A
 * continuable child may still accept text follow-ups through the injected
 * subagent prompt route; the host re-binds the live Agent after acceptance.
 */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { OutgoingImage } from '../../core/attachment/types.js'
import { SubagentReadOnlyError } from '../../core/errors.js'
import type {
  LiveAgentLike,
  PreparedSessionSnapshot,
  SessionEventLike,
  SessionInteractionsLike,
} from '../../core/ports/session.js'
import type { ModelSelectionChoice } from '../../core/provider/model-catalog.js'
import type { PendingSubmission } from './session-adapter.js'
import type { SendWhileRunning } from '../../core/preferences/settings.js'
import { createStreamDraft, type StreamDraft } from '../../core/transcript/stream-draft.js'
import {
  clearModelPending,
  createStatusState,
  markModelPending,
  setModel,
  type StatusSnapshot,
  snapshotStatus,
  type StatusState,
} from '../../core/transcript/status.js'
import type { TranscriptState } from '../../core/transcript/types.js'
import { mapSubagentPromptError } from './attachments.js'
import { emptyTranscriptState, applySessionEvents } from './transcript-fold.js'
import { createToolResolvers, type ToolRegistryLike } from './tool-presenters.js'

export interface SubagentHistoryAdapterOptions {
  readonly agent: LiveAgentLike
  readonly sessionId: string
  readonly header: PreparedSessionSnapshot['header']
  readonly events: readonly SessionEventLike[]
  readonly tools?: ToolRegistryLike
  readonly clock?: () => number
  readonly loadChunkSize?: number
  readonly emitHydrationFrames?: boolean
  readonly yieldToLoop?: () => Promise<void>
  readonly submissionMode?: () => SendWhileRunning
  readonly readOnly: boolean
  readonly prompt?: (text: string, images: readonly OutgoingImage[], delivery: 'queue' | 'steer') => Promise<void>
  readonly selectModel?: (selection: ModelSelectionChoice) => Promise<void>
  readonly onPromptAccepted?: () => void
  readonly onState: (state: TranscriptState) => void
  readonly onDraft: (draft: StreamDraft | undefined) => void
  readonly onStatus: (status: StatusSnapshot) => void
  readonly onPending?: (pending: readonly PendingSubmission[]) => void
  readonly onJobHistoryChange?: () => void
  readonly onContent?: () => void
}

export class SubagentHistoryAdapter {
  readonly agent: LiveAgentLike
  readonly sessionId: string
  private readonly options: Omit<SubagentHistoryAdapterOptions, 'events'>
  private events: readonly SessionEvent[]
  private readonly clock: () => number
  private readonly loadChunkSize: number
  private readonly emitHydrationFrames: boolean
  private readonly yieldToLoop: () => Promise<void>
  private transcript: TranscriptState = emptyTranscriptState()
  private readonly draft: StreamDraft = createStreamDraft()
  private status: StatusState = createStatusState()
  private hydrated = false
  private contentSeen = false
  private stopped = false
  private interactions: SessionInteractionsLike | undefined
  private sendChain: Promise<void> = Promise.resolve()

  constructor(options: SubagentHistoryAdapterOptions) {
    const { events, ...rest } = options
    this.options = rest
    this.agent = options.agent
    this.sessionId = options.sessionId
    this.events = events as readonly SessionEvent[]
    this.clock = options.clock ?? Date.now
    this.loadChunkSize = Math.max(1, options.loadChunkSize ?? 200)
    this.emitHydrationFrames = options.emitHydrationFrames ?? true
    this.yieldToLoop = options.yieldToLoop ?? ((): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0)))
    this.interactions = undefined
    this.refreshModel()
  }

  get session(): unknown {
    return this.agent.session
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

  get jobHistoryRows(): readonly never[] {
    return []
  }

  get isHydrated(): boolean {
    return this.hydrated
  }

  get hasContent(): boolean {
    return this.contentSeen
  }

  get pendingSubmissions(): readonly PendingSubmission[] {
    return []
  }

  async load(): Promise<void> {
    if (this.stopped) return
    const resolvers = createToolResolvers(this.options.tools, this.agent)
    for (let index = 0; index < this.events.length; index += this.loadChunkSize) {
      if (this.stopped) return
      const chunk = this.events.slice(index, index + this.loadChunkSize)
      this.transcript = applySessionEvents(this.transcript, chunk, resolvers)
      const hasMore = index + this.loadChunkSize < this.events.length
      if (hasMore) {
        if (this.emitHydrationFrames) this.options.onState(this.transcript)
        await this.yieldToLoop()
      }
    }
    if (this.stopped) return
    this.events = []
    this.hydrated = true
    this.contentSeen = this.transcript.entries.some((entry) => entry.kind !== 'notice')
    this.refreshModel()
    this.emit()
  }

  send(text: string, images: readonly OutgoingImage[] = []): Promise<void> {
    const run = this.sendChain.then(() => this.sendNow(text, images))
    this.sendChain = run.catch(() => {})
    return run
  }

  private async sendNow(text: string, images: readonly OutgoingImage[]): Promise<void> {
    if (this.stopped) throw new Error('session is closed')
    if (text === '' && images.length === 0) throw new Error('empty message')
    if (this.options.readOnly) throw new SubagentReadOnlyError()
    const prompt = this.options.prompt
    if (prompt === undefined) throw new Error('subagent continuation is unavailable')
    const requested = this.options.submissionMode?.() ?? 'interject'
    const delivery: 'queue' | 'steer' = requested === 'queue' ? 'queue' : 'steer'
    try {
      await prompt(text, images, delivery)
    } catch (error) {
      throw mapSubagentPromptError(error, this.currentModelName())
    }
    this.options.onPromptAccepted?.()
  }

  cancel(): void {
    // A durable snapshot has no active activation to interrupt.
  }

  async selectModel(selection: ModelSelectionChoice): Promise<boolean> {
    if (this.options.readOnly) throw new SubagentReadOnlyError()
    if (this.options.selectModel === undefined) throw new Error('subagent model selection is unavailable')
    await this.options.selectModel(selection)
    return false
  }

  modelChanged(model: string, pending: boolean): void {
    this.status = setModel(this.status, model)
    this.status = pending ? markModelPending(this.status, model) : clearModelPending(this.status)
    this.emit()
  }

  removePending(_messageId: string): boolean {
    return false
  }

  isJobVisible(_id: string): boolean {
    return false
  }

  setInteractions(interactions: SessionInteractionsLike): void {
    this.interactions = interactions
  }

  detach(): void {
    if (this.stopped) return
    this.stopped = true
    this.events = []
    this.interactions?.close()
  }

  shutdown(): void {
    this.detach()
  }

  private refreshModel(): void {
    try {
      this.status = setModel(this.status, this.agent.model.current()?.model)
    } catch {
      // Leave the model unknown.
    }
  }

  private currentModelName(): string | undefined {
    try {
      return this.agent.model.current()?.model
    } catch {
      return undefined
    }
  }

  private emit(): void {
    if (this.stopped) return
    this.options.onState(this.transcript)
    this.options.onDraft(this.draft)
    this.options.onStatus(this.currentStatus)
    this.options.onPending?.([])
  }
}
