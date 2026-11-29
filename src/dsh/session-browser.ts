import type { SessionQueryEngine } from './types.js'
import { contentText } from './messages.js'

export type SessionScope = 'current-cwd' | 'all'

export interface SessionRow {
  id: string
  cwd: string
  createdAt: number
  lastActiveAt: number
  turns: number
  live: boolean
  enriched: boolean
  title?: string
  firstUserText?: string
  model?: string
}

export interface WorkspaceGroup {
  cwd: string
  label: string
  current: boolean
  sessions: readonly SessionRow[]
}

export interface SessionFilter {
  scope: SessionScope
  cwd: string
  query?: string
  currentSessionId?: string
}

export interface SessionBrowserOptions {
  query: SessionQueryEngine
  cwd: string
  /** Newest sessions kept in the list. */
  maxSessions?: number
  /** Concurrent history reads while enriching. */
  concurrency?: number
  now?: () => number
  onUpdate?: (rows: readonly SessionRow[]) => void
}

interface Enrichment {
  firstUserText?: string
  turns: number
  lastActiveAt: number
  model?: string
}

/**
 * Loads the session corpus for the Dock and `/resume`.
 *
 * The first emission contains headers only, so the list is usable before any
 * history reads finish. Titles are folded in one batch; first message, turns,
 * last activity and model are then enriched concurrently and emitted per row.
 * A failed row keeps its header and is marked enriched rather than failing the
 * whole list.
 */
export class SessionBrowser {
  private readonly options: SessionBrowserOptions
  private rows: SessionRow[] = []
  private readonly titles = new Map<string, string>()
  private readonly cache = new Map<string, Enrichment>()
  private generation = 0
  private disposed = false
  private failed = false
  private errorText: string | undefined
  private loading: Promise<void> = Promise.resolve()
  private readonly listeners = new Set<(rows: readonly SessionRow[]) => void>()

  constructor(options: SessionBrowserOptions) {
    this.options = options
  }

  get currentRows(): readonly SessionRow[] {
    return this.rows
  }

  /** Resolves once the in-flight enrichment pass settles. */
  get settled(): Promise<void> {
    return this.loading
  }

  get hasError(): boolean {
    return this.failed
  }

  get error(): string | undefined {
    return this.errorText
  }

  /** Observe every row emission (Dock and `/resume` share one corpus). */
  subscribe(listener: (rows: readonly SessionRow[]) => void): () => void {
    this.listeners.add(listener)
    listener(this.rows)
    return () => this.listeners.delete(listener)
  }

  /** Follow the active session's workspace without discarding cached rows. */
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

    const selected = records
      .filter((record) => record.header.origin !== 'subagent')
      .sort((a, b) => b.header.createdAt - a.header.createdAt)
      .slice(0, this.options.maxSessions ?? 200)

    this.rows = selected.map((record) => this.headerRow(record))
    this.emit()
    this.loading = this.enrich(generation, selected)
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
    this.cache.clear()
    this.listeners.clear()
  }

  private headerRow(record: {
    header: { id: string; cwd?: string; createdAt: number }
    live: boolean
  }): SessionRow {
    return this.applyCache({
      id: String(record.header.id),
      cwd: record.header.cwd ?? this.options.cwd,
      createdAt: record.header.createdAt,
      lastActiveAt: record.header.createdAt,
      turns: 0,
      live: record.live,
      enriched: false,
    })
  }

  private applyCache(row: SessionRow): SessionRow {
    const title = this.titles.get(row.id)
    const cached = this.cache.get(row.id)
    if (title === undefined && cached === undefined) return row
    return {
      ...row,
      ...(title === undefined ? {} : { title }),
      ...(cached ?? {}),
      enriched: cached !== undefined,
    }
  }

  private async enrich(
    generation: number,
    records: readonly {
      header: { id: string; createdAt: number }
      live: boolean
    }[],
  ): Promise<void> {
    const ids = records.map((record) => record.header.id)

    try {
      const titles = await this.options.query.readTitleSnapshots(ids as never)
      if (generation !== this.generation || this.disposed) return
      for (const result of titles) {
        if (result.status !== 'fulfilled' || result.value.title === undefined) continue
        this.titles.set(String(result.sessionId), result.value.title.title)
      }
      this.rows = this.rows.map((row) => this.applyCache(row))
      this.emit()
    } catch {
      // Titles are optional.
    }

    const concurrency = Math.max(1, this.options.concurrency ?? 4)
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (true) {
        if (generation !== this.generation || this.disposed) return
        const index = cursor
        cursor += 1
        const record = records[index]
        if (record === undefined) return
        const id = String(record.header.id)
        if (this.cache.has(id)) continue
        try {
          const snapshot = await this.options.query.readSession(record.header.id as never)
          if (generation !== this.generation || this.disposed) return
          const summary = summarizeEvents(snapshot.events as never)
          this.cache.set(id, {
            ...summary,
            lastActiveAt: Math.max(record.header.createdAt, summary.lastActiveAt),
          })
        } catch {
          if (generation !== this.generation || this.disposed) return
          // Keep the header row; an unreadable session must not block others.
          this.cache.set(id, { turns: 0, lastActiveAt: record.header.createdAt })
        }
        this.rows = this.rows.map((row) => (row.id === id ? this.applyCache(row) : row))
        this.emit()
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, records.length) }, () => worker()))
  }

  private emit(): void {
    if (this.disposed) return
    try {
      this.options.onUpdate?.(this.rows)
    } catch {
      // A broken consumer must not stop the corpus refresh.
    }
    for (const listener of this.listeners) {
      try {
        listener(this.rows)
      } catch {
        // Isolate observers.
      }
    }
  }
}

