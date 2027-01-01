import { randomUUID } from 'node:crypto'
import type { Agent, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { ImageAttachmentRef } from '../../core/attachment/types.js'
import type { ContentBlock, MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionObservation, SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { isAttachmentError } from './attachment-error.js'
import type { SendWhileRunning } from '../../core/preferences/settings.js'
import {
  admittedContent,
  buildPromptParts,
  ImageAttachmentsUnavailableError,
  ImageRejectedError,
  ImageUnsupportedError,
  mapSubagentPromptError,
  type OutgoingImage,
} from './attachments.js'
import { JobHistory, type JobHistoryRow } from './jobs.js'
import { contentImages, contentText } from '../../core/transcript/messages.js'
import { SubagentReadOnlyError } from '../../core/errors.js'
import { applyModelSelection, type ModelSelectionChoice } from '../../core/provider/model-catalog.js'
import type { AdmittedPromptContentPartLike, AttachmentsLike, LlmLike } from './services.js'
import { applyStatusEvent } from '../dsh/status-projector.js'
import {
  type ContextPressure,
  clearModelPending,
  createStatusState,
  markCancelling,
  markIdle,
  markModelPending,
  markRunning,
  type StatusSnapshot,
  type StatusState,
  setContext,
  setModel,
  snapshotStatus,
} from '../../core/transcript/status.js'
import {
  applyStreamFrame,
  createStreamDraft,
  draftSettled,
  hasVisibleDraft,
  type StreamDraft,
} from '../../core/transcript/stream-draft.js'
import { noteTokenRate, startTokenRate, stopTokenRate, streamChunkTokens } from '../../core/transcript/token-rate.js'
import { createToolResolvers, type ToolRegistryLike } from './tool-presenters.js'
import { applySessionEvent, applySessionEvents, emptyTranscriptState } from '../dsh/transcript-fold.js'
import type { NoticeMessageKey, TranscriptState } from '../../core/transcript/types.js'
import { localTimeZone } from './time-zone.js'

export interface ContextPressureService {
  contextPressure(session: Agent['session']): ContextPressure
}

/**
 * Preset recorded by a session log, or undefined when it never selected one.
 * The newest `agent-preset/selected` event wins.
 */
export function selectedAgentPreset(events: readonly SessionEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index] as { type?: unknown; data?: unknown } | undefined
    if (event?.type !== 'agent-preset/selected') continue
    const value = (event.data as { agentPreset?: unknown } | undefined)?.agentPreset
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
}

export interface SessionInteractions {
  close(): void
}

/** One submitted message DSH still holds in the live inbox. */
export interface PendingSubmission {
  messageId: MessageId
  mode: SendWhileRunning
  text: string
  images: readonly ImageAttachmentRef[]
  /** Local wall-clock milliseconds captured when the UI learned about this row. */
  time: number
}

/** Routing hooks injected when the bound live Agent belongs to a subagent child. */
export interface SubagentAdapterHooks {
  readonly readOnly: boolean
  /** Continuable follow-up routed through DSH's subagent continuation entry. */
  readonly prompt?: (text: string, images: readonly OutgoingImage[], delivery: 'queue' | 'steer') => Promise<void>
  /** Model/effort selection routed through DSH's subagent control entry. */
  readonly selectModel?: (selection: ModelSelectionChoice) => Promise<void>
  /** Stop the child's active turn through DSH's user interrupt entry. */
  readonly interrupt?: () => void
}

export interface SessionAdapterOptions {
  agent: Agent
  tools?: ToolRegistryLike
  sessionQuery?: SessionQueryEngine
  tokenMeter?: ContextPressureService
  interactions?: SessionInteractions
  defaultModel?: string
  /** Live durable-image admission; DSH services can finish init after the adapter starts. */
  attachments?: () => AttachmentsLike | undefined
  /** Live model catalog used to reject images before the route does. */
  llm?: () => LlmLike | undefined
  clock?: () => number
  /** Events folded before yielding a frame during hydration. */
  loadChunkSize?: number
  /** Emit intermediate hydration frames; defaults to true. The TUI disables this to paint only the final page. */
  emitHydrationFrames?: boolean
  /** Test seam for the hydration yield; defaults to a macrotask. */
  yieldToLoop?: () => Promise<void>
  /** Live read of the running-send preference; read once per submission. */
  submissionMode?: () => SendWhileRunning
  /** Whether this adapter's handle is owned by the TUI; borrowed sessions are never cancelled. */
  owned?: boolean
  /** Subagent child routing; absent for ordinary sessions. */
  subagent?: SubagentAdapterHooks
  onState: (state: TranscriptState) => void
  onDraft: (draft: StreamDraft | undefined) => void
  onStatus: (status: StatusSnapshot) => void
  /** View-only projection of messages still pending in the DSH inbox. */
  onPending?: (pending: readonly PendingSubmission[]) => void
  /** Called after a live tool result may have changed foreground-bash filtering. */
  onJobHistoryChange?: () => void
  /** Called when a `workspace-root/change` event updates the session's workspace root. */
  onWorkspaceRootChange?: (cwd: string) => void
  /** Called once when a non-notice transcript entry first appears. */
  onContent?: () => void
  /** Forwarded to history adapters after a cold subagent prompt is accepted. */
  onSubagentContinued?: () => void
}

/**
 * Projects one live DSH agent into terminal state.
 *
 * Subscription starts before the snapshot so a commit between the two is
 * buffered and replayed; seq is the only de-duplication key.
 */
export class SessionAdapter {
  readonly agent: Agent
  private readonly options: SessionAdapterOptions
  private readonly clock: () => number
  private transcript: TranscriptState = emptyTranscriptState()
  private draft: StreamDraft = createStreamDraft()
  private status: StatusState = createStatusState()
  private unsubscribers: Array<() => void> = []
  private buffer: SessionEvent[] = []
  private readonly badSeqs = new Set<number>()
  /** Durable job rows folded from the same stream; registry records are not persistent. */
  private readonly jobHistory: JobHistory
  private hydrated = false
  private emitting = true
  private contentSeen = false
  private workspaceRootValue: string | undefined
  private stopped = false
  private noticeSeq = 0
  private interactions?: SessionInteractions
  private readonly loadChunkSize: number
  private readonly owned: boolean
  private readonly emitHydrationFrames: boolean
  private readonly yieldToLoop: () => Promise<void>
  /** Serializes text/image submissions so an async admission cannot reorder turns. */
  private sendChain: Promise<void> = Promise.resolve()
  /** Inbox-backed view rows, keyed by message id and kept in submission order. */
  private readonly pending = new Map<MessageId, PendingSubmission>()
  /** Mode selected for a submission before its inbox insertion event arrives. */
  private readonly submissionModes = new Map<MessageId, SendWhileRunning>()
  /** Message ids from this adapter's idle followups; those are normal turns. */
  private readonly transientFollowups = new Set<MessageId>()
  /** Durable inbox insertion seq, used to seed cross-list order after hydration. */
  private readonly pendingOrder = new Map<MessageId, number>()
  /** Order tracking is only needed until the initial inbox projection is built. */
  private seedOrder = true

  constructor(options: SessionAdapterOptions) {
    this.options = options
    this.agent = options.agent
    this.jobHistory = new JobHistory(String(options.agent.id))
    this.clock = options.clock ?? Date.now
    this.interactions = options.interactions
    this.loadChunkSize = Math.max(1, options.loadChunkSize ?? 200)
    this.owned = options.owned ?? true
    this.emitHydrationFrames = options.emitHydrationFrames ?? true
    this.yieldToLoop = options.yieldToLoop ?? ((): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0)))
    this.refreshModel()
  }

  get sessionId(): string {
    return this.agent.id
  }

  /**
   * Job rows recovered from the durable log. The registry drops its records on
   * owner disposal, so this is the only source that survives a switch or a
   * restart; hydration completeness decides whether orphaned running rows are
   * marked interrupted.
   */
  get jobHistoryRows(): readonly JobHistoryRow[] {
    return this.jobHistory.rows
  }

  /** Whether a live job belongs in the dock and `/bg` (foreground bash is hidden). */
  isJobVisible(id: string): boolean {
    return this.jobHistory.isVisible(id)
  }

  /** True once the initial durable observation has been folded. */
  get isHydrated(): boolean {
    return this.hydrated
  }

  /** True once the transcript contains any durable entry beyond local notices. */
  get hasContent(): boolean {
    return this.contentSeen
  }

  /** Latest workspace root reported by `workspace-root/change`, when known. */
  get workspaceRoot(): string | undefined {
    return this.workspaceRootValue
  }

  /** Session whose title `sessionTitle.rename` expects. */
  get session(): Agent['session'] {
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

  /** Unsent messages in the exact order this UI learned about them. */
  get pendingSubmissions(): readonly PendingSubmission[] {
    return [...this.pending.values()]
  }

  /**
   * Remove one still-pending message through the DSH-owned inbox. Returns
   * false when DSH already claimed it; the local row is dropped either way.
   */
  removePending(messageId: MessageId): boolean {
    const removed = this.agent.inbox.remove(messageId)
    this.submissionModes.delete(messageId)
    this.transientFollowups.delete(messageId)
    this.dropPending(messageId)
    return removed
  }

  setInteractions(interactions: SessionInteractions): void {
    this.interactions = interactions
  }

  /**
   * Subscribe first, then take the live cut, then replay buffered events.
   *
   * The cut comes from `observeSession`, not a corpus read: the agent is
   * already live, so this never touches the durable log and never replays it
   * into a second Session.
   */
  async load(): Promise<void> {
    const sessionQuery = this.options.sessionQuery
    this.subscribe()
    if (sessionQuery === undefined) {
      this.hydrated = true
      this.applyBuffered()
      this.pushNotice('warn', 'error.noSessionQuery')
      this.seedPendingFromInbox()
      this.emit()
      return
    }

    let observation: SessionObservation
    try {
      observation = await sessionQuery.observeSession(this.agent.id, { projectionMode: 'none' })
    } catch (error) {
      this.failHydration(error)
      return
    }

    try {
      if (this.stopped) return
      let events: readonly SessionEvent[]
      try {
        // The live cut materializes on first read; a throw there is the same
        // corrupt history a corpus read would have reported.
        events = observation.events
      } catch (error) {
        this.failHydration(error)
        return
      }
      // Fold in bounded chunks and yield between them even when intermediate
      // frames are suppressed: staging keeps the UI on the old session, so a
      // long history must not block the event loop while it hydrates.
      for (let index = 0; index < events.length; index += this.loadChunkSize) {
        const chunk = events.slice(index, index + this.loadChunkSize)
        this.acceptMany(chunk)
        if (index + this.loadChunkSize < events.length) {
          if (this.emitHydrationFrames) this.emit()
          await this.yieldToLoop()
          if (this.stopped) return
        }
      }
    } finally {
      observation[Symbol.dispose]()
    }
    if (this.stopped) return
    this.hydrated = true
    this.applyBuffered()
    this.refreshContext()
    this.seedPendingFromInbox()
    this.emit()
  }

  /** Report a hydration failure without leaving the adapter unusable. */
  private failHydration(error: unknown): void {
    if (this.stopped) return
    this.hydrated = true
    this.applyBuffered()
    this.pushNotice('error', 'error.session', { reason: errorMessage(error) })
    this.seedPendingFromInbox()
    this.emit()
  }

  /**
   * Submit one turn. Text-only messages take the fast path; images are admitted
   * through `ctx.attachments` before the durable UserMessage is created. All
   * submissions share one chain so a slow image admission cannot overtake a
   * later text message.
   */
  send(text: string, images: readonly OutgoingImage[] = []): Promise<void> {
    const run = this.sendChain.then(() => this.sendNow(text, images))
    this.sendChain = run.catch(() => {})
    return run
  }

  private async sendNow(text: string, images: readonly OutgoingImage[]): Promise<void> {
    if (this.stopped) throw new Error('session is closed')
    if (text === '' && images.length === 0) throw new Error('empty message')
    const subagent = this.options.subagent
    if (subagent !== undefined) {
      if (subagent.readOnly) throw new SubagentReadOnlyError()
      if (subagent.prompt === undefined) throw new Error('subagent continuation is unavailable')
      const requested = this.options.submissionMode?.() ?? 'interject'
      const delivery: 'queue' | 'steer' = requested === 'queue' ? 'queue' : 'steer'
      try {
        await subagent.prompt(text, images, delivery)
      } catch (error) {
        throw mapSubagentPromptError(error, this.currentModelName())
      }
      return
    }
    if (images.length === 0) {
      this.deliver(createUserMessage([{ type: 'text', text }]))
      return
    }

    await this.assertImageSupport(images)
    const attachments = this.options.attachments?.()
    if (attachments === undefined) throw new ImageAttachmentsUnavailableError()
    let admitted: readonly AdmittedPromptContentPartLike[]
    try {
      admitted = await attachments.admitPromptContent(buildPromptParts(text, images))
    } catch (error) {
      if (isAttachmentError(error)) throw new ImageRejectedError(error.message)
      throw error
    }
    this.deliver(createUserMessage(admittedContent(admitted)))
  }

  private deliver(message: UserMessage): void {
    if (this.stopped) throw new Error('session is closed')
    if (this.agent.status !== 'running') {
      // An idle followup is a normal turn, not a pending row. Mark it so the
      // insertion event cannot surface it while DSH wakes the driver.
      this.transientFollowups.add(message.id)
      try {
        this.agent.followup(message)
      } finally {
        this.transientFollowups.delete(message.id)
      }
      return
    }

    const requested = this.options.submissionMode?.() ?? 'interject'
    this.submissionModes.set(message.id, requested)
    try {
      if (requested === 'queue') this.agent.followup(message)
      else this.agent.steer(message)
      // Membership is the authority: DSH may redirect a steer to next-turn
      // during cancellation, and a message claimed during the call must not
      // surface as pending.
      const mode = this.inboxMode(message.id)
      if (mode !== undefined) this.addPending(message, mode)
    } catch (error) {
      this.submissionModes.delete(message.id)
      throw error
    }
  }

  /** Actual inbox list containing the message, if DSH still holds it. */
  private inboxMode(messageId: MessageId): SendWhileRunning | undefined {
    if (this.agent.inbox.nextStep.some((message) => message.id === messageId)) return 'interject'
    if (this.agent.inbox.nextTurn.some((message) => message.id === messageId)) return 'queue'
    return undefined
  }

  private addPending(message: UserMessage, mode: SendWhileRunning): void {
    if (this.pending.has(message.id)) return
    this.pending.set(message.id, {
      messageId: message.id,
      mode,
      text: contentText(message.content),
      images: contentImages(message.content),
      time: this.clock(),
    })
    this.emitPending()
  }

  private dropPending(messageId: MessageId): void {
    this.pendingOrder.delete(messageId)
    if (!this.pending.delete(messageId)) return
    this.emitPending()
  }

  private emitPending(): void {
    this.options.onPending?.([...this.pending.values()])
  }

  /**
   * Rebuild the view-only projection from the inbox after hydration. The two
   * inbox lists have no cross-list order, so durable `agent/inbox/spliced`
   * sequence numbers decide which message is newer.
   */
  private seedPendingFromInbox(): void {
    if (this.stopped) return
    const candidates: Array<{ message: UserMessage; mode: SendWhileRunning; order: number }> = []
    for (const message of this.agent.inbox.nextStep) {
      if (message.source.kind !== 'user') continue
      candidates.push({
        message,
        mode: 'interject',
        order: this.pendingOrder.get(message.id) ?? Number.POSITIVE_INFINITY,
      })
    }
    for (const message of this.agent.inbox.nextTurn) {
      if (message.source.kind !== 'user') continue
      candidates.push({
        message,
        mode: 'queue',
        order: this.pendingOrder.get(message.id) ?? Number.POSITIVE_INFINITY,
      })
    }
    candidates.sort((a, b) => a.order - b.order)
    for (const candidate of candidates) this.addPending(candidate.message, candidate.mode)
    this.pendingOrder.clear()
    this.seedOrder = false
  }

  private async assertImageSupport(images: readonly OutgoingImage[]): Promise<void> {
    if (images.length === 0) return
    const llm = this.options.llm?.()
    if (llm === undefined) return
    let selection: { provider?: string; model?: string } | undefined
    try {
      selection = this.agent.model.current()
    } catch {
      return
    }
    if (selection?.provider === undefined || selection.model === undefined) return
    try {
      const info = await llm.resolveModelInfo(selection.provider, selection.model)
      if (info.inputModalities !== undefined && !info.inputModalities.includes('image')) {
        throw new ImageUnsupportedError(selection.model)
      }
    } catch (error) {
      if (error instanceof ImageUnsupportedError) throw error
      // A catalog failure must not block a route that may still accept images;
      // the provider's own request error remains the final authority.
    }
  }

  cancel(): void {
    const subagent = this.options.subagent
    if (subagent !== undefined) {
      if (subagent.readOnly) return
      if (subagent.interrupt === undefined) throw new Error('subagent interrupt is unavailable')
      this.beginCancellation()
      subagent.interrupt()
      this.emit()
      return
    }
    this.beginCancellation()
    this.agent.cancel({ kind: 'user' }, { keepInbox: true })
    this.emit()
  }

  /**
   * Mark an active turn as cancelling. An idle manual compaction runs as an
   * agent maintenance task while `agent.status` stays idle; cancelling it must
   * not promote the row to working, or `compaction/end` could never settle it.
   */
  private beginCancellation(): void {
    if (this.status.phase === 'running' || this.status.phase === 'cancelling' || this.agent.status === 'running') {
      this.status = markCancelling(markRunning(this.status))
    }
  }

  /**
   * Apply a model/effort selection. Ordinary sessions update the Agent and ask
   * the caller to persist the global default; subagent children route through
   * the host control entry and never touch the global default.
   */
  async selectModel(selection: ModelSelectionChoice): Promise<boolean> {
    const subagent = this.options.subagent
    if (subagent === undefined) {
      applyModelSelection(this.agent, selection)
      return true
    }
    if (subagent.readOnly) throw new SubagentReadOnlyError()
    if (subagent.selectModel === undefined) throw new Error('subagent model selection is unavailable')
    await subagent.selectModel(selection)
    return false
  }

  /** Reflect a model selection and whether it applies from the next request. */
  modelChanged(model: string, pending: boolean): void {
    this.status = setModel(this.status, model)
    this.status = pending ? markModelPending(this.status, model) : clearModelPending(this.status)
    this.emit()
  }

  /**
   * Release the UI projection without touching the agent. Parking a session
   * means its turn keeps running while this adapter stops observing it.
   */
  detach(): void {
    if (this.stopped) return
    this.pending.clear()
    this.pendingOrder.clear()
    this.seedOrder = false
    this.submissionModes.clear()
    this.transientFollowups.clear()
    this.emitPending()
    this.stopped = true
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    this.unsubscribers = []
    this.interactions?.close()
    this.buffer = []
    this.badSeqs.clear()
    this.emitting = false
  }

  shutdown(): void {
    if (this.stopped) return
    if (this.owned) {
      if (this.status.phase === 'running' || this.status.phase === 'cancelling' || this.agent.status === 'running') {
        try {
          this.agent.cancel({ kind: 'user' }, { keepInbox: true })
        } catch {
          // The agent may already be gone; disposal still proceeds.
        }
      }
    }
    // A borrowed session belongs to another client: releasing this UI only
    // detaches the projection and never cancels or disposes the agent.
    this.detach()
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
        const previous = this.draft
        this.draft = applyStreamFrame(this.draft, payload.frame)
        if (this.draft !== previous) this.trackStreamRate(payload.frame)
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

    this.unsubscribers.push(
      this.agent.ctx.on('agent/inbox/inserted', (payload) => {
        if (this.stopped || payload.agent !== this.agent) return
        if (payload.message.source.kind !== 'user') return
        if (this.transientFollowups.has(payload.message.id)) return
        const requested = this.submissionModes.get(payload.message.id)
        const mode = this.inboxMode(payload.message.id) ?? requested
        // This adapter's running submissions and other clients' running
        // insertions both surface; an idle followup is a normal turn.
        if (mode !== undefined && (requested !== undefined || this.agent.status === 'running')) {
          this.addPending(payload.message, mode)
        }
      }),
    )

    this.unsubscribers.push(
      this.agent.ctx.on('agent/inbox/claimed', (payload) => {
        if (this.stopped || payload.agent !== this.agent) return
        this.submissionModes.delete(payload.message.id)
        this.transientFollowups.delete(payload.message.id)
        this.dropPending(payload.message.id)
      }),
    )

    this.unsubscribers.push(
      this.agent.ctx.on('agent/inbox/discarded', (payload) => {
        if (this.stopped || payload.agent !== this.agent) return
        this.submissionModes.delete(payload.message.id)
        this.transientFollowups.delete(payload.message.id)
        this.dropPending(payload.message.id)
      }),
    )
  }

  /** Feed accepted stream frames into the live token-rate window. */
  private trackStreamRate(frame: AssistantStreamFrame): void {
    const now = this.clock()
    if (frame.type === 'start') {
      const lastRate = this.status.streamRate?.lastRate
      this.status = { ...this.status, streamRate: startTokenRate(now, lastRate) }
      return
    }
    if (frame.type === 'chunk') {
      const tokens = streamChunkTokens(frame.chunk)
      const streamRate = this.status.streamRate
      if (tokens <= 0 || streamRate === undefined) return
      this.status = { ...this.status, streamRate: noteTokenRate(streamRate, now, tokens) }
      return
    }
    if (frame.type === 'end') {
      const streamRate = this.status.streamRate
      if (streamRate === undefined) return
      this.status = { ...this.status, streamRate: stopTokenRate(streamRate, now) }
    }
  }

  private applyBuffered(): void {
    const buffered = [...this.buffer].sort((a, b) => a.seq - b.seq)
    this.buffer = []
    for (const event of buffered) this.accept(event, false)
  }

  /** Record durable insertion order for messages that may still be pending. */
  private trackInboxOrder(events: readonly SessionEvent[]): void {
    if (!this.seedOrder) return
    for (const event of events) {
      if (event.type !== 'agent/inbox/spliced') continue
      const data = event.data as { inserted?: readonly UserMessage[] } | undefined
      const inserted = data?.inserted ?? []
      for (const message of inserted) {
        if (message.source.kind === 'user') this.pendingOrder.set(message.id, event.seq)
      }
    }
  }

  private accept(event: SessionEvent, emit: boolean): void {
    if (this.stopped || this.badSeqs.has(event.seq)) return
    this.acceptMany([event])
    if (emit) {
      this.emit()
      if (event.type === 'tool/result') this.options.onJobHistoryChange?.()
    }
  }

  /**
   * Fold one batch with a single transcript clone, then project status/draft.
   * If the batch contains a malformed event, fall back to per-event acceptance
   * so the bad payload is isolated to a notice instead of aborting the chunk.
   */
  private acceptMany(events: readonly SessionEvent[]): void {
    if (this.stopped) return
    const fresh = events.filter((event) => !this.transcript.seenSeq.has(event.seq) && !this.badSeqs.has(event.seq))
    if (fresh.length === 0) return
    this.trackInboxOrder(fresh)
    try {
      this.transcript = applySessionEvents(this.transcript, fresh, createToolResolvers(this.options.tools, this.agent))
    } catch (error) {
      const failed = fresh.find((event) => !this.transcript.seenSeq.has(event.seq))
      if (fresh.length > 1) {
        // Fall back to per-event isolation; the batch clone was discarded.
        for (const event of fresh) this.acceptSingle(event)
        return
      }
      this.badSeqs.add(failed?.seq ?? fresh[0]?.seq ?? -1)
      this.pushNotice('error', 'notice.badEvent', {
        seq: failed?.seq ?? fresh[0]?.seq ?? -1,
        reason: errorMessage(error),
      })
      return
    }
    // Durable job rows are folded only after the transcript batch succeeds;
    // the per-event fallback collects them in `acceptSingle`, so a malformed
    // transcript event cannot apply the same job event twice.
    this.jobHistory.apply(fresh)
    for (const event of fresh) this.project(event)
    this.noteContent()
  }

  private acceptSingle(event: SessionEvent): void {
    if (this.stopped || this.badSeqs.has(event.seq) || this.transcript.seenSeq.has(event.seq)) return
    try {
      this.transcript = applySessionEvent(this.transcript, event, createToolResolvers(this.options.tools, this.agent))
    } catch (error) {
      this.badSeqs.add(event.seq)
      this.pushNotice('error', 'notice.badEvent', { seq: event.seq, reason: errorMessage(error) })
      return
    }
    this.jobHistory.apply([event])
    this.project(event)
    this.noteContent()
  }

  private project(event: SessionEvent): void {
    if ((event.type as string) === 'workspace-root/change') {
      const cwd = (event.data as { cwd?: unknown } | undefined)?.cwd
      if (typeof cwd === 'string' && cwd !== '') {
        this.workspaceRootValue = cwd
        this.options.onWorkspaceRootChange?.(cwd)
      }
    }
    try {
      this.status = applyStatusEvent(this.status, event)
      if (event.type === 'assistant/message') {
        this.draft = draftSettled(this.draft, event.data.turn, event.data.step)
      }
      const surfaceOp = event.surfaceOp
      const replacesSurface = typeof surfaceOp === 'object' && surfaceOp !== null && surfaceOp.op === 'replace'
      if (
        event.type === 'request/context' ||
        event.type === 'assistant/message' ||
        event.type === 'turn/end' ||
        (event.type as string) === 'compaction/end' ||
        replacesSurface
      ) {
        this.refreshContext()
      }
      if (event.type === 'model/selection') {
        const selection = (event.data as { model?: string }).model
        if (selection !== undefined) this.status = setModel(this.status, selection)
      }
    } catch {
      // Status and draft projection are presentation-only.
    }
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

  private currentModelName(): string | undefined {
    try {
      return this.agent.model.current()?.model
    } catch {
      return undefined
    }
  }

  private pushNotice(
    level: 'info' | 'warn' | 'error',
    messageKey: NoticeMessageKey,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    this.noticeSeq += 1
    const key = `local-notice:${this.noticeSeq}`
    const turn = this.transcript.turnCount > 0 ? this.transcript.turnCount : undefined
    const turnIndexByKey = new Map(this.transcript.turnIndexByKey)
    if (turn !== undefined) turnIndexByKey.set(key, turn)
    this.transcript = {
      ...this.transcript,
      entries: [
        ...this.transcript.entries,
        {
          kind: 'notice',
          key,
          seq: -this.noticeSeq,
          level,
          messageKey,
          ...(params === undefined ? {} : { params }),
        },
      ],
      ...(turn === undefined ? {} : { turnIndexByKey }),
    }
  }

  private noteContent(): void {
    if (this.contentSeen) return
    if (!this.transcript.entries.some((entry) => entry.kind !== 'notice')) return
    this.contentSeen = true
    try {
      this.options.onContent?.()
    } catch {
      // Content tracking must not break transcript folding.
    }
  }

  private emit(): void {
    if (!this.emitting || this.stopped) return
    this.options.onState(this.transcript)
    this.options.onDraft(hasVisibleDraft(this.draft) ? this.draft : undefined)
    this.options.onStatus(this.currentStatus)
  }
}

interface UserPromptSource {
  readonly kind: 'user'
  readonly rpcId: string
  readonly clientTimeZone?: string
}

function createUserMessage(content: readonly ContentBlock[]): UserMessage {
  const clientTimeZone = localTimeZone()
  const source: UserPromptSource = {
    kind: 'user',
    rpcId: randomUUID(),
    ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
  }
  return {
    id: `msg-${randomUUID()}` as MessageId,
    role: 'user',
    content: [...content],
    // DSH's `user-rpc` source shape is declared by the session controller package, not dsh-llm.
    source: source as UserMessage['source'],
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
