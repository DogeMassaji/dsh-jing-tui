import {
  Input,
  matchesKey,
  truncateToWidth,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import {
  BACKGROUND_TABS,
  type BackgroundData,
  type BackgroundTab,
  type SubagentSummary,
  type TaskSummary,
  type WorkspaceSummary,
} from '../dsh/background.js'
import { workspaceLabel } from '../dsh/session-browser.js'
import type { I18n } from '../i18n/index.js'
import { modalRows, MODAL_CHROME_ROWS } from './modal.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

/**
 * Rows outside the list and the hint: title chrome (rule, title, blank), the
 * tab bar, its blank, the search row, its blank and the blank above the hint.
 */
const MODAL_FIXED_ROWS = MODAL_CHROME_ROWS + 5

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
  onCancel: () => void
}

/**
 * Read-only background view: one dock modal with workspace / tasks /
 * subagents tabs, a shared search field, one-row entries and a hint bar.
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
    // Read-only view: Enter never opens or applies anything.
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

    const state = this.states.get(this.tab)
    const hints = this.hintLines(inner)
    body.push(...this.stateLines(state, inner, hints.length))

    body.push('')
    for (const line of hints) body.push(this.options.theme.muted(line))
    return modalRows(this.options.i18n.t('modal.bg.title'), body, width, this.options.theme)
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
    this.rows = data === undefined ? [] : this.formatRows(data)
    this.recompute()
    this.options.onChange?.()
  }

  private switchTab(direction: number): void {
    const index = BACKGROUND_TABS.indexOf(this.tab)
    const count = BACKGROUND_TABS.length
    this.tab = BACKGROUND_TABS[(index + direction + count) % count] ?? this.tab
    this.selected = 0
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
      case 'workspace':
        return data.items.map((item) => ({ id: item.cwd, text: this.workspaceText(item) }))
      case 'tasks':
        return data.items.map((item) => ({ id: item.id, text: this.taskText(item) }))
      case 'subagents':
        return data.items.map((item) => ({
          id: item.id,
          text: this.subagentText(item),
          ...(item.kind === 'diagnostic' ? { muted: true } : {}),
        }))
      case 'unavailable':
        return []
    }
  }

  private workspaceText(item: WorkspaceSummary): string {
    const i18n = this.options.i18n
    const label = workspaceLabel(item.cwd, this.options.home ?? process.env.HOME)
    const count = i18n.t(
      item.count === 1 ? 'modal.bg.workspace.countOne' : 'modal.bg.workspace.count',
      { count: item.count },
    )
    const title = item.title ?? i18n.t('modal.bg.workspace.untitled')
    return sanitizeLine(`${label}  ·  ${count}  ·  ${title}`)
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