/** Fold the fields the workbench needs from a complete raw event log. */
export function summarizeEvents(
  events: readonly { type: string; time?: number; data?: unknown }[],
): Enrichment {
  let firstUserText: string | undefined
  let turns = 0
  let lastActiveAt = 0
  let model: string | undefined
  let fallbackLastActive = 0

  for (const event of events) {
    if (typeof event.time === 'number' && event.time > fallbackLastActive) fallbackLastActive = event.time
    switch (event.type) {
      case 'user/message': {
        const data = event.data as
          | {
              source?: { kind?: string }
              content?: readonly { type: string; text?: string }[]
            }
          | undefined
        if (data?.source?.kind !== 'user') break
        const text = contentText(data.content as never)
        if (text !== '' && firstUserText === undefined) {
          firstUserText = text
          lastActiveAt = Math.max(lastActiveAt, event.time ?? 0)
        }
        break
      }
      case 'turn/start':
        turns += 1
        lastActiveAt = Math.max(lastActiveAt, event.time ?? 0)
        break
      case 'turn/end':
        lastActiveAt = Math.max(lastActiveAt, event.time ?? 0)
        break
      case 'model/selection': {
        const data = event.data as { model?: string } | undefined
        if (data?.model !== undefined) model = data.model
        break
      }
      case 'request/header': {
        const data = event.data as { header?: { config?: { model?: string } } } | undefined
        if (data?.header?.config?.model !== undefined) model = data.header.config.model
        break
      }
      default:
        break
    }
  }

  return {
    ...(firstUserText === undefined ? {} : { firstUserText }),
    turns,
    lastActiveAt: Math.max(lastActiveAt, fallbackLastActive),
    ...(model === undefined ? {} : { model }),
  }
}

/** Filter rows for the resume list or the Dock tree. */
export function filterSessionRows(rows: readonly SessionRow[], filter: SessionFilter): SessionRow[] {
  const query = filter.query?.trim().toLocaleLowerCase() ?? ''
  return rows.filter((row) => {
    if (filter.scope === 'current-cwd' && row.cwd !== filter.cwd) return false
    if (query === '') return true
    const haystack = `${row.title ?? ''}\n${row.firstUserText ?? ''}\n${row.cwd}`.toLocaleLowerCase()
    return haystack.includes(query)
  })
}

/** Group rows into the Dock's workspace → session two-level tree. */
export function groupSessions(
  rows: readonly SessionRow[],
  currentCwd: string,
  home: string | undefined = process.env.HOME,
): WorkspaceGroup[] {
  const groups = new Map<string, SessionRow[]>()
  for (const row of rows) {
    const list = groups.get(row.cwd) ?? []
    list.push(row)
    groups.set(row.cwd, list)
  }
  return [...groups.entries()]
    .map(([cwd, sessions]) => ({
      cwd,
      label: workspaceLabel(cwd, home),
      current: cwd === currentCwd,
      // Order by creation time, not live activity: lastActiveAt is filled in by
      // async enrichment, so recency sorting made rows jump while the Dock was
      // being read. createdAt is fixed for the life of a session.
      sessions: [...sessions].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)),
    }))
    .sort((a, b) => {
      if (a.current !== b.current) return a.current ? -1 : 1
      return (
        (b.sessions[0]?.createdAt ?? 0) - (a.sessions[0]?.createdAt ?? 0) ||
        a.cwd.localeCompare(b.cwd)
      )
    })
}

export function workspaceLabel(cwd: string, home: string | undefined = process.env.HOME): string {
  if (home !== undefined && (cwd === home || cwd.startsWith(`${home}/`))) return `~${cwd.slice(home.length)}`
  return cwd
}

export function sessionLabel(row: SessionRow): string {
  for (const candidate of [row.title, row.firstUserText]) {
    if (candidate === undefined) continue
    const text = stripAnsi(candidate)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim()
    if (text !== '') return text
  }
  return row.id
}

function stripAnsi(value: string): string {
  return value.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/gu, '')
}
