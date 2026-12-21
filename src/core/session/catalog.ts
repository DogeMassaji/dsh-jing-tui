/** Pure session picker DTOs, ordering, filtering and labels. */
import { sanitizeLine } from '../text/sanitize.js'
import { workspaceName } from './workspaces.js'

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

export interface ResumeOrderOptions {
  /** Workspace heading resolver; absent or blank falls back to the path tail. */
  readonly workspaceTitleOf?: (cwd: string) => string | undefined
}

/**
 * Fixed `/resume` order: workspace groups sorted by their displayed title
 * (case-insensitive, ties by exact cwd), sessions inside one workspace newest
 * first then by id. Membership is the visited history plus the current session;
 * unknown/duplicate ids are ignored.
 */
export function orderResumeRows(
  rows: readonly SessionRow[],
  visited: readonly string[],
  currentSessionId?: string,
  options: ResumeOrderOptions = {},
): SessionRow[] {
  const allowed = new Set<string>(visited)
  if (currentSessionId !== undefined) allowed.add(currentSessionId)
  const unique = new Map<string, SessionRow>()
  for (const row of rows) {
    if (!allowed.has(row.id) || unique.has(row.id)) continue
    unique.set(row.id, row)
  }
  const titleOf = (cwd: string): string => {
    let supplied: string | undefined
    try {
      supplied = options.workspaceTitleOf?.(cwd)
    } catch {
      supplied = undefined
    }
    if (supplied !== undefined) {
      const cleaned = sanitizeLine(supplied).trim()
      if (cleaned !== '') return cleaned
    }
    return sanitizeLine(workspaceName(cwd)).trim()
  }
  const groups = new Map<string, { cwd: string; title: string; rows: SessionRow[] }>()
  for (const row of unique.values()) {
    const existing = groups.get(row.cwd)
    if (existing === undefined) groups.set(row.cwd, { cwd: row.cwd, title: titleOf(row.cwd), rows: [row] })
    else existing.rows.push(row)
  }
  return [...groups.values()]
    .sort((left, right) => {
      const titleOrder = compareText(left.title, right.title)
      return titleOrder !== 0 ? titleOrder : compareText(left.cwd, right.cwd)
    })
    .flatMap((group) =>
      group.rows.sort((left, right) => {
        if (left.createdAt !== right.createdAt) return right.createdAt - left.createdAt
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
      }),
    )
}

function compareText(left: string, right: string): number {
  const loweredLeft = left.toLowerCase()
  const loweredRight = right.toLowerCase()
  if (loweredLeft < loweredRight) return -1
  if (loweredLeft > loweredRight) return 1
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

/**
 * Next session in the fixed `/resume` order: skips the current session and
 * wraps at both ends. Returns undefined when there is no other session.
 */
export function nextResumeSession(
  sessions: readonly SessionRow[],
  currentSessionId: string | undefined,
  direction: 1 | -1,
): SessionRow | undefined {
  const length = sessions.length
  if (length === 0) return undefined
  const currentIndex = currentSessionId === undefined ? -1 : sessions.findIndex((row) => row.id === currentSessionId)
  if (currentIndex < 0) {
    const candidate = direction > 0 ? sessions[0] : sessions[length - 1]
    return candidate?.id === currentSessionId ? undefined : candidate
  }
  for (let step = 1; step <= length; step += 1) {
    const index = (((currentIndex + direction * step) % length) + length) % length
    const candidate = sessions[index]
    if (candidate !== undefined && candidate.id !== currentSessionId) return candidate
  }
  return undefined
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
