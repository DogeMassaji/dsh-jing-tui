/**
 * Durable background-job history for the current session.
 *
 * DSH keeps jobs in a process-local registry: the owner's disposal drops every
 * record, and a resumed session never re-registers them. The append-only
 * session log still carries `job/registered` / `job/settled`, so this module
 * folds those events into plain rows and merges them with the live roster.
 * Every mapping is pure, so history and merge rules are testable without a
 * registry, a session or a terminal.
 *
 * @module dsh/job-history
 */
import type { SessionEvent } from './types.js'
import type { JobLike } from './services.js'

/** A durable job lifecycle state; `interrupted` is synthesized by the TUI. */
export type JobHistoryStatus = 'running' | 'completed' | 'killed' | 'failed'

/** One job row recovered from the session log. */
export interface JobHistoryRow {
  readonly id: string
  /** Original owner; copied fork history keeps the parent id and is filtered out. */
  readonly owner: string
  readonly label: string
  readonly status: JobHistoryStatus
  readonly startedAt: number
  readonly finishedAt?: number
  readonly detail?: string
}

/** One background job row the jobs view renders. */
export interface JobSummary {
  id: string
  label: string
  status: string
  progress?: string
  detail?: string
  /** Epoch milliseconds when the job registered; absent when the source lacks it. */
  startedAt?: number
  /** Epoch milliseconds when the job settled; absent while running. */
  finishedAt?: number
}

/** The live lifecycle states that still keep the owning session alive. */
export function isLiveJobStatus(status: string): boolean {
  return status === 'running' || status === 'stopping'
}

interface RegisteredData {
  readonly jobId: string
  readonly owner: string
  readonly label: string
  readonly startedAt: number
}

interface SettledData extends RegisteredData {
  readonly status: JobHistoryStatus
  readonly finishedAt: number
  readonly detail?: string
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
  return { jobId, owner, label, startedAt }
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
 */
export class JobHistory {
  private readonly sessionId: string
  private readonly byId = new Map<string, JobHistoryRow>()

  constructor(sessionId: string) {
    this.sessionId = sessionId
  }

  /** Fold a batch; transcript and job folds are independent. */
  apply(events: Iterable<SessionEvent>): void {
    for (const raw of events) {
      // The session event map is not augmented with the jobs package here, so
      // read the two log-only types structurally, as the preset selector does.
      const event = raw as JobEventLike
      if (event.type === 'job/registered') this.register(readRegistered(event.data))
      else if (event.type === 'job/settled') this.settle(readSettled(event.data))
    }
  }

  /** Rows in registration order; callers sort through {@link mergeJobRows}. */
  get rows(): readonly JobHistoryRow[] {
    return [...this.byId.values()]
  }

  private register(data: RegisteredData | undefined): void {
    if (data === undefined || data.owner !== this.sessionId) return
    this.byId.set(data.jobId, {
      id: data.jobId,
      owner: data.owner,
      label: data.label,
      status: 'running',
      startedAt: data.startedAt,
    })
  }

  private settle(data: SettledData | undefined): void {
    if (data === undefined || data.owner !== this.sessionId) return
    this.byId.set(data.jobId, {
      id: data.jobId,
      owner: data.owner,
      label: data.label,
      status: data.status,
      startedAt: data.startedAt,
      finishedAt: data.finishedAt,
      ...(data.detail === undefined ? {} : { detail: data.detail }),
    })
  }
}

function mergeSummary(job: JobLike, prior: JobHistoryRow | undefined): JobSummary {
  const summary: JobSummary = {
    id: job.id,
    label: job.label,
    status: job.status,
  }
  if (job.progress !== undefined) summary.progress = job.progress
  const detail = job.detail ?? prior?.detail
  if (detail !== undefined) summary.detail = detail
  const startedAt = job.startedAt ?? prior?.startedAt
  if (startedAt !== undefined) summary.startedAt = startedAt
  const finishedAt = job.finishedAt ?? prior?.finishedAt
  if (finishedAt !== undefined) summary.finishedAt = finishedAt
  return summary
}

function historySummary(row: JobHistoryRow, hydrated: boolean): JobSummary {
  const status = row.status === 'running' && hydrated ? 'interrupted' : row.status
  const summary: JobSummary = {
    id: row.id,
    label: row.label,
    status,
  }
  if (row.detail !== undefined) summary.detail = row.detail
  summary.startedAt = row.startedAt
  if (row.finishedAt !== undefined) summary.finishedAt = row.finishedAt
  return summary
}

/**
 * Merge the live registry with durable history.
 *
 * Live rows win for an id: they carry the authoritative status, progress and
 * detail while the owner is alive. History only fills rows the registry has
 * already dropped. Once hydration is complete, a history-only `running` row
 * can no longer have a live producer (the process that registered it is gone),
 * so it becomes the synthetic `interrupted` state instead of pretending to run.
 *
 * Live rows lead in start order; settled rows follow newest-first. Ties keep
 * the input order, so a snapshot renders deterministically. No row is dropped.
 */
export function mergeJobRows(
  live: readonly JobLike[],
  history: readonly JobHistoryRow[],
  hydrated: boolean,
): JobSummary[] {
  const historyById = new Map(history.map((row) => [row.id, row]))
  const rows: Array<{ summary: JobSummary; live: boolean; index: number }> = []
  const seen = new Set<string>()
  let index = 0
  for (const job of live) {
    seen.add(job.id)
    rows.push({
      summary: mergeSummary(job, historyById.get(job.id)),
      live: isLiveJobStatus(job.status),
      index,
    })
    index += 1
  }
  for (const row of history) {
    if (seen.has(row.id)) continue
    const summary = historySummary(row, hydrated)
    rows.push({ summary, live: isLiveJobStatus(summary.status), index })
    index += 1
  }
  rows.sort((left, right) => {
    if (left.live !== right.live) return left.live ? -1 : 1
    if (left.live) {
      const delta =
        (left.summary.startedAt ?? 0) - (right.summary.startedAt ?? 0)
      return delta === 0 ? left.index - right.index : delta
    }
    const delta =
      (right.summary.finishedAt ?? right.summary.startedAt ?? 0)
      - (left.summary.finishedAt ?? left.summary.startedAt ?? 0)
    return delta === 0 ? left.index - right.index : delta
  })
  return rows.map((row) => row.summary)
}
