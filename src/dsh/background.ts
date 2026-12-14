/**
 * Read-only data behind `/bg`, `/jobs`, `/team` and `/subagents`.
 *
 * The four views share one dock modal; this module turns each host service
 * into detached summaries so the modal stays a pure renderer and every branch
 * is testable without a terminal, a live agent or a real service.
 *
 * @module dsh/background
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  AgentTeamsLike,
  JobLike,
  JobsLike,
  SessionProjectionCacheLike,
  SubagentDescendantLike,
  SubagentsLike,
  TeamTaskLike,
  WorkspaceRegistryLike,
} from './services.js'
import type { SessionRunState } from './session-status.js'
import type { SessionQueryEngine } from './types.js'
import { mergeJobRows, type JobHistoryRow, type JobSummary } from './job-history.js'
import { loadWorkspaceBoard, type WorkspaceBoard } from './workspaces.js'

export type { JobSummary } from './job-history.js'

/** Tabs of the background view, in render order. */
export type BackgroundTab = 'workspace' | 'jobs' | 'subagents' | 'team'

export const BACKGROUND_TABS: readonly BackgroundTab[] = ['workspace', 'jobs', 'subagents', 'team']

/** Cap concurrent cold observations so a large subagent tree cannot burst disk reads. */
const SUBAGENT_READ_CONCURRENCY = 4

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

export interface BackgroundLoadOptions {
  tab: BackgroundTab
  query?: SessionQueryEngine
  cache?: SessionProjectionCacheLike
  jobs?: JobsLike
  /**
   * Current session's durable job rows plus whether hydration finished. Read
   * per load so a modal refresh always sees the adapter's latest fold.
   * `isVisible` filters live foreground bash rows, which DSH registers and
   * removes around the tool call; absent for a live-only test double.
   */
  jobHistory?: () => {
    readonly rows: readonly JobHistoryRow[]
    readonly hydrated: boolean
    readonly isVisible?: (id: string) => boolean
  }
  agentTeams?: AgentTeamsLike
  subagents?: SubagentsLike
  /** Live agent for the Team task board. */
  agent?: Agent
  /** Root session id for the subagent catalog walk and the jobs roster. */
  sessionId?: string
  /** Durable workspace registry; absent in a TUI-only composition without it. */
  workspaceRegistry?: WorkspaceRegistryLike
  /** Session on screen, marked in the workspace board. */
  currentSessionId?: string
  /** Directory used when there is no live session yet (draft). */
  currentCwd?: string
  /** Per-modal cache so a refresh does not re-read every inactive child. */
  subagentOutcomeCache?: Map<string, 'completed' | 'failed' | 'none'>
  /** Resolve cold-session activity for the workspace board. */
  lastActivity?: (ids: readonly string[]) => Promise<ReadonlyMap<string, number>>
  signal?: AbortSignal
}

/**
 * Read one tab. Service failures propagate so the modal can show an error row
 * for that tab only; a missing service or a missing live object is reported as
 * `unavailable`, because it is an expected composition, not a failure.
 */
