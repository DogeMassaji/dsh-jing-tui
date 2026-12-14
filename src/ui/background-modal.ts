import {
  Input,
  matchesKey,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import {
  BACKGROUND_TABS,
  jobRunState,
  taskRunState,
  type BackgroundData,
  type BackgroundTab,
  type JobSummary,
  type SubagentSummary,
  type TaskSummary,
} from '../dsh/background.js'
import { workspaceLabel } from '../dsh/session-browser.js'
import { isLiveJobStatus } from '../dsh/job-history.js'
import { aggregateStatus, type SessionStatusSource } from '../dsh/session-status.js'
import {
  workspaceKey,
  type WorkspaceBoard,
  type WorkspaceRow,
  type WorkspaceSessionRow,
} from '../dsh/workspaces.js'
import type { I18n } from '../i18n/index.js'
import { formatJobClock, formatJobElapsed, formatRelativeTime } from './format.js'
import { modalRows, MODAL_CHROME_ROWS } from './modal.js'
import { sanitizeLine } from './sanitize.js'
import { statusDot, type StatusDotState } from './status-dot.js'
import type { Theme } from './theme.js'
import { layoutSessionBody, layoutWorkspaceBody } from './workspace-row.js'
import {
  buildWorkspaceTree,
  workspaceTreeNodeId,
  type WorkspaceTreeRow,
} from './workspace-tree.js'

/** Search box row plus its blank separator. */
const SEARCH_BLOCK_ROWS = 2

/** One rendered list row. `muted` marks a diagnostic that is not a child. */
interface Row {
  id: string
  text: string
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

interface TabState {
  phase: 'loading' | 'ready' | 'failed'
  data?: BackgroundData
  error?: string
}

/**
 * Workspace actions the dock delegates to the App: prompts, confirmations,
 * registry mutation and notices live there, so the modal stays a renderer.
 * Every callback resolves after the change (or its cancellation).
 */
export interface BackgroundWorkspaceActions {
  renameWorkspace(row: WorkspaceRow): Promise<void> | void
  /** Returns the new workspace key so the reload can select it. */
  createWorkspace(): Promise<string | undefined> | string | void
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

export interface BackgroundModalOptions {
  /** Tab shown first; `/jobs`, `/team` and `/subagents` land on their own tab. */
  tab: BackgroundTab
  i18n: I18n
  theme: Theme
  /** Home directory used to shorten workspace paths; defaults to `$HOME`. */
  home?: string
  /** Rows rendered at once; a function lets the dock reflow on resize. */
  maxVisible?: number | (() => number)
  /** Total dock rows allowed; hints are cut first so the list keeps a row. */
  maxRows?: () => number
  /** One tab's read; `signal` aborts on the next tab switch or on close. */
  load: (tab: BackgroundTab, signal?: AbortSignal) => Promise<BackgroundData>
  /** Called after an async read settles so the dock can repaint. */
  onChange?: () => void
  /** Read-only notice sink for actions a degraded composition cannot serve. */
  notify?: (messageKey: string) => void
  /** Live status of the sessions this process observes. */
  status?: SessionStatusSource
  /** Clock for relative timestamps; injectable for tests. */
  now?: () => number
  /** Whether the hint block starts visible; the App keeps this across reopen. */
  hintsVisible?: boolean
  /** Called when `F1` flips the hint block. */
  onHintsVisibleChange?: (visible: boolean) => void
  /** Re-read a running read-only tab at this cadence; 0 disables the refresh. */
  refreshIntervalMs?: number
  /** Workspace mutations; absent when the composition has no registry. */
  actions?: BackgroundWorkspaceActions
  /** Job stop actions; absent when the host has no `jobs.kill` control surface. */
  jobActions?: BackgroundJobActions
  /** Subagent stop actions; absent when the host has no `subagents.interrupt`. */
  subagentActions?: BackgroundSubagentActions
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
  private tab: BackgroundTab
  private readonly states = new Map<BackgroundTab, TabState>()
  private readonly input: Input
  private readonly maxVisible: number | (() => number)
  private readonly maxRows: (() => number) | undefined
  private rows: Row[] = []
  private readonly filtered: Row[] = []
  private selected = 0
  private generation = 0
  /** Controller of the in-flight read; aborted on switch and on close. */
  private inflight: AbortController | undefined
  /** Whether a read is still pending; the refresh timer must not overlap it. */
  private loadPending = false
  private closed = false

  private board: WorkspaceBoard | undefined
  /** Flat visible rows of the workspace tab. */
  private workspaceRows: WorkspaceTreeRow[] = []
  /** Cursor by row id so a reload or a reorder never moves it to another row. */
  private workspaceCursorId: string | undefined
  /** Workspace keys whose sessions are expanded in the normal view. */
  private readonly expandedWorkspaces = new Set<string>()
  /** First managed board initializes the current workspace and cursor. */
  private workspaceInitialized = false
  /** Cursor to restore when the search box is cleared. */
  private cursorBeforeSearch: string | undefined
  private lastQuery = ''
  private selectAfterReload: string | undefined
  private showArchived = false
  private hintsVisible: boolean
  /** Re-read timer for jobs / team / subagents while a working dot is shown. */
  private refreshTimer: NodeJS.Timeout | undefined
  private readonly refreshIntervalMs: number
  private readonly unsubscribeStatus: () => void

  constructor(private readonly options: BackgroundModalOptions) {
    this.tab = options.tab
    this.maxVisible = options.maxVisible ?? 8
    this.maxRows = options.maxRows
    this.hintsVisible = options.hintsVisible ?? true
    this.refreshIntervalMs = options.refreshIntervalMs ?? 1_000
    this.input = new Input({
      placeholder: options.i18n.t('modal.bg.search'),
      placeholderStyle: options.theme.muted,
    })
    this.input.focused = true
    this.unsubscribeStatus = options.status?.subscribe(() => {
      if (this.closed) return
      if (this.tab === 'workspace' && this.board !== undefined) this.rebuildWorkspaceRows()
      this.syncRefreshTimer()
      this.options.onChange?.()
    }) ?? (() => {})
    this.request(this.tab)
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

  /**
   * Whether the active tab still contains a working row. The refresh timer
   * uses this to stop reading a read-only tab once nothing is running; dots
   * themselves are static and do not need a repaint timer.
   */
  private hasRunning(): boolean {
    if (this.closed) return false
    const state = this.states.get(this.tab)
    const data = state?.phase === 'ready' ? state.data : undefined
    if (data === undefined) return false
    if (data.kind === 'workspace') {
      const status = this.options.status
      if (status === undefined) return false
      // Only rows the user can actually see justify a repaint: a hidden child
      // still colors its visible workspace dot, but a filtered-out workspace
      // must not keep an invisible timer alive.
      for (const row of this.workspaceRows) {
        if (row.kind === 'workspace') {
          if (this.workspaceStatus(row.workspace) === 'running') return true
        } else if (status.get(row.session.id) === 'running') {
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
    if (matchesKey(data, 'f1')) {
      this.toggleHints()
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
      if (matchesKey(data, 'k')) {
        this.killSelectedSubagent()
        return
      }
      if (matchesKey(data, 'ctrl+x')) {
        this.killAllSubagents()
        return
      }
    }
    // Read-only tabs: Enter never opens or applies anything.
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
      this.move(-this.rowWindow())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.move(this.rowWindow())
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
    const now = this.options.now?.() ?? Date.now()
    const body: string[] = []
    if (this.searchEnabled()) {
      body.push(this.options.theme.muted(fit(this.input.render(inner).join(' '), inner)))
      body.push('')
    }

    if (this.tab === 'workspace') {
      body.push(...this.renderWorkspace(inner, now))
    } else {
      const state = this.states.get(this.tab)
      const hints = this.hintLines(inner)
      body.push(...this.stateLines(state, inner, hintBlockRows(hints)))
      if (hints.length > 0) {
        body.push('')
        for (const line of hints) body.push(this.options.theme.muted(line))
      }
    }
    return modalRows(
      this.options.i18n.t('modal.bg.title'),
      body,
      width,
      this.options.theme,
      this.tabBar(),
    )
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
      this.runAction(() => this.options.actions?.createWorkspace())
      return
    }
    if (matchesKey(data, 'alt+d')) {
      const row = this.selectedRow()
      if (row?.kind !== 'workspace' || row.workspace.synthetic) return
      if (!this.requiresRegistry()) return
      this.runAction(() => this.options.actions?.deleteWorkspace(row.workspace))
      return
    }
    if (matchesKey(data, 'alt+a')) {
      this.showArchived = !this.showArchived
      this.rebuildWorkspaceRows()
      return
    }
    if (matchesKey(data, 'ctrl+n')) {
      const row = this.selectedRow()
      if (row === undefined || !this.requiresRegistry()) return
      this.runAction(() => this.options.actions?.newSession(row.workspace.path))
      return
    }
    if (matchesKey(data, 'ctrl+r')) {
      const row = this.selectedRow()
      if (row === undefined) return
      if (row.kind === 'workspace') {
        if (!this.requiresRegistry()) return
        this.runAction(() => this.options.actions?.renameWorkspace(row.workspace))
      } else {
        this.runAction(() => this.options.actions?.renameSession(row.session))
      }
      return
    }
    if (matchesKey(data, 'ctrl+d')) {
      const row = this.selectedRow()
      if (row?.kind !== 'session') return
      if (!this.requiresRegistry()) return
      this.runAction(() =>
        this.options.actions === undefined
          ? undefined
          : row.session.archived
            ? this.options.actions.unarchiveSession(row.session)
            : this.options.actions.archiveSession(row.session),
      )
      return
    }
    if (matchesKey(data, 'ctrl+p')) {
      const row = this.selectedRow()
      if (row?.kind !== 'session' || !this.requiresRegistry()) return
      this.runAction(() => this.options.actions?.togglePin(row.session))
      return
    }
    if (matchesKey(data, 'enter')) {
      if (!managed) return
      const row = this.selectedRow()
      if (row?.kind !== 'session' || row.session.current) return
      this.runAction(() => this.options.actions?.openSession(row.session))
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
      this.moveWorkspace(-this.rowWindow())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.moveWorkspace(this.rowWindow())
      return
    }
    this.input.handleInput(data)
    this.rebuildWorkspaceRows()
  }

  private selectedRow(): WorkspaceTreeRow | undefined {
    return this.workspaceRows[this.workspaceCursorIndex()]
  }

  /** `→`: expand a workspace, or enter its first session when already open. */
  private expandOrEnter(): void {
    const row = this.selectedRow()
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

  /** `←`: collapse an open workspace, or return from a session to its parent. */
  private leaveOrCollapse(): void {
    const row = this.selectedRow()
    if (row === undefined) return
    if (row.kind === 'workspace') {
      if (!row.expanded) return
      this.expandedWorkspaces.delete(row.key)
      this.rebuildWorkspaceRows()
      return
    }
    this.workspaceCursorId = workspaceTreeNodeId(workspaceKey(row.workspace))
  }

  private renderWorkspace(inner: number, now: number): string[] {
    const i18n = this.options.i18n
    const theme = this.options.theme
    const state = this.states.get('workspace')
    if (state === undefined || state.phase === 'loading') {
      return [theme.muted(fit(i18n.t('modal.bg.loading'), inner))]
    }
    if (state.phase === 'failed') {
      const text = sanitizeLine(i18n.t('modal.bg.failed', { reason: state.error ?? '' }))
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
    const windowLimit = this.rowWindow() + this.hintBlockReserve(inner)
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
      lines.push(theme.muted(`  (${index + 1}/${rows.length})`))
    }
    return lines
  }

  private workspaceRowLine(
    row: WorkspaceTreeRow,
    selected: boolean,
    inner: number,
    now: number,
  ): string {
    const theme = this.options.theme
    const i18n = this.options.i18n
    // The workspace prefix is four columns (cursor + marker); a session adds
    // its two-column depth indent and an empty marker cell, so it starts two
    // columns to the right of its workspace and reads as a child row.
    const indent = '  '.repeat(row.depth)
    const cursor = selected ? '❯ ' : '  '
    const marker = row.kind === 'workspace'
      ? (row.foldable ? (row.expanded ? '▾ ' : '▸ ') : '  ')
      : '  '
    const prefix = `${indent}${cursor}${marker}`
    const state = row.kind === 'workspace'
      ? this.workspaceStatus(row.workspace)
      : this.options.status?.get(row.session.id)
    const dot = statusDot(state, theme)
    const bodyWidth = Math.max(1, inner - visibleWidth(prefix) - 2)
    const segments = row.kind === 'workspace'
      ? layoutWorkspaceBody({
          sessionsLabel: this.workspaceSessionsLabel(row.workspace.sessionCount),
          title: sanitizeLine(row.workspace.title),
          tags: this.workspaceTags(row.workspace),
          path: sanitizeLine(workspaceLabel(row.workspace.path, this.options.home ?? process.env.HOME)),
        }, bodyWidth)
      : layoutSessionBody({
          pinned: row.session.pinned,
          title: sanitizeLine(row.session.title ?? i18n.t('modal.bg.workspace.untitled')),
          tags: this.sessionTags(row.session),
          time: this.sessionTime(row.session, now),
        }, bodyWidth)
    const painted = segments
      .map((segment) => {
        if (segment.role === 'muted') return theme.muted(segment.text)
        if (segment.role === 'title') return selected ? theme.selected(segment.text) : theme.text(segment.text)
        return segment.text
      })
      .join('')
    const paintedPrefix = selected
      ? `${theme.muted(indent)}${theme.selected(cursor)}${theme.muted(marker)}`
      : theme.muted(prefix)
    const line = `${paintedPrefix}${dot} ${painted}`
    return truncateToWidth(line, inner, '…')
  }

  /** Worst live child status; undefined when no child was observed this run. */
  private workspaceStatus(row: WorkspaceRow): ReturnType<typeof aggregateStatus> {
    const status = this.options.status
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
    const key = count === 1
      ? 'modal.bg.workspace.sessionCountOne'
      : 'modal.bg.workspace.sessionCount'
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
    const candidate = this.options.status?.lastActivityAt?.(row.id)
      ?? row.lastActivityAt
      ?? row.createdAt
    if (!Number.isFinite(candidate)) {
      return Number.isFinite(row.createdAt)
        ? formatRelativeTime(row.createdAt, now, this.options.i18n)
        : ''
    }
    return formatRelativeTime(candidate, now, this.options.i18n)
  }

  private workspaceHintLines(inner: number): string[] {
    if (!this.hintsVisible) return []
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
    if (row.kind === 'session') {
      return i18n.t(row.session.archived
        ? 'modal.bg.workspace.hint.sessionArchived'
        : 'modal.bg.workspace.hint.session')
    }
    return i18n.t(row.workspace.synthetic
      ? 'modal.bg.workspace.hint.workspaceSynthetic'
      : 'modal.bg.workspace.hint.workspace')
  }

  private workspaceEmptyText(): string {
    const i18n = this.options.i18n
    if (this.input.getValue().trim() !== '') return i18n.t('modal.bg.noMatch')
    return i18n.t('modal.bg.workspaces.empty')
  }

  private workspaceCursorIndex(): number {
    const index = this.workspaceRows.findIndex((row) => row.id === this.workspaceCursorId)
    return index < 0 ? 0 : index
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
    })
    if (
      this.workspaceCursorId === undefined
      || !this.workspaceRows.some((row) => row.id === this.workspaceCursorId)
    ) {
      this.workspaceCursorId = this.fallbackWorkspaceCursor()
    }
    // Visibility changes (search, fold, archived) can hide or reveal the only
    // running row; the repaint timer follows the visible set, not the board.
    this.syncRefreshTimer()
  }

  /** Keep the live session in view first, then the current workspace, then the first row. */
  private fallbackWorkspaceCursor(): string | undefined {
    const currentWorkspace = this.workspaceRows.find(
      (row) => row.kind === 'workspace' && row.workspace.current,
    )
    const currentSession = this.workspaceRows.find(
      (row) => row.kind === 'session' && row.session.current,
    )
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
        if (!this.closed && this.tab === tab) this.request(tab, true)
      })
  }

  // ---- jobs / subagents actions -------------------------------------------

  /** Single kill of the job under the cursor; non-live rows only notify. */
  private killSelectedJob(): void {
    const actions = this.options.jobActions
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
    const actions = this.options.jobActions
    if (actions === undefined) return
    const state = this.states.get(this.tab)
    const items = state?.phase === 'ready' && state.data?.kind === 'jobs'
      ? state.data.items
      : []
    const live = items.filter((item) => isLiveJobStatus(item.status))
    if (live.length === 0) {
      this.options.notify?.('command.bg.noLiveJobs')
      return
    }
    this.runListAction(this.tab, () => actions.killAllJobs(live))
  }

  /** Single interrupt of the running child under the cursor. */
  private killSelectedSubagent(): void {
    const actions = this.options.subagentActions
    if (actions === undefined) return
    const subagent = this.filtered[this.selected]?.subagent
    if (
      subagent === undefined
      || subagent.kind !== 'child'
      || subagent.activity !== 'running'
    ) {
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
    const actions = this.options.subagentActions
    if (actions === undefined) return
    const state = this.states.get(this.tab)
    const items = state?.phase === 'ready' && state.data?.kind === 'subagents'
      ? state.data.items
      : []
    const live = items.filter(
      (item) => item.kind === 'child' && item.activity === 'running',
    )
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
  private runListAction(
    tab: BackgroundTab,
    action: () => Promise<boolean> | boolean,
  ): void {
    void Promise.resolve()
      .then(() => action())
      .then((refresh) => {
        if (refresh === false) return
        if (!this.closed && this.tab === tab) this.request(tab, true)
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
    const value = this.maxRows?.() ?? Number.POSITIVE_INFINITY
    return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : Number.POSITIVE_INFINITY
  }

  /** Evaluated on every render so a dock resize never keeps a stale window. */
  private rowWindow(): number {
    const value = typeof this.maxVisible === 'function' ? this.maxVisible() : this.maxVisible
    return Math.max(1, Math.floor(value))
  }

  /**
   * Start one tab read. The generation makes stale responses harmless; the
   * controller also cancels the previous read (a subagent catalog walk must not
   * keep running after the user moved on or closed the view).
   */
  private request(tab: BackgroundTab, keepData = false): void {
    const generation = ++this.generation
    this.inflight?.abort()
    const controller = new AbortController()
    this.inflight = controller
    this.loadPending = true
    const ready = this.states.get(tab)?.phase === 'ready'
    if (!keepData || !ready) {
      this.states.set(tab, { phase: 'loading' })
      this.syncRows()
    }
    void this.options
      .load(tab, controller.signal)
      .then((data) => {
        if (this.closed || generation !== this.generation || this.tab !== tab) return
        this.states.set(tab, { phase: 'ready', data })
        this.syncRows()
      })
      .catch((error: unknown) => {
        if (this.closed || generation !== this.generation || this.tab !== tab) return
        this.states.set(tab, {
          phase: 'failed',
          error: error instanceof Error ? error.message : String(error),
        })
        this.syncRows()
      })
      .finally(() => {
        if (this.inflight === controller) this.loadPending = false
        this.syncRefreshTimer()
      })
  }

  /** Close from any state: cancel the in-flight read, then hand off to the dock. */
  private cancel(): void {
    if (this.closed) return
    this.closed = true
    this.inflight?.abort()
    this.unsubscribeStatus()
    this.stopRefreshTimer()
    this.options.onCancel()
  }

  /** `F1`: hide every hint block and give its rows back to the list. */
  private toggleHints(): void {
    this.hintsVisible = !this.hintsVisible
    this.options.onHintsVisibleChange?.(this.hintsVisible)
    this.options.onChange?.()
  }

  /** Rebuild the formatted rows of the active tab and notify the dock. */
  private syncRows(): void {
    const state = this.states.get(this.tab)
    const data = state?.phase === 'ready' ? state.data : undefined
    // A refresh must not move the cursor when the same job is still listed,
    // even if its status change reordered the row.
    const previousId = this.filtered[this.selected]?.id
    this.board = data?.kind === 'workspace' ? data.board : undefined
    this.rows =
      data !== undefined && data.kind !== 'workspace'
        ? this.formatRows(data, this.options.now?.() ?? Date.now())
        : []
    if (this.tab === 'workspace') this.refreshWorkspace()
    this.recompute(previousId)
    this.syncRefreshTimer()
    this.options.onChange?.()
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
    this.tab = BACKGROUND_TABS[(index + direction + count) % count] ?? this.tab
    this.selected = 0
    this.showArchived = false
    this.workspaceRows = []
    this.workspaceCursorId = undefined
    this.workspaceInitialized = false
    this.cursorBeforeSearch = undefined
    this.lastQuery = ''
    this.expandedWorkspaces.clear()
    this.selectAfterReload = undefined
    this.input.setValue('')
    this.request(this.tab)
  }

  private tabBar(): string {
    const theme = this.options.theme
    const i18n = this.options.i18n
    return BACKGROUND_TABS.map((tab) => {
      const label = ` ${i18n.t(`modal.bg.tab.${tab}`)} `
      return tab === this.tab ? theme.selected(label) : theme.muted(label)
    }).join(' ')
  }

  private stateLines(
    state: TabState | undefined,
    inner: number,
    hintRows: number,
  ): string[] {
    const theme = this.options.theme
    const i18n = this.options.i18n
    if (state === undefined || state.phase === 'loading') {
      return [theme.muted(fit(i18n.t('modal.bg.loading'), inner))]
    }
    if (state.phase === 'failed') {
      // The error text is the only external string this view does not build
      // from a summary row; a raw newline or erase sequence would break the
      // row budget and clear the screen, so it is sanitized like every row.
      const text = sanitizeLine(i18n.t('modal.bg.failed', { reason: state.error ?? '' }))
      return [theme.error(fit(text, inner))]
    }
    const data = state.data
    if (data?.kind === 'unavailable') {
      return [theme.muted(fit(this.unavailableText(data.reason), inner))]
    }
    if (this.filtered.length === 0) {
      const query = this.searchEnabled() ? this.input.getValue().trim() : ''
      const text = query === ''
        ? this.emptyText()
        : i18n.t('modal.bg.noMatch')
      return [theme.muted(fit(text, inner))]
    }
    // One row is held back for the pager: reserving it is cheaper than
    // recomputing the window after the fact, and an unused row is harmless.
    const windowLimit = this.rowWindow() + this.hintBlockReserve(inner)
    const budget = Number.isFinite(this.rowBudget())
      ? Math.max(1, this.rowBudget() - this.fixedRows() - hintRows - 1)
      : windowLimit
    const { start, end } = this.window(Math.min(windowLimit, budget))
    const lines: string[] = []
    for (let index = start; index < end; index += 1) {
      const row = this.filtered[index]
      if (row === undefined) continue
      lines.push(this.rowLine(row, index === this.selected, inner))
    }
    if (start > 0 || end < this.filtered.length) {
      lines.push(theme.muted(`  (${this.selected + 1}/${this.filtered.length})`))
    }
    return lines
  }

  /**
   * One list row. When a weak time label is present it is pinned to the right
   * edge and the body truncates to the remaining width; the selected style
   * covers only the body so the row keeps its status and clock colors.
   */
  private rowLine(row: Row, cursor: boolean, inner: number): string {
    const theme = this.options.theme
    const pointer = cursor ? theme.selected('❯ ') : '  '
    const prefix = `${pointer}${statusDot(row.dot, theme)} `
    const paint = (text: string): string =>
      cursor ? theme.selected(text) : row.muted === true ? theme.muted(text) : text
    if (row.time === undefined) return fit(`${prefix}${paint(row.text)}`, inner)
    const time = theme.muted(row.time)
    const bodyWidth = Math.max(1, inner - visibleWidth(prefix) - visibleWidth(time) - 1)
    const body = paint(truncateToWidth(row.text, bodyWidth, '…'))
    const gap = Math.max(1, inner - visibleWidth(prefix) - visibleWidth(body) - visibleWidth(time))
    const line = `${prefix}${body}${' '.repeat(gap)}${time}`
    return visibleWidth(line) > inner ? fit(line, inner) : line
  }

  /**
   * Hints are cut before the list: the static key guidance keeps priority and
   * one list row always survives the half-screen budget.
   */
  private hintLines(inner: number, visible = this.hintsVisible): string[] {
    if (!visible) return []
    const maxRows = this.rowBudget()
    // Hints give way to one list row and one pager row after their blank.
    const allowed = Number.isFinite(maxRows)
      ? Math.max(0, maxRows - this.fixedRows() - 3)
      : 2
    if (allowed <= 0) return []
    const text = this.options.i18n.t(this.hintKey())
    const lines = wrap(text, inner)
    return capLines(lines, Math.min(2, allowed), inner)
  }

  /**
   * Keep a low-frequency timer alive only while the active tab shows a working
   * row. Workspace rows follow the live status subscription, but their relative
   * time still needs a repaint each second, so that tab repaints without
   * re-reading the board. Jobs, Team tasks and subagent activity are snapshots,
   * so they re-read; without either, the dot (and the App's repaint loop) would
   * stop on stale data.
   */
  private syncRefreshTimer(): void {
    const shouldRefresh = !this.closed
      && this.refreshIntervalMs > 0
      && this.hasRunning()
    if (!shouldRefresh) {
      this.stopRefreshTimer()
      return
    }
    if (this.refreshTimer !== undefined) return
    const timer = setInterval(() => {
      if (this.closed || !this.hasRunning()) {
        this.stopRefreshTimer()
        return
      }
      if (this.tab === 'workspace') {
        this.options.onChange?.()
        return
      }
      if (!this.loadPending) this.request(this.tab, true)
    }, this.refreshIntervalMs)
    timer.unref?.()
    this.refreshTimer = timer
  }

  private stopRefreshTimer(): void {
    if (this.refreshTimer === undefined) return
    clearInterval(this.refreshTimer)
    this.refreshTimer = undefined
  }

  /**
   * Rows the hidden hint block would occupy, used to widen the list window.
   * `maxVisible` is a static dock budget that already accounts for the hint
   * block; without this reserve, hiding hints would only shorten the modal.
   */
  private hintBlockReserve(inner: number): number {
    if (this.hintsVisible) return 0
    // The workspace hint block is always two lines plus its separator, even
    // when a short modal would only show one of them while visible.
    if (this.tab === 'workspace') return 3
    return hintBlockRows(this.hintLines(inner, true))
  }

  private formatRows(data: BackgroundData, now: number): Row[] {
    switch (data.kind) {
      case 'jobs':
        return data.items.map((item) => {
          const dot = jobRunState(item.status)
          const time = this.jobTime(item, now)
          return {
            id: item.id,
            text: this.jobText(item),
            job: item,
            ...(dot === undefined ? {} : { dot }),
            ...(time === undefined ? {} : { time }),
          }
        })
      case 'team':
        return data.items.map((item) => {
          const dot = taskRunState(item.status)
          return {
            id: item.id,
            text: this.taskText(item),
            ...(dot === undefined ? {} : { dot }),
          }
        })
      case 'subagents':
        return data.items.map((item) => {
          const dot = subagentDot(item)
          return {
            id: item.id,
            text: this.subagentText(item),
            subagent: item,
            ...(item.kind === 'diagnostic' ? { muted: true } : {}),
            ...(dot === undefined ? {} : { dot }),
          }
        })
      case 'workspace':
      case 'unavailable':
        return []
    }
  }

  private jobText(item: JobSummary): string {
    const i18n = this.options.i18n
    const key = `modal.bg.jobStatus.${item.status}`
    const status = i18n.has(key) ? i18n.t(key) : item.status
    const extra = item.progress ?? item.detail
    return sanitizeLine(
      `${item.id}  ·  ${status}  ·  ${item.label}${extra === undefined ? '' : `  ·  ${extra}`}`,
    )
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
    const at = item.status === 'interrupted' ? item.startedAt : item.finishedAt ?? item.startedAt
    return at === undefined ? undefined : formatJobClock(at, now)
  }

  private taskText(item: TaskSummary): string {
    const i18n = this.options.i18n
    const key = `modal.bg.status.${item.status}`
    const status = i18n.has(key) ? i18n.t(key) : item.status
    return sanitizeLine(`${item.id}  ·  ${status}  ·  ${item.subject}`)
  }

  private subagentText(item: SubagentSummary): string {
    const i18n = this.options.i18n
    const name = item.path ?? item.name ?? item.label ?? item.id
    if (item.kind === 'diagnostic') {
      return sanitizeLine(`${i18n.t('modal.bg.diagnostic', { name })}  ·  ${item.reason ?? i18n.t('modal.bg.unknown')}`)
    }
    const mode = item.mode ?? i18n.t('modal.bg.unknown')
    const activity = item.activity === undefined
      ? i18n.t('modal.bg.unknown')
      : i18n.t(`modal.bg.activity.${item.activity}`)
    return sanitizeLine(`${name}  ·  ${mode}  ·  ${activity}`)
  }

  /**
   * Hints for the active tab. Jobs / subagents advertise stop keys only when
   * the App injected their control actions; otherwise they explain the
   * read-only degradation. Team keeps the shared hint.
   */
  private hintKey(): string {
    if (this.tab === 'jobs') {
      return this.options.jobActions === undefined
        ? 'modal.bg.jobs.degradedHint'
        : 'modal.bg.jobs.hint'
    }
    if (this.tab === 'subagents') {
      return this.options.subagentActions === undefined
        ? 'modal.bg.subagents.degradedHint'
        : 'modal.bg.subagents.hint'
    }
    return 'modal.bg.hint'
  }

  private unavailableText(reason: 'service' | 'noSession'): string {
    const i18n = this.options.i18n
    const tab = this.tab
    if (reason === 'noSession') return i18n.t(`modal.bg.${tab}.noSession`)
    return i18n.t(`modal.bg.${tab}.unavailable`)
  }

  private emptyText(): string {
    return this.options.i18n.t(`modal.bg.${this.tab}.empty`)
  }

  /** Window of one-row entries around the selection. */
  private window(requested: number): { start: number; end: number } {
    const count = this.filtered.length
    if (count === 0) return { start: 0, end: 0 }
    const size = Math.min(requested, count)
    const start = Math.max(0, Math.min(this.selected - Math.floor(size / 2), count - size))
    return { start, end: Math.min(start + size, count) }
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
    const query = this.searchEnabled()
      ? this.input.getValue().trim().toLocaleLowerCase()
      : ''
    const next =
      query === ''
        ? [...this.rows]
        : this.rows.filter((row) =>
            `${row.text} ${row.time ?? ''}`.toLocaleLowerCase().includes(query),
          )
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

function wrap(value: string, width: number): string[] {
  // Hints separate key phrases with ` · `; break only between phrases so a
  // key combo such as `Ctrl+X kill all` never splits across two lines.
  const pieces = value.split(' · ')
  const lines: string[] = []
  let current = ''
  for (const piece of pieces) {
    const candidate = current === '' ? piece : `${current} · ${piece}`
    if (current !== '' && candidate.length > width) {
      lines.push(current)
      current = piece
    } else {
      current = candidate
    }
  }
  if (current !== '') lines.push(current)
  return lines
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

/** Keep at most `max` lines, marking a cut with a trailing ellipsis. */
function capLines(lines: readonly string[], max: number, inner: number): string[] {
  if (max <= 0) return []
  if (lines.length <= max) return [...lines]
  const kept = lines.slice(0, max)
  const last = kept[max - 1] ?? ''
  kept[max - 1] = stripTerminalSequences(truncateToWidth(`${last}…`, Math.max(1, inner), '…'))
  return kept
}
