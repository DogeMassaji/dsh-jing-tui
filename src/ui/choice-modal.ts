import {
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { modalRows } from './modal.js'
import type { Theme } from './theme.js'

export interface ChoiceItem {
  id: string
  label: string
  description?: string
  /** Rendered muted and skipped by the cursor; Enter never selects it. */
  disabled?: boolean
  /** Marks the value currently in effect; renders a `(current)` suffix. */
  active?: boolean
}

export interface ChoiceModalOptions {
  /** Items rendered at once; a function lets the dock reflow on resize. */
  maxVisible?: number | (() => number)
  /** Shown instead of the default empty message when the list has no items. */
  emptyText?: string
  /** Hint rows kept on screen; longer safety copy is cut with an ellipsis. */
  maxHintLines?: number
}

export class ChoiceModal implements Component, Focusable {
  focused = false
  private selected = 0
  private readonly maxVisible: number | (() => number)
  private readonly emptyText: string | undefined
  private readonly maxHintLines: number

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    private readonly title: string,
    private readonly items: readonly ChoiceItem[],
    private readonly hint: string,
    private readonly onSelect: (item: ChoiceItem) => void,
    private readonly onCancel: () => void,
    options: ChoiceModalOptions = {},
  ) {
    this.maxVisible = options.maxVisible ?? 8
    this.emptyText = options.emptyText
    this.maxHintLines = Math.max(1, Math.floor(options.maxHintLines ?? 4))
    this.selected = this.firstEnabled()
  }

  invalidate(): void {}

  /** Evaluated on every render so a dock resize never keeps a stale window. */
  private rowWindow(): number {
    const value = typeof this.maxVisible === 'function' ? this.maxVisible() : this.maxVisible
    return Math.max(1, Math.floor(value))
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.onCancel()
      return
    }
    if (this.items.length === 0) return
    if (matchesKey(data, 'up')) {
      this.move(-1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.move(1)
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.movePage(-1)
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.movePage(1)
      return
    }
    if (matchesKey(data, 'enter')) {
      const item = this.items[this.selected]
      // A disabled row keeps the list open: the caller may need to read the
      // reason (broken preset, locked session) rather than see it vanish.
      if (item !== undefined && item.disabled !== true) this.onSelect(item)
    }
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    if (this.items.length === 0) {
      const empty = this.emptyText ?? this.i18n.t('modal.resume.empty')
      return modalRows(this.title, [this.theme.muted(truncateToWidth(empty, inner, '…'))], width, this.theme)
    }

    // Render a window around the selection so long lists never push the cursor
    // below the modal's clipped height. `maxVisible` bounds rendered rows, so a
    // description line costs the item a second row.
    const { start, end } = this.window()

    const body: string[] = []
    for (let index = start; index < end; index += 1) {
      const item = this.items[index]
      if (item === undefined) continue
      const disabled = item.disabled === true
      const cursor = index === this.selected && !disabled
      const current = item.active === true ? ` (${this.i18n.t('modal.choice.current')})` : ''
      const prefix = cursor ? '❯ ' : '  '
      const label = truncateToWidth(`${prefix}${item.label}${current}`, inner, '…')
      if (cursor) body.push(this.theme.selected(label))
      else if (disabled) body.push(this.theme.muted(label))
      else body.push(label)
      if (item.description !== undefined) {
        body.push(this.theme.muted(truncateToWidth(`  ${item.description}`, inner, '…')))
      }
    }
    const hasEnabled = this.items.some((item) => item.disabled !== true)
    if (hasEnabled && (start > 0 || end < this.items.length)) {
      body.push(this.theme.muted(`  (${this.selected + 1}/${this.items.length})`))
    }
    body.push('')
    // Safety hints (the full-access confirmation) must stay readable; wrapping
    // costs rows, so cap them instead of pushing the list out of the dock.
    const hintLines = wrapTextWithAnsi(this.hint, inner).map((line) => line.replace(/\s+$/u, ''))
    const shownHints =
      hintLines.length <= this.maxHintLines
        ? hintLines
        : [
            ...hintLines.slice(0, this.maxHintLines - 1),
            truncateToWidth(`${hintLines[this.maxHintLines - 1] ?? ''}…`, inner, '…'),
          ]
    for (const line of shownHints) body.push(this.theme.muted(line))
    const safeBody = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalRows(this.title, safeBody, width, this.theme)
  }

  private firstEnabled(): number {
    const index = this.items.findIndex((item) => item.disabled !== true)
    return index === -1 ? 0 : index
  }

  /**
   * Contiguous rows that fit the window budget. A description costs an extra
   * row, so the window grows by row cost, not by item count, and stops growing
   * when neither side has room.
   */
  private window(): { start: number; end: number } {
    const count = this.items.length
    if (count === 0) return { start: 0, end: 0 }
    const capacity = Math.max(1, this.rowWindow())
    const costs = this.items.map((item) => (item.description === undefined ? 1 : 2))
    let start = this.selected
    let end = this.selected + 1
    let used = costs[start] ?? 1
    while (start > 0 || end < count) {
      const room = capacity - used
      const previousCost = start > 0 ? (costs[start - 1] ?? 1) : Number.POSITIVE_INFINITY
      const nextCost = end < count ? (costs[end] ?? 1) : Number.POSITIVE_INFINITY
      if (previousCost > room && nextCost > room) break
      // Grow the smaller side first so the cursor stays near the middle.
      if (nextCost <= room && (end - this.selected <= this.selected - start || previousCost > room)) {
        used += nextCost
        end += 1
      } else if (previousCost <= room) {
        used += previousCost
        start -= 1
      } else {
        used += nextCost
        end += 1
      }
    }
    return { start, end }
  }

  /** Move one step in `direction`, skipping disabled rows; wraps at the ends. */
  private move(direction: number): void {
    const count = this.items.length
    if (count === 0) return
    for (let step = 1; step <= count; step += 1) {
      const index = (((this.selected + direction * step) % count) + count) % count
      if (this.items[index]?.disabled !== true) {
        this.selected = index
        return
      }
    }
  }

  /** Move one enabled step without wrapping; a no-op at the boundary. */
  private moveBounded(direction: number): void {
    let cursor = this.selected + direction
    while (cursor >= 0 && cursor < this.items.length) {
      if (this.items[cursor]?.disabled !== true) {
        this.selected = cursor
        return
      }
      cursor += direction
    }
  }

  /** Page movement: bounded single steps so the cursor never jumps past an end. */
  private movePage(direction: number): void {
    const steps = Math.min(this.rowWindow(), this.items.length - 1)
    for (let step = 0; step < steps; step += 1) {
      const before = this.selected
      this.moveBounded(direction)
      if (this.selected === before) return
    }
  }
}
