/**
 * Read-only data behind `/bg`, `/jobs`, `/team` and `/subagents`.
 *
 * @module dsh/background
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { type JobHistoryRow, mergeJobRows } from '../../core/session/jobs.js'
import type {
  AgentTeamsLike,
  JobsLike,
  SessionProjectionCacheLike,
  SubagentDescendantLike,
  SubagentsLike,
  WorkspaceRegistryLike,
} from './services.js'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { loadWorkspaceBoard } from './workspace.js'
import { type BackgroundData, type BackgroundTab, summarizeSubagents, summarizeTasks } from '../../core/session/background.js'

export type { JobSummary } from '../../core/session/jobs.js'
export type { BackgroundData, BackgroundTab, SubagentSummary, TaskSummary } from '../../core/session/background.js'
export { BACKGROUND_TABS, jobRunState, summarizeJobs, summarizeSubagents, summarizeTasks, taskRunState } from '../../core/session/background.js'

/** Cap concurrent cold observations so a large subagent tree cannot burst disk reads. */
const SUBAGENT_READ_CONCURRENCY = 4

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
        ...(options.currentSessionId === undefined ? {} : { currentSessionId: options.currentSessionId }),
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
        items: mergeJobRows(visibleLive, history?.rows ?? [], history?.hydrated ?? false),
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
      const outcomes = await readSubagentOutcomes(rows, options.query, options.subagentOutcomeCache, options.signal)
      return { kind: 'subagents', items: summarizeSubagents(rows, outcomes) }
    }
  }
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
  const children = rows.filter((row) => row.kind === 'child' && row.activity !== 'running')
  for (let start = 0; start < children.length; start += SUBAGENT_READ_CONCURRENCY) {
    await Promise.all(
      children.slice(start, start + SUBAGENT_READ_CONCURRENCY).map(async (row) => {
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
            const timing = (observation.projections?.values as Readonly<Record<string, unknown>> | undefined)
              ?.subagentTiming as { lastTurnCompleted?: boolean } | undefined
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
      }),
    )
  }
  return outcomes
}

/** Expected per-session observation failures keep the row blank instead of failing the tab. */
function isObservationFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && code.startsWith('SESSION_QUERY_')
}
