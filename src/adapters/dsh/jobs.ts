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

/**
 * `dsh-tool-bash` exposes the job id only when the command stays background:
 * `started background job <id>` or `moved to background job <id>`. A
 * foreground call returns its command output and never mentions the id.
 */
function confirmsBackgroundJob(text: string, jobId: string): boolean {
  return text.includes(`started background job ${jobId}`) || text.includes(`moved to background job ${jobId}`)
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
  /** Tool result text by call id, kept for registrations that arrive late. */
  private readonly callResults = new Map<string, string>()
  /** Job ids created by each tool call. */
  private readonly callJobs = new Map<string, Set<string>>()

  constructor(sessionId: string) {
    this.sessionId = sessionId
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
    const result = callId === undefined ? undefined : this.callResults.get(callId)
    const background = result !== undefined ? confirmsBackgroundJob(result, row.id) : (existing?.background ?? false)
    this.meta.set(row.id, { kind, callId, background })
    if (callId !== undefined) {
      let ids = this.callJobs.get(callId)
      if (ids === undefined) {
        ids = new Set()
        this.callJobs.set(callId, ids)
      }
      ids.add(row.id)
    }
  }

  private applyToolResult(data: unknown): void {
    const result = readToolResult(data)
    if (result === undefined) return
    this.callResults.set(result.callId, result.text)
    const ids = this.callJobs.get(result.callId)
    if (ids === undefined) return
    for (const id of ids) {
      const meta = this.meta.get(id)
      if (meta === undefined) continue
      meta.background = confirmsBackgroundJob(result.text, id)
    }
  }
}

