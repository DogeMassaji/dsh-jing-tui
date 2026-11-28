import type { SessionQueryEngine, TodoItem } from './types.js'
import type { JobsLike, JobViewLike, SubagentsLike } from './services.js'
import type { SessionBrowser, WorkspaceGroup } from './session-browser.js'
import { groupSessions, SessionBrowser as Browser } from './session-browser.js'

export type DockPanel = 'workspace' | 'subagents' | 'jobs' | 'todo'

const EMPTY_TODOS: readonly TodoItem[] = []

export type SubagentStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'inactive'

export interface SubagentRow {
  id: string
  label: string
  depth: number
  path?: string
  status: SubagentStatus
  startedAt: number
  durationMs: number
  lastEvent?: string
}

export interface JobRow {
  id: string
  kind: string
  label: string
  status: JobViewLike['status']
  startedAt: number
  durationMs: number
  progress?: string
  detail?: string
}

export interface DockAvailability {
  sessions: boolean
  subagents: boolean
  jobs: boolean
  todo: boolean
}

export interface DockData {
  workspaces: readonly WorkspaceGroup[]
  subagents: readonly SubagentRow[]
  jobs: readonly JobRow[]
  todos: readonly TodoItem[]
  todosUpdatedAt?: number
  availability: DockAvailability
}

export interface DockControllerOptions {
  cwd: string
  rootSessionId?: string
  sessionQuery?: SessionQueryEngine
  subagents?: SubagentsLike
  jobs?: JobsLike
  now?: () => number
  onUpdate?: (data: DockData) => void
}

interface SubagentCacheEntry {
  status: SubagentStatus
  lastEvent?: string
  endedAt?: number
}

/**
 * Aggregates the four Dock surfaces from DSH services.
 *
 * Sessions come from the shared SessionBrowser, subagents from the recursive
 * catalog (plus a cached tail read for status / recent event), jobs from the
 * job registry, and TODO items from the root transcript fold. Every source is
 * optional: a missing service yields an empty, diagnosable panel instead of
 * failing the whole Dock.
 */
export class DockController {
  readonly browser: SessionBrowser | undefined
  private readonly options: DockControllerOptions
  private todos: readonly TodoItem[] = EMPTY_TODOS
  private todosUpdatedAt: number | undefined
  private data: DockData
  private readonly subagentCache = new Map<string, SubagentCacheEntry>()
  private disposing = false
  private activeRefresh: Promise<void> | undefined
  private subagentsReady = false
  private jobsReady = false
  private rootGeneration = 0

  constructor(options: DockControllerOptions) {
    this.options = options
    this.subagentsReady = options.subagents !== undefined
    this.jobsReady = options.jobs !== undefined
    this.browser =
      options.sessionQuery === undefined
        ? undefined
        : new Browser({
            query: options.sessionQuery,
            cwd: options.cwd,
            onUpdate: () => {
              this.rebuild()
              this.emit()
            },
          })
    this.data = this.build()
  }

  get current(): DockData {
    return this.data
  }

  setTodos(todos: readonly TodoItem[] | undefined, updatedAt?: number): void {
    const next = todos ?? EMPTY_TODOS
    if (next === this.todos && updatedAt === this.todosUpdatedAt) return
    this.todos = next
    this.todosUpdatedAt = updatedAt
    this.rebuild()
    this.emit()
  }

  setRootSession(rootSessionId: string | undefined, cwd = this.options.cwd): void {
    if (this.options.rootSessionId === rootSessionId && this.options.cwd === cwd) return
    this.options.rootSessionId = rootSessionId
    this.options.cwd = cwd
    this.rootGeneration += 1
    this.browser?.setCwd(cwd)
    this.subagentCache.clear()
    this.subagents = []
    this.jobs = []
    this.subagentsReady = this.options.subagents !== undefined
    this.jobsReady = this.options.jobs !== undefined
    // Abandon any in-flight refresh for the previous root; its generation
    // check prevents it from publishing stale rows.
    this.activeRefresh = undefined
    this.rebuild()
    this.emit()
    void this.refreshActivity()
  }

  applyTitle(sessionId: string, title: string): void {
    this.browser?.applyTitle(sessionId, title)
  }

  async refreshSessions(): Promise<void> {
    await this.browser?.load()
    this.rebuild()
    this.emit()
  }

  async refreshActivity(): Promise<void> {
    if (this.activeRefresh !== undefined) return this.activeRefresh
    const generation = this.rootGeneration
    const task = this.refreshActivityInner(generation).finally(() => {
      if (this.activeRefresh === task) this.activeRefresh = undefined
    })
    this.activeRefresh = task
    return task
  }

  async refreshAll(): Promise<void> {
    await Promise.all([this.refreshSessions(), this.refreshActivity()])
  }

  dispose(): void {
    this.disposing = true
    this.browser?.dispose()
    this.subagentCache.clear()
  }

  private async refreshActivityInner(generation: number): Promise<void> {
    const [subagents, jobs] = await Promise.all([
      this.loadSubagents(generation),
      this.loadJobs(generation),
    ])
    if (this.disposing || generation !== this.rootGeneration) return
    this.subagents = subagents
    this.jobs = jobs
    this.rebuild()
    this.emit()
  }

  private subagents: readonly SubagentRow[] = []
  private jobs: readonly JobRow[] = []

