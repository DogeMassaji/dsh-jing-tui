import {
  type Component,
  type Focusable,
  Input,
  matchesKey,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
} from '@earendil-works/pi-tui'
import {
  BACKGROUND_TABS,
  type BackgroundData,
  type BackgroundTab,
  type JobSummary,
  jobRunState,
  type SubagentSummary,
  type TaskSummary,
  taskRunState,
} from '../core/session/background.js'
import { isLiveJobStatus } from '../core/session/jobs.js'
import { workspaceLabel } from '../core/session/catalog.js'
import { aggregateStatus, type SessionStatusSource } from '../core/session/status.js'
import {
  type WorkspaceBoard,
  type WorkspaceRow,
  type WorkspaceSessionRow,
  workspaceKey,
} from '../core/session/workspaces.js'
import type { Scheduler } from '../core/ports/scheduler.js'
import type { NoticeMessageKey } from '../core/transcript/types.js'
import type { I18n, MessageKey } from '../i18n/index.js'
import { BackgroundController, type BackgroundTabState } from './background-controller.js'
import { formatJobClock, formatJobElapsed, formatRelativeTime } from '../ui/format.js'
import { MODAL_CHROME_ROWS, modalRows } from '../ui/modal.js'
import {
  fitHintBlock,
  listWindow,
  pagerLine,
  renderInputRow,
  resolveRowBudget,
  resolveRowWindow,
  sanitizeExternalText,
  truncatePlain,
} from '../ui/modal-primitives.js'
import { type StatusDotState, selectedRowWithStatusDot, statusDot } from '../ui/status-dot.js'
import type { Theme } from '../ui/theme.js'
import { layoutSessionBody, layoutWorkspaceBody, rowSegmentsText } from '../ui/workspace-row.js'
import {
  buildWorkspaceTree,
  DEFAULT_WORKSPACE_SESSION_LIMIT,
  WORKSPACE_SESSION_PAGE_SIZE,
  type WorkspaceTreeRow,
  workspaceTreeNodeId,
} from '../ui/workspace-tree.js'

/** Search box row plus its blank separator. */
const SEARCH_BLOCK_ROWS = 2

const BG_TAB_KEYS: Readonly<Record<BackgroundTab, MessageKey>> = {
  workspace: 'modal.bg.tab.workspace',
  jobs: 'modal.bg.tab.jobs',
  team: 'modal.bg.tab.team',
  subagents: 'modal.bg.tab.subagents',
}

const BG_EMPTY_KEYS: Readonly<Record<BackgroundTab, MessageKey>> = {
  workspace: 'modal.bg.workspaces.empty',
  jobs: 'modal.bg.jobs.empty',
  team: 'modal.bg.team.empty',
  subagents: 'modal.bg.subagents.empty',
}

const BG_UNAVAILABLE_KEYS: Readonly<Record<BackgroundTab, MessageKey>> = {
  workspace: 'modal.bg.workspace.unavailable',
  jobs: 'modal.bg.jobs.unavailable',
  team: 'modal.bg.team.unavailable',
  subagents: 'modal.bg.subagents.unavailable',
}

const BG_NO_SESSION_KEYS: Readonly<Record<BackgroundTab, MessageKey>> = {
  workspace: 'modal.bg.workspace.unavailable',
  jobs: 'modal.bg.jobs.noSession',
  team: 'modal.bg.team.noSession',
  subagents: 'modal.bg.subagents.noSession',
}

const BG_JOB_STATUS_KEYS: Readonly<Record<string, MessageKey>> = {
  running: 'modal.bg.jobStatus.running',
  stopping: 'modal.bg.jobStatus.stopping',
  completed: 'modal.bg.jobStatus.completed',
  killed: 'modal.bg.jobStatus.killed',
  failed: 'modal.bg.jobStatus.failed',
  interrupted: 'modal.bg.jobStatus.interrupted',
}

const BG_TASK_STATUS_KEYS: Readonly<Record<string, MessageKey>> = {
  pending: 'modal.bg.status.pending',
  in_progress: 'modal.bg.status.in_progress',
  completed: 'modal.bg.status.completed',
  deleted: 'modal.bg.status.deleted',
}

const BG_ACTIVITY_KEYS: Readonly<Record<string, MessageKey>> = {
  running: 'modal.bg.activity.running',
  inactive: 'modal.bg.activity.inactive',
}

/** One body fragment with its visual role; unselected rows paint these roles. */
interface RowPart {
  readonly text: string
  readonly muted?: boolean
}

/** Join body parts with weak ` · ` separators, skipping empty fragments. */
function joinRowParts(parts: readonly RowPart[]): RowPart[] {
  const out: RowPart[] = []
  for (const part of parts) {
    if (part.text === '') continue
    if (out.length > 0) out.push({ text: ' · ', muted: true })
    out.push(part)
  }
  return out
}

function rowPartsText(parts: readonly RowPart[]): string {
  return parts.map((part) => part.text).join('')
}

/** One rendered list row. `muted` marks a diagnostic that is not a child. */
interface Row {
  id: string
  text: string
  /** Structured body roles; absent rows fall back to whole-line `muted`/text. */
  parts?: readonly RowPart[]
  muted?: boolean
  /** Status cell; absent leaves the single-column slot blank. */
  dot?: StatusDotState
  /** Weak time label rendered at the row's right edge; absent hides it. */
  time?: string
  /** Underlying job summary; present on the jobs tab. */
  job?: JobSummary
  /** Underlying subagent summary; present on the subagents tab. */
  subagent?: SubagentSummary
}

type TabState = BackgroundTabState

/**
 * Workspace actions the dock delegates to the App: prompts, confirmations,
 * registry mutation and notices live there, so the modal stays a renderer.
 * Every callback resolves after the change (or its cancellation).
 */
export interface BackgroundWorkspaceActions {
  renameWorkspace(row: WorkspaceRow): Promise<void> | void
  /** Returns the new workspace key so the reload can select it. */
  createWorkspace(): Promise<string | undefined> | string | undefined
  deleteWorkspace(row: WorkspaceRow): Promise<void> | void
  newSession(path: string): Promise<void> | void
  openSession(row: WorkspaceSessionRow): Promise<void> | void
  renameSession(row: WorkspaceSessionRow): Promise<void> | void
  archiveSession(row: WorkspaceSessionRow): Promise<void> | void
  unarchiveSession(row: WorkspaceSessionRow): Promise<void> | void
  togglePin(row: WorkspaceSessionRow): Promise<void> | void
}

/**
 * Job stop actions the dock delegates to the App: confirmations, service
 * calls and notices live there. Resolving `false` means the request was
 * cancelled or not attempted, so the modal does not reload the tab.
 */
export interface BackgroundJobActions {
  killJob(row: JobSummary): Promise<boolean> | boolean
  killAllJobs(rows: readonly JobSummary[]): Promise<boolean> | boolean
}

/**
 * Subagent stop actions the dock delegates to the App. The UI says kill /
 * stop while the App calls the host's `interrupt`; `false` means the request
 * was cancelled or not attempted and suppresses the reload.
 */