export async function loadBackgroundData(options: BackgroundLoadOptions): Promise<BackgroundData> {
  switch (options.tab) {
    case 'workspace': {
      if (options.query === undefined) return { kind: 'unavailable', reason: 'service' }
      const board = await loadWorkspaceBoard({
        ...(options.workspaceRegistry === undefined ? {} : { registry: options.workspaceRegistry }),
        query: options.query,
        ...(options.cache === undefined ? {} : { cache: options.cache }),
        ...(options.currentSessionId === undefined
          ? {}
          : { currentSessionId: options.currentSessionId }),
        ...(options.lastActivity === undefined ? {} : { lastActivity: options.lastActivity }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        currentCwd: options.currentCwd ?? '',
      })
      return { kind: 'workspace', board }
    }
    case 'jobs': {
      if (options.jobs === undefined) return { kind: 'unavailable', reason: 'service' }
      if (options.sessionId === undefined) return { kind: 'unavailable', reason: 'noSession' }
      const history = options.jobHistory?.()
      const live = options.jobs.list(options.sessionId)
      const isVisible = history?.isVisible
      const visibleLive = isVisible === undefined ? live : live.filter((job) => isVisible(job.id))
      return {
        kind: 'jobs',
        items: mergeJobRows(
          visibleLive,
          history?.rows ?? [],
          history?.hydrated ?? false,
        ),
      }
    }
    case 'team': {
      if (options.agentTeams === undefined) return { kind: 'unavailable', reason: 'service' }
      if (options.agent === undefined) return { kind: 'unavailable', reason: 'noSession' }
      return { kind: 'team', items: summarizeTasks(options.agentTeams.listTasks(options.agent)) }
    }
    case 'subagents': {
      if (options.subagents === undefined) return { kind: 'unavailable', reason: 'service' }
      if (options.sessionId === undefined) return { kind: 'unavailable', reason: 'noSession' }
      const rows = await options.subagents.listDescendants(options.sessionId, options.signal)
      const outcomes = await readSubagentOutcomes(
        rows,
        options.query,
        options.subagentOutcomeCache,
        options.signal,
      )
      return { kind: 'subagents', items: summarizeSubagents(rows, outcomes) }
    }
  }
}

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
 * are red; other states keep the empty status column. The `/bg` jobs tab uses
 * this mapping; the dock keeps only live rows, so it never renders a settled
 * job's dot.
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
 * `pending` / `in_progress` are yellow, and `failed` / `cancelled` are red;
 * `deleted` and unknown states keep the empty status column.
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

/**
 * Read the durable last-turn outcome for inactive children.
 *
 * `listDescendants()` only reports whether a child Session is resident; the
 * green / red dot needs the `subagentTiming` projection, which requires an
 * observation with `projectionMode: 'all'`. A running child is blinking yellow
 * regardless of its last turn, so it is skipped. Reads are bounded and
 * best-effort: an expected not-found / corrupt child keeps the empty status
 * column, while an abort or an unexpected error is rethrown so it is not
 * silently mistaken for "no result".
 */
async function readSubagentOutcomes(
  rows: readonly SubagentDescendantLike[],
  query: SessionQueryEngine | undefined,
  cache: Map<string, 'completed' | 'failed' | 'none'> | undefined,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, 'completed' | 'failed'>> {
  const outcomes = new Map<string, 'completed' | 'failed'>()
  if (query === undefined || typeof query.observeSession !== 'function') return outcomes
  const observe = query.observeSession.bind(query)
  for (const row of rows) {
    // A child that ran again has a new last turn; its cached result is stale.
    if (row.kind === 'child' && row.activity === 'running') cache?.delete(row.id)
  }
  const children = rows.filter(
    (row) => row.kind === 'child' && row.activity !== 'running',
  )
  for (let start = 0; start < children.length; start += SUBAGENT_READ_CONCURRENCY) {
    await Promise.all(children.slice(start, start + SUBAGENT_READ_CONCURRENCY).map(async (row) => {
      // Only a terminal one-shot child is safe to cache: a continuable child
      // can run and settle between two refreshes without ever being observed
      // as running, so its last-turn result must be re-read.
      const cacheable = row.mode === 'one-shot'
      const cached = cacheable ? cache?.get(row.id) : undefined
      if (cached === 'none') return
      if (cached !== undefined) {
        outcomes.set(row.id, cached)
        return
      }
      try {
        const observation = await observe(row.id as SessionId, {
          projectionMode: 'all',
          ...(signal === undefined ? {} : { signal }),
        })
        try {
          const timing = (observation.projections?.values as
            | Readonly<Record<string, unknown>>
            | undefined)?.subagentTiming as
            | { lastTurnCompleted?: boolean }
            | undefined
          if (timing?.lastTurnCompleted === undefined) {
            if (cacheable) cache?.set(row.id, 'none')
          } else {
            const outcome = timing.lastTurnCompleted ? 'completed' : 'failed'
            outcomes.set(row.id, outcome)
            if (cacheable) cache?.set(row.id, outcome)
          }
        } finally {
          observation[Symbol.dispose]()
        }
      } catch (error: unknown) {
        if (signal?.aborted === true || !isObservationFailure(error)) throw error
        // An unreadable child stays unmarked; the diagnostic row explains itself.
      }
    }))
  }
  return outcomes
}

/** Expected per-session observation failures keep the row blank instead of failing the tab. */
function isObservationFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && code.startsWith('SESSION_QUERY_')
}
