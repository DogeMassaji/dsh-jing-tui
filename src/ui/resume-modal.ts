import {
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { SessionRow, SessionScope } from '../dsh/session-browser.js'
import { filterSessionRows, sessionLabel, workspaceLabel } from '../dsh/session-browser.js'
import { formatRelativeTime } from './format.js'
import { modalRows } from './modal.js'
import type { Theme } from './theme.js'

export interface ResumeModalOptions {
  rows: readonly SessionRow[]
  cwd: string
  now: number
  i18n: I18n
  theme: Theme
  scope?: SessionScope
  currentSessionId?: string
  /** Rows to render at once; a function lets the dock reflow on resize. */
  maxVisible?: number | (() => number)
  onSelect: (row: SessionRow) => void
  onCancel: () => void
}

/**
 * Searchable session workbench. Typing filters the rows locally; `Tab`
 * switches between the current workspace and all workspaces. The parent keeps
 * feeding rows while history enrichment completes.
 */
export class ResumeModal implements Component, Focusable {
  private _focused = true
  private rows: readonly SessionRow[]
  private readonly filtered: SessionRow[]
  private selected = 0
  private loading = true
  private error: string | undefined
  private scope: SessionScope
  private readonly input: Input
  private readonly maxVisible: number | (() => number)

  constructor(private readonly options: ResumeModalOptions) {
    this.rows = options.rows
    this.scope = options.scope ?? 'current-cwd'
    this.maxVisible = options.maxVisible ?? 8
    this.input = new Input({
      placeholder: options.i18n.t('modal.resume.search'),
      placeholderStyle: options.theme.muted,
    })
    this.input.focused = true
    this.filtered = this.computeFiltered()
    this.loading = options.rows.length === 0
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
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'tab')) {
      this.scope = this.scope === 'current-cwd' ? 'all' : 'current-cwd'
      this.selected = 0
      this.recompute()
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
      if (row !== undefined && row.id !== this.options.currentSessionId) this.options.onSelect(row)
      return
    }
    this.input.handleInput(data)
    this.selected = 0
    this.recompute()
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const body: string[] = []
    const scopeLabel =
      this.scope === 'current-cwd'
        ? this.options.i18n.t('modal.resume.scope.current')
        : this.options.i18n.t('modal.resume.scope.all')
    // Input draws its own `> ` prompt and pads to width; a second prefix would
    // render `> > Search …`.
    body.push(fit(this.input.render(inner).join(' '), inner))
    body.push(this.options.theme.muted(fit(scopeLabel, inner)))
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
        // One row per session: title and its metadata share the line so the
        // half-screen budget fits more history.
        const label = `${active ? '❯ ' : '  '}${current ? '● ' : ''}${sessionLabel(row)} · ${this.rowMeta(row)}`
        body.push(active ? this.options.theme.selected(fit(label, inner)) : fit(label, inner))
      }
      if (start > 0 || end < this.filtered.length) {
        body.push(this.options.theme.muted(`  (${this.selected + 1}/${this.filtered.length})`))
      }
    }
    body.push('')
    body.push(this.options.theme.muted(fit(this.options.i18n.t('modal.resume.hint'), inner)))
    const title = `${this.options.i18n.t('modal.resume.title')} · ${scopeLabel}`
    const safe = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalRows(title, safe, width, this.options.theme)
  }

  private rowMeta(row: SessionRow): string {
    const pieces: string[] = []
    if (row.enriched) {
      pieces.push(
        row.turns === 1
          ? this.options.i18n.t('modal.resume.turn')
          : this.options.i18n.t('modal.resume.turns', { count: row.turns }),
      )
      if (row.model !== undefined) pieces.push(this.options.i18n.t('modal.resume.model', { model: row.model }))
    } else {
      pieces.push(this.options.i18n.t('modal.resume.loadingDetail'))
    }
    pieces.push(formatRelativeTime(row.lastActiveAt, this.options.now, this.options.i18n))
    pieces.push(workspaceLabel(row.cwd))
    return pieces.filter((piece) => piece.trim() !== '').join(' · ')
  }

  private computeFiltered(): SessionRow[] {
    return filterSessionRows(this.rows, {
      scope: this.scope,
      cwd: this.options.cwd,
      query: this.input.getValue(),
    })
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
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}
