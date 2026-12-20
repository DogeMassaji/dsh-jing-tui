/** Background/job DTOs shared between ports and pure session rules. */
import type { JobLike } from './services.js'

/** A durable job lifecycle state; `interrupted` is synthesized by the TUI. */
export type JobHistoryStatus = 'running' | 'completed' | 'killed' | 'failed'

/** One job row recovered from the session log. */
export interface JobHistoryRowLike {
  readonly id: string
  readonly owner: string
  readonly label: string
  readonly status: JobHistoryStatus
  readonly startedAt: number
  readonly finishedAt?: number
  readonly detail?: string
}

/** One background job row the jobs view renders. */
export interface JobSummaryLike {
  id: string
  label: string
  status: string
  progress?: string
  detail?: string
  startedAt?: number
  finishedAt?: number
}

export type { JobLike }
