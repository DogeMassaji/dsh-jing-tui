import {
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import type { TranscriptState } from '../dsh/types.js'
import type { I18n } from '../i18n/index.js'
import { modalRows, MODAL_CHROME_ROWS } from './modal.js'
import { buildBranchRows, buildSessionTree, type TreeRow, type TreeTarget } from './session-tree.js'
import { formatTreeRow, treeLabelWidth } from './session-tree-layout.js'
import type { Theme } from './theme.js'

export interface SessionTreeModalOptions {
  state: TranscriptState | undefined
  i18n: I18n
  theme: Theme
  /** Total dock rows allowed; defaults to unbounded. */
  maxRows?: () => number
  /**
   * `tree` keeps the viewer (expand / jump); `branch` shows the flat
   * user+assistant list shared by `/fork` and double-Esc rewind.
   */
  mode?: 'tree' | 'branch'
  onJump?: (target: TreeTarget) => void
  /** Branch mode: Enter selected a user or assistant row. */
  onBranch?: (row: TreeRow) => void
  onCancel: () => void
}

/**
 * A snapshot tree of the current transcript. Rows default to user input and
 * assistant text; → opens a user's step/notice children, ← closes them. The
 * modal never captures mouse or streams; reopening rebuilds the snapshot.
 */
export class SessionTreeModal implements Component, Focusable {
  private _focused = false
  private readonly expandedTurns = new Set<number>()
  private readonly mode: 'tree' | 'branch'
  private rows: TreeRow[] = []
  private cursorId: string | undefined
  /** Transient hint shown in place of the shortcut line. */
  private message: string | undefined

  constructor(private readonly options: SessionTreeModalOptions) {
    this.mode = options.mode ?? 'tree'
    this.rebuild()
    const turns = this.rows.map((row) => row.turn).filter((turn): turn is number => turn !== undefined)
    const latestTurn = turns.length > 0 ? Math.max(...turns) : undefined
    const latestUser = this.mode === 'tree' && latestTurn !== undefined
      ? this.rows.find((row) => row.turn === latestTurn && row.kind === 'user')
      : undefined
    this.cursorId = (latestUser ?? this.rows.at(-1))?.id
  }

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
  }

  invalidate(): void {}

  cancel(): void {
    this.options.onCancel()
  }

  handleInput(data: string): void {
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
      this.move(-this.pageSize())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.move(this.pageSize())
      return
    }
    if (this.mode === 'tree' && matchesKey(data, 'right')) {
      this.openOrEnter()
      return
    }
    if (this.mode === 'tree' && matchesKey(data, 'left')) {
      this.closeOrLeave()
      return
    }
    if (matchesKey(data, 'enter')) {
      const row = this.rows[this.index()]
      if (this.mode === 'branch') {
        if (row === undefined) return
        if (row.seq === undefined) {
          this.message = this.options.i18n.t('modal.branch.noSeq')
          return
        }
        this.options.onBranch?.(row)
        return
      }
      if (row?.target !== undefined) this.options.onJump?.(row.target)
    }
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const i18n = this.options.i18n
    const theme = this.options.theme
    const branch = this.mode === 'branch'
    const titleKey = branch ? 'modal.branch.title' : 'modal.tree.title'
    const hintKey = branch ? 'modal.branch.hint' : 'modal.tree.hint'
    const hint = wrap(i18n.t(hintKey), inner).slice(0, 2)
    if (this.rows.length === 0) {
      return modalRows(
        i18n.t(titleKey),
        [
          theme.muted(truncateToWidth(
            i18n.t(branch ? 'modal.branch.empty' : 'modal.tree.empty'),
            inner,
            '…',
          )),
          '',
          ...hint.map((line) => theme.muted(line)),
        ],
        width,
        theme,
      )
    }

    const budget = this.maxRows()
    const base = Number.isFinite(budget)
      ? Math.max(1, Math.floor(budget) - MODAL_CHROME_ROWS - 2 - hint.length)
      : this.rows.length
    const windowed = this.rows.length > base
    const available = Math.max(1, base - (windowed ? 1 : 0))
    const start = Math.max(0, Math.min(this.index() - Math.floor(available / 2), this.rows.length - available))
    const end = Math.min(this.rows.length, start + available)
    const body: string[] = []
    // Measure columns over the complete unwindowed row set so scrolling never
    // shifts the content column; expanding a longer label grows it once.
    const labelWidth = treeLabelWidth(this.rows, inner)
    for (let index = start; index < end; index += 1) {
      const row = this.rows[index]
      if (row === undefined) continue
      body.push(this.rowLine(row, index === this.index(), inner, labelWidth))
    }
    if (windowed) {
      body.push(theme.muted(`  ${i18n.t('modal.tree.position', { current: this.index() + 1, total: this.rows.length })}`))
    }
    body.push('')
    if (this.message !== undefined) body.push(theme.muted(this.message))
    else for (const line of hint) body.push(theme.muted(line))
    return modalRows(i18n.t(titleKey), body, width, theme)
  }

  private rowLine(row: TreeRow, selected: boolean, inner: number, labelWidth: number): string {
    const theme = this.options.theme
    const layout = formatTreeRow(row, { selected, inner, labelWidth })
    if (selected) return theme.selected(layout.plain)
    if (row.muted) return theme.muted(layout.plain)
    return layout.segments
      .map((segment) => {
        if (segment.role === 'muted') return theme.muted(segment.text)
        if (segment.role === 'user') return theme.text(segment.text)
        return segment.text
      })
      .join('')
  }

  private maxRows(): number {
    const value = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : Number.POSITIVE_INFINITY
  }

  private pageSize(): number {
    const budget = this.maxRows()
    if (!Number.isFinite(budget)) return Math.max(1, this.rows.length)
    return Math.max(1, Math.floor(budget) - MODAL_CHROME_ROWS - 4)
  }

  private index(): number {
    const found = this.rows.findIndex((row) => row.id === this.cursorId)
    return found < 0 ? 0 : found
  }

  private move(delta: number): void {
    if (this.rows.length === 0) return
    const next = Math.max(0, Math.min(this.rows.length - 1, this.index() + delta))
    this.cursorId = this.rows[next]?.id
  }

  private openOrEnter(): void {
    const index = this.index()
    const row = this.rows[index]
    if (row === undefined) return
    if (row.foldable && row.turn !== undefined) {
      if (!row.expanded) {
        this.expandedTurns.add(row.turn)
        this.rebuild()
        this.cursorId = row.id
        return
      }
      const child = this.rows[index + 1]
      if (child?.depth === 1) this.cursorId = child.id
    }
  }

  private closeOrLeave(): void {
    const index = this.index()
    const row = this.rows[index]
    if (row === undefined) return
    if (row.foldable && row.expanded && row.turn !== undefined) {
      this.expandedTurns.delete(row.turn)
      this.rebuild()
      this.cursorId = row.id
      return
    }
    if (row.depth === 1) {
      for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        const parent = this.rows[cursor]
        if (parent?.depth === 0) {
          this.cursorId = parent.id
          return
        }
      }
    }
  }

  private rebuild(): void {
    this.rows = this.mode === 'branch'
      ? buildBranchRows(this.options.state, this.options.i18n)
      : buildSessionTree(this.options.state, this.expandedTurns, this.options.i18n)
    if (this.cursorId !== undefined && this.rows.some((row) => row.id === this.cursorId)) return
    this.cursorId = this.rows.at(-1)?.id
  }
}

function wrap(value: string, width: number): string[] {
  return wrapTextWithAnsi(value, Math.max(1, width)).map((line) => line.replace(/\s+$/u, ''))
}
