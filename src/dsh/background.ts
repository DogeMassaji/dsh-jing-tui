/**
 * Read-only data behind `/bg`, `/tasks` and `/subagents`.
 *
 * The three views share one dock modal; this module turns each host service
 * into detached summaries so the modal stays a pure renderer and every branch
 * is testable without a terminal, a live agent or a real service.
 *
 * @module dsh/background
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionRecord } from '@deepseek-ai/dsh-session-query'
import type {
  AgentTeamsLike,
  SessionProjectionCacheLike,
  SubagentDescendantLike,
  SubagentsLike,
  TeamTaskLike,
} from './services.js'
import { cachedTitleOf } from './session-browser.js'
import type { SessionQueryEngine } from './types.js'

/** Tabs of the background view, in render order. */
export type BackgroundTab = 'workspace' | 'tasks' | 'subagents'

export const BACKGROUND_TABS: readonly BackgroundTab[] = ['workspace', 'tasks', 'subagents']

/** One workspace row: a deduped `header.cwd` with its session summary. */
export interface WorkspaceSummary {
  cwd: string
  count: number
  /** Creation time of the newest session, used for ordering. */
  latestAt: number
  /** Title of the newest session; absent when the cache has none. */
  title?: string
}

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
  reason?: string
}

/**
 * One tab's read result. `unavailable` separates a composition without the
 * service (`service`) from a draft session that has nothing to read yet
 * (`noSession`); neither is an error.
 */
export type BackgroundData =
  | { readonly kind: 'workspace'; readonly items: readonly WorkspaceSummary[] }
  | { readonly kind: 'tasks'; readonly items: readonly TaskSummary[] }
  | { readonly kind: 'subagents'; readonly items: readonly SubagentSummary[] }
  | { readonly kind: 'unavailable'; readonly reason: 'service' | 'noSession' }

export interface BackgroundLoadOptions {
  tab: BackgroundTab
  query?: SessionQueryEngine
  cache?: SessionProjectionCacheLike
  agentTeams?: AgentTeamsLike
  subagents?: SubagentsLike
  /** Live agent for the Team task board. */
  agent?: Agent
  /** Root session id for the subagent catalog walk. */
  sessionId?: string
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
      const records = await options.query.listSessions(options.signal)
      return { kind: 'workspace', items: summarizeWorkspaces(records, options.cache) }
    }
    case 'tasks': {
      if (options.agentTeams === undefined) return { kind: 'unavailable', reason: 'service' }
      if (options.agent === undefined) return { kind: 'unavailable', reason: 'noSession' }
      return { kind: 'tasks', items: summarizeTasks(options.agentTeams.listTasks(options.agent)) }
    }
    case 'subagents': {
      if (options.subagents === undefined) return { kind: 'unavailable', reason: 'service' }
      if (options.sessionId === undefined) return { kind: 'unavailable', reason: 'noSession' }
      const rows = await options.subagents.listDescendants(options.sessionId, options.signal)
      return { kind: 'subagents', items: summarizeSubagents(rows) }
    }
  }
}

/**
 * Dedupe sessions by workspace, newest workspace first.
 *
 * Subagent sessions are not top-level history and are excluded, matching the
 * `/resume` list. A header without a cwd cannot be attributed to a workspace,
 * so it is skipped instead of being blamed on the current directory.
 *
 * @param records - one `listSessions()` read.
 * @param cache - persisted projection cache for the newest session's title.
 * @returns one summary per workspace, sorted by `latestAt` descending.
 */
export function summarizeWorkspaces(
  records: readonly SessionRecord[],
  cache?: SessionProjectionCacheLike,
): WorkspaceSummary[] {
  const byCwd = new Map<string, WorkspaceSummary>()
  for (const record of records) {
    const header = record.header
    if (header.origin === 'subagent') continue
    const cwd = header.cwd
    if (cwd === undefined || cwd === '') continue
    const title = cachedTitleOf(cache, header)
    const current = byCwd.get(cwd)
    if (current === undefined) {
      byCwd.set(cwd, {
        cwd,
        count: 1,
        latestAt: header.createdAt,
        ...(title === undefined ? {} : { title }),
      })
      continue
    }
    current.count += 1
    if (header.createdAt > current.latestAt) {
      current.latestAt = header.createdAt
      current.title = title
    }
  }
  return [...byCwd.values()].sort(
    (left, right) =>
      right.latestAt - left.latestAt || (left.cwd < right.cwd ? -1 : left.cwd > right.cwd ? 1 : 0),
  )
}

/** Keep only the fields the tasks tab renders. */
export function summarizeTasks(tasks: readonly TeamTaskLike[]): TaskSummary[] {
  return tasks.map((task) => ({ id: task.id, status: task.status, subject: task.subject }))
}

/** Keep the fields the subagents tab renders, diagnostics included. */
export function summarizeSubagents(rows: readonly SubagentDescendantLike[]): SubagentSummary[] {
  return rows.map((row) => {
    const summary: SubagentSummary = { kind: row.kind, id: row.id }
    if (row.path !== undefined) summary.path = row.path
    if (row.name !== undefined) summary.name = row.name
    if (row.label !== undefined) summary.label = row.label
    if (row.mode !== undefined) summary.mode = row.mode
    if (row.activity !== undefined) summary.activity = row.activity
    if (row.reason !== undefined) summary.reason = row.reason
    return summary
  })
}
