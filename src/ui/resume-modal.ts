import {
  type Component,
  type Focusable,
  matchesKey,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
} from '@earendil-works/pi-tui'
import { sessionLabel, type SessionRow, workspaceLabel } from '../core/session/catalog.js'
import type { SessionStatusSource } from '../core/session/status.js'
import { workspaceName } from '../core/session/workspaces.js'
import type { I18n } from '../i18n/index.js'
import { formatRelativeTime } from './format.js'
import { modalRows } from './modal.js'
import { fitHintBlock, pagerLine, truncatePlain } from './modal-primitives.js'
import {
  flattenResumeGroups,
  groupResumeRows,
  type ResumeDisplayRow,
  resumeActivityAt,
  resumeSessionRows,
} from './resume-view.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import { selectedRowWithStatusDot, statusDot } from './status-dot.js'
import type { Theme } from './theme.js'
import { layoutSessionBody, layoutWorkspaceBody, rowSegmentsText } from './workspace-row.js'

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
  /** Registry title for one workspace cwd; absent falls back to the path tail. */
  workspaceNameOf?: (cwd: string) => string | undefined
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
 * List of the sessions this process has visited, grouped under their workspace.
 *
 * Rows arrive already projected into the fixed display order. Workspace
 * headings are not selectable, so every key is either a session action or
 * ignored; there is no search box. Session rows use the workspace column style: status dot, title,
 * `[current]` tag and a right-aligned relative activity time. The selected row
 * enters the whole-row selected style; unselected rows keep their role colours.
 */
export class ResumeModal implements Component, Focusable {
  private _focused = true
  private rows: readonly SessionRow[]
  /** Index in the grouped session order (workspace headings are not counted). */
  private selected = 0
  private loading = true
  private error: string | undefined
  /** Transient hint shown in place of the shortcut line (e.g. current-row delete). */
  private message: string | undefined
  private disposed = false
  private readonly maxVisible: number | (() => number)
  private readonly unsubscribeStatus: () => void

