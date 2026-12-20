/**
 * Read side of the workspace view: the durable DSH workspace registry joined
 * with one session-corpus listing.
 *
 * The registry owns workspace identity, title, order and session accounting;
 * the corpus owns titles and timestamps. Keeping the join here means the dock
 * modal renders a plain {@link WorkspaceBoard} and a missing registry degrades
 * to the previous cwd-aggregated list instead of failing the tab.
 *
 * @module dsh/workspaces
 */
import type { SessionRecord } from '@deepseek-ai/dsh-session-query'
import type { SessionProjectionCacheLike, WorkspaceRegistryLike } from './services.js'
import { cachedTitleOf } from './session-browser.js'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'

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

export interface WorkspaceBoardOptions {
  registry?: WorkspaceRegistryLike
  query?: SessionQueryEngine
  cache?: SessionProjectionCacheLike
  currentSessionId?: string
  currentCwd: string
  /** Resolve cold-session activity once for every row in this load. */
  lastActivity?: (ids: readonly string[]) => Promise<ReadonlyMap<string, number>>
  /** Cancels the corpus listing and the registry lookup. */
  signal?: AbortSignal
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

/**
 * Load the workspace tab.
 *
 * Service failures propagate; a missing registry is not a failure and yields
 * the same read-only cwd grouping the tab had before the registry existed.
 */
export async function loadWorkspaceBoard(options: WorkspaceBoardOptions): Promise<WorkspaceBoard> {
  const records = options.query === undefined ? [] : await options.query.listSessions(options.signal)
  const byId = new Map<string, SessionRecord>()
  for (const record of records) byId.set(String(record.header.id), record)
  const currentSessionId = options.currentSessionId
  const currentRecord = currentSessionId === undefined ? undefined : byId.get(currentSessionId)
  // The session header keeps the original project; currentCwd is the fallback
  // for a draft that has no session yet.
  const cwd = currentRecord?.header.cwd ?? options.currentCwd
  const lastActivity = await resolveLastActivity(options, records)

  const registry = options.registry
  if (registry === undefined) {
    return fallbackBoard(records, { cwd, currentSessionId, cache: options.cache }, lastActivity)
  }

  const archived = new Set((registry.archivedSessionIds ?? []).map(String))
  const pinned = (registry.pinnedSessionIds ?? []).map(String)
  let currentWorkspaceId: string | undefined
  try {
    const resolved = await registry.resolveByPath(cwd)
    if (resolved !== undefined) currentWorkspaceId = String(resolved.id)
  } catch {
    // A directory that no longer canonicalizes cannot own a workspace.
    currentWorkspaceId = undefined
  }

  const byCwd = new Map<string, SessionRecord[]>()
  for (const record of records) {
    const path = record.header.cwd
    if (path === undefined || path === '') continue
    const group = byCwd.get(path)
    if (group === undefined) byCwd.set(path, [record])
    else group.push(record)
  }
  const context: JoinContext = {
    records,
    byId,
    byCwd,
    cache: options.cache,
    currentSessionId,
    archived,
    pinned,
    lastActivity,
  }
  const workspaces: WorkspaceRow[] = []
  const sessions = new Map<string, readonly WorkspaceSessionRow[]>()
  for (const entity of registry.list()) {
    const row: WorkspaceRow = {
      id: String(entity.id),
      path: entity.path,
      title: entity.title,
      sessionCount: 0,
      current: currentWorkspaceId === String(entity.id),
      synthetic: false,
    }
    const rows = joinWorkspaceSessions(entity, context)
    sessions.set(workspaceKey(row), rows)
    row.sessionCount = rows.filter((session) => !session.archived).length
    workspaces.push(row)
  }

  if (currentWorkspaceId === undefined) {
    const synthetic: WorkspaceRow = {
      path: cwd,
      title: workspaceName(cwd),
      sessionCount: 0,
      current: true,
      synthetic: true,
    }
    const rows = joinWorkspaceSessions({ path: cwd, sessionIds: [] }, context)
    sessions.set(workspaceKey(synthetic), rows)
    synthetic.sessionCount = rows.filter((session) => !session.archived).length
    workspaces.push(synthetic)
  }

  return { workspaces, sessions, managed: true }
}

interface JoinContext {
  records: readonly SessionRecord[]
  byId: ReadonlyMap<string, SessionRecord>
  byCwd: ReadonlyMap<string, readonly SessionRecord[]>
  cache?: SessionProjectionCacheLike
  currentSessionId?: string
  archived: ReadonlySet<string>
  pinned: readonly string[]
  lastActivity?: ReadonlyMap<string, number>
}

/**
 * One workspace's sessions: pinned first (registry pin order), then the
 * workspace's recorded order, then any cwd-matched session the registry has
 * not indexed yet, newest first. The live session is always included so the
 * right pane can never lose the row the user is sitting on.
 */
function joinWorkspaceSessions(
  entity: { path: string; sessionIds: readonly string[] },
  context: JoinContext,
): readonly WorkspaceSessionRow[] {
  const members = new Set<string>(entity.sessionIds.map(String))
  for (const record of context.byCwd.get(entity.path) ?? []) {
    if (record.header.origin === 'subagent') continue
    members.add(String(record.header.id))
  }
  const ordered: string[] = []
  const seen = new Set<string>()
  const push = (id: string): void => {
    const record = context.byId.get(id)
    if (record === undefined || record.header.origin === 'subagent') return
    if (!members.has(id) || seen.has(id)) return
    seen.add(id)
    ordered.push(id)
  }
  for (const id of context.pinned) push(id)
  for (const id of entity.sessionIds.map(String)) push(id)
  const extras = [...members]
    .filter((id) => !seen.has(id))
    .sort(
      (left, right) =>
        createdAtOf(context, right) - createdAtOf(context, left) || (left < right ? -1 : left > right ? 1 : 0),
    )
  for (const id of extras) push(id)

  // `push` only admits ids present in the corpus map.
  return ordered.map((id) => {
    const record = context.byId.get(id)
    if (record === undefined) throw new Error(`corpus missing session ${id}`)
    return sessionRow(record, id, context)
  })
}

function createdAtOf(context: JoinContext, id: string): number {
  return context.byId.get(id)?.header.createdAt ?? 0
}

function sessionRow(record: SessionRecord, id: string, context: JoinContext): WorkspaceSessionRow {
  const title = cachedTitleOf(context.cache, record.header)
  const lastActivityAt = context.lastActivity?.get(id)
  return {
    id,
    ...(title === undefined ? {} : { title }),
    createdAt: record.header.createdAt,
    ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
    current: context.currentSessionId === id,
    archived: context.archived.has(id),
    pinned: context.pinned.includes(id),
  }
}

interface FallbackOptions {
  cwd: string
  currentSessionId?: string
  cache?: SessionProjectionCacheLike
}

/** The pre-registry behaviour: one row per cwd, newest workspace first. */
function fallbackBoard(
  records: readonly SessionRecord[],
  options: FallbackOptions,
  lastActivity?: ReadonlyMap<string, number>,
): WorkspaceBoard {
  const groups = new Map<string, { latestAt: number; rows: WorkspaceSessionRow[] }>()
  for (const record of records) {
    const header = record.header
    if (header.origin === 'subagent') continue
    const path = header.cwd
    if (path === undefined || path === '') continue
    const id = String(header.id)
    const title = cachedTitleOf(options.cache, header)
    const lastActivityAt = lastActivity?.get(id)
    const row: WorkspaceSessionRow = {
      id,
      ...(title === undefined ? {} : { title }),
      createdAt: header.createdAt,
      ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
      current: options.currentSessionId === id,
      archived: false,
      pinned: false,
    }
    const group = groups.get(path)
    if (group === undefined) {
      groups.set(path, { latestAt: header.createdAt, rows: [row] })
    } else {
      group.rows.push(row)
      group.latestAt = Math.max(group.latestAt, header.createdAt)
    }
  }

  const workspaces: WorkspaceRow[] = []
  const sessions = new Map<string, readonly WorkspaceSessionRow[]>()
  const ordered = [...groups.entries()].sort(
    ([leftPath, left], [rightPath, right]) =>
      right.latestAt - left.latestAt || (leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0),
  )
  for (const [path, group] of ordered) {
    const row: WorkspaceRow = {
      path,
      title: workspaceName(path),
      sessionCount: group.rows.length,
      current: path === options.cwd,
      synthetic: false,
    }
    sessions.set(workspaceKey(row), group.rows)
    workspaces.push(row)
  }
  return { workspaces, sessions, managed: false }
}

/**
 * Activity resolution is best effort: a failing resolver only costs the time
 * label, never the board itself.
 */
async function resolveLastActivity(
  options: WorkspaceBoardOptions,
  records: readonly SessionRecord[],
): Promise<ReadonlyMap<string, number> | undefined> {
  if (options.lastActivity === undefined) return undefined
  try {
    return await options.lastActivity(
      records.filter((record) => record.header.origin !== 'subagent').map((record) => String(record.header.id)),
    )
  } catch {
    return undefined
  }
}
