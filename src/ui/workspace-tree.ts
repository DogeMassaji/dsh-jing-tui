/**
 * Pure projection from the workspace board to the flat rows the dock renders.
 *
 * The modal owns expansion, cursor and query state; this module only decides
 * which rows exist for one combination of them, so folding, filtering and the
 * archived switch stay testable without a terminal or live DSH services.
 *
 * @module ui/workspace-tree
 */
import {
  type WorkspaceBoard,
  type WorkspaceRow,
  type WorkspaceSessionRow,
  workspaceKey,
} from '../core/session/workspaces.js'

/** One workspace parent row. */
export interface WorkspaceTreeWorkspaceRow {
  readonly kind: 'workspace'
  readonly id: string
  readonly key: string
  readonly depth: 0
  readonly workspace: WorkspaceRow
  /** False when the workspace has no visible session and cannot expand. */
  readonly foldable: boolean
  readonly expanded: boolean
}

/** One session child row under its workspace. */
export interface WorkspaceTreeSessionRow {
  readonly kind: 'session'
  readonly id: string
  readonly depth: 1
  readonly workspace: WorkspaceRow
  readonly session: WorkspaceSessionRow
}

/** One selectable paging row after a capped workspace session list. */
export interface WorkspaceTreeShowMoreRow {
  readonly kind: 'showMore'
  readonly id: string
  readonly key: string
  readonly depth: 1
  readonly workspace: WorkspaceRow
  readonly remaining: number
}

export type WorkspaceTreeRow = WorkspaceTreeWorkspaceRow | WorkspaceTreeSessionRow | WorkspaceTreeShowMoreRow

/** Sessions shown per expanded workspace before the Show more row appears. */
export const DEFAULT_WORKSPACE_SESSION_LIMIT = 20
/** Sessions revealed per Show more activation. */
export const WORKSPACE_SESSION_PAGE_SIZE = 10

export interface WorkspaceTreeOptions {
  /** Workspace keys whose sessions are shown in the normal (unfiltered) view. */
  expanded: ReadonlySet<string>
  /** Case-insensitive filter over session titles only. */
  query: string
  showArchived: boolean
  /** Per-workspace visible session cap; absent workspaces use the default. */
  sessionLimits?: ReadonlyMap<string, number>
}

/** Stable row id for one workspace; survives reloads and session reordering. */
export function workspaceTreeNodeId(key: string): string {
  return `workspace:${key}`
}

/** Stable row id for one session; a session belongs to one workspace. */
export function sessionTreeNodeId(id: string): string {
  return `session:${id}`
}

/** Stable row id for one workspace's paging row. */
export function workspaceMoreNodeId(key: string): string {
  return `workspace-more:${key}`
}

/**
 * Build the visible rows.
 *
 * Normal view: every workspace is a parent row; only expanded workspaces emit
 * their visible sessions. Search view matches session titles only: a hit keeps
 * its parent as a non-foldable header and emits the matching session children;
 * workspace titles and paths never match.
 */
export function buildWorkspaceTree(
  board: WorkspaceBoard | undefined,
  options: WorkspaceTreeOptions,
): WorkspaceTreeRow[] {
  if (board === undefined) return []
  const query = options.query.trim().toLocaleLowerCase()
  const searching = query !== ''
  const rows: WorkspaceTreeRow[] = []

  for (const workspace of board.workspaces) {
    const key = workspaceKey(workspace)
    const sessions = board.sessions.get(key) ?? []
    const visible = options.showArchived ? sessions : sessions.filter((session) => !session.archived)

    if (!board.managed) {
      // A read-only board has no session rows and no session actions; search
      // still keys on session titles so workspace names/paths never match.
      if (searching && !visible.some((session) => matchesSession(session, query))) continue
      rows.push(workspaceRow(workspace, key, false, false))
      continue
    }

    if (searching) {
      const hits = visible.filter((session) => matchesSession(session, query))
      if (hits.length === 0) continue
      rows.push(workspaceRow(workspace, key, false, false))
      for (const session of hits) rows.push(sessionRow(workspace, session))
      continue
    }

    const foldable = visible.length > 0
    const expanded = foldable && options.expanded.has(key)
    rows.push(workspaceRow(workspace, key, foldable, expanded))
    if (expanded) {
      const limit = workspaceSessionLimit(options, key)
      const shown = visible.slice(0, limit)
      for (const session of shown) rows.push(sessionRow(workspace, session))
      if (visible.length > shown.length) {
        rows.push(showMoreRow(workspace, key, visible.length - shown.length))
      }
    }
  }

  return rows
}

function workspaceRow(
  workspace: WorkspaceRow,
  key: string,
  foldable: boolean,
  expanded: boolean,
): WorkspaceTreeWorkspaceRow {
  return {
    kind: 'workspace',
    id: workspaceTreeNodeId(key),
    key,
    depth: 0,
    workspace,
    foldable,
    expanded,
  }
}

function sessionRow(workspace: WorkspaceRow, session: WorkspaceSessionRow): WorkspaceTreeSessionRow {
  return {
    kind: 'session',
    id: sessionTreeNodeId(session.id),
    depth: 1,
    workspace,
    session,
  }
}

function showMoreRow(workspace: WorkspaceRow, key: string, remaining: number): WorkspaceTreeShowMoreRow {
  return {
    kind: 'showMore',
    id: workspaceMoreNodeId(key),
    key,
    depth: 1,
    workspace,
    remaining,
  }
}

function workspaceSessionLimit(options: WorkspaceTreeOptions, key: string): number {
  const limit = options.sessionLimits?.get(key)
  if (limit === undefined) return DEFAULT_WORKSPACE_SESSION_LIMIT
  return Math.max(1, Math.floor(limit))
}

function matchesSession(session: WorkspaceSessionRow, query: string): boolean {
  return (session.title ?? '').toLocaleLowerCase().includes(query)
}
