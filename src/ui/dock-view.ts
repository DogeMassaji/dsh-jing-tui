import {
  matchesKey,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { DockData, DockPanel, JobRow, SubagentRow, SubagentStatus } from '../dsh/dock-controller.js'
import type { SessionRow, WorkspaceGroup } from '../dsh/session-browser.js'
import { sessionLabel } from '../dsh/session-browser.js'
import type { TodoItem } from '../dsh/types.js'
import { formatClock } from './format.js'
import type { Theme } from './theme.js'

export interface DockViewOptions {
  i18n: I18n
  theme: Theme
  data: DockData
  panel?: DockPanel
  width?: number
  height?: () => number
  now?: () => number
  currentSessionId?: () => string | undefined
  onSelectSession: (row: SessionRow) => void
  onEscape: () => void
  onPanelChange?: (panel: DockPanel) => void
  onWidthChange?: (width: number) => void
  onFocusChange?: (focused: boolean) => void
}

type WorkspaceItem =
  | { kind: 'group'; group: WorkspaceGroup }
  | { kind: 'session'; row: SessionRow; group: WorkspaceGroup }

const PANELS: readonly DockPanel[] = ['workspace', 'subagents', 'jobs', 'todo']
const MIN_WIDTH = 24
const MAX_WIDTH = 60

/**
 * Right-hand Dock: four keyboard-first sub-interfaces sharing one focus and
 * one scroll offset per panel. Printable keys are intentionally swallowed
 * while the Dock owns focus, so typing never leaks into the prompt.
 */
export class DockView implements Component, Focusable {
  readonly capturesViewportInput = true
  private _focused = false
  private data: DockData
  private panel: DockPanel
  private dockWidth: number
  private readonly i18n: I18n
  private readonly theme: Theme
  private readonly options: DockViewOptions
  private readonly selected: Record<DockPanel, number> = {
    workspace: 0,
    subagents: 0,
    jobs: 0,
    todo: 0,
  }
  private readonly scroll: Record<DockPanel, number> = {
    workspace: 0,
    subagents: 0,
    jobs: 0,
    todo: 0,
  }
  private readonly collapsed = new Set<string>()
  private readonly touchedGroups = new Set<string>()
  private lastCurrentCwd: string | undefined
  private detail: { kind: 'subagent'; id: string } | { kind: 'job'; id: string } | undefined
  private workspaceCache: { data: DockData; items: WorkspaceItem[] } | undefined
  private tabStarts: number[] = []

  constructor(options: DockViewOptions) {
    this.options = options
    this.i18n = options.i18n
    this.theme = options.theme
    this.data = options.data
    this.panel = options.panel ?? 'workspace'
    this.dockWidth = clampWidth(options.width ?? 32)
    this.ensureCollapsedDefaults()
  }

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    if (this._focused === value) return
    this._focused = value
    this.options.onFocusChange?.(value)
  }

  get currentPanel(): DockPanel {
    return this.panel
  }

  get width(): number {
    return this.dockWidth
  }

  get detailsOpen(): boolean {
    return this.detail !== undefined
  }

  setWidth(width: number): void {
    const next = clampWidth(width)
    if (next === this.dockWidth) return
    this.dockWidth = next
    this.options.onWidthChange?.(next)
  }

  setPanel(panel: DockPanel): void {
    if (this.panel === panel) return
    this.panel = panel
    this.detail = undefined
    this.options.onPanelChange?.(panel)
  }

  setData(data: DockData): void {
    this.data = data
    this.workspaceCache = undefined
    this.ensureCollapsedDefaults()
    this.clampSelection()
  }

  invalidate(): void {
    this.workspaceCache = undefined
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      if (this.detail !== undefined) {
        this.detail = undefined
        return
      }
      this.options.onEscape()
      return
    }
    if (matchesKey(data, 'shift+tab')) {
      this.cyclePanel(-1)
      return
    }
    if (matchesKey(data, 'tab')) {
      this.cyclePanel(1)
      return
    }

    switch (this.panel) {
      case 'workspace':
        this.handleWorkspaceInput(data)
        return
      case 'subagents':
        this.handleListInput(data, this.data.subagents.length, () => this.toggleSubagentDetail())
        return
      case 'jobs':
        this.handleListInput(data, this.data.jobs.length, () => this.toggleJobDetail())
        return
      case 'todo':
        this.handleListInput(data, this.data.todos.length, undefined)
        return
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === 'wheel') {
      this.handleWheel(event.wheelDelta ?? 0)
      return { handled: true, focus: true }
    }
    if (event.type !== 'press' && event.type !== 'click') return undefined
    if (event.y === 0) {
      const index = this.tabIndexAt(event.x)
      if (index !== undefined) this.setPanel(PANELS[index] as DockPanel)
      return { handled: true, focus: true, ...(event.type === 'press' ? { capture: true } : {}) }
    }
    if (this.detail === undefined) {
      const index = this.rowAt(event.y)
      if (index !== undefined) this.selectIndex(index)
    }
    return { handled: true, focus: true, ...(event.type === 'press' ? { capture: true } : {}) }
  }

  private rowAt(y: number): number | undefined {
    if (y < 1) return undefined
    const index = this.scroll[this.panel] + y - 1
    const length =
      this.panel === 'workspace'
        ? this.workspaceItems().length
        : this.panel === 'todo'
          ? this.data.todos.length
          : this.data[this.panel].length
    return index >= 0 && index < length ? index : undefined
  }

  private selectIndex(index: number): void {
    if (this.panel === 'workspace') this.selected.workspace = index
    else this.selected[this.panel] = index
  }

  render(width: number): readonly string[] {
    const w = Math.max(1, Math.min(Math.floor(width), this.dockWidth))
    const height = Math.max(4, this.options.height?.() ?? 24)
    const lines: string[] = []
    lines.push(this.renderTabs(w))
    const body = this.renderBody(w, height - 1)
    lines.push(...body)
    return lines
  }

  private handleWheel(delta: number): void {
    if (delta === 0) return
    const direction = delta < 0 ? -1 : 1
    if (this.detail !== undefined) {
      this.scroll[this.panel] = Math.max(0, this.scroll[this.panel] + direction)
      return
    }
    if (this.panel === 'workspace') {
      const length = this.workspaceItems().length
      this.selected.workspace = Math.max(0, Math.min(length - 1, this.selected.workspace + direction))
      return
    }
    const length = this.panel === 'todo' ? this.data.todos.length : this.data[this.panel].length
    this.selected[this.panel] = Math.max(0, Math.min(length - 1, this.selected[this.panel] + direction))
  }

  private renderTabs(width: number): string {
    const labels = PANELS.map((panel) => this.tabLabel(panel, width < 40))
    const rendered = truncateToWidth(this.tabTexts(labels), width, '…')
    return `${rendered}${' '.repeat(Math.max(0, width - visibleWidth(rendered)))}`
  }

  private tabTexts(labels: readonly string[]): string {
    this.tabStarts = []
    let column = 0
    const rendered: string[] = []
    for (let index = 0; index < labels.length; index += 1) {
      const label = labels[index] ?? ''
      this.tabStarts.push(column)
      const text = ` ${label} `
      rendered.push(
        PANELS[index] === this.panel
          ? this._focused
            ? this.theme.inverse(text)
            : this.theme.accent(text)
          : this.theme.muted(text),
      )
      column += visibleWidth(text)
    }
    return rendered.join('')
  }

  private renderBody(width: number, height: number): readonly string[] {
    const availability = this.data.availability
    if (this.panel === 'workspace') {
      if (!availability.sessions) return this.emptyLines(width, height, 'dock.unavailable.sessions')
      const items = this.workspaceItems()
      if (items.length === 0) return this.emptyLines(width, height, 'dock.empty.workspace')
      const lines = items.map((item, index) =>
        item.kind === 'group'
          ? this.groupLine(item.group, width, index === this.selected.workspace)
          : this.sessionLine(item.row, width, index === this.selected.workspace),
      )
      return this.window(lines, height, this.selected.workspace)
    }
    if (this.panel === 'subagents') {
      if (!availability.subagents) return this.emptyLines(width, height, 'dock.unavailable.subagents')
      if (this.data.subagents.length === 0) return this.emptyLines(width, height, 'dock.empty.subagents')
      if (this.detail?.kind === 'subagent') {
        const row = this.data.subagents.find((item) => item.id === this.detail?.id)
        if (row !== undefined) return this.detailLines(this.subagentDetail(row), width, height)
      }
      const lines = this.data.subagents.map((row, index) =>
        this.subagentLine(row, width, index === this.selected.subagents),
      )
      return this.window(lines, height, this.selected.subagents)
    }
    if (this.panel === 'jobs') {
      if (!availability.jobs) return this.emptyLines(width, height, 'dock.unavailable.jobs')
      if (this.data.jobs.length === 0) return this.emptyLines(width, height, 'dock.empty.jobs')
      if (this.detail?.kind === 'job') {
        const row = this.data.jobs.find((item) => item.id === this.detail?.id)
        if (row !== undefined) return this.detailLines(this.jobDetail(row), width, height)
      }
      const lines = this.data.jobs.map((row, index) => this.jobLine(row, width, index === this.selected.jobs))
      return this.window(lines, height, this.selected.jobs)
    }
    if (!availability.todo) return this.emptyLines(width, height, 'dock.unavailable.todo')
    if (this.data.todos.length === 0) return this.emptyLines(width, height, 'dock.empty.todo')
    const lines = this.data.todos.map((todo, index) => this.todoLine(todo, width, index === this.selected.todo))
    return this.window(lines, height, this.selected.todo)
  }

  private window(lines: readonly string[], height: number, selected: number): string[] {
    if (lines.length <= height) return [...lines]
    const maxScroll = Math.max(0, lines.length - height)
    let scroll = Math.min(this.scroll[this.panel], maxScroll)
    if (selected < scroll) scroll = selected
    if (selected >= scroll + height) scroll = selected - height + 1
    this.scroll[this.panel] = scroll
    return lines.slice(scroll, scroll + height)
  }

  private emptyLines(width: number, height: number, key: string): string[] {
    const text = truncateToWidth(` ${this.i18n.t(key)}`, width, '…')
    const lines = [this.theme.muted(text)]
    while (lines.length < height) lines.push('')
    return lines
  }

  private detailLines(lines: readonly string[], width: number, height: number): string[] {
    const wrapped: string[] = []
    for (const line of lines) {
      wrapped.push(truncateToWidth(line, width, '…'))
    }
    const maxScroll = Math.max(0, wrapped.length - height)
    const scroll = Math.min(this.scroll[this.panel], maxScroll)
    this.scroll[this.panel] = scroll
    return wrapped.slice(scroll, scroll + height)
  }

  private groupLine(group: WorkspaceGroup, width: number, selected: boolean): string {
    const collapsed = this.collapsed.has(group.cwd)
    const marker = collapsed ? '▸' : '▾'
    const current = group.current ? ` ${this.theme.accent('●')}` : ''
    const selector = selected ? '❯ ' : ' '
    const text = `${selector}${this.theme.muted(marker)} ${this.theme.bold(group.label)}${current}`
    return this.highlightSelection(truncateToWidth(text, width, '…'), width, selected)
  }

  private sessionLine(row: SessionRow, width: number, selected: boolean): string {
    const current = this.currentSessionId() === row.id
    const marker = current ? this.theme.accent('●') : ' '
    const title = sessionLabel(row)
    const meta: string[] = []
    if (row.live && !current) meta.push(this.i18n.t('dock.running'))
    if (row.enriched && row.turns > 0) {
      meta.push(
        row.turns === 1
          ? this.i18n.t('dock.turnShort')
          : this.i18n.t('dock.turnsShort', { count: row.turns }),
      )
    }
    if (row.lastActiveAt > 0) meta.push(formatClock(row.lastActiveAt))
    const suffix = meta.length === 0 ? '' : ` ${this.theme.muted(meta.join(' '))}`
    const selector = selected ? '❯' : ' '
    const prefix = ` ${selector} ${marker} `
    const label = truncateToWidth(title, Math.max(1, width - visibleWidth(prefix) - visibleWidth(suffix)), '…')
    const line = `${prefix}${current ? this.theme.accent(label) : label}${suffix}`
    return this.highlightSelection(truncateToWidth(line, width, '…'), width, selected)
  }

  /**
   * Selected rows invert like the app's modals; the `❯` marker keeps the
   * selection legible on monochrome terminals where inverse is a no-op.
   * Truncation inserts SGR resets, so strip them before painting or the
   * highlight would only cover the trailing padding.
   */
  private highlightSelection(line: string, width: number, selected: boolean): string {
    if (!selected) return line
    const plain = stripTerminalSequences(truncateToWidth(line, width, '…'))
    const padded = `${plain}${' '.repeat(Math.max(0, width - visibleWidth(plain)))}`
    return this.theme.inverse(padded)
  }

  private subagentLine(row: SubagentRow, width: number, selected: boolean): string {
    const marker = selected ? '❯' : ' '
    const status = this.statusLabel(row.status)
    const prefix = ` ${marker} `
    const duration = formatDuration(row.durationMs)
    const suffix = ` ${this.theme.muted(`${status} · ${duration}`)}`
    const label = truncateToWidth(
      row.label,
      Math.max(1, width - visibleWidth(prefix) - visibleWidth(suffix)),
      '…',
    )
    return truncateToWidth(`${prefix}${label}${suffix}`, width, '…')
  }

  private jobLine(row: JobRow, width: number, selected: boolean): string {
    const marker = selected ? '❯' : ' '
    const status = this.jobStatusLabel(row.status)
    const prefix = ` ${marker} `
    const suffix = ` ${this.theme.muted(`${status} · ${formatDuration(row.durationMs)}`)}`
    const label = truncateToWidth(
      row.label,
      Math.max(1, width - visibleWidth(prefix) - visibleWidth(suffix)),
      '…',
    )
    return truncateToWidth(`${prefix}${label}${suffix}`, width, '…')
  }

  private todoLine(todo: TodoItem, width: number, selected: boolean): string {
    const marker = selected ? '❯' : ' '
    const box = todo.status === 'completed' ? '[x]' : todo.status === 'in_progress' ? '[~]' : '[ ]'
    const paint =
      todo.status === 'completed'
        ? this.theme.muted
        : todo.status === 'in_progress'
          ? this.theme.accent
          : this.theme.text
    const time = this.data.todosUpdatedAt === undefined ? '' : `  ${this.theme.muted(formatClock(this.data.todosUpdatedAt))}`
    return truncateToWidth(` ${marker} ${paint(`${box} ${todo.content}`)}${time}`, width, '…')
  }

  private subagentDetail(row: SubagentRow): string[] {
    return [
      ` ${this.theme.bold(row.label)}`,
      ` ${this.i18n.t('dock.subagents')} · ${this.statusLabel(row.status)} · ${formatDuration(row.durationMs)}`,
      ` id ${row.id}`,
      ...(row.lastEvent === undefined ? [] : [` ${row.lastEvent}`]),
      ` ${this.i18n.t('dock.detail.hint')}`,
    ]
  }

  private jobDetail(row: JobRow): string[] {
    return [
      ` ${this.theme.bold(row.label)}`,
      ` ${row.kind} · ${this.jobStatusLabel(row.status)} · ${formatDuration(row.durationMs)}`,
      ` id ${row.id}`,
      ...(row.progress === undefined ? [] : [` ${row.progress}`]),
      ...(row.detail === undefined ? [] : [` ${row.detail}`]),
      ` ${this.i18n.t('dock.detail.hint')}`,
    ]
  }

  private handleWorkspaceInput(data: string): void {
    const items = this.workspaceItems()
    if (items.length === 0) return
    if (matchesKey(data, 'up')) {
      this.selected.workspace = Math.max(0, this.selected.workspace - 1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.selected.workspace = Math.min(items.length - 1, this.selected.workspace + 1)
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.selected.workspace = Math.max(0, this.selected.workspace - this.pageSize())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.selected.workspace = Math.min(items.length - 1, this.selected.workspace + this.pageSize())
      return
    }
    const item = items[this.selected.workspace]
    if (item === undefined) return
    if (matchesKey(data, 'left')) {
      if (item.kind === 'session') {
        this.selected.workspace = items.findIndex(
          (entry) => entry.kind === 'group' && entry.group.cwd === item.group.cwd,
        )
        if (this.selected.workspace < 0) this.selected.workspace = 0
      }
      this.collapsed.add(item.group.cwd)
      this.touchedGroups.add(item.group.cwd)
      this.workspaceCache = undefined
      return
    }
    if (matchesKey(data, 'right')) {
      this.collapsed.delete(item.group.cwd)
      this.touchedGroups.add(item.group.cwd)
      this.workspaceCache = undefined
      return
    }
    if (matchesKey(data, 'enter')) {
      if (item.kind === 'group') {
        if (this.collapsed.has(item.group.cwd)) this.collapsed.delete(item.group.cwd)
        else this.collapsed.add(item.group.cwd)
        this.touchedGroups.add(item.group.cwd)
        this.workspaceCache = undefined
        return
      }
      if (item.row.id === this.currentSessionId()) return
      this.options.onSelectSession(item.row)
    }
  }

  private handleListInput(data: string, length: number, onEnter?: () => void): void {
    if (length === 0) return
    const key = this.panel
    if (matchesKey(data, 'up')) {
      this.selected[key] = Math.max(0, this.selected[key] - 1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.selected[key] = Math.min(length - 1, this.selected[key] + 1)
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.scroll[key] = Math.max(0, this.scroll[key] - this.pageSize())
      this.selected[key] = Math.max(0, this.selected[key] - this.pageSize())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.scroll[key] = this.scroll[key] + this.pageSize()
      this.selected[key] = Math.min(length - 1, this.selected[key] + this.pageSize())
      return
    }
    if (matchesKey(data, 'enter')) onEnter?.()
  }

  private toggleSubagentDetail(): void {
    if (this.detail?.kind === 'subagent') {
      this.detail = undefined
      return
    }
    const row = this.data.subagents[this.selected.subagents]
    if (row !== undefined) this.detail = { kind: 'subagent', id: row.id }
  }

  private toggleJobDetail(): void {
    if (this.detail?.kind === 'job') {
      this.detail = undefined
      return
    }
    const row = this.data.jobs[this.selected.jobs]
    if (row !== undefined) this.detail = { kind: 'job', id: row.id }
  }

  private cyclePanel(delta: number): void {
    const index = PANELS.indexOf(this.panel)
    const next = PANELS[(index + delta + PANELS.length) % PANELS.length]
    if (next !== undefined) this.setPanel(next)
  }

  private tabIndexAt(x: number): number | undefined {
    for (let index = this.tabStarts.length - 1; index >= 0; index -= 1) {
      const start = this.tabStarts[index]
      if (start !== undefined && x >= start) return index
    }
    return undefined
  }

  private tabLabel(panel: DockPanel, short: boolean): string {
    const key = short ? `dock.short.${panel}` : `dock.${panel}`
    return this.i18n.t(key)
  }

  private workspaceItems(): WorkspaceItem[] {
    if (this.workspaceCache?.data === this.data) return this.workspaceCache.items
    const items: WorkspaceItem[] = []
    for (const group of this.data.workspaces) {
      items.push({ kind: 'group', group })
      if (this.collapsed.has(group.cwd)) continue
      for (const row of group.sessions) items.push({ kind: 'session', row, group })
    }
    this.workspaceCache = { data: this.data, items }
    return items
  }

  private knownWorkspaces = new Set<string>()

  private ensureCollapsedDefaults(): void {
    for (const group of this.data.workspaces) {
      if (!this.knownWorkspaces.has(group.cwd)) {
        this.knownWorkspaces.add(group.cwd)
        if (!group.current) this.collapsed.add(group.cwd)
      }
    }
    const current = this.data.workspaces.find((group) => group.current)
    if (current === undefined) return
    if (
      this.lastCurrentCwd !== undefined &&
      this.lastCurrentCwd !== current.cwd &&
      !this.touchedGroups.has(this.lastCurrentCwd)
    ) {
      this.collapsed.add(this.lastCurrentCwd)
    }
    this.lastCurrentCwd = current.cwd
    if (!this.touchedGroups.has(current.cwd)) this.collapsed.delete(current.cwd)
  }

  private clampSelection(): void {
    this.selected.workspace = clampIndex(this.selected.workspace, this.workspaceItems().length)
    this.selected.subagents = clampIndex(this.selected.subagents, this.data.subagents.length)
    this.selected.jobs = clampIndex(this.selected.jobs, this.data.jobs.length)
    this.selected.todo = clampIndex(this.selected.todo, this.data.todos.length)
  }

  private currentSessionId(): string | undefined {
    return this.options.currentSessionId?.()
  }

  private pageSize(): number {
    return Math.max(1, (this.options.height?.() ?? 24) - 2)
  }

  private statusLabel(status: SubagentStatus): string {
    switch (status) {
      case 'running':
        return this.theme.success(this.i18n.t('dock.subagent.running'))
      case 'completed':
        return this.theme.muted(this.i18n.t('dock.subagent.done'))
      case 'failed':
        return this.theme.error(this.i18n.t('dock.subagent.failed'))
      case 'cancelled':
        return this.theme.warning(this.i18n.t('dock.subagent.cancelled'))
      case 'inactive':
        return this.theme.muted(this.i18n.t('dock.subagent.inactive'))
    }
  }

  private jobStatusLabel(status: JobRow['status']): string {
    switch (status) {
      case 'running':
        return this.theme.success(this.i18n.t('dock.job.running'))
      case 'stopping':
        return this.theme.warning(this.i18n.t('dock.job.stopping'))
      case 'completed':
        return this.theme.muted(this.i18n.t('dock.job.completed'))
      case 'failed':
        return this.theme.error(this.i18n.t('dock.job.failed'))
      case 'killed':
        return this.theme.warning(this.i18n.t('dock.job.killed'))
    }
  }
}

/** Overlay wrapper: the Dock renders once, but focus/input forwards through here. */
export class DockOverlay implements Component, Focusable {
  readonly capturesViewportInput = true

  constructor(private readonly dock: DockView) {}

  get focused(): boolean {
    return this.dock.focused
  }

  set focused(value: boolean) {
    this.dock.focused = value
  }

  handleInput(data: string): void {
    this.dock.handleInput(data)
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return this.dock.handleMouse(event)
  }

  render(width: number): readonly string[] {
    return this.dock.render(width)
  }

  invalidate(): void {
    this.dock.invalidate()
  }
}

function clampWidth(width: number): number {
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(Number.isFinite(width) ? width : 32)))
}

function clampIndex(index: number, length: number): number {
  if (length === 0) return 0
  return Math.max(0, Math.min(length - 1, index))
}

function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, durationMs) / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m${String(Math.floor(seconds % 60)).padStart(2, '0')}s`
}