  constructor(private readonly options: ResumeModalOptions) {
    this.rows = options.rows
    this.maxVisible = options.maxVisible ?? 8
    this.loading = options.rows.length === 0
    this.unsubscribeStatus =
      options.status?.subscribe(() => {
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
  }

  setRows(rows: readonly SessionRow[]): void {
    this.rows = rows
    this.loading = false
    this.clampSelection()
  }

  setError(error: string | undefined): void {
    this.error = error
  }

  invalidate(): void {
    // Pure render; rows and status updates drive repaints.
  }

  handleInput(data: string): void {
    // Any key dismisses the transient hint before it acts on the list.
    this.message = undefined
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'tab')) return
    if (matchesKey(data, 'up')) {
      this.move(-1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.move(1)
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.move(-this.pageStep())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.move(this.pageStep())
      return
    }
    if (matchesKey(data, 'enter')) {
      const row = this.selectedRow()
      if (row === undefined) return
      // The current session is already open: close like esc instead of a dead key.
      if (row.id === this.options.currentSessionId) this.options.onCancel()
      else this.options.onSelect(row)
      return
    }
    if (matchesKey(data, 'd') || matchesKey(data, 'delete')) {
      this.removeSelected()
      return
    }
    if (matchesKey(data, 'ctrl+x')) {
      this.clearExceptCurrent()
      return
    }
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const theme = this.options.theme
    const i18n = this.options.i18n
    const body: string[] = []

    if (this.error !== undefined) {
      body.push(theme.error(truncatePlain(this.error, inner)))
    } else if (this.rows.length === 0) {
      body.push(theme.muted(truncatePlain(i18n.t(this.loading ? 'modal.resume.loading' : 'modal.resume.empty'), inner)))
    } else {
      const display = flattenResumeGroups(groupResumeRows(this.rows))
      const { start, end } = this.windowBounds(display)
      for (let index = start; index < end; index += 1) {
        const entry = display[index]
        if (entry === undefined) continue
        if (entry.kind === 'group') {
          body.push(this.renderGroup(entry.cwd, inner))
        } else {
          body.push(this.renderSession(entry.row, entry.sessionIndex === this.selected, inner))
        }
      }
      if (start > 0 || end < display.length) {
        body.push(pagerLine(this.selected + 1, this.rows.length, theme))
      }
    }
    body.push('')
    const hint = this.message ?? i18n.t('modal.resume.hint')
    for (const line of fitHintBlock({ keys: hint, width: inner })) body.push(theme.muted(line))
    const title = i18n.t('modal.resume.title')
    const safe = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalRows(title, safe, width, theme)
  }

  /** One-line workspace heading: name normal, path and separator muted. */
  private renderGroup(cwd: string, inner: number): string {
    const theme = this.options.theme
    const bodyWidth = Math.max(1, inner - 2)
    const segments = layoutWorkspaceBody(
      {
        sessionsLabel: '',
        title: this.groupTitle(cwd),
        tags: [],
        path: sanitizeLine(workspaceLabel(cwd, this.options.home ?? process.env.HOME)),
      },
      bodyWidth,
    )
    const painted = segments
      .map((segment) => (segment.role === 'muted' ? theme.muted(segment.text) : theme.text(segment.text)))
      .join('')
    return painted === '' ? '' : `  ${painted}`
  }

  /** One session row; the selected row selects the whole line, ellipsis included, except its status dot. */
  private renderSession(row: SessionRow, selected: boolean, inner: number): string {
    const theme = this.options.theme
    const i18n = this.options.i18n
    const current = row.id === this.options.currentSessionId
    const baseIndent = '  '
    const cursor = selected ? '❯ ' : '  '
    const marker = '  '
    const prefix = `${baseIndent}${cursor}${marker}`
    const dot = statusDot(this.options.status?.get(row.id), theme)
    const dotPlain = stripTerminalSequences(dot)
    const bodyWidth = Math.max(1, inner - visibleWidth(prefix) - 2)
    const segments = layoutSessionBody(
      {
        pinned: false,
        title: sanitizeLine(this.rowLabel(row)),
        tags: current ? [i18n.t('modal.resume.current')] : [],
        time: this.rowTime(row),
      },
      bodyWidth,
    )
    const bodyPlain = rowSegmentsText(segments)
    if (selected) {
      const fitted = truncatePlain(`${prefix}${dotPlain} ${bodyPlain}`, inner)
      return selectedRowWithStatusDot(fitted, prefix, dotPlain, dot, theme)
    }
    const paintedPrefix = theme.muted(prefix)
    const painted = segments
      .map((segment) => {
        if (segment.role === 'muted') return theme.muted(segment.text)
        if (segment.role === 'title') return theme.text(segment.text)
        return segment.text
      })
      .join('')
    return `${paintedPrefix}${dot} ${painted}`
  }

  /** Registry title when supplied and non-empty; otherwise the path tail. */
  private groupTitle(cwd: string): string {
    const supplied = this.options.workspaceNameOf?.(cwd)
    if (supplied !== undefined) {
      const candidate = sanitizeLine(supplied).trim()
      if (candidate !== '') return candidate
    }
    return sanitizeLine(workspaceName(cwd))
  }

  /** Relative activity time: observed store, persisted mtime, then createdAt. */
  private rowTime(row: SessionRow): string {
    const candidate = resumeActivityAt(this.options.status?.lastActivityAt?.(row.id), row.lastActivityAt, row.createdAt)
    if (candidate === undefined) return ''
    return formatRelativeTime(candidate, this.options.now, this.options.i18n)
  }

  private rowLabel(row: SessionRow): string {
    const label = sessionLabel(row)
    return label === '' ? this.options.i18n.t('modal.resume.untitled') : label
  }

  /** Visible slice bounds in display rows; headings count against the budget. */
  private windowBounds(display: readonly ResumeDisplayRow[]): { start: number; end: number } {
    const size = Math.max(1, Math.min(this.rowWindow(), display.length))
    const selectedIndex = display.findIndex((entry) => entry.kind === 'session' && entry.sessionIndex === this.selected)
    const start =
      selectedIndex < 0 ? 0 : Math.max(0, Math.min(selectedIndex - Math.floor(size / 2), display.length - size))
    return { start, end: Math.min(display.length, start + size) }
  }

  private selectedRow(): SessionRow | undefined {
    return resumeSessionRows(groupResumeRows(this.rows))[this.selected]
  }

  /** Page step is the number of session rows currently visible, at least one. */
  private pageStep(): number {
    if (this.rows.length === 0) return 1
    const display = flattenResumeGroups(groupResumeRows(this.rows))
    const { start, end } = this.windowBounds(display)
    let count = 0
    for (let index = start; index < end; index += 1) {
      if (display[index]?.kind === 'session') count += 1
    }
    return Math.max(1, count)
  }

  private clampSelection(): void {
    if (this.rows.length === 0) {
      this.selected = 0
      return
    }
    this.selected = Math.max(0, Math.min(this.rows.length - 1, this.selected))
  }

  private move(delta: number): void {
    if (this.rows.length === 0) return
    this.selected = Math.max(0, Math.min(this.rows.length - 1, this.selected + delta))
  }

  /** Remove the selected row; the current session is protected. */
  private removeSelected(): void {
    const sessions = resumeSessionRows(groupResumeRows(this.rows))
    const row = sessions[this.selected]
    if (row === undefined) return
    if (row.id === this.options.currentSessionId) {
      this.message = this.options.i18n.t('modal.resume.keepCurrent')
      return
    }
    // Prefer the following session in display order; a regroup can move the
    // rest of the workspace, so relocate it by id instead of keeping an index.
    const neighborId = sessions[this.selected + 1]?.id ?? sessions[this.selected - 1]?.id
    this.rows = this.rows.filter((entry) => entry.id !== row.id)
    this.selected = this.selectionAfterChange(neighborId)
    this.options.onRemove?.(row.id)
  }

  private selectionAfterChange(preferredId: string | undefined): number {
    if (this.rows.length === 0) return 0
    if (preferredId !== undefined) {
      const ordered = resumeSessionRows(groupResumeRows(this.rows))
      const index = ordered.findIndex((entry) => entry.id === preferredId)
      if (index >= 0) return index
    }
    return Math.max(0, Math.min(this.selected, this.rows.length - 1))
  }

  /** Clear every non-current row. */
  private clearExceptCurrent(): void {
    // Loading and error states do not show the persisted list: clearing then
    // would erase entries the user never had a chance to see.
    if (this.loading || this.error !== undefined) return
    const current = this.options.currentSessionId
    this.rows = current === undefined ? [] : this.rows.filter((row) => row.id === current)
    this.selected = 0
    this.options.onClear?.()
  }
}