  private async loadSubagents(generation: number): Promise<readonly SubagentRow[]> {
    const service = this.options.subagents
    const root = this.options.rootSessionId
    if (service === undefined || root === undefined) return []
    let entries
    try {
      entries = await service.listDescendants(root)
      if (generation === this.rootGeneration) this.subagentsReady = true
    } catch {
      if (generation === this.rootGeneration) this.subagentsReady = false
      return []
    }
    const now = this.options.now?.() ?? Date.now()
    const children = entries.flatMap((entry) => (entry.kind === 'child' ? [entry] : []))
    const rows = await Promise.all(
      children.map(async (entry): Promise<SubagentRow> => {
        const cached = this.subagentCache.get(entry.id)
        const running = entry.activity === 'running'
        let status: SubagentStatus = running ? 'running' : (cached?.status ?? 'inactive')
        let lastEvent = cached?.lastEvent
        let endedAt = cached?.endedAt

        if (running || cached === undefined) {
          const tail = await this.readTail(entry.id)
          if (tail !== undefined) {
            status = running ? 'running' : tail.status
            lastEvent = tail.lastEvent ?? lastEvent
            endedAt = tail.endedAt
          }
        }
        this.subagentCache.set(entry.id, {
          status,
          ...(lastEvent === undefined ? {} : { lastEvent }),
          ...(endedAt === undefined ? {} : { endedAt }),
        })

        const startedAt = entry.createdAt ?? now
        return {
          id: entry.id,
          label: entry.path ?? entry.label ?? entry.id.slice(0, 8),
          depth: entry.depth,
          ...(entry.path === undefined ? {} : { path: entry.path }),
          status,
          startedAt,
          durationMs: Math.max(0, (status === 'running' ? now : (endedAt ?? startedAt)) - startedAt),
          ...(lastEvent === undefined ? {} : { lastEvent }),
        }
      }),
    )
    return rows.sort((a, b) => a.startedAt - b.startedAt)
  }

  private async readTail(
    sessionId: string,
  ): Promise<{ status: SubagentStatus; lastEvent?: string; endedAt?: number } | undefined> {
    const query = this.options.sessionQuery
    if (query === undefined) return undefined
    try {
      const snapshot = await query.readSession(sessionId as never)
      const events = snapshot.events as readonly { type: string; time?: number; data?: unknown }[]
      let status: SubagentStatus = 'inactive'
      let lastEvent: string | undefined
      let endedAt: number | undefined
      for (const event of events) {
        if (event.type === 'turn/end') {
          endedAt = event.time
          const reason = (event.data as { reason?: { kind?: string } } | undefined)?.reason?.kind
          status = reason === 'error' ? 'failed' : reason === 'aborted' || reason === 'interrupted' ? 'cancelled' : 'completed'
        }
        if (event.type === 'assistant/message') {
          const content = (event.data as { message?: { content?: readonly { type: string; text?: string }[] } })
            ?.message?.content
          const text = content?.find((block) => block.type === 'text')?.text
          if (text !== undefined && text !== '') lastEvent = truncate(text, 80)
        } else if (event.type === 'tool/call') {
          const name = (event.data as { name?: string } | undefined)?.name
          if (name !== undefined) lastEvent = `tool · ${name}`
        } else if (event.type === 'user/message') {
          lastEvent = 'user message'
        }
      }
      return { status, ...(lastEvent === undefined ? {} : { lastEvent }), ...(endedAt === undefined ? {} : { endedAt }) }
    } catch {
      return undefined
    }
  }

  private async loadJobs(generation: number): Promise<readonly JobRow[]> {
    const service = this.options.jobs
    const root = this.options.rootSessionId
    if (service === undefined) return []
    let jobs
    try {
      jobs = service.list(root)
      if (generation === this.rootGeneration) this.jobsReady = true
    } catch {
      if (generation === this.rootGeneration) this.jobsReady = false
      return []
    }
    const now = this.options.now?.() ?? Date.now()
    return jobs
      .map((job) => ({
        id: job.id,
        kind: job.kind,
        label: job.label,
        status: job.status,
        startedAt: job.startedAt,
        durationMs: Math.max(0, (job.finishedAt ?? now) - job.startedAt),
        ...(job.progress === undefined ? {} : { progress: job.progress }),
        ...(job.detail === undefined ? {} : { detail: job.detail }),
      }))
      .sort((a, b) => {
        const runningA = a.status === 'running' || a.status === 'stopping'
        const runningB = b.status === 'running' || b.status === 'stopping'
        if (runningA !== runningB) return runningA ? -1 : 1
        return b.startedAt - a.startedAt
      })
  }

  private rebuild(): void {
    this.data = this.build()
  }

  private build(): DockData {
    return {
      workspaces: groupSessions(this.browser?.currentRows ?? [], this.options.cwd),
      subagents: this.subagents,
      jobs: this.jobs,
      todos: this.todos,
      ...(this.todosUpdatedAt === undefined ? {} : { todosUpdatedAt: this.todosUpdatedAt }),
      availability: {
        sessions: this.options.sessionQuery !== undefined && this.browser?.hasError !== true,
        subagents: this.options.subagents !== undefined && this.subagentsReady,
        jobs: this.options.jobs !== undefined && this.jobsReady,
        todo: true,
      },
    }
  }

  private emit(): void {
    if (this.disposing) return
    this.options.onUpdate?.(this.data)
  }
}

function truncate(value: string, max: number): string {
  const text = value.replace(/\s+/gu, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
