/** Background view DTOs and pure summaries/dot mappings. */
import type { JobSummary } from './jobs.js'
import type { WorkspaceBoard } from './workspaces.js'
import type { JobLike, SubagentDescendantLike, TeamTaskLike } from '../ports/services.js'
import type { SessionRunState } from './status.js'

export type { JobSummary } from './jobs.js'

/** Tabs of the background view, in render order. */
export type BackgroundTab = 'workspace' | 'jobs' | 'subagents' | 'team'

export const BACKGROUND_TABS: readonly BackgroundTab[] = ['workspace', 'jobs', 'subagents', 'team']

/** One Team task row. */
export interface TaskSummary {
  id: string
  status: string
  subject: string
}

/** One recursive subagent row; a diagnostic row carries `reason` instead. */
export interface SubagentSummary {
  kind: 'child' | 'diagnostic'
  id: string
  parentId?: string
  depth?: number
  path?: string
  name?: string
  label?: string
  mode?: string
  activity?: 'running' | 'inactive'
  /** Last closed turn for an inactive child; absent when it never closed one. */
  outcome?: 'completed' | 'failed'
  reason?: string
}

/**
 * One tab's read result. `unavailable` separates a composition without the
 * service (`service`) from a draft session that has nothing to read yet
 * (`noSession`); neither is an error.
 */
export type BackgroundData =
  | { readonly kind: 'workspace'; readonly board: WorkspaceBoard }
  | { readonly kind: 'jobs'; readonly items: readonly JobSummary[] }
  | { readonly kind: 'team'; readonly items: readonly TaskSummary[] }
  | { readonly kind: 'subagents'; readonly items: readonly SubagentSummary[] }
  | { readonly kind: 'unavailable'; readonly reason: 'service' | 'noSession' }

/** Keep only the fields the jobs tab renders. */
export function summarizeJobs(jobs: readonly JobLike[]): JobSummary[] {
  return jobs.map((job) => {
    const summary: JobSummary = {
      id: job.id,
      label: job.label,
      status: job.status,
    }
    if (job.progress !== undefined) summary.progress = job.progress
    if (job.detail !== undefined) summary.detail = job.detail
    if (job.startedAt !== undefined) summary.startedAt = job.startedAt
    if (job.finishedAt !== undefined) summary.finishedAt = job.finishedAt
    return summary
  })
}

/** Keep only the fields the team tab renders. */
export function summarizeTasks(tasks: readonly TeamTaskLike[]): TaskSummary[] {
  return tasks.map((task) => ({ id: task.id, status: task.status, subject: task.subject }))
}

/**
 * Background job lifecycle to the shared dot state. `completed` is green,
 * `running` / `stopping` are yellow, and `failed` / `killed` / `interrupted`
 * are red; other states keep the empty status column.
 */
export function jobRunState(status: string): SessionRunState | undefined {
  switch (status) {
    case 'completed':
      return 'completed'
    case 'running':
    case 'stopping':
      return 'running'
    case 'failed':
    case 'killed':
    case 'interrupted':
      return 'failed'
    default:
      return undefined
  }
}

/**
 * Team task lifecycle to the shared dot state. `completed` is green,
 * `pending` / `in_progress` are yellow, and `failed` / `cancelled` are red.
 */
export function taskRunState(status: string): SessionRunState | 'pending' | undefined {
  switch (status) {
    case 'completed':
      return 'completed'
    case 'pending':
      return 'pending'
    case 'in_progress':
      return 'running'
    case 'failed':
    case 'cancelled':
      return 'failed'
    default:
      return undefined
  }
}

/** Keep the fields the subagents tab renders, diagnostics included. */
export function summarizeSubagents(
  rows: readonly SubagentDescendantLike[],
  outcomes?: ReadonlyMap<string, 'completed' | 'failed'>,
): SubagentSummary[] {
  return rows.map((row) => {
    const summary: SubagentSummary = { kind: row.kind, id: row.id }
    if (row.parentId !== undefined) summary.parentId = row.parentId
    if (row.depth !== undefined) summary.depth = row.depth
    if (row.path !== undefined) summary.path = row.path
    if (row.name !== undefined) summary.name = row.name
    if (row.label !== undefined) summary.label = row.label
    if (row.mode !== undefined) summary.mode = row.mode
    if (row.activity !== undefined) summary.activity = row.activity
    const outcome = row.kind === 'child' ? outcomes?.get(row.id) : undefined
    if (outcome !== undefined) summary.outcome = outcome
    if (row.reason !== undefined) summary.reason = row.reason
    return summary
  })
}
