/** Pure workspace board DTOs and naming/key rules. */

/** One workspace row of the left pane. */
export interface WorkspaceRow {
  /** Registry id; absent for the synthetic current-directory row. */
  id?: string
  path: string
  title: string
  /** Sessions shown as active (archived rows are excluded from the count). */
  sessionCount: number
  /** The workspace of the session currently on screen. */
  current: boolean
  /** An unregistered current directory kept visible for the live session. */
  synthetic: boolean
}

/** One session row of the right pane. */
export interface WorkspaceSessionRow {
  id: string
  title?: string
  createdAt: number
  /** Last observed or persisted activity; absent until a resolver fills it. */
  lastActivityAt?: number
  current: boolean
  archived: boolean
  pinned: boolean
}

/** Everything the workspace tab renders, loaded in one pass. */
export interface WorkspaceBoard {
  workspaces: readonly WorkspaceRow[]
  /** Sessions per workspace, keyed by {@link workspaceKey}; archived rows included. */
  sessions: ReadonlyMap<string, readonly WorkspaceSessionRow[]>
  /** False when the registry is absent and rows come from cwd aggregation. */
  managed: boolean
}

/** Stable map key for one workspace row. */
export function workspaceKey(row: Pick<WorkspaceRow, 'id' | 'path'>): string {
  return row.id === undefined ? `cwd:${row.path}` : `id:${row.id}`
}

/** Final path segment, or the path itself for a filesystem root. */
export function workspaceName(path: string): string {
  const parts = path.split('/').filter((part) => part !== '')
  return parts.at(-1) ?? path
}

/**
 * Dock workspace label: the registered title wins, then the path tail, then
 * `--` when the cwd is empty. The dock never shows a `~` path prefix.
 */
export function dockWorkspaceName(cwd: string, title?: string): string {
  const trimmed = title?.trim()
  if (trimmed !== undefined && trimmed !== '') return trimmed
  const name = workspaceName(cwd).trim()
  return name === '' ? '--' : name
}