export interface BackgroundSubagentActions {
  killSubagent(row: SubagentSummary): Promise<boolean> | boolean
  killAllSubagents(rows: readonly SubagentSummary[]): Promise<boolean> | boolean
}

/**
 * Subagent navigation actions, independent from stop controls so a host
 * without interrupt support can still open read-only children.
 */
export interface BackgroundSubagentOpenActions {
  openSubagent(row: SubagentSummary, rows: readonly SubagentSummary[]): Promise<void> | void
}

export interface BackgroundModalOptions {
  /** Tab shown first; `/jobs`, `/team` and `/subagents` land on their own tab. */
  tab?: BackgroundTab
  /** Optional pre-built controller; otherwise one is created from these options. */
  controller?: BackgroundController
  /** Timer source used when this modal creates its own controller. */
  scheduler?: Scheduler
  i18n: I18n
  theme: Theme
  /** Home directory used to shorten workspace paths; defaults to `$HOME`. */
  home?: string
  /** Rows rendered at once; a function lets the dock reflow on resize. */
  maxVisible?: number | (() => number)
  /** Total dock rows allowed; hints are cut first so the list keeps a row. */
  maxRows?: () => number
  /** Total terminal rows available while the modal is fullscreen. */
  fullscreenMaxRows?: () => number
  /** One tab's read; `signal` aborts on the next tab switch or on close. */
  /** Required unless a controller is supplied. */
  load?: (tab: BackgroundTab, signal?: AbortSignal) => Promise<BackgroundData>
  /** Called after an async read settles or the view state changes so the dock can repaint. */
  onChange?: () => void
  /** Read-only notice sink for actions a degraded composition cannot serve. */
  notify?: (messageKey: NoticeMessageKey) => void
  /** Live status of the sessions this process observes. */
  status?: SessionStatusSource
  /** Clock for relative timestamps; injectable for tests. */
  now?: () => number
  /** Re-read a running read-only tab at this cadence; 0 disables the refresh. */
  refreshIntervalMs?: number
  /** Workspace mutations; absent when the composition has no registry. */
  actions?: BackgroundWorkspaceActions
  /** Job stop actions; absent when the host has no `jobs.kill` control surface. */
  jobActions?: BackgroundJobActions
  /** Subagent stop actions; absent when the host has no `subagents.interrupt`. */
  subagentActions?: BackgroundSubagentActions
  /** Subagent open action; absent when the host cannot navigate into children. */
  subagentOpenActions?: BackgroundSubagentOpenActions
  onCancel: () => void
}

/**
 * Background view: one dock modal with workspace / jobs / subagents / team
 * tabs. The workspace tab is a single collapsible tree (workspaces as parents,
 * sessions as indented children) whose mutations are delegated to the App;
 * jobs, subagents and team keep the read-only single searchable list.
 *
 * Each tab owns its load state. Switching tabs reloads that tab and resets the
 * query, and a stale response can never overwrite a newer tab because every
 * read is tagged with a generation.
 */
export class BackgroundModal implements Component, Focusable {
  /** Page keys page this list instead of the transcript behind the dock. */
  readonly capturesViewportInput = true

  private _focused = false
  private _fullscreen = false
  private readonly controller: BackgroundController
  private readonly input: Input
  private readonly maxVisible: number | (() => number)
  private readonly maxRows: (() => number) | undefined
  private rows: Row[] = []
  private readonly filtered: Row[] = []
  private selected = 0

  private board: WorkspaceBoard | undefined
  /** Flat visible rows of the workspace tab. */
  private workspaceRows: WorkspaceTreeRow[] = []
  /** Cursor by row id so a reload or a reorder never moves it to another row. */
  private workspaceCursorId: string | undefined
  /** Workspace keys whose sessions are expanded in the normal view. */
  private readonly expandedWorkspaces = new Set<string>()
  /** Per-workspace visible session cap; absent keys use the default twenty. */
  private readonly workspaceLimits = new Map<string, number>()
  /** First managed board initializes the current workspace and cursor. */
  private workspaceInitialized = false
  /** Cursor to restore when the search box is cleared. */
  private cursorBeforeSearch: string | undefined
  private lastQuery = ''
  private selectAfterReload: string | undefined
  private showArchived = false
  private readonly actionsValue: BackgroundWorkspaceActions | undefined
  private readonly jobActionsValue: BackgroundJobActions | undefined
  private readonly subagentActionsValue: BackgroundSubagentActions | undefined
  private readonly subagentOpenActionsValue: BackgroundSubagentOpenActions | undefined

  constructor(private readonly options: BackgroundModalOptions) {
    this.maxVisible = options.maxVisible ?? 8
    this.maxRows = options.maxRows
    if (options.controller === undefined && (options.tab === undefined || options.load === undefined)) {
      throw new Error('BackgroundModal requires a controller or tab/load options')
    }
    this.controller =
      options.controller ??
      new BackgroundController({
        tab: options.tab ?? 'workspace',
        load: options.load,
        ...(options.scheduler === undefined ? {} : { scheduler: options.scheduler }),
        ...(options.status === undefined ? {} : { status: options.status }),
        ...(options.refreshIntervalMs === undefined ? {} : { refreshIntervalMs: options.refreshIntervalMs }),
        ...(options.onChange === undefined ? {} : { onChange: options.onChange }),
      })
    this.input = new Input({
      prompt: options.theme.muted('> '),
      placeholder: options.i18n.t('modal.bg.search'),
      placeholderStyle: options.theme.muted,
    })
    this.input.focused = true
    this.controller.subscribe(() => {
      if (this.closed) return
      this.syncRows()
    })
    this.actionsValue = options.actions ?? this.controller.workspaceActions()
    this.jobActionsValue = options.jobActions ?? this.controller.jobActions()
    this.subagentActionsValue = options.subagentActions ?? this.controller.subagentActions()
    this.subagentOpenActionsValue = options.subagentOpenActions ?? this.controller.subagentOpenActions()
    this.controller.setRunningCheck(() => this.hasRunning())
    this.syncRows()
  }

  private get tab(): BackgroundTab {
    return this.controller.activeTab
  }

  private get closed(): boolean {
    return this.controller.closedState
  }

  private get actions(): BackgroundWorkspaceActions | undefined {
    return this.actionsValue
  }

  private get jobActions(): BackgroundJobActions | undefined {
    return this.jobActionsValue
  }

  private get subagentActions(): BackgroundSubagentActions | undefined {
    return this.subagentActionsValue
  }

  private get subagentOpenActions(): BackgroundSubagentOpenActions | undefined {
    return this.subagentOpenActionsValue
  }

