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
import type {
  AgentTeamsLike,
  SessionProjectionCacheLike,
  SubagentDescendantLike,
  SubagentsLike,
  TeamTaskLike,
  WorkspaceRegistryLike,
} from './services.js'
import type { SessionQueryEngine } from './types.js'
import { loadWorkspaceBoard, type WorkspaceBoard } from './workspaces.js'

/** Tabs of the background view, in render order. */
export type BackgroundTab = 'workspace' | 'tasks' | 'subagents'

export const BACKGROUND_TABS: readonly BackgroundTab[] = ['workspace', 'tasks', 'subagents']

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
  | { readonly kind: 'workspace'; readonly board: WorkspaceBoard }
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
  /** Durable workspace registry; absent in a TUI-only composition without it. */
  workspaceRegistry?: WorkspaceRegistryLike
  /** Session on screen, marked in the workspace board. */
  currentSessionId?: string
  /** Directory used when there is no live session yet (draft). */
  currentCwd?: string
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
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        currentCwd: options.currentCwd ?? '',
      })
      return { kind: 'workspace', board }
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
