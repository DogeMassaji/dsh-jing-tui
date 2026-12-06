import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionProjectionCacheLike } from './services.js'
import type { SessionQueryEngine } from './types.js'

export interface SessionRow {
  id: string
  cwd: string
  createdAt: number
  lastActiveAt: number
  live: boolean
  title?: string
}

export interface SessionFilter {
  cwd: string
  query?: string
}

export interface SessionBrowserOptions {
  query: SessionQueryEngine
  cwd: string
  /** Zero-I/O row metadata; the list degrades to headers when absent. */
  cache?: SessionProjectionCacheLike
  /** Newest rows kept for the current workspace. */
  maxSessions?: number
}

/**
 * Loads the current workspace's session corpus for `/resume`.
 *
 * One `listSessions()` read is the only I/O: every row's title and last
 * activity come from the persisted projection cache, so the list is complete
 * on the first emission and no background history read can compete with a
 * session switch. A missing cache or a stale record only costs a title.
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

  async load(): Promise<readonly SessionRow[]> {
    const generation = ++this.generation
    let records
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

    this.rows = records
      .filter((record) => record.header.origin !== 'subagent')
      .map((record) => this.rowOf(record))
      .filter((row) => row.cwd === this.options.cwd)
      .sort(compareRows)
      .slice(0, this.options.maxSessions ?? 200)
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

  private rowOf(record: { header: SessionHeader; live: boolean }): SessionRow {
    const header = record.header
    const values = this.readValues(header)
    const title = readTitle(values)
    const lastPromptAt = readLastPromptAt(values)
    const row: SessionRow = {
      id: String(header.id),
      cwd: header.cwd ?? this.options.cwd,
      createdAt: header.createdAt,
      lastActiveAt: Math.max(header.createdAt, lastPromptAt ?? 0),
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

  /**
   * Read this header's cached projection block. A missing service, an absent
   * record, or a malformed row all mean "no metadata", never a failed list.
   */
  private readValues(header: SessionHeader): Readonly<Record<string, unknown>> | undefined {
    const cache = this.options.cache
    if (cache === undefined) return undefined
    try {
      const block = cache.cachedSnapshot(header, ['title', 'sessionListMetadata'])
      return (block ?? cache.cachedPredecessorTitle(header))?.values
    } catch {
      return undefined
    }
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

/** Newest activity first; creation time and id keep ordering stable. */
function compareRows(left: SessionRow, right: SessionRow): number {
  if (left.lastActiveAt !== right.lastActiveAt) return right.lastActiveAt - left.lastActiveAt
  if (left.createdAt !== right.createdAt) return right.createdAt - left.createdAt
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function readTitle(values: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const value = values?.['title']
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : text
}

function readLastPromptAt(values: Readonly<Record<string, unknown>> | undefined): number | undefined {
  const metadata = values?.['sessionListMetadata']
  if (typeof metadata !== 'object' || metadata === null) return undefined
  const value = (metadata as { lastPromptAt?: unknown }).lastPromptAt
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Filter rows for the resume list: one workspace, then the search text. */
export function filterSessionRows(rows: readonly SessionRow[], filter: SessionFilter): SessionRow[] {
  const query = filter.query?.trim().toLocaleLowerCase() ?? ''
  return rows.filter((row) => {
    if (row.cwd !== filter.cwd) return false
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