  /** Whether the modal currently owns the whole terminal instead of the dock. */
  get fullscreen(): boolean {
    return this._fullscreen
  }

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
    this.input.focused = value
  }

  invalidate(): void {
    this.input.invalidate()
  }

  private cancel(): void {
    if (this.closed) return
    this.controller.close()
    this.options.onCancel()
  }

  private toggleFullscreen(): void {
    this._fullscreen = !this._fullscreen
    this.options.onChange?.()
  }

  /**
   * Whether the active tab still contains a working row. The refresh timer
   * uses this to stop reading a read-only tab once nothing is running; dots
   * themselves are static and do not need a repaint timer.
   */
  private hasRunning(): boolean {
    if (this.closed) return false
    const state = this.controller.state(this.tab)
    const data = state?.phase === 'ready' ? state.data : undefined
    if (data === undefined) return false
    if (data.kind === 'workspace') {
      const status = this.controller.status
      if (status === undefined) return false
      // Only rows the user can actually see justify a repaint: a hidden child
      // still colors its visible workspace dot, but a filtered-out workspace
      // must not keep an invisible timer alive.
      for (const row of this.workspaceRows) {
        if (row.kind === 'workspace') {
          if (this.workspaceStatus(row.workspace) === 'running') return true
        } else if (row.kind === 'session' && status.get(row.session.id) === 'running') {
          return true
        }
      }
      return false
    }
    if (data.kind === 'jobs') return data.items.some((item) => jobRunState(item.status) === 'running')
    if (data.kind === 'team') return data.items.some((item) => taskRunState(item.status) === 'running')
    if (data.kind === 'subagents') return data.items.some((item) => subagentDot(item) === 'running')
    return false
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'ctrl+z')) {
      this.toggleFullscreen()
      return
    }
    if (matchesKey(data, 'escape')) {
      this.cancel()
      return
    }
    if (matchesKey(data, 'tab')) {
      this.switchTab(1)
      return
    }
    if (matchesKey(data, 'shift+tab')) {
      this.switchTab(-1)
      return
    }
    if (this.tab === 'workspace') {
      this.handleWorkspaceInput(data)
      return
    }
    if (this.tab === 'jobs') {
      if (matchesKey(data, 'k')) {
        this.killSelectedJob()
        return
      }
      if (matchesKey(data, 'ctrl+x')) {
        this.killAllJobs()
        return
      }
    }
    if (this.tab === 'subagents') {
      if (matchesKey(data, 'enter')) {
        this.openSelectedSubagent()
        return
      }
      if (matchesKey(data, 'k')) {
        this.killSelectedSubagent()
        return
      }
      if (matchesKey(data, 'ctrl+x')) {
        this.killAllSubagents()
        return
      }
    }
    // Read-only tabs: enter never opens or applies anything.
    if (matchesKey(data, 'enter')) return
    if (matchesKey(data, 'up')) {
      this.move(-1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.move(1)
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.move(-this.pageRows())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.move(this.pageRows())
      return
    }
    // jobs and subagents have no filter box: stray text keys are inert.
    if (!this.searchEnabled()) return
    this.input.handleInput(data)
    this.selected = 0
    this.recompute()
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const now = this.options.now?.() ?? this.controller.scheduler.now()
    const body: string[] = []
    if (this.searchEnabled()) {
      body.push(renderInputRow(this.input, inner, this.options.theme))
      body.push('')
    }

    if (this.tab === 'workspace') {
      body.push(...this.renderWorkspace(inner, now))
    } else {
      const state = this.controller.state(this.tab)
      const hints = this.hintLines(inner)
      body.push(...this.stateLines(state, inner, hintBlockRows(hints)))
      if (hints.length > 0) {
        body.push('')
        for (const line of hints) body.push(this.options.theme.muted(line))
      }
    }
    return modalRows(this.options.i18n.t('modal.bg.title'), body, width, this.options.theme, this.tabBar())
  }

  // ---- workspace tab -------------------------------------------------------

  private handleWorkspaceInput(data: string): void {
    const managed = this.board?.managed === true
    if (matchesKey(data, 'left')) {
      if (managed) this.leaveOrCollapse()
      return
    }
    if (matchesKey(data, 'right')) {
      if (managed) this.expandOrEnter()
      return
    }
    if (matchesKey(data, 'alt+n')) {
      if (!this.requiresRegistry()) return
      this.runAction(() => this.actions?.createWorkspace())
      return
    }
    if (matchesKey(data, 'alt+d')) {
      const row = this.selectedRow()
      if (row?.kind !== 'workspace' || row.workspace.synthetic) return
      if (!this.requiresRegistry()) return
      this.runAction(() => this.actions?.deleteWorkspace(row.workspace))
      return
    }
    if (matchesKey(data, 'alt+a')) {
      this.showArchived = !this.showArchived
      this.rebuildWorkspaceRows()
      return
    }
    if (matchesKey(data, 'ctrl+a')) {
      if (this.input.getValue().trim() !== '') {
        // While filtering, Ctrl+A belongs to the search input (line start).
        this.input.handleInput(data)
        this.rebuildWorkspaceRows()
        return
      }
      this.toggleWorkspaceSessions()
      return
    }
    if (matchesKey(data, 'ctrl+n')) {
      const row = this.selectedRow()
      if (row === undefined || !this.requiresRegistry()) return
      this.runAction(() => this.actions?.newSession(row.workspace.path))
      return
    }
    if (matchesKey(data, 'ctrl+r')) {
      const row = this.selectedRow()
      if (row === undefined) return
      if (row.kind === 'workspace') {
        if (!this.requiresRegistry()) return
        this.runAction(() => this.actions?.renameWorkspace(row.workspace))
      } else if (row.kind === 'session') {
        this.runAction(() => this.actions?.renameSession(row.session))
      }
      return
    }
    if (matchesKey(data, 'ctrl+d')) {
      const row = this.selectedRow()
      if (row?.kind !== 'session') return
      if (!this.requiresRegistry()) return
      this.runAction(() =>
        this.actions === undefined
          ? undefined
          : row.session.archived
            ? this.actions.unarchiveSession(row.session)
            : this.actions.archiveSession(row.session),
      )
      return
    }
    if (matchesKey(data, 'ctrl+p')) {
      const row = this.selectedRow()
      if (row?.kind !== 'session' || !this.requiresRegistry()) return
      this.runAction(() => this.actions?.togglePin(row.session))
      return
    }
    if (matchesKey(data, 'enter')) {
      if (!managed) return
      const row = this.selectedRow()
      if (row?.kind === 'showMore') {
        this.pageWorkspace(row.key)
        return
      }
      if (row?.kind !== 'session' || row.session.current) return
      this.runAction(() => this.actions?.openSession(row.session))
      return
    }
    if (matchesKey(data, 'up')) {
      this.moveWorkspace(-1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.moveWorkspace(1)
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.moveWorkspace(-this.pageRows())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.moveWorkspace(this.pageRows())
      return
    }
    this.input.handleInput(data)
    this.rebuildWorkspaceRows()
  }

  private selectedRow(): WorkspaceTreeRow | undefined {
    return this.workspaceRows[this.workspaceCursorIndex()]
  }

  /** `→`: expand a workspace, enter its first session, or reveal the next page. */
  private expandOrEnter(): void {
    const row = this.selectedRow()
    if (row?.kind === 'showMore') {
      this.pageWorkspace(row.key)
      return
    }
    if (row?.kind !== 'workspace' || !row.foldable) return
    if (!row.expanded) {
      this.expandedWorkspaces.add(row.key)
      this.rebuildWorkspaceRows()
      return
    }
    const index = this.workspaceRows.findIndex((candidate) => candidate.id === row.id)
    const child = this.workspaceRows[index + 1]
    if (child?.kind === 'session' && child.depth === 1) this.workspaceCursorId = child.id
  }

  /** `←`: collapse an open workspace, or return from a child to its parent. */
  private leaveOrCollapse(): void {
    const row = this.selectedRow()
    if (row === undefined) return
    if (row.kind === 'workspace') {
      if (!row.expanded) return
      this.expandedWorkspaces.delete(row.key)
      this.workspaceLimits.delete(row.key)
      this.rebuildWorkspaceRows()
      return
    }
    this.workspaceCursorId = workspaceTreeNodeId(workspaceKey(row.workspace))
  }

  /** Reveal the next ten sessions of one workspace, keeping the cursor sensible. */
  private pageWorkspace(key: string): void {
    const visibleCount = this.visibleWorkspaceSessionCount(key)
    const current = this.workspaceLimit(key)
    const next = Math.min(visibleCount, current + WORKSPACE_SESSION_PAGE_SIZE)
    if (next <= current) return
    this.workspaceLimits.set(key, next)
    this.rebuildWorkspaceRows()
    const more = this.workspaceRows.find((row) => row.kind === 'showMore' && row.key === key)
    if (more !== undefined) {
      this.workspaceCursorId = more.id
      return
    }
    for (let index = this.workspaceRows.length - 1; index >= 0; index -= 1) {
      const candidate = this.workspaceRows[index]
      if (candidate?.kind === 'session' && workspaceKey(candidate.workspace) === key) {
        this.workspaceCursorId = candidate.id
        return
      }
    }
  }

  /** `Ctrl+A`: expand/collapse all visible sessions of the focused workspace. */
  private toggleWorkspaceSessions(): void {
    if (this.board?.managed !== true) return
    if (this.input.getValue().trim() !== '') return
    const row = this.selectedRow()
    if (row === undefined) return
    const key = row.kind === 'workspace' || row.kind === 'showMore' ? row.key : workspaceKey(row.workspace)
    const visibleCount = this.visibleWorkspaceSessionCount(key)
    if (visibleCount === 0) return
    if (!this.expandedWorkspaces.has(key)) {
      this.expandedWorkspaces.add(key)
      this.workspaceLimits.set(key, visibleCount)
      this.rebuildWorkspaceRows()
      return
    }
    if (this.workspaceLimit(key) < visibleCount) {
      this.workspaceLimits.set(key, visibleCount)
      this.rebuildWorkspaceRows()
      return
    }
    const previousId = row.id
    const previousKind = row.kind
    this.workspaceLimits.set(key, DEFAULT_WORKSPACE_SESSION_LIMIT)
    this.rebuildWorkspaceRows()
    if (previousKind === 'session' && !this.workspaceRows.some((candidate) => candidate.id === previousId)) {
      this.workspaceCursorId = workspaceTreeNodeId(key)
    }
  }

  private visibleWorkspaceSessionCount(key: string): number {
    const sessions = this.board?.sessions.get(key) ?? []
    const visible = this.showArchived ? sessions : sessions.filter((session) => !session.archived)
    return visible.length
  }

  private workspaceLimit(key: string): number {
    return this.workspaceLimits.get(key) ?? DEFAULT_WORKSPACE_SESSION_LIMIT
  }

  private renderWorkspace(inner: number, now: number): string[] {
    const i18n = this.options.i18n
    const theme = this.options.theme
    const state = this.controller.state('workspace')
    if (state === undefined || state.phase === 'loading') {
      return [theme.muted(fit(i18n.t('modal.bg.loading'), inner))]
    }
    if (state.phase === 'failed') {
      const text = sanitizeExternalText(i18n.t('modal.bg.failed', { reason: state.error ?? '' }))
      return [theme.error(fit(text, inner))]
    }
    const board = this.board
    if (board === undefined || state.data?.kind === 'unavailable') {
      return [theme.muted(fit(this.unavailableText('service'), inner))]
    }

    const hints = this.workspaceHintLines(inner)
    const lines = this.workspaceListLines(inner, hintBlockRows(hints), now)
    if (hints.length > 0) {
      lines.push('')
      for (const line of hints) lines.push(theme.muted(line))
    }
    return lines
  }

  /** The flat tree rows, windowed around the cursor, plus a pager when cut. */
  private workspaceListLines(inner: number, hintRows: number, now: number): string[] {
    const theme = this.options.theme
    const rows = this.workspaceRows
    if (rows.length === 0) {
      return [theme.muted(fit(this.workspaceEmptyText(), inner))]
    }
    const windowLimit = this.rowWindow()
    const maxRows = this.rowBudget()
    const budget = Number.isFinite(maxRows)
      ? Math.max(1, Math.min(windowLimit, Math.floor(maxRows) - this.fixedRows() - hintRows))
      : Math.max(1, windowLimit)
    const windowed = rows.length > budget && budget >= 2
    const available = windowed ? budget - 1 : budget
    const index = this.workspaceCursorIndex()
    const start = Math.max(0, Math.min(index - Math.floor(available / 2), rows.length - available))
    const end = Math.min(rows.length, start + available)
    const lines: string[] = []
    for (let cursor = start; cursor < end; cursor += 1) {
      const row = rows[cursor]
      if (row === undefined) continue
      lines.push(this.workspaceRowLine(row, cursor === index, inner, now))
    }
    if (windowed) {
      lines.push(pagerLine(index + 1, rows.length, theme))
    }
    return lines
  }

  private workspaceRowLine(row: WorkspaceTreeRow, selected: boolean, inner: number, now: number): string {
    const theme = this.options.theme
    const i18n = this.options.i18n
    // The workspace prefix is four columns (cursor + marker); a session adds
    // its two-column depth indent and an empty marker cell, so it starts two
    // columns to the right of its workspace and reads as a child row.
    const indent = '  '.repeat(row.depth)
    const cursor = selected ? '❯ ' : '  '
    const marker = row.kind === 'workspace' ? (row.foldable ? (row.expanded ? '▾ ' : '▸ ') : '  ') : '  '
    const prefix = `${indent}${cursor}${marker}`
    if (row.kind === 'showMore') {
      const label = truncatePlain(
        i18n.t('modal.bg.workspace.showMore', { remaining: row.remaining }),
        Math.max(1, inner - visibleWidth(prefix) - 2),
      )
      const fitted = truncatePlain(`${prefix}  ${label}`, inner)
      return selected ? theme.selected(fitted) : theme.muted(fitted)
    }
    const state =
      row.kind === 'workspace' ? this.workspaceStatus(row.workspace) : this.controller.status?.get(row.session.id)
    const dot = statusDot(state, theme)
    const bodyWidth = Math.max(1, inner - visibleWidth(prefix) - 2)
    const segments =
      row.kind === 'workspace'
        ? layoutWorkspaceBody(
            {
              sessionsLabel: this.workspaceSessionsLabel(row.workspace.sessionCount),
              title: sanitizeExternalText(row.workspace.title),
              tags: this.workspaceTags(row.workspace),
              path: sanitizeExternalText(workspaceLabel(row.workspace.path, this.options.home ?? process.env.HOME)),
            },
            bodyWidth,
          )
        : layoutSessionBody(
            {
              pinned: row.session.pinned,
              title: sanitizeExternalText(row.session.title ?? i18n.t('modal.bg.workspace.untitled')),
              tags: this.sessionTags(row.session),
              time: this.sessionTime(row.session, now),
            },
            bodyWidth,
          )
    const bodyPlain = rowSegmentsText(segments)
    if (selected) {
      const dotPlain = stripTerminalSequences(dot)
      const fitted = truncatePlain(`${prefix}${dotPlain} ${bodyPlain}`, inner)
      return selectedRowWithStatusDot(fitted, prefix, dotPlain, dot, theme)
    }
    const painted = segments
      .map((segment) => {
        if (segment.role === 'muted') return theme.muted(segment.text)
        return theme.text(segment.text)
      })
      .join('')
    const line = `${theme.muted(prefix)}${dot} ${painted}`
    return visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line
  }

  /** Worst live child status; undefined when no child was observed this run. */
  private workspaceStatus(row: WorkspaceRow): ReturnType<typeof aggregateStatus> {
    const status = this.controller.status
    if (status === undefined || this.board === undefined) return undefined
    const children = this.board.sessions.get(workspaceKey(row)) ?? []
    return aggregateStatus(children.map((session) => status.get(session.id)))
  }

  private workspaceTags(row: WorkspaceRow): string[] {
    const i18n = this.options.i18n
    return [
      row.current ? i18n.t('modal.bg.workspace.current') : '',
      row.synthetic ? i18n.t('modal.bg.workspace.synthetic') : '',
    ].filter((tag) => tag !== '')
  }

  /** Right-edge label: `1 session` / `N sessions`, always including zero. */
  private workspaceSessionsLabel(count: number): string {
    const key: MessageKey = count === 1 ? 'modal.bg.workspace.sessionCountOne' : 'modal.bg.workspace.sessionCount'
    return this.options.i18n.t(key, { count })
  }

  private sessionTags(row: WorkspaceSessionRow): string[] {
    const i18n = this.options.i18n
    return [
      row.current ? i18n.t('modal.bg.session.current') : '',
      row.archived ? i18n.t('modal.bg.session.archived') : '',
    ].filter((tag) => tag !== '')
  }

  /**
   * Activity clock for one session. The row carries a load-time value; the
   * live store overrides it once this process has observed a newer event.
   */
  private sessionTime(row: WorkspaceSessionRow, now: number): string {
    const candidate = this.controller.status?.lastActivityAt?.(row.id) ?? row.lastActivityAt ?? row.createdAt
    if (!Number.isFinite(candidate)) {
      return Number.isFinite(row.createdAt) ? formatRelativeTime(row.createdAt, now, this.options.i18n) : ''
    }
    return formatRelativeTime(candidate, now, this.options.i18n)
  }

  private workspaceHintLines(inner: number): string[] {
    const i18n = this.options.i18n
    const nav = fitPlain(i18n.t('modal.bg.workspace.hint.nav'), inner)
    const action = fitPlain(this.workspaceActionHint(), inner)
    const lines = [nav, action]
    const maxRows = this.rowBudget()
    if (!Number.isFinite(maxRows)) return lines
    // Reserve one list row and one pager row after the hint block's blank.
    const allowed = Math.max(0, maxRows - this.fixedRows() - 3)
    return lines.slice(0, Math.min(2, allowed))
  }

  /** Second hint line: the row under the cursor, or the tab default when empty. */
  private workspaceActionHint(): string {
    const i18n = this.options.i18n
    if (this.board?.managed === false) return i18n.t('modal.bg.workspace.degradedHint')
    const row = this.workspaceRows[this.workspaceCursorIndex()]
    if (row === undefined) return i18n.t('modal.bg.workspace.hint.workspace')
    if (row.kind === 'showMore') return i18n.t('modal.bg.workspace.hint.showMore')
    if (row.kind === 'session') {
      return i18n.t(
        row.session.archived ? 'modal.bg.workspace.hint.sessionArchived' : 'modal.bg.workspace.hint.session',
      )
    }
    return i18n.t(
      row.workspace.synthetic ? 'modal.bg.workspace.hint.workspaceSynthetic' : 'modal.bg.workspace.hint.workspace',
    )
  }

  private workspaceEmptyText(): string {
    const i18n = this.options.i18n
    if (this.input.getValue().trim() !== '') return i18n.t('modal.bg.noMatch')
    return i18n.t('modal.bg.workspaces.empty')
  }

  private workspaceCursorIndex(): number {
    const index = this.workspaceRows.findIndex((row) => row.id === this.workspaceCursorId)
    return Math.max(0, index)
  }

  private moveWorkspace(delta: number): void {
    if (this.workspaceRows.length === 0) return
    const index = this.workspaceCursorIndex()
    const next = Math.max(0, Math.min(this.workspaceRows.length - 1, index + delta))
    this.workspaceCursorId = this.workspaceRows[next]?.id
  }

  /** Rebuild the visible rows and keep the cursor on a row that still exists. */
  private rebuildWorkspaceRows(): void {
    const query = this.input.getValue().trim().toLocaleLowerCase()
    if (query !== this.lastQuery) {
      if (this.lastQuery === '' && query !== '') {
        this.cursorBeforeSearch = this.workspaceCursorId
      } else if (query === '' && this.lastQuery !== '') {
        this.workspaceCursorId = this.cursorBeforeSearch ?? this.workspaceCursorId
        this.cursorBeforeSearch = undefined
      }
      this.lastQuery = query
    }
    this.workspaceRows = buildWorkspaceTree(this.board, {
      expanded: this.expandedWorkspaces,
      query,
      showArchived: this.showArchived,
      sessionLimits: this.workspaceLimits,
    })
    if (this.workspaceCursorId === undefined || !this.workspaceRows.some((row) => row.id === this.workspaceCursorId)) {
      this.workspaceCursorId = this.fallbackWorkspaceCursor()
    }
    // Visibility changes (search, fold, archived) can hide or reveal the only
    // running row; the repaint timer follows the visible set, not the board.
    this.controller.syncRefreshTimer()
  }

  /** Keep the live session in view first, then the current workspace, then the first row. */
  private fallbackWorkspaceCursor(): string | undefined {
    const currentWorkspace = this.workspaceRows.find((row) => row.kind === 'workspace' && row.workspace.current)
    const currentSession = this.workspaceRows.find((row) => row.kind === 'session' && row.session.current)
    return currentSession?.id ?? currentWorkspace?.id ?? this.workspaceRows[0]?.id
  }

  /** A registry action in a degraded composition only explains itself. */
  private requiresRegistry(): boolean {
    if (this.board === undefined) return false
    if (this.board.managed) return true
    this.options.notify?.('command.bg.serviceMissing')
    return false
  }

  private runAction(action: (() => Promise<unknown> | unknown) | undefined): void {
    if (action === undefined) return
    const tab = this.tab
    void Promise.resolve()
      .then(() => action())
      .then((result) => {
        // A create action names the row to select after the reload.
        if (typeof result === 'string') this.selectAfterReload = result
      })
      .catch(() => {
        // The App turns failures into notices; never surface them as rejections.
      })
      .then(() => {
        if (!this.closed && this.tab === tab) this.controller.reload(tab, true)
      })
  }

  // ---- jobs / subagents actions -------------------------------------------

  /** Single kill of the job under the cursor; non-live rows only notify. */
  private killSelectedJob(): void {
    const actions = this.jobActions
    if (actions === undefined) return
    const job = this.filtered[this.selected]?.job
    if (job === undefined || !isLiveJobStatus(job.status)) {
      this.options.notify?.('command.bg.onlyLiveJob')
      return
    }
    this.runListAction(this.tab, () => actions.killJob(job))
  }

  /**
   * Kill every live job in the loaded tab, in list order. The filter only
   * affects the cursor; the batch always covers the whole loaded roster.
   */
  private killAllJobs(): void {
    const actions = this.jobActions
    if (actions === undefined) return
    const state = this.controller.state(this.tab)
    const items = state?.phase === 'ready' && state.data?.kind === 'jobs' ? state.data.items : []
    const live = items.filter((item) => isLiveJobStatus(item.status))
    if (live.length === 0) {
      this.options.notify?.('command.bg.noLiveJobs')
      return
    }
    this.runListAction(this.tab, () => actions.killAllJobs(live))
  }

  /** Enter the child under the cursor from the loaded catalog rows. */
  private openSelectedSubagent(): void {
    const row = this.filtered[this.selected]?.subagent
    if (row === undefined || row.kind !== 'child') {
      this.options.notify?.('command.bg.cannotEnterSubagent')
      return
    }
    const actions = this.subagentOpenActions
    if (actions === undefined) {
      this.options.notify?.('command.bg.subagentNavigationUnavailable')
      return
    }
    const state = this.controller.state('subagents')
    const rows = state?.phase === 'ready' && state.data?.kind === 'subagents' ? state.data.items : []
    void Promise.resolve()
      .then(() => actions.openSubagent(row, rows))
      .catch(() => {
        // The App owns switch failure notices.
      })
  }

  /** Single interrupt of the running child under the cursor. */
  private killSelectedSubagent(): void {
    const actions = this.subagentActions
    if (actions === undefined) return
    const subagent = this.filtered[this.selected]?.subagent
    if (subagent === undefined || subagent.kind !== 'child' || subagent.activity !== 'running') {
      this.options.notify?.('command.bg.onlyRunningSubagent')
      return
    }
    this.runListAction(this.tab, () => actions.killSubagent(subagent))
  }

  /**
   * Interrupt every running child in the loaded tab, in list order. Inactive
   * children and diagnostic rows are excluded; the filter is ignored.
   */
  private killAllSubagents(): void {
    const actions = this.subagentActions
    if (actions === undefined) return
    const state = this.controller.state(this.tab)
    const items = state?.phase === 'ready' && state.data?.kind === 'subagents' ? state.data.items : []
    const live = items.filter((item) => item.kind === 'child' && item.activity === 'running')
    if (live.length === 0) {
      this.options.notify?.('command.bg.noRunningSubagents')
      return
    }
    this.runListAction(this.tab, () => actions.killAllSubagents(live))
  }

  /**
   * Run one list action and reload its originating tab when the action reports
   * a request was attempted. The tab is captured so a delayed resolve after a
   * tab switch or close never reloads the wrong view.
   */
  private runListAction(tab: BackgroundTab, action: () => Promise<boolean> | boolean): void {
    void Promise.resolve()
      .then(() => action())
      .then((refresh) => {
        if (refresh === false) return
        if (!this.closed && this.tab === tab) this.controller.reload(tab, true)
      })
      .catch(() => {
        // The App owns notices; a rejected callback must not escape the modal.
      })
  }

  // ---- shared -------------------------------------------------------------

  /** Only the workspace and Team tabs keep a text filter; jobs/subagents do not. */
  private searchEnabled(): boolean {
    return this.tab === 'workspace' || this.tab === 'team'
  }

  /** Rows outside the list: title chrome plus the search block when present. */
  private fixedRows(): number {
    return MODAL_CHROME_ROWS + (this.searchEnabled() ? SEARCH_BLOCK_ROWS : 0)
  }

  /** Dock rows available to the whole modal; Infinity when unconstrained. */
  private rowBudget(): number {
    if (this._fullscreen && this.options.fullscreenMaxRows !== undefined) {
      return resolveRowBudget(this.options.fullscreenMaxRows)
    }
    return resolveRowBudget(this.maxRows)
  }

  /** Evaluated on every render so a dock resize never keeps a stale window. */
  private rowWindow(): number {
    if (this._fullscreen) return Number.POSITIVE_INFINITY
    return resolveRowWindow(this.maxVisible)
  }

  /**
   * Rows one PgUp/PgDn jump moves. Normal mode pages by maxVisible; fullscreen
   * has no maxVisible cap, so page by the terminal rows left for the list
   * after chrome, hints and the pager.
   */
  private pageRows(): number {
    const window = this.rowWindow()
    if (Number.isFinite(window)) return window
    const maxRows = this.rowBudget()
    if (!Number.isFinite(maxRows)) return resolveRowWindow(this.maxVisible)
    // At most two hint lines plus their blank separator, and one pager row.
    return Math.max(1, maxRows - this.fixedRows() - 3 - 1)
  }

  /** Rebuild the formatted rows of the active tab and notify the dock. */
  private syncRows(): void {
    const state = this.controller.state(this.tab)
    const data = state?.phase === 'ready' ? state.data : undefined
    // A refresh must not move the cursor when the same job is still listed,
    // even if its status change reordered the row.
    const previousId = this.filtered[this.selected]?.id
    this.board = data?.kind === 'workspace' ? data.board : undefined
    this.rows =
      data !== undefined && data.kind !== 'workspace'
        ? this.formatRows(data, this.options.now?.() ?? this.controller.scheduler.now())
        : []
    if (this.tab === 'workspace') this.refreshWorkspace()
    this.recompute(previousId)
  }

  /**
   * First managed board opens on the current workspace and its live session;
   * later reloads keep both the expanded set and the cursor row.
   */
  private refreshWorkspace(): void {
    const board = this.board
    if (board === undefined) {
      this.workspaceRows = []
      return
    }
    if (!this.workspaceInitialized) {
      this.workspaceInitialized = true
      const current = board.workspaces.find((row) => row.current)
      if (current !== undefined) this.expandedWorkspaces.add(workspaceKey(current))
    }
    const previousRows = this.workspaceRows
    const previousId = this.workspaceCursorId
    const previousIndex = previousRows.findIndex((row) => row.id === previousId)
    const selectAfterReload = this.selectAfterReload
    this.rebuildWorkspaceRows()
    if (selectAfterReload !== undefined) {
      const target = workspaceTreeNodeId(selectAfterReload)
      if (this.workspaceRows.some((row) => row.id === target)) this.workspaceCursorId = target
      this.selectAfterReload = undefined
      return
    }
    if (previousId === undefined || previousIndex < 0) return
    if (this.workspaceCursorId === previousId) return
    // A reloaded board can drop the selected row (archive / delete). Prefer the
    // row directly above it in the previous view, then the nearest visible one
    // above that, so the cursor does not jump to another workspace.
    const visible = new Set(this.workspaceRows.map((row) => row.id))
    for (let index = previousIndex - 1; index >= 0; index -= 1) {
      const candidate = previousRows[index]
      if (candidate !== undefined && visible.has(candidate.id)) {
        this.workspaceCursorId = candidate.id
        return
      }
    }
  }

  private switchTab(direction: number): void {
    const index = BACKGROUND_TABS.indexOf(this.tab)
    const count = BACKGROUND_TABS.length
    const next = BACKGROUND_TABS[(index + direction + count) % count] ?? this.tab
    this.selected = 0
    this.showArchived = false
    this.workspaceRows = []
    this.workspaceCursorId = undefined
    this.workspaceInitialized = false
    this.cursorBeforeSearch = undefined
    this.lastQuery = ''
    this.expandedWorkspaces.clear()
    this.workspaceLimits.clear()
    this.selectAfterReload = undefined
    this.input.setValue('')
    this.controller.activateTab(next)
    this.controller.syncRefreshTimer()
  }

  private tabBar(): string {
    const theme = this.options.theme
    const i18n = this.options.i18n
    return BACKGROUND_TABS.map((tab) => {
      const label = ` ${i18n.t(BG_TAB_KEYS[tab])} `
      return tab === this.tab ? theme.selected(label) : theme.muted(label)
    }).join(' ')
  }

  private stateLines(state: TabState | undefined, inner: number, hintRows: number): string[] {
    const theme = this.options.theme
    const i18n = this.options.i18n
    if (state === undefined || state.phase === 'loading') {
      return [theme.muted(fit(i18n.t('modal.bg.loading'), inner))]
    }
    if (state.phase === 'failed') {
      // The error text is the only external string this view does not build
      // from a summary row; a raw newline or erase sequence would break the
      // row budget and clear the screen, so it is sanitized like every row.
      const text = sanitizeExternalText(i18n.t('modal.bg.failed', { reason: state.error ?? '' }))
      return [theme.error(fit(text, inner))]
    }
    const data = state.data
    if (data?.kind === 'unavailable') {
      return [theme.muted(fit(this.unavailableText(data.reason), inner))]
    }
    if (this.filtered.length === 0) {
      const query = this.searchEnabled() ? this.input.getValue().trim() : ''
      const text = query === '' ? this.emptyText() : i18n.t('modal.bg.noMatch')
      return [theme.muted(fit(text, inner))]
    }
    // One row is held back for the pager: reserving it is cheaper than
    // recomputing the window after the fact, and an unused row is harmless.
    const windowLimit = this.rowWindow()
    const budget = Number.isFinite(this.rowBudget())
      ? Math.max(1, this.rowBudget() - this.fixedRows() - hintRows - 1)
      : windowLimit
    const { start, end } = listWindow(this.filtered.length, this.selected, Math.min(windowLimit, budget))
    const lines: string[] = []
    for (let index = start; index < end; index += 1) {
      const row = this.filtered[index]
      if (row === undefined) continue
      lines.push(this.rowLine(row, index === this.selected, inner))
    }
    if (start > 0 || end < this.filtered.length) {
      lines.push(pagerLine(this.selected + 1, this.filtered.length, theme))
    }
    return lines
  }

  /**
   * One list row. The selected row enters the selected style as a whole except
   * its status dot, which keeps its semantic colour; unselected rows keep the
   * dot's semantic colour and paint the body roles around a weak clock.
   */
  private rowLine(row: Row, cursor: boolean, inner: number): string {
    const theme = this.options.theme
    const pointerPlain = cursor ? '❯ ' : '  '
    const dot = statusDot(row.dot, theme)
    const dotPlain = stripTerminalSequences(dot)
    const prefixPlain = `${pointerPlain}${dotPlain} `
    const prefixWidth = visibleWidth(prefixPlain)
    if (cursor) {
      if (row.time === undefined) {
        const fitted = truncatePlain(`${prefixPlain}${row.text}`, inner)
        return selectedRowWithStatusDot(fitted, pointerPlain, dotPlain, dot, theme)
      }
      const timeWidth = visibleWidth(row.time)
      const bodyWidth = Math.max(1, inner - prefixWidth - timeWidth - 1)
      const body = truncatePlain(row.text, bodyWidth)
      const gap = Math.max(1, inner - prefixWidth - visibleWidth(body) - timeWidth)
      const fitted = truncatePlain(`${prefixPlain}${body}${' '.repeat(gap)}${row.time}`, inner)
      return selectedRowWithStatusDot(fitted, pointerPlain, dotPlain, dot, theme)
    }
    const paintRowBody = (width: number): string => {
      if (row.parts === undefined) {
        const body = truncatePlain(row.text, width)
        return row.muted === true ? theme.muted(body) : theme.text(body)
      }
      const styled = row.parts
        .map((part) => (part.muted === true ? theme.muted(part.text) : theme.text(part.text)))
        .join('')
      return visibleWidth(styled) > width ? truncateToWidth(styled, width, '…') : styled
    }
    if (row.time === undefined) {
      const body = paintRowBody(Math.max(1, inner - prefixWidth))
      const line = `${'  '}${dot} ${body}`
      return visibleWidth(line) > inner ? fit(line, inner) : line
    }
    const timeWidth = visibleWidth(row.time)
    const bodyWidth = Math.max(1, inner - prefixWidth - timeWidth - 1)
    const body = paintRowBody(bodyWidth)
    const gap = Math.max(1, inner - prefixWidth - visibleWidth(body) - timeWidth)
    const line = `${'  '}${dot} ${body}${' '.repeat(gap)}${theme.muted(row.time)}`
    return visibleWidth(line) > inner ? fit(line, inner) : line
  }

  /**
   * Hints are cut before the list: the static key guidance keeps priority and
   * one list row always survives the half-screen budget.
   */
  private hintLines(inner: number): string[] {
    const maxRows = this.rowBudget()
    // Hints give way to one list row and one pager row after their blank.
    const allowed = Number.isFinite(maxRows) ? Math.max(0, maxRows - this.fixedRows() - 3) : 2
    if (allowed <= 0) return []
    return fitHintBlock({
      keys: this.options.i18n.t(this.hintKey()),
      width: inner,
      maxLines: Math.min(2, allowed),
    })
  }

  private formatRows(data: BackgroundData, now: number): Row[] {
    switch (data.kind) {
      case 'jobs':
        return data.items.map((item) => {
          const dot = jobRunState(item.status)
          const time = this.jobTime(item, now)
          const parts = joinRowParts(this.jobParts(item))
          return {
            id: item.id,
            text: rowPartsText(parts),
            parts,
            job: item,
            ...(dot === undefined ? {} : { dot }),
            ...(time === undefined ? {} : { time }),
          }
        })
      case 'team':
        return data.items.map((item) => {
          const dot = taskRunState(item.status)
          const parts = joinRowParts(this.taskParts(item))
          return {
            id: item.id,
            text: rowPartsText(parts),
            parts,
            ...(dot === undefined ? {} : { dot }),
          }
        })
      case 'subagents':
        return data.items.map((item) => {
          const dot = subagentDot(item)
          if (item.kind === 'diagnostic') {
            return {
              id: item.id,
              text: this.subagentText(item),
              subagent: item,
              muted: true,
              ...(dot === undefined ? {} : { dot }),
            }
          }
          const parts = joinRowParts(this.subagentParts(item))
          return {
            id: item.id,
            text: rowPartsText(parts),
            parts,
            subagent: item,
            ...(dot === undefined ? {} : { dot }),
          }
        })
      case 'workspace':
      case 'unavailable':
        return []
    }
  }

  /** Job row roles: id/status/extra are weak metadata, the label is the main word. */
  private jobParts(item: JobSummary): RowPart[] {
    const i18n = this.options.i18n
    const key = BG_JOB_STATUS_KEYS[item.status]
    const status = key === undefined ? item.status : i18n.t(key)
    const extra = item.progress ?? item.detail
    return [
      { text: sanitizeExternalText(item.id), muted: true },
      { text: sanitizeExternalText(status), muted: true },
      { text: sanitizeExternalText(item.label) },
      ...(extra === undefined ? [] : [{ text: sanitizeExternalText(extra), muted: true }]),
    ]
  }

  /**
   * Weak right-edge label: live rows show elapsed time, settled rows their
   * completion clock, and interrupted rows when they started. A row without
   * the needed timestamp simply omits the label.
   */
  private jobTime(item: JobSummary, now: number): string | undefined {
    if (isLiveJobStatus(item.status)) {
      return item.startedAt === undefined ? undefined : formatJobElapsed(item.startedAt, now)
    }
    const at = item.status === 'interrupted' ? item.startedAt : (item.finishedAt ?? item.startedAt)
    return at === undefined ? undefined : formatJobClock(at, now)
  }

  /** Team task roles: id/status weak, the subject is the main word. */
  private taskParts(item: TaskSummary): RowPart[] {
    const i18n = this.options.i18n
    const key = BG_TASK_STATUS_KEYS[item.status]
    const status = key === undefined ? item.status : i18n.t(key)
    return [
      { text: sanitizeExternalText(item.id), muted: true },
      { text: sanitizeExternalText(status), muted: true },
      { text: sanitizeExternalText(item.subject) },
    ]
  }

  /** Subagent row roles: the path/name is the main word, mode/activity are weak. */
  private subagentParts(item: SubagentSummary): RowPart[] {
    const i18n = this.options.i18n
    const name = item.path ?? item.name ?? item.label ?? item.id
    const mode = item.mode ?? i18n.t('modal.bg.unknown')
    const activityKey = item.activity === undefined ? undefined : BG_ACTIVITY_KEYS[item.activity]
    const activity =
      item.activity === undefined
        ? i18n.t('modal.bg.unknown')
        : activityKey === undefined
          ? item.activity
          : i18n.t(activityKey)
    return [
      { text: sanitizeExternalText(name) },
      { text: sanitizeExternalText(mode), muted: true },
      { text: sanitizeExternalText(activity), muted: true },
    ]
  }

  private subagentText(item: SubagentSummary): string {
    const i18n = this.options.i18n
    const name = item.path ?? item.name ?? item.label ?? item.id
    return sanitizeExternalText(
      `${i18n.t('modal.bg.diagnostic', { name })} · ${item.reason ?? i18n.t('modal.bg.unknown')}`,
    )
  }

  /**
   * Hints for the active tab. Jobs / subagents advertise stop keys only when
   * the App injected their control actions; otherwise they explain the
   * read-only degradation. Team keeps the shared hint.
   */
  private hintKey(): MessageKey {
    if (this.tab === 'jobs') {
      return this.jobActions === undefined ? 'modal.bg.jobs.degradedHint' : 'modal.bg.jobs.hint'
    }
    if (this.tab === 'subagents') {
      const canOpen = this.subagentOpenActions !== undefined
      const canStop = this.subagentActions !== undefined
      if (canOpen && canStop) return 'modal.bg.subagents.hintOpen'
      if (canOpen) return 'modal.bg.subagents.hintOpenDegraded'
      return canStop ? 'modal.bg.subagents.hint' : 'modal.bg.subagents.degradedHint'
    }
    return 'modal.bg.hint'
  }

  private unavailableText(reason: 'service' | 'noSession'): string {
    const i18n = this.options.i18n
    const tab = this.tab
    if (reason === 'noSession') return i18n.t(BG_NO_SESSION_KEYS[tab])
    return i18n.t(BG_UNAVAILABLE_KEYS[tab])
  }

  private emptyText(): string {
    return this.options.i18n.t(BG_EMPTY_KEYS[this.tab])
  }

  private move(delta: number): void {
    const count = this.filtered.length
    if (count === 0) return
    this.selected = Math.max(0, Math.min(count - 1, this.selected + delta))
  }

  /**
   * Rebuild the filtered list; a new query always starts from the first row.
   * A refresh may pass the previously selected id so a reorder keeps the
   * cursor on the same job; only a vanished row falls back to the old index.
   */
  private recompute(keepId?: string): void {
    const query = this.searchEnabled() ? this.input.getValue().trim().toLocaleLowerCase() : ''
    const next =
      query === ''
        ? [...this.rows]
        : this.rows.filter((row) => `${row.text} ${row.time ?? ''}`.toLocaleLowerCase().includes(query))
    this.filtered.length = 0
    this.filtered.push(...next)
    if (keepId !== undefined) {
      const index = this.filtered.findIndex((row) => row.id === keepId)
      if (index >= 0) this.selected = index
    }
    if (this.selected >= this.filtered.length) this.selected = Math.max(0, this.filtered.length - 1)
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}

/** Truncate plain hint text without letting pi-tui's reset markers leak out. */
function fitPlain(value: string, width: number): string {
  return stripTerminalSequences(truncateToWidth(value, Math.max(1, Math.floor(width)), '…'))
}

/** Rows the optional hint block spends: its blank separator plus the hints. */
function hintBlockRows(hints: readonly string[]): number {
  return hints.length === 0 ? 0 : hints.length + 1
}

/** Job lifecycle to the shared dot state; unknown values keep the empty column. */
/** Running wins over a stale last-turn result; diagnostics never animate. */
function subagentDot(item: SubagentSummary): StatusDotState | undefined {
  if (item.kind === 'diagnostic') return undefined
  if (item.activity === 'running') return 'running'
  return item.outcome
}
