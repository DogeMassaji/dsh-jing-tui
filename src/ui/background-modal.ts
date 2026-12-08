import {
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import {
  BACKGROUND_TABS,
  type BackgroundData,
  type BackgroundTab,
  type SubagentSummary,
  type TaskSummary,
} from '../dsh/background.js'
import { workspaceLabel } from '../dsh/session-browser.js'
import {
  workspaceKey,
  type WorkspaceBoard,
  type WorkspaceRow,
  type WorkspaceSessionRow,
} from '../dsh/workspaces.js'
import type { I18n } from '../i18n/index.js'
import { formatRelativeTime } from './format.js'
import { modalRows, MODAL_CHROME_ROWS } from './modal.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

/**
 * Rows outside the list and the hint: title chrome (rule, title, blank), the
 * tab bar, its blank, the search row, its blank and the blank above the hint.
 */
const MODAL_FIXED_ROWS = MODAL_CHROME_ROWS + 5

/** The workspace tab adds one column-header row above its two panes. */
const WORKSPACE_HEADER_ROWS = 1

/** One rendered list row. `muted` marks a diagnostic that is not a child. */
interface Row {
  id: string
  text: string
  muted?: boolean
}

interface TabState {
  phase: 'loading' | 'ready' | 'failed'
  data?: BackgroundData
  error?: string
}

type Pane = 'workspaces' | 'sessions'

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

export interface BackgroundModalOptions {
  /** Tab shown first; `/tasks` and `/subagents` land on their own tab. */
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
  /** Clock for relative timestamps; injectable for tests. */
  now?: () => number
  /** Workspace mutations; absent when the composition has no registry. */
  actions?: BackgroundWorkspaceActions
  onCancel: () => void
}

/**
 * Background view: one dock modal with workspace / tasks / subagents tabs.
 * The workspace tab is a two-pane browser (workspaces on the left, that
 * workspace's sessions on the right) whose mutations are delegated to the App;
 * tasks and subagents keep the read-only single searchable list.
 *
 * Each tab owns its load state. Switching tabs reloads that tab and resets the
 * query, and a stale response can never overwrite a newer tab because every
 * read is tagged with a generation.
 */
export class BackgroundModal implements Component, Focusable {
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
  private closed = false

  private board: WorkspaceBoard | undefined
  private pane: Pane = 'workspaces'
  private workspaceCursor = 0
  private sessionCursor = 0
  private selectedWorkspaceKey: string | undefined
  private selectedSessionId: string | undefined
  private selectAfterReload: string | undefined
  private showArchived = false

  constructor(private readonly options: BackgroundModalOptions) {
    this.tab = options.tab
    this.maxVisible = options.maxVisible ?? 8
    this.maxRows = options.maxRows
    this.input = new Input({
      placeholder: options.i18n.t('modal.bg.search'),
      placeholderStyle: options.theme.muted,
    })
    this.input.focused = true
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

  handleInput(data: string): void {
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
    this.input.handleInput(data)
    this.selected = 0
    this.recompute()
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const body: string[] = []
    body.push(this.tabBar(inner))
    body.push('')
    body.push(this.options.theme.muted(fit(this.input.render(inner).join(' '), inner)))
    body.push('')

    if (this.tab === 'workspace') {
      body.push(...this.renderWorkspace(inner))
    } else {
      const state = this.states.get(this.tab)
      const hints = this.hintLines(inner)
      body.push(...this.stateLines(state, inner, hints.length))
      body.push('')
      for (const line of hints) body.push(this.options.theme.muted(line))
    }
    return modalRows(this.options.i18n.t('modal.bg.title'), body, width, this.options.theme)
  }

  // ---- workspace tab -------------------------------------------------------

  private handleWorkspaceInput(data: string): void {
    const managed = this.board?.managed === true
    if (matchesKey(data, 'left')) {
      if (managed) this.switchPane('workspaces')
      return
    }
    if (matchesKey(data, 'right')) {
      if (managed) this.switchPane('sessions')
      return
    }
    if (matchesKey(data, 'alt+n')) {
      if (!this.requiresRegistry()) return
      this.runAction(() => this.options.actions?.createWorkspace())
      return
    }
    if (matchesKey(data, 'alt+w')) {
      const row = this.selectedWorkspace()
      if (row === undefined || row.synthetic) return
      if (!this.requiresRegistry()) return
      this.runAction(() => this.options.actions?.deleteWorkspace(row))
      return
    }
    if (matchesKey(data, 'alt+a')) {
      this.showArchived = !this.showArchived
      this.clampCursors()
      return
    }
    if (matchesKey(data, 'ctrl+n')) {
      const row = this.selectedWorkspace()
      if (row === undefined || !this.requiresRegistry()) return
      this.runAction(() => this.options.actions?.newSession(row.path))
      return
    }
    if (matchesKey(data, 'ctrl+r')) {
      if (this.pane === 'workspaces') {
        const row = this.selectedWorkspace()
        if (row === undefined) return
        if (!this.requiresRegistry()) return
        this.runAction(() => this.options.actions?.renameWorkspace(row))
      } else {
        const row = this.selectedSession()
        if (row === undefined) return
        this.runAction(() => this.options.actions?.renameSession(row))
      }
      return
    }
    if (matchesKey(data, 'ctrl+d')) {
      if (this.pane !== 'sessions') return
      const row = this.selectedSession()
      if (row === undefined) return
      if (!this.requiresRegistry()) return
      this.runAction(() =>
        this.options.actions === undefined
          ? undefined
          : row.archived
            ? this.options.actions.unarchiveSession(row)
            : this.options.actions.archiveSession(row),
      )
      return
    }
    if (matchesKey(data, 'ctrl+p')) {
      if (this.pane !== 'sessions') return
      const row = this.selectedSession()
      if (row === undefined || !this.requiresRegistry()) return
      this.runAction(() => this.options.actions?.togglePin(row))
      return
    }
    if (matchesKey(data, 'enter')) {
      if (!managed) return
      if (this.pane === 'workspaces') {
        this.switchPane('sessions')
        return
      }
      const row = this.selectedSession()
      if (row === undefined || row.current) return
      this.runAction(() => this.options.actions?.openSession(row))
      return
    }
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
    this.input.handleInput(data)
    if (this.pane === 'workspaces') this.workspaceCursor = 0
    else this.sessionCursor = 0
    this.recomputeWorkspace()
  }

  private renderWorkspace(inner: number): string[] {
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
    if (!board.managed) return this.renderDegraded(inner)

    const hints = this.workspaceHintLines(inner)
    const maxRows = this.rowBudget()
    const visible = Number.isFinite(maxRows)
      ? Math.max(1, maxRows - MODAL_FIXED_ROWS - WORKSPACE_HEADER_ROWS - hints.length)
      : Math.min(this.rowWindow(), 12)
    const windowSize = Math.min(this.rowWindow(), visible)
    const workspaces = this.visibleWorkspaces()
    const sessions = this.visibleSessions()

    const lines: string[] = [this.workspaceHeaders(inner, workspaces.length, sessions.length)]
    if (inner < 50) {
      // Too narrow for two readable columns: keep the focused pane full width.
      const focused = this.pane === 'workspaces'
      const rows: readonly (WorkspaceRow | WorkspaceSessionRow)[] = focused ? workspaces : sessions
      const cursor = focused ? this.workspaceCursor : this.sessionCursor
      lines.push(
        ...this.paneLines(
          rows,
          cursor,
          windowSize,
          true,
          focused
            ? (row, isCursor, isFocused) =>
                this.workspaceLine(row as WorkspaceRow, isCursor, isFocused)
            : (row, isCursor, isFocused) =>
                this.sessionLine(row as WorkspaceSessionRow, isCursor, isFocused),
          this.paneEmptyText(),
          inner,
        ),
      )
    } else {
      const left = this.paneLines(
        workspaces,
        this.workspaceCursor,
        windowSize,
        this.pane === 'workspaces',
        (row, isCursor, isFocused) => this.workspaceLine(row, isCursor, isFocused),
        this.paneEmptyText('workspaces'),
        inner,
      )
      const right = this.paneLines(
        sessions,
        this.sessionCursor,
        windowSize,
        this.pane === 'sessions',
        (row, isCursor, isFocused) => this.sessionLine(row, isCursor, isFocused),
        this.paneEmptyText('sessions'),
        inner,
      )
      lines.push(...this.splitPanes(left, right, inner))
    }
    lines.push('')
    for (const line of hints) lines.push(theme.muted(line))
    return lines
  }

  /** Read-only fallback when the composition has no workspace registry. */
  private renderDegraded(inner: number): string[] {
    const i18n = this.options.i18n
    const theme = this.options.theme
    const hints = this.workspaceHintLines(inner)
    const maxRows = this.rowBudget()
    const visible = Number.isFinite(maxRows)
      ? Math.max(1, maxRows - MODAL_FIXED_ROWS - WORKSPACE_HEADER_ROWS - hints.length)
      : Math.min(this.rowWindow(), 12)
    const windowSize = Math.min(this.rowWindow(), visible)
    const workspaces = this.visibleWorkspaces()
    const lines: string[] = [
      pad(theme.muted(fit(i18n.t('modal.bg.workspaces.header', { count: workspaces.length }), inner)), inner),
    ]
    lines.push(
      ...this.paneLines(
        workspaces,
        this.workspaceCursor,
        windowSize,
        true,
        (row, isCursor, isFocused) => this.workspaceLine(row, isCursor, isFocused),
        this.paneEmptyText('workspaces'),
        inner,
      ),
    )
    lines.push('')
    for (const line of hints) lines.push(theme.muted(line))
    return lines
  }

  /**
   * One pane's visible rows. An empty list renders its empty text instead of a
   * blank column, so a workspace without sessions still says why.
   */
  private paneLines<T>(
    rows: readonly T[],
    cursor: number,
    windowSize: number,
    focusedPane: boolean,
    format: (row: T, cursor: boolean, focused: boolean) => string,
    emptyText: string,
    inner: number,
  ): string[] {
    if (rows.length === 0) return [this.options.theme.muted(fit(emptyText, inner))]
    const count = rows.length
    const start = Math.max(0, Math.min(cursor - Math.floor(windowSize / 2), count - windowSize))
    const end = Math.min(start + windowSize, count)
    const lines: string[] = []
    for (let index = start; index < end; index += 1) {
      const row = rows[index]
      if (row === undefined) continue
      lines.push(format(row, index === cursor, focusedPane && index === cursor))
    }
    return lines
  }

  private workspaceHeaders(inner: number, workspaceCount: number, sessionCount: number): string {
    const theme = this.options.theme
    const i18n = this.options.i18n
    const workspace = this.selectedWorkspace()
    const title = sanitizeLine(workspace?.title ?? '—')
    const path = sanitizeLine(workspace?.path ?? '—')
    if (inner < 50) {
      const header = this.pane === 'workspaces'
        ? i18n.t('modal.bg.workspaces.header', { count: workspaceCount })
        : `${i18n.t('modal.bg.sessions.header', { title, path })}  ·  ${sessionCount}`
      return theme.muted(fit(header, inner))
    }
    const leftWidth = this.leftWidth(inner)
    const rightWidth = Math.max(1, inner - leftWidth - 3)
    const left = pad(
      theme.muted(fit(i18n.t('modal.bg.workspaces.header', { count: workspaceCount }), leftWidth)),
      leftWidth,
    )
    const header = i18n.t('modal.bg.sessions.header', { title, path })
    const right = fit(`${header}  ·  ${sessionCount}`, rightWidth)
    return `${left}${theme.muted(' │ ')}${theme.muted(pad(right, rightWidth))}`
  }

  private splitPanes(
    left: readonly (string | undefined)[],
    right: readonly (string | undefined)[],
    inner: number,
  ): string[] {
    const theme = this.options.theme
    if (inner < 50) {
      const focused = this.pane === 'workspaces' ? left : right
      return focused.map((line) => pad(fit(line ?? '', inner), inner))
    }
    const leftWidth = this.leftWidth(inner)
    const rightWidth = Math.max(1, inner - leftWidth - 3)
    const count = Math.max(left.length, right.length)
    const lines: string[] = []
    for (let index = 0; index < count; index += 1) {
      const leftLine = pad(fit(left[index] ?? '', leftWidth), leftWidth)
      const rightLine = pad(fit(right[index] ?? '', rightWidth), rightWidth)
      lines.push(`${leftLine}${theme.muted(' │ ')}${rightLine}`)
    }
    return lines
  }

  private leftWidth(inner: number): number {
    return Math.max(20, Math.floor((inner - 3) * 0.42))
  }

  private paneEmptyText(pane: Pane = this.pane): string {
    const i18n = this.options.i18n
    if (this.input.getValue().trim() !== '') return i18n.t('modal.bg.noMatch')
    return i18n.t(pane === 'workspaces' ? 'modal.bg.workspaces.empty' : 'modal.bg.sessions.empty')
  }

  private workspaceLine(row: WorkspaceRow, cursor: boolean, focused: boolean): string {
    const i18n = this.options.i18n
    const pointer = cursor ? '❯ ' : '  '
    const mark = row.current ? '● ' : row.synthetic ? '○ ' : '  '
    const suffix = row.synthetic ? `  ${i18n.t('modal.bg.workspace.synthetic')}` : ''
    const path = workspaceLabel(row.path, this.options.home ?? process.env.HOME)
    const text = sanitizeLine(
      `${pointer}${mark}${row.title}  ·  ${row.sessionCount}  ·  ${path}${suffix}`,
    )
    return focused && cursor ? this.options.theme.selected(text) : text
  }

  private sessionLine(row: WorkspaceSessionRow, cursor: boolean, focused: boolean): string {
    const i18n = this.options.i18n
    const pointer = cursor ? '❯ ' : '  '
    const star = row.pinned ? '★ ' : '  '
    const title = row.title ?? i18n.t('modal.bg.workspace.untitled')
    const now = this.options.now?.() ?? Date.now()
    const time = formatRelativeTime(row.createdAt, now, i18n)
    const marks = [
      row.current ? i18n.t('modal.bg.session.current') : '',
      row.archived ? i18n.t('modal.bg.session.archived') : '',
    ]
      .filter((mark) => mark !== '')
      .join(' ')
    const text = sanitizeLine(
      `${pointer}${star}${title}  ·  ${time}${marks === '' ? '' : `  ${marks}`}`,
    )
    if (focused && cursor) return this.options.theme.selected(text)
    return row.archived ? this.options.theme.muted(text) : text
  }

  private workspaceHintLines(inner: number): string[] {
    const key = this.board?.managed === false
      ? 'modal.bg.workspace.degradedHint'
      : 'modal.bg.workspace.hint'
    const hints = wrap(this.options.i18n.t(key), inner)
    const maxRows = this.rowBudget()
    if (!Number.isFinite(maxRows)) return hints.slice(0, 2)
    const allowed = Math.max(0, maxRows - MODAL_FIXED_ROWS - WORKSPACE_HEADER_ROWS - 1)
    return capLines(hints, Math.min(2, allowed), inner)
  }

  private visibleWorkspaces(): readonly WorkspaceRow[] {
    const board = this.board
    if (board === undefined) return []
    const query = this.pane === 'workspaces' ? this.input.getValue().trim().toLocaleLowerCase() : ''
    if (query === '') return board.workspaces
    return board.workspaces.filter((row) =>
      `${row.title} ${row.path}`.toLocaleLowerCase().includes(query),
    )
  }

  private visibleSessions(): readonly WorkspaceSessionRow[] {
    const workspace = this.selectedWorkspace()
    const board = this.board
    if (workspace === undefined || board === undefined) return []
    const all = board.sessions.get(workspaceKey(workspace)) ?? []
    const visible = this.showArchived ? all : all.filter((row) => !row.archived)
    const query = this.pane === 'sessions' ? this.input.getValue().trim().toLocaleLowerCase() : ''
    if (query === '') return visible
    return visible.filter((row) =>
      `${row.title ?? ''} ${row.id}`.toLocaleLowerCase().includes(query),
    )
  }

  private selectedWorkspace(): WorkspaceRow | undefined {
    return this.visibleWorkspaces()[this.workspaceCursor] ?? this.visibleWorkspaces()[0]
  }

  private selectedSession(): WorkspaceSessionRow | undefined {
    return this.visibleSessions()[this.sessionCursor]
  }

  private switchPane(next: Pane): void {
    if (this.pane === next) return
    this.pane = next
    this.input.setValue('')
    this.clampCursors()
  }

  private clampCursors(): void {
    const workspaces = this.visibleWorkspaces()
    if (this.workspaceCursor >= workspaces.length) {
      this.workspaceCursor = Math.max(0, workspaces.length - 1)
    }
    const sessions = this.visibleSessions()
    if (this.sessionCursor >= sessions.length) {
      this.sessionCursor = Math.max(0, sessions.length - 1)
    }
    const selected = this.visibleWorkspaces()[this.workspaceCursor]
    if (selected !== undefined) this.selectedWorkspaceKey = workspaceKey(selected)
    this.selectedSessionId = sessions[this.sessionCursor]?.id
  }

  private recomputeWorkspace(): void {
    this.clampCursors()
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
        if (!this.closed && this.tab === 'workspace') this.request('workspace')
      })
  }

  // ---- shared -------------------------------------------------------------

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
  private request(tab: BackgroundTab): void {
    const generation = ++this.generation
    this.inflight?.abort()
    const controller = new AbortController()
    this.inflight = controller
    this.states.set(tab, { phase: 'loading' })
    this.syncRows()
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
  }

  /** Close from any state: cancel the in-flight read, then hand off to the dock. */
  private cancel(): void {
    if (this.closed) return
    this.closed = true
    this.inflight?.abort()
    this.options.onCancel()
  }

  /** Rebuild the formatted rows of the active tab and notify the dock. */
  private syncRows(): void {
    const state = this.states.get(this.tab)
    const data = state?.phase === 'ready' ? state.data : undefined
    this.board = data?.kind === 'workspace' ? data.board : undefined
    this.rows =
      data !== undefined && data.kind !== 'workspace' ? this.formatRows(data) : []
    if (this.board !== undefined) {
      // The degraded list has no session pane; keep the cursor on workspaces.
      if (!this.board.managed) this.pane = 'workspaces'
      this.restoreWorkspaceCursor()
    }
    this.recompute()
    this.options.onChange?.()
  }

  /**
   * Preserve both selections across a reload: a pinned or archived row can
   * move in the list, and the cursor must follow the same session.
   */
  private restoreWorkspaceCursor(): void {
    const workspaces = this.visibleWorkspaces()
    if (this.selectedWorkspaceKey !== undefined) {
      const index = workspaces.findIndex((row) => workspaceKey(row) === this.selectedWorkspaceKey)
      if (index >= 0) this.workspaceCursor = index
    }
    if (this.selectAfterReload !== undefined) {
      const index = workspaces.findIndex((row) => workspaceKey(row) === this.selectAfterReload)
      if (index >= 0) {
        this.workspaceCursor = index
        this.selectedWorkspaceKey = this.selectAfterReload
      }
      this.selectAfterReload = undefined
    }
    if (this.selectedSessionId !== undefined) {
      const index = this.visibleSessions().findIndex((row) => row.id === this.selectedSessionId)
      if (index >= 0) this.sessionCursor = index
    }
    this.clampCursors()
  }

  private switchTab(direction: number): void {
    const index = BACKGROUND_TABS.indexOf(this.tab)
    const count = BACKGROUND_TABS.length
    this.tab = BACKGROUND_TABS[(index + direction + count) % count] ?? this.tab
    this.selected = 0
    this.workspaceCursor = 0
    this.sessionCursor = 0
    this.pane = 'workspaces'
    this.showArchived = false
    this.selectedWorkspaceKey = undefined
    this.selectedSessionId = undefined
    this.input.setValue('')
    this.request(this.tab)
  }

  private tabBar(inner: number): string {
    const theme = this.options.theme
    const i18n = this.options.i18n
    const line = BACKGROUND_TABS.map((tab) => {
      const label = ` ${i18n.t(`modal.bg.tab.${tab}`)} `
      return tab === this.tab ? theme.selected(label) : theme.muted(label)
    }).join(' ')
    return fit(line, inner)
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
      const text = sanitizeLine(i18n.t('modal.bg.failed', { reason: state.error ?? '' }))
      return [theme.error(fit(text, inner))]
    }
    const data = state.data
    if (data?.kind === 'unavailable') {
      return [theme.muted(fit(this.unavailableText(data.reason), inner))]
    }
    if (this.filtered.length === 0) {
      const text = this.input.getValue().trim() === ''
        ? this.emptyText()
        : i18n.t('modal.bg.noMatch')
      return [theme.muted(fit(text, inner))]
    }
    // One row is held back for the pager: reserving it is cheaper than
    // recomputing the window after the fact, and an unused row is harmless.
    const budget = Number.isFinite(this.rowBudget())
      ? Math.max(1, this.rowBudget() - MODAL_FIXED_ROWS - hintRows - 1)
      : this.rowWindow()
    const { start, end } = this.window(Math.min(this.rowWindow(), budget))
    const lines: string[] = []
    for (let index = start; index < end; index += 1) {
      const row = this.filtered[index]
      if (row === undefined) continue
      const cursor = index === this.selected
      const line = fit(`${cursor ? '❯ ' : '  '}${row.text}`, inner)
      if (cursor) lines.push(theme.selected(line))
      else if (row.muted === true) lines.push(theme.muted(line))
      else lines.push(line)
    }
    if (start > 0 || end < this.filtered.length) {
      lines.push(theme.muted(`  (${this.selected + 1}/${this.filtered.length})`))
    }
    return lines
  }

  /**
   * Hints are cut before the list: the static key guidance keeps priority and
   * one list row always survives the half-screen budget.
   */
  private hintLines(inner: number): string[] {
    const maxRows = this.rowBudget()
    // Hints give way to one list row and one pager row before they are cut.
    const allowed = Number.isFinite(maxRows)
      ? Math.max(0, maxRows - MODAL_FIXED_ROWS - 2)
      : 2
    if (allowed <= 0) return []
    const text = this.options.i18n.t('modal.bg.hint')
    const lines = wrap(text, inner)
    return capLines(lines, Math.min(2, allowed), inner)
  }

  private formatRows(data: BackgroundData): Row[] {
    switch (data.kind) {
      case 'tasks':
        return data.items.map((item) => ({ id: item.id, text: this.taskText(item) }))
      case 'subagents':
        return data.items.map((item) => ({
          id: item.id,
          text: this.subagentText(item),
          ...(item.kind === 'diagnostic' ? { muted: true } : {}),
        }))
      case 'workspace':
      case 'unavailable':
        return []
    }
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
    if (this.tab === 'workspace') {
      if (this.pane === 'workspaces') {
        const count = this.visibleWorkspaces().length
        if (count === 0) return
        this.workspaceCursor = (this.workspaceCursor + delta + count) % count
        this.sessionCursor = 0
        this.clampCursors()
      } else {
        const count = this.visibleSessions().length
        if (count === 0) return
        this.sessionCursor = Math.max(0, Math.min(count - 1, this.sessionCursor + delta))
        this.clampCursors()
      }
      return
    }
    const count = this.filtered.length
    if (count === 0) return
    this.selected = Math.max(0, Math.min(count - 1, this.selected + delta))
  }

  /** Rebuild the filtered list; a new query always starts from the first row. */
  private recompute(): void {
    const query = this.input.getValue().trim().toLocaleLowerCase()
    const next =
      query === ''
        ? [...this.rows]
        : this.rows.filter((row) => row.text.toLocaleLowerCase().includes(query))
    this.filtered.length = 0
    this.filtered.push(...next)
    if (this.selected >= this.filtered.length) this.selected = Math.max(0, this.filtered.length - 1)
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}

/** Right-pad a styled line to a column width; the pad stays unstyled. */
function pad(value: string, width: number): string {
  const current = visibleWidth(value)
  if (current >= width) return value
  return `${value}${' '.repeat(width - current)}`
}

function wrap(value: string, width: number): string[] {
  // The hint is one sentence; wrapping it with the shared helper would pull in
  // ANSI handling the line does not need, so a plain slice per width is enough.
  const words = value.split(' ')
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current === '' ? word : `${current} ${word}`
    if (current !== '' && candidate.length > width) {
      lines.push(current)
      current = word
    } else {
      current = candidate
    }
  }
  if (current !== '') lines.push(current)
  return lines
}

/** Keep at most `max` lines, marking a cut with a trailing ellipsis. */
function capLines(lines: readonly string[], max: number, inner: number): string[] {
  if (max <= 0) return []
  if (lines.length <= max) return [...lines]
  const kept = lines.slice(0, max)
  const last = kept[max - 1] ?? ''
  kept[max - 1] = truncateToWidth(`${last}…`, Math.max(1, inner), '…')
  return kept
}
