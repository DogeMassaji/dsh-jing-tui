import {
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { SessionRow } from '../dsh/session-browser.js'
import { filterSessionRows, sessionLabel, workspaceLabel } from '../dsh/session-browser.js'
import type { SessionStatusSource } from '../dsh/session-status.js'
import { formatRelativeTime } from './format.js'
import { modalRows } from './modal.js'
import { sanitizeLine } from './sanitize.js'
import { statusDot } from './status-dot.js'
import type { Theme } from './theme.js'

export interface ResumeModalOptions {
  rows: readonly SessionRow[]
  now: number
  i18n: I18n
  theme: Theme
  currentSessionId?: string
  /** Home directory used to shorten each row's workspace path. */
  home?: string
  /** Live status view; absent when the process observes no session events. */
  status?: SessionStatusSource
  /** Rows to render at once; a function lets the dock reflow on resize. */
  maxVisible?: number | (() => number)
  onSelect: (row: SessionRow) => void
  onCancel: () => void
  /** Repaint hook for a live status change. */
  onChange?: () => void
  /** Remove one id from the durable visit order; the modal has already dropped the row. */
  onRemove?: (id: string) => void
  /** Keep only the current id in the durable visit order; the modal has already done so. */
  onClear?: () => void
}

/**
 * Searchable list of the sessions this process has visited. Rows arrive
 * already projected into visit order; typing filters them by title or path.
 */
export class ResumeModal implements Component, Focusable {
  private _focused = true
  private rows: readonly SessionRow[]
  private readonly filtered: SessionRow[]
  private selected = 0
  private loading = true
  private error: string | undefined
  /** Transient hint shown in place of the shortcut line (e.g. current-row Delete). */
  private message: string | undefined
  private disposed = false
  private readonly input: Input
  private readonly maxVisible: number | (() => number)
  private readonly unsubscribeStatus: () => void

  constructor(private readonly options: ResumeModalOptions) {
    this.rows = options.rows
    this.maxVisible = options.maxVisible ?? 8
    this.input = new Input({
      placeholder: options.i18n.t('modal.resume.search'),
      placeholderStyle: options.theme.muted,
    })
    this.input.focused = true
    this.filtered = this.computeFiltered()
    this.loading = options.rows.length === 0
    this.unsubscribeStatus = options.status?.subscribe(() => {
      if (!this.disposed) this.options.onChange?.()
    }) ?? (() => {})
  }

  /** Release the status subscription; safe to call more than once. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribeStatus()
  }

  /** Evaluated on every render so a dock resize never keeps a stale window. */
  private rowWindow(): number {
    const value = typeof this.maxVisible === 'function' ? this.maxVisible() : this.maxVisible
    return Math.max(1, Math.floor(value))
  }

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
    this.input.focused = value
  }

  setRows(rows: readonly SessionRow[]): void {
    this.rows = rows
    this.loading = false
    this.recompute()
  }

  setError(error: string | undefined): void {
    this.error = error
  }

  invalidate(): void {
    this.input.invalidate()
  }

  handleInput(data: string): void {
    // Any key dismisses the transient hint before it acts on the list.
    this.message = undefined
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'tab')) {
      // The picker serves one workspace; a stray Tab must not edit the search.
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
    if (matchesKey(data, 'enter')) {
      const row = this.filtered[this.selected]
      if (row === undefined) return
      // The current session is already open: close like Esc instead of a dead key.
      if (row.id === this.options.currentSessionId) this.options.onCancel()
      else this.options.onSelect(row)
      return
    }
    if (matchesKey(data, 'delete')) {
      this.removeSelected()
      return
    }
    if (matchesKey(data, 'ctrl+x')) {
      this.clearExceptCurrent()
      return
    }
    this.input.handleInput(data)
    this.selected = 0
    this.recompute()
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const body: string[] = []
    // Input draws its own `> ` prompt and pads to width; a second prefix would
    // render `> > Search …`.
    body.push(fit(this.input.render(inner).join(' '), inner))
    body.push('')

    if (this.error !== undefined) {
      body.push(this.options.theme.error(fit(this.error, inner)))
    } else if (this.rows.length === 0) {
      body.push(
        this.options.theme.muted(
          this.options.i18n.t(this.loading ? 'modal.resume.loading' : 'modal.resume.empty'),
        ),
      )
    } else if (this.filtered.length === 0) {
      body.push(this.options.theme.muted(this.options.i18n.t('modal.resume.noMatch')))
    } else {
      const windowSize = this.rowWindow()
      const start = Math.max(
        0,
        Math.min(this.selected - Math.floor(windowSize / 2), this.filtered.length - windowSize),
      )
      const end = Math.min(start + windowSize, this.filtered.length)
      for (let index = start; index < end; index += 1) {
        const row = this.filtered[index]
        if (row === undefined) continue
        const active = index === this.selected
        const current = row.id === this.options.currentSessionId
        const cursor = active ? '❯ ' : '  '
        const dot = statusDot(this.options.status?.get(row.id), this.options.theme)
        // One row per session: the status dot fixes the title column, then the
        // title and its metadata share the line so the half-screen budget fits
        // more history. The workspace path is required across workspaces.
        const marker = current ? `${this.options.i18n.t('modal.resume.current')} ` : ''
        const label = sanitizeLine(
          `${marker}${this.rowLabel(row)} · ${this.rowMeta(row)} · ${this.rowPath(row)}`,
        )
        const line = active
          ? `${this.options.theme.selected(cursor)}${dot} ${this.options.theme.selected(label)}`
          : `${cursor}${dot} ${label}`
        body.push(fit(line, inner))
      }
      if (start > 0 || end < this.filtered.length) {
        body.push(this.options.theme.muted(`  (${this.selected + 1}/${this.filtered.length})`))
      }
    }
    body.push('')
    const hint = this.message ?? this.options.i18n.t('modal.resume.hint')
    body.push(this.options.theme.muted(fit(hint, inner)))
    const title = this.options.i18n.t('modal.resume.title')
    const safe = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalRows(title, safe, width, this.options.theme)
  }

  private rowLabel(row: SessionRow): string {
    const label = sessionLabel(row)
    return label === '' ? this.options.i18n.t('modal.resume.untitled') : label
  }

  private rowMeta(row: SessionRow): string {
    return formatRelativeTime(row.createdAt, this.options.now, this.options.i18n)
  }

  private rowPath(row: SessionRow): string {
    return workspaceLabel(row.cwd, this.options.home ?? process.env.HOME)
  }

  private computeFiltered(): SessionRow[] {
    return filterSessionRows(this.rows, { query: this.input.getValue() })
  }

  private recompute(): void {
    const next = this.computeFiltered()
    this.filtered.length = 0
    this.filtered.push(...next)
    if (this.selected >= this.filtered.length) this.selected = Math.max(0, this.filtered.length - 1)
  }

  private move(delta: number): void {
    if (this.filtered.length === 0) return
    this.selected = Math.max(0, Math.min(this.filtered.length - 1, this.selected + delta))
  }

  /** Delete the visible row; the current session is protected. */
  private removeSelected(): void {
    const row = this.filtered[this.selected]
    if (row === undefined) return
    if (row.id === this.options.currentSessionId) {
      this.message = this.options.i18n.t('modal.resume.keepCurrent')
      return
    }
    this.rows = this.rows.filter((entry) => entry.id !== row.id)
    // The index now points at the following row, or clamps to the last one.
    this.recompute()
    this.options.onRemove?.(row.id)
  }

  /** Clear every non-current row, regardless of the search filter. */
  private clearExceptCurrent(): void {
    // Loading and error states do not show the persisted list: clearing then
    // would erase entries the user never had a chance to see.
    if (this.loading || this.error !== undefined) return
    const current = this.options.currentSessionId
    this.rows = current === undefined ? [] : this.rows.filter((row) => row.id === current)
    this.selected = 0
    // The user just wiped the list; keeping a filter that hides the surviving
    // current row would look like the clear deleted everything.
    this.input.setValue('')
    this.recompute()
    this.options.onClear?.()
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}
