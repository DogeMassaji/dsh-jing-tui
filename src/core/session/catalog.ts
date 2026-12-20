/** Pure session picker DTOs, ordering, filtering and labels. */

export interface SessionRow {
  id: string
  cwd: string
  createdAt: number
  /** Last observed or persisted activity; absent until a resolver fills it. */
  lastActivityAt?: number
  live: boolean
  title?: string
}

export interface SessionFilter {
  /** Restrict to one workspace; omitted matches every workspace. */
  cwd?: string
  query?: string
}

/** Newest first; the id keeps equal creation times stable. */
export function compareSessionRows(left: SessionRow, right: SessionRow): number {
  if (left.createdAt !== right.createdAt) return right.createdAt - left.createdAt
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

/** Project rows into the caller's visit order, with the current session first. */
export function orderByVisit(
  rows: readonly SessionRow[],
  visited: readonly string[],
  currentSessionId?: string,
): SessionRow[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const ordered: SessionRow[] = []
  const seen = new Set<string>()
  const push = (id: string | undefined): void => {
    if (id === undefined || seen.has(id)) return
    const row = byId.get(id)
    if (row === undefined) return
    seen.add(id)
    ordered.push(row)
  }
  push(currentSessionId)
  for (const id of visited) push(id)
  return ordered
}

/** Filter rows for a picker: an optional workspace, then the search text. */
export function filterSessionRows(rows: readonly SessionRow[], filter: SessionFilter): SessionRow[] {
  const query = filter.query?.trim().toLocaleLowerCase() ?? ''
  return rows.filter((row) => {
    if (filter.cwd !== undefined && row.cwd !== filter.cwd) return false
    if (query === '') return true
    const haystack = `${row.title ?? ''}\n${row.cwd}`.toLocaleLowerCase()
    return haystack.includes(query)
  })
}

export function workspaceLabel(cwd: string, home?: string): string {
  if (home !== undefined && (cwd === home || cwd.startsWith(`${home}/`))) return `~${cwd.slice(home.length)}`
  return cwd
}

/** Display text for a row; empty when the session has no title at all. */
export function sessionLabel(row: SessionRow): string {
  const candidate = row.title
  if (candidate === undefined) return ''
  return stripAnsi(candidate)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

function stripAnsi(value: string): string {
  return value.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/gu, '')
}
