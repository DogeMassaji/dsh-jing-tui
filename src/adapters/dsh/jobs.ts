/**
 * Durable job history folded from the session log.
 *
 * @module dsh/job-history
 */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { JobHistoryRow, JobHistoryStatus } from '../../core/session/jobs.js'

export type { JobHistoryRow, JobHistoryStatus, JobSummary } from '../../core/session/jobs.js'
export { isLiveJobStatus, mergeJobRows } from '../../core/session/jobs.js'
export { summarizeJobs, jobRunState } from '../../core/session/background.js'

interface RegisteredData {
  readonly jobId: string
  readonly owner: string
  readonly label: string
  readonly startedAt: number
  /** Producer kind; only `bash` needs foreground/background classification. */
  readonly kind?: string
  /** Tool call that created the job; links it to the call's result text. */
  readonly callId?: string
}

interface SettledData extends RegisteredData {
  readonly status: JobHistoryStatus
  readonly finishedAt: number
  readonly detail?: string
}

/** Internal classification for one owned job. */
interface JobMeta {
  readonly kind: string | undefined
  readonly callId: string | undefined
  background: boolean
  /** Whether `background` was derived from a confirmed result or settled as foreground. */
  classified: boolean
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Parse a registration event; malformed payloads yield nothing. */
function readRegistered(data: unknown): RegisteredData | undefined {
  if (!isRecord(data)) return undefined
  const jobId = nonEmptyString(data.jobId)
  const owner = nonEmptyString(data.owner)
  const label = typeof data.label === 'string' ? data.label : undefined
  const startedAt = finiteNumber(data.startedAt)
  if (jobId === undefined || owner === undefined || label === undefined || startedAt === undefined) {
    return undefined
  }
  const kind = nonEmptyString(data.kind)
  const toolCall = isRecord(data.toolCall) ? data.toolCall : undefined
  const callId = toolCall === undefined ? undefined : nonEmptyString(toolCall.callId)
  return {
    jobId,
    owner,
    label,
    startedAt,
    ...(kind === undefined ? {} : { kind }),
    ...(callId === undefined ? {} : { callId }),
  }
}

/** One parsed `tool/result`: the call id and its model-facing text. */
interface ToolResultData {
  readonly callId: string
  readonly text: string
}

function readToolResult(data: unknown): ToolResultData | undefined {
  if (!isRecord(data) || !isRecord(data.message)) return undefined
  const callId = nonEmptyString(data.message.toolCallId)
  if (callId === undefined) return undefined
  const content = data.message.content
  if (!Array.isArray(content)) return undefined
  let text = ''
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue
    text += block.text
  }
  return { callId, text }
}

/** Background-notice phrasing contract for `dsh-tool-bash` (`0.2.3-alpha.2`). */
export const BACKGROUND_JOB_TEXT_VERSION = 1
const BACKGROUND_JOB_PREFIXES = ['started background job ', 'moved to background job '] as const

/** Whether a tool result carries any background-job notice at all. */
function mentionsBackgroundJobNotice(text: string): boolean {
  for (const prefix of BACKGROUND_JOB_PREFIXES) {
    if (text.includes(prefix)) return true
  }
  return false
}

/**
 * `dsh-tool-bash` exposes the job id only when the command stays background:
 * `started background job <id>` or `moved to background job <id>`. A
 * foreground call returns its command output and never mentions the id.
 *
 * Text contract version {@link BACKGROUND_JOB_TEXT_VERSION}; keep every
 * English phrase match in this module behind the shared prefix table.
 */
export function confirmsBackgroundJob(text: string, jobId: string): boolean {
  if (jobId === '') return false
  for (const prefix of BACKGROUND_JOB_PREFIXES) {
    if (text.includes(`${prefix}${jobId}`)) return true
  }
  return false
}

/** Default bound for buffered tool results and pending bash call links. */
export const DEFAULT_MAX_PENDING_JOB_ENTRIES = 256

export interface JobHistoryOptions {
  /** Tool results retained for registrations that have not arrived yet. */
  readonly maxPendingResults?: number
  /** Pending `toolCallId -> jobId` links awaiting their tool result. */
  readonly maxPendingCalls?: number
}

/** Parse a settlement event; unknown terminal states are ignored, never guessed. */
function readSettled(data: unknown): SettledData | undefined {
  const registered = readRegistered(data)
  if (registered === undefined || !isRecord(data)) return undefined
  const status = data.status
  if (status !== 'completed' && status !== 'killed' && status !== 'failed') return undefined
  const finishedAt = finiteNumber(data.finishedAt)
  if (finishedAt === undefined) return undefined
  const detail = typeof data.detail === 'string' ? data.detail : undefined
  return { ...registered, status, finishedAt, ...(detail === undefined ? {} : { detail }) }
}

/** Registration / settlement events are log-only members of the session map. */
interface JobEventLike {
  readonly type?: unknown
  readonly data?: unknown
}

/**
 * Fold the current session's job lifecycle events.
 *
 * Only `owner === sessionId` rows are kept, so history copied into a fork
 * cannot surface the parent's jobs. Events are applied in order and the last
 * one for a job id wins; a settlement without a retained registration still
 * materializes a row because its payload repeats the registration fields.
 *
 * Bash calls are classified through their tool result. DSH registers every
 * bash call as a job, then removes foreground calls from the registry before
 * returning; only `run_in_background` or promoted commands stay background.
 * A bash job with a tool call is visible only once its result names the job
 * id, so foreground calls never reach the dock or `/bg` history.
 */
