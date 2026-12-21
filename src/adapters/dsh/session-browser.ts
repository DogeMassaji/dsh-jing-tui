import type { SessionHeaderLike, SessionProjectionCacheLike } from './services.js'
import type { SessionQueryEngineLike } from '../../core/ports/session.js'
import { compareSessionRows, type SessionRow } from '../../core/session/catalog.js'

export type { SessionFilter, SessionRow } from '../../core/session/catalog.js'
export { filterSessionRows, orderByVisit, sessionLabel, workspaceLabel } from '../../core/session/catalog.js'

/** Default bound for rename-title overrides cached between corpus loads. */
export const DEFAULT_MAX_CACHED_TITLES = 512

export interface SessionBrowserOptions {
  query: SessionQueryEngineLike
  cwd: string
  /** Zero-I/O row metadata; the list degrades to headers when absent. */
  cache?: SessionProjectionCacheLike
  /** Newest rows kept across all workspaces; unlimited when omitted. */
  maxSessions?: number
  /** Bounded LRU of title events kept before the next corpus reload. */
  maxCachedTitles?: number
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
 * projection, which only the web session controller registers, so jing-tui
 * falls back to `createdAt` for ordering and row timestamps.
 */
export class SessionBrowser {
  private readonly options: SessionBrowserOptions
  private readonly maxCachedTitles: number
  private rows: SessionRow[] = []
  private readonly titles = new Map<string, string>()
  private generation = 0
  private disposed = false
  private failed = false
  private errorText: string | undefined
  private readonly listeners = new Set<(rows: readonly SessionRow[]) => void>()

  constructor(options: SessionBrowserOptions) {
    this.options = options
    this.maxCachedTitles = Math.max(1, Math.floor(options.maxCachedTitles ?? DEFAULT_MAX_CACHED_TITLES))
  }

  /** Number of in-memory title overrides retained (diagnostic/test seam). */
  get cachedTitleCount(): number {
    return this.titles.size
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
    let records: Awaited<ReturnType<SessionQueryEngineLike['listSessions']>>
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
    const rows = selected
      .map((record) => this.rowOf(record, activity?.get(String(record.header.id))))
      .sort(compareSessionRows)
    this.rows = this.options.maxSessions === undefined ? rows : rows.slice(0, Math.max(0, this.options.maxSessions))
    this.emit()
    return this.rows
  }

  /** Apply a title event immediately so the list does not wait for a reload. */
  applyTitle(sessionId: string, title: string): void {
    this.titles.delete(sessionId)
    this.titles.set(sessionId, title)
    while (this.titles.size > this.maxCachedTitles) {
      const oldest = this.titles.keys().next().value
      if (oldest === undefined) break
      this.titles.delete(oldest)
    }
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
    records: readonly { header: SessionHeaderLike }[],
  ): Promise<ReadonlyMap<string, number> | undefined> {
    if (this.options.lastActivity === undefined) return undefined
    try {
      return await this.options.lastActivity(records.map((record) => String(record.header.id)))
    } catch {
      // A failing resolver only costs the optional activity field.
      return undefined
    }
  }

  private rowOf(record: { header: SessionHeaderLike; live?: boolean }, lastActivityAt?: number): SessionRow {
    const header = record.header
    const title = cachedTitleOf(this.options.cache, header)
    const row: SessionRow = {
      id: String(header.id),
      cwd: header.cwd ?? this.options.cwd,
      createdAt: header.createdAt,
      ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
      live: record.live === true,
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
  header: SessionHeaderLike,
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
