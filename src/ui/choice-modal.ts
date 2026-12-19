import {
  type Component,
  type Focusable,
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { modalRows } from './modal.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

/** Rule + title + blank, search, blank, blank and the pager row. */
const MODAL_FIXED_ROWS = 7

export interface ChoiceItem {
  id: string
  label: string
  /** Explained in the hint bar while the row is focused; never a second row. */
  description?: string
  /** Rendered muted and not confirmable; the cursor may still rest on it. */
  disabled?: boolean
  /** Marks the value currently in effect; renders a leading `·`. */
  active?: boolean
  /** Marks the persisted default for future sessions; renders `(default)`. */
  default?: boolean
}

export interface ChoiceModalOptions {
  /** Items rendered at once (one row each); a function lets the dock reflow. */
  maxVisible?: number | (() => number)
  /** Total dock rows allowed; lets the modal trade item rows for wrapped hints. */
  maxRows?: () => number
  /** Shown instead of the default empty message when the list has no items. */
  emptyText?: string
  /** Hint-bar rows kept on screen; longer copy is cut with an ellipsis. */
  maxHintLines?: number
  /** Called by Shift+Enter; false leaves the existing marker in place. */
  onDefault?: (item: ChoiceItem) => boolean
  /** Item id the cursor starts on; falls back to the first row. */
  initialId?: string
  /** Show the filter input; simple confirmations disable it. Defaults to true. */
  searchable?: boolean
}

export class ChoiceModal implements Component, Focusable {
  private _focused = false
  private selected = 0
  private readonly maxVisible: number | (() => number)
  private readonly maxRows: (() => number) | undefined
  private readonly title: string
  private readonly items: readonly ChoiceItem[]
  private readonly hint: string
  private readonly emptyText: string | undefined
  private readonly maxHintLines: number
  private readonly onDefault: ((item: ChoiceItem) => boolean) | undefined
  private readonly input: Input
  private readonly filtered: ChoiceItem[] = []
  private defaultId: string | undefined
  private readonly searchable: boolean

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    title: string,
    items: readonly ChoiceItem[],
    hint: string,
    private readonly onSelect: (item: ChoiceItem) => void,
    private readonly onCancel: () => void,
    options: ChoiceModalOptions = {},
  ) {
    this.title = sanitizeLine(title)
    this.hint = sanitizeLine(hint)
    this.items = items.map((item) => ({
      ...item,
      label: sanitizeLine(item.label),
      ...(item.description === undefined ? {} : { description: sanitizeLine(item.description) }),
    }))
    this.maxVisible = options.maxVisible ?? 8
    this.maxRows = options.maxRows
    this.emptyText = options.emptyText === undefined ? undefined : sanitizeLine(options.emptyText)
    this.maxHintLines = Math.max(1, Math.floor(options.maxHintLines ?? 4))
    this.onDefault = options.onDefault
    this.searchable = options.searchable ?? true
    this.defaultId = this.items.find((item) => item.default === true)?.id
    this.input = new Input({
      placeholder: i18n.t('modal.choice.search'),
      placeholderStyle: theme.muted,
    })
    this.input.focused = this.searchable
    this.filtered.push(...this.items)
    const initial =
      options.initialId === undefined ? -1 : this.filtered.findIndex((item) => item.id === options.initialId)
    if (initial >= 0) this.selected = initial
  }

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
    this.input.focused = value && this.searchable
  }

  invalidate(): void {
    this.input.invalidate()
  }

  /** Evaluated on every render so a dock resize never keeps a stale window. */
  private rowWindow(): number {
    const value = typeof this.maxVisible === 'function' ? this.maxVisible() : this.maxVisible
    return Math.max(1, Math.floor(value))
  }

  /** Dock rows available to the whole modal; Infinity when unconstrained. */
  private rowBudget(): number {
    const value = this.maxRows?.() ?? Number.POSITIVE_INFINITY
    return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : Number.POSITIVE_INFINITY
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.onCancel()
      return
    }
    if (matchesKey(data, 'tab')) {
      // The picker filters by typing; a stray Tab must not edit the query.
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
    // Kitty reports CSI-u; Ghostty maps shift+enter to a bare newline. Treat
    // the newline as Shift+Enter only when this modal offers a default action.
    if (matchesKey(data, 'shift+enter') || data === '\u001b\r' || (data === '\n' && this.onDefault !== undefined)) {
      const item = this.filtered[this.selected]
      if (item !== undefined && item.disabled !== true && this.onDefault !== undefined) {
        if (this.onDefault(item) !== false) this.defaultId = item.id
      }
      return
    }
    if (matchesKey(data, 'enter')) {
      const item = this.filtered[this.selected]
      // Disabled rows stay focusable so their hint is readable; Enter still
      // refuses to confirm them.
      if (item !== undefined && item.disabled !== true) this.onSelect(item)
      return
    }
    if (!this.searchable) return
    this.input.handleInput(data)
    this.selected = 0
    this.recompute()
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    if (this.items.length === 0) {
      const empty = this.emptyText ?? this.i18n.t('modal.resume.empty')
      return modalRows(this.title, [this.theme.muted(truncateToWidth(empty, inner, '…'))], width, this.theme)
    }

    const body: string[] = []
    if (this.searchable) {
      body.push(this.theme.muted(truncateToWidth(this.input.render(inner).join(' '), inner, '…')))
      body.push('')
    }

    const maxRows = this.rowBudget()
    const hints = this.fitHints(inner, maxRows)

    if (this.filtered.length === 0) {
      body.push(this.theme.muted(truncateToWidth(this.i18n.t('modal.choice.noMatch'), inner, '…')))
      body.push('')
      for (const line of hints) body.push(this.theme.muted(line))
      return modalRows(this.title, body, width, this.theme)
    }

    // One row per item: the prototype forbids a second explanation row, so a
    // focused item's description moves to the hint bar instead.
    const fixedRows = this.searchable ? MODAL_FIXED_ROWS : MODAL_FIXED_ROWS - 2
    const available = Number.isFinite(maxRows) ? Math.max(1, maxRows - fixedRows - hints.length) : this.rowWindow()
    const { start, end } = this.window(Math.min(this.rowWindow(), available))

    for (let index = start; index < end; index += 1) {
      const item = this.filtered[index]
      if (item === undefined) continue
      const cursor = index === this.selected
      const current = item.active === true ? '· ' : ''
      const isDefault = item.id === this.defaultId
      const suffix = isDefault ? ` (${this.i18n.t('modal.choice.default')})` : ''
      const prefix = cursor ? '❯ ' : '  '
      const label = truncateToWidth(`${prefix}${current}${item.label}${suffix}`, inner, '…')
      if (cursor) body.push(this.theme.selected(label))
      else if (item.disabled === true) body.push(this.theme.muted(label))
      else body.push(label)
    }
    if (start > 0 || end < this.filtered.length) {
      body.push(this.theme.muted(`  (${this.selected + 1}/${this.filtered.length})`))
    }
    body.push('')
    for (const line of hints) body.push(this.theme.muted(line))
    const safeBody = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalRows(this.title, safeBody, width, this.theme)
  }

  /**
   * Hint bar: the focused row's explanation first, then the static key
   * guidance. Guidance keeps priority when rows run out, so a long description
   * can never hide every shortcut.
   */
  private hintRows(inner: number, maxLines = this.maxHintLines): string[] {
    if (maxLines <= 0) return []
    const guidance = wrapTextWithAnsi(this.hint, inner)
      .map((line) => line.replace(/\s+$/u, ''))
      .slice(0, maxLines)
    const budget = maxLines - guidance.length
    const focused = this.filtered[this.selected]
    const description =
      focused?.description === undefined
        ? []
        : wrapTextWithAnsi(focused.description, inner).map((line) => line.replace(/\s+$/u, ''))
    if (budget <= 0) return guidance
    return [...this.capLines(description, budget, inner), ...guidance]
  }

  /** Hints allowed by the dock budget; one row is always kept for the list. */
  private fitHints(inner: number, maxRows: number): string[] {
    if (!Number.isFinite(maxRows)) return this.hintRows(inner)
    const allowed = Math.max(0, maxRows - MODAL_FIXED_ROWS - 1)
    return this.hintRows(inner, Math.min(this.maxHintLines, allowed))
  }

  /** Keep at most `max` lines, marking a cut with a trailing ellipsis. */
  private capLines(lines: readonly string[], max: number, inner: number): string[] {
    if (lines.length <= max) return [...lines]
    const kept = lines.slice(0, max)
    const last = kept[max - 1] ?? ''
    kept[max - 1] = truncateToWidth(`${last}…`, Math.max(1, inner), '…')
    return kept
  }

  /** Window of one-row items around the selection. */
  private window(requested: number): { start: number; end: number } {
    const count = this.filtered.length
    if (count === 0) return { start: 0, end: 0 }
    const size = Math.min(requested, count)
    const start = Math.max(0, Math.min(this.selected - Math.floor(size / 2), count - size))
    return { start, end: Math.min(start + size, count) }
  }

  /** Move one item in `direction`, wrapping at the ends. */
  private move(direction: number): void {
    const count = this.filtered.length
    if (count === 0) return
    this.selected = (((this.selected + direction) % count) + count) % count
  }

  /** Page movement within the list bounds. */
  private movePage(direction: number): void {
    const target = this.selected + direction * this.rowWindow()
    this.selected = Math.max(0, Math.min(this.filtered.length - 1, target))
  }

  /** Rebuild the filtered list; a new query always starts from the first row. */
  private recompute(): void {
    const query = this.input.getValue().trim().toLocaleLowerCase()
    const next =
      query === ''
        ? [...this.items]
        : this.items.filter((item) => {
            const haystack = `${item.label} ${item.description ?? ''}`.toLocaleLowerCase()
            return haystack.includes(query)
          })
    this.filtered.length = 0
    this.filtered.push(...next)
    if (this.selected >= this.filtered.length) this.selected = Math.max(0, this.filtered.length - 1)
  }
}
