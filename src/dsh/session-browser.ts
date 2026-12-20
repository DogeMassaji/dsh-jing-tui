import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionProjectionCacheLike } from './services.js'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'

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

export interface SessionBrowserOptions {
  query: SessionQueryEngine
  cwd: string
  /** Zero-I/O row metadata; the list degrades to headers when absent. */
  cache?: SessionProjectionCacheLike
  /** Newest rows kept across all workspaces; unlimited when omitted. */
  maxSessions?: number
  /** Resolve cold-session activity once per load; absence leaves the field out. */
  lastActivity?: (ids: readonly string[]) => Promise<ReadonlyMap<string, number>>
}

/**
 * Loads the top-level session corpus for `/resume`.
 *
 * One `listSessions()` read is the only I/O: titles come from the persisted
 * projection cache, so the list is complete on the first emission and no
 * background history read can compete with a session switch. A missing cache
 * or a stale record only costs a title.
 *
 * The browser keeps every workspace; the caller projects the rows it wants
 * (the resume picker uses the in-memory visit order). Rows are ordered by
 * creation time: `lastPromptAt` would need the `sessionListMetadata`
 * projection, which only the web session controller registers (see
 * `docs/04-问题记录/缺陷记录.md` BUG-009).
 */
export class SessionBrowser {
  private readonly options: SessionBrowserOptions
  private rows: SessionRow[] = []
  private readonly titles = new Map<string, string>()
  private generation = 0
  private disposed = false
  private failed = false
  private errorText: string | undefined
  private readonly listeners = new Set<(rows: readonly SessionRow[]) => void>()

  constructor(options: SessionBrowserOptions) {
    this.options = options
  }

  get currentRows(): readonly SessionRow[] {
    return this.rows
  }

  get hasError(): boolean {
    return this.failed
  }

  get error(): string | undefined {
    return this.errorText
  }

  /** Observe every row emission. */
  subscribe(listener: (rows: readonly SessionRow[]) => void): () => void {
    this.listeners.add(listener)
    listener(this.rows)
    return () => this.listeners.delete(listener)
  }

  /** Follow the active session's workspace without discarding cached titles. */
  setCwd(cwd: string): void {
    this.options.cwd = cwd
  }

  async load(onlySessionIds?: readonly string[]): Promise<readonly SessionRow[]> {
    const generation = ++this.generation
    let records: Awaited<ReturnType<SessionQueryEngine['listSessions']>>
    try {
      records = await this.options.query.listSessions()
    } catch (error) {
      if (generation !== this.generation || this.disposed) return this.rows
      this.failed = true
      this.errorText = error instanceof Error ? error.message : String(error)
      this.rows = []
      this.emit()
      return this.rows
    }
    this.failed = false
    this.errorText = undefined
    if (generation !== this.generation || this.disposed) return this.rows

    const allowed = onlySessionIds === undefined ? undefined : new Set(onlySessionIds)
    const selected = records
      .filter((record) => record.header.origin !== 'subagent')
      .filter((record) => allowed === undefined || allowed.has(String(record.header.id)))
    const activity = await this.resolveLastActivity(selected)
    // The resolver may yield; a newer load or dispose wins over this emission.
    if (generation !== this.generation || this.disposed) return this.rows
    const rows = selected.map((record) => this.rowOf(record, activity?.get(String(record.header.id)))).sort(compareRows)
    this.rows = this.options.maxSessions === undefined ? rows : rows.slice(0, Math.max(0, this.options.maxSessions))
    this.emit()
    return this.rows
  }

  /** Apply a title event immediately so the list does not wait for a reload. */
  applyTitle(sessionId: string, title: string): void {
    this.titles.set(sessionId, title)
    let changed = false
    this.rows = this.rows.map((row) => {
      if (row.id !== sessionId || row.title === title) return row
      changed = true
      return { ...row, title }
    })
    if (changed) this.emit()
  }

  dispose(): void {
    this.disposed = true
    this.generation += 1
    this.titles.clear()
    this.listeners.clear()
  }

  private async resolveLastActivity(
    records: readonly { header: SessionHeader }[],
  ): Promise<ReadonlyMap<string, number> | undefined> {
    if (this.options.lastActivity === undefined) return undefined
    try {
      return await this.options.lastActivity(records.map((record) => String(record.header.id)))
    } catch {
      // A failing resolver only costs the optional activity field.
      return undefined
    }
  }

  private rowOf(record: { header: SessionHeader; live: boolean }, lastActivityAt?: number): SessionRow {
    const header = record.header
    const title = cachedTitleOf(this.options.cache, header)
    const row: SessionRow = {
      id: String(header.id),
      cwd: header.cwd ?? this.options.cwd,
      createdAt: header.createdAt,
      ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
      live: record.live,
      ...(title === undefined ? {} : { title }),
    }
    return this.applyCachedTitle(row)
  }

  /** The rename path wins over the (possibly older) cached title. */
  private applyCachedTitle(row: SessionRow): SessionRow {
    const title = this.titles.get(row.id)
    if (title === undefined || title === row.title) return row
    return { ...row, title }
  }

  private emit(): void {
    if (this.disposed) return
    for (const listener of this.listeners) {
      try {
        listener(this.rows)
      } catch {
        // Isolate observers.
      }
    }
  }
}

/** Newest first; the id keeps equal creation times stable. */
function compareRows(left: SessionRow, right: SessionRow): number {
  if (left.createdAt !== right.createdAt) return right.createdAt - left.createdAt
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

/**
 * Title text stored in the persisted projection cache for one header, or
 * `undefined` when the cache is missing, has no record, or the title is blank.
 *
 * Zero I/O: the cache only serves rows it already folded. A missing service, an
 * absent record, or a malformed row all mean "no metadata", never a failed
 * list; `/resume` and the `/bg` workspace tab share this exact read.
 */
export function cachedTitleOf(
  cache: SessionProjectionCacheLike | undefined,
  header: SessionHeader,
): string | undefined {
  if (cache === undefined) return undefined
  try {
    const block = cache.cachedSnapshot(header)
    return readTitle((block ?? cache.cachedPredecessorTitle(header))?.values)
  } catch {
    return undefined
  }
}

function readTitle(values: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const value = values?.title
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : text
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

export function workspaceLabel(cwd: string, home: string | undefined = process.env.HOME): string {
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