export class JobHistory {
  private readonly sessionId: string
  private readonly byId = new Map<string, JobHistoryRow>()
  private readonly meta = new Map<string, JobMeta>()
  /** Bounded LRU of tool results kept for registrations that arrive late. */
  private readonly callResults = new Map<string, string>()
  /** Bounded LRU of `toolCallId -> pending bash job ids` awaiting a result. */
  private readonly callJobs = new Map<string, Set<string>>()
  private readonly maxPendingResults: number
  private readonly maxPendingCalls: number

  constructor(sessionId: string, options: JobHistoryOptions = {}) {
    this.sessionId = sessionId
    this.maxPendingResults = Math.max(1, Math.floor(options.maxPendingResults ?? DEFAULT_MAX_PENDING_JOB_ENTRIES))
    this.maxPendingCalls = Math.max(1, Math.floor(options.maxPendingCalls ?? DEFAULT_MAX_PENDING_JOB_ENTRIES))
  }

  /** Buffered tool results not yet matched to a bash job (diagnostic/test seam). */
  get pendingResultCount(): number {
    return this.callResults.size
  }

  /** Pending bash call links waiting for their tool result (diagnostic/test seam). */
  get pendingCallCount(): number {
    return this.callJobs.size
  }

  /** Fold a batch; transcript and job folds are independent. */
  apply(events: Iterable<SessionEvent>): void {
    for (const raw of events) {
      // The session event map is not augmented with the jobs package here, so
      // read the log-only types structurally, as the preset selector does.
      const event = raw as JobEventLike
      if (event.type === 'job/registered') this.register(readRegistered(event.data))
      else if (event.type === 'job/settled') this.settle(readSettled(event.data))
      else if (event.type === 'tool/result') this.applyToolResult(event.data)
    }
  }

  /** Visible rows in registration order; callers sort through {@link mergeJobRows}. */
  get rows(): readonly JobHistoryRow[] {
    return [...this.byId.entries()].filter(([id]) => this.isVisible(id)).map(([, row]) => row)
  }

  /** Whether one job id belongs in the dock and `/bg` history. */
  isVisible(id: string): boolean {
    const meta = this.meta.get(id)
    if (meta === undefined) return true
    if (meta.kind !== 'bash' || meta.callId === undefined) return true
    return meta.background
  }

  private register(data: RegisteredData | undefined): void {
    if (data === undefined || data.owner !== this.sessionId) return
    this.store(data, {
      id: data.jobId,
      owner: data.owner,
      label: data.label,
      status: 'running',
      startedAt: data.startedAt,
    })
  }

  private settle(data: SettledData | undefined): void {
    if (data === undefined || data.owner !== this.sessionId) return
    this.store(data, {
      id: data.jobId,
      owner: data.owner,
      label: data.label,
      status: data.status,
      startedAt: data.startedAt,
      finishedAt: data.finishedAt,
      ...(data.detail === undefined ? {} : { detail: data.detail }),
    })
  }

  /** Store one row and its classification metadata without losing earlier facts. */
  private store(data: RegisteredData | SettledData, row: JobHistoryRow): void {
    this.byId.set(row.id, row)
    const existing = this.meta.get(row.id)
    const kind = data.kind ?? existing?.kind
    const callId = data.callId ?? existing?.callId
    let background = existing?.background ?? false
    let classified = existing?.classified ?? false
    if (!classified && callId !== undefined) {
      const result = this.callResults.get(callId)
      if (result !== undefined) {
        background = confirmsBackgroundJob(result, row.id)
        classified = true
        // A classified result is never retained; the boolean is enough.
        this.callResults.delete(callId)
      }
    }
    if (!classified && kind === 'bash' && callId !== undefined) {
      this.linkPendingCall(callId, row.id)
    }
    this.meta.set(row.id, { kind, callId, background, classified })
  }

  /** Remember a pending bash call until its result releases the link. */
  private linkPendingCall(callId: string, jobId: string): void {
    let ids = this.callJobs.get(callId)
    if (ids === undefined) {
      ids = new Set()
      this.callJobs.set(callId, ids)
    }
    ids.add(jobId)
    while (this.callJobs.size > this.maxPendingCalls) {
      const oldest = this.callJobs.keys().next().value
      if (oldest === undefined) break
      this.callJobs.delete(oldest)
    }
  }

  /** Buffer a result only when it can still confirm a late registration. */
  private rememberPendingResult(callId: string, text: string): void {
    if (!mentionsBackgroundJobNotice(text)) return
    this.callResults.delete(callId)
    this.callResults.set(callId, text)
    while (this.callResults.size > this.maxPendingResults) {
      const oldest = this.callResults.keys().next().value
      if (oldest === undefined) break
      this.callResults.delete(oldest)
    }
  }

  private applyToolResult(data: unknown): void {
    const result = readToolResult(data)
    if (result === undefined) return
    const ids = this.callJobs.get(result.callId)
    if (ids === undefined) {
      this.rememberPendingResult(result.callId, result.text)
      return
    }
    // The call's jobs are classified by this single result; release both maps.
    this.callJobs.delete(result.callId)
    this.callResults.delete(result.callId)
    for (const id of ids) {
      const meta = this.meta.get(id)
      if (meta === undefined) continue
      meta.background = confirmsBackgroundJob(result.text, id)
      meta.classified = true
    }
  }
}
