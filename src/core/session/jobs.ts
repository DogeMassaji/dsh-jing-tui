/** Pure job history DTOs, visibility checks and live/history merge rules. */
import type { JobLike } from '../ports/services.js'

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

function mergeSummary(job: JobLike, prior: JobHistoryRow | undefined): JobSummary {
  const summary: JobSummary = {
    id: job.id,
    label: job.label,
    status: job.status,
  }
  if (job.progress !== undefined) summary.progress = job.progress
  if (job.detail !== undefined) summary.detail = job.detail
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
      const delta = (left.summary.startedAt ?? 0) - (right.summary.startedAt ?? 0)
      return delta === 0 ? left.index - right.index : delta
    }
    const delta =
      (right.summary.finishedAt ?? right.summary.startedAt ?? 0) -
      (left.summary.finishedAt ?? left.summary.startedAt ?? 0)
    return delta === 0 ? left.index - right.index : delta
  })
  return rows.map((row) => row.summary)
}
