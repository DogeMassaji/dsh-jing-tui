import { type Component, type Focusable, matchesKey, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { modalRows } from './modal.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

export interface MultiSelectItem {
  readonly id: string
  readonly label: string
  readonly description?: string
}

export interface MultiSelectModalOptions {
  title: string
  hint: string
  items: readonly MultiSelectItem[]
  /** Item ids toggled on initially. */
  selected?: readonly string[]
  i18n: I18n
  theme: Theme
  emptyText?: string
  /** Items visible at once; a function lets the dock reflow. */
  maxVisible?: number | (() => number)
  /** Total dock rows allowed; hints are cut first. */
  maxRows?: () => number
  onConfirm: (selectedIds: readonly string[]) => void
  onCancel: () => void
}

const PRINTABLE = (value: string): boolean =>
  [...value].every((char) => {
    const code = char.charCodeAt(0)
    return code >= 32 && code !== 127 && !(code >= 0x80 && code <= 0x9f)
  })

/** Searchable multi-select list: Space toggles, Enter confirms, Esc cancels. */
export class MultiSelectModal implements Component, Focusable {
  private _focused = false
  private query = ''
  private pasteBuffer: string | undefined
  private selected = new Set<string>()
  private filtered: MultiSelectItem[]
  private cursor = 0
  private readonly maxVisible: number | (() => number)

  constructor(private readonly options: MultiSelectModalOptions) {
    this.maxVisible = options.maxVisible ?? 8
    for (const id of options.selected ?? []) {
      if (options.items.some((item) => item.id === id)) this.selected.add(id)
    }
    this.filtered = [...options.items]
  }

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
  }

  invalidate(): void {}

  private rowWindow(): number {
    const value = typeof this.maxVisible === 'function' ? this.maxVisible() : this.maxVisible
    return Math.max(1, Math.floor(value))
  }

  private rowBudget(): number {
    const value = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : Number.POSITIVE_INFINITY
  }

  handleInput(data: string): void {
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
      this.move(-this.rowWindow())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.move(this.rowWindow())
      return
    }
    if (matchesKey(data, 'space')) {
      this.toggle()
      return
    }
    if (matchesKey(data, 'enter')) {
      this.confirm()
      return
    }
    if (this.pasteBuffer !== undefined) {
      this.pasteBuffer += data
      const end = this.pasteBuffer.indexOf('\u001b[201~')
      if (end === -1) return
      const content = this.pasteBuffer.slice(0, end)
      const rest = this.pasteBuffer.slice(end + 6)
      this.pasteBuffer = undefined
      this.appendQuery(
        content
          .replace(/\r\n/g, '')
          .replace(/[\r\n]/g, '')
          .replace(/\t/g, '    '),
      )
      if (rest !== '') this.handleInput(rest)
      return
    }
    const start = data.indexOf('\u001b[200~')
    if (start !== -1) {
      const before = data.slice(0, start)
      if (before !== '') this.handleInput(before)
      this.pasteBuffer = ''
      const rest = data.slice(start + 6)
      if (rest !== '') this.handleInput(rest)
      return
    }
    if (matchesKey(data, 'backspace')) {
      this.query = [...this.query].slice(0, -1).join('')
      this.recompute()
      return
    }
    if (matchesKey(data, 'ctrl+u')) {
      this.query = ''
      this.recompute()
      return
    }
    if (data !== '' && PRINTABLE(data)) {
      this.appendQuery(data)
    }
  }

  private appendQuery(text: string): void {
    if (text === '') return
    this.query += text
    this.recompute()
  }

  private recompute(): void {
    const query = this.query.trim().toLocaleLowerCase()
    this.filtered =
      query === ''
        ? [...this.options.items]
        : this.options.items.filter((item) =>
            `${item.label} ${item.description ?? ''}`.toLocaleLowerCase().includes(query),
          )
    this.cursor = 0
  }

  private move(delta: number): void {
    if (this.filtered.length === 0) return
    this.cursor = (this.cursor + delta + this.filtered.length) % this.filtered.length
  }

  private toggle(): void {
    const item = this.filtered[this.cursor]
    if (item === undefined) return
    if (this.selected.has(item.id)) this.selected.delete(item.id)
    else this.selected.add(item.id)
  }

  private confirm(): void {
    const ids = this.options.items.filter((item) => this.selected.has(item.id)).map((item) => item.id)
    this.options.onConfirm(ids)
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const { theme, i18n } = this.options
    const body: string[] = []
    const search =
      this.query === ''
        ? theme.muted(truncateToWidth(i18n.t('modal.choice.search'), inner, '…'))
        : sanitizeLine(this.query)
    body.push(truncateToWidth(`> ${search}`, inner, '…'))
    body.push('')

    const maxRows = this.rowBudget()
    const hintBudget = Number.isFinite(maxRows) ? Math.max(0, Math.min(2, maxRows - 8)) : 2
    const hints = this.hintLines(inner, hintBudget)
    if (this.filtered.length === 0) {
      const empty = this.options.emptyText ?? i18n.t('modal.choice.noMatch')
      body.push(theme.muted(truncateToWidth(sanitizeLine(empty), inner, '…')))
      body.push('')
      for (const line of hints) body.push(theme.muted(line))
      const fitted = Number.isFinite(maxRows) ? body.slice(0, Math.max(1, maxRows - 3)) : body
      return modalRows(
        this.options.title,
        fitted.map((line) => fit(line, inner)),
        width,
        theme,
      )
    }

    const available = Number.isFinite(maxRows) ? Math.max(1, maxRows - 7 - hints.length) : this.rowWindow()
    const windowSize = Math.min(this.rowWindow(), available)
    const start = Math.max(0, Math.min(this.cursor - Math.floor(windowSize / 2), this.filtered.length - windowSize))
    const end = Math.min(start + windowSize, this.filtered.length)
    for (let index = start; index < end; index += 1) {
      const item = this.filtered[index]
      if (item === undefined) continue
      const active = index === this.cursor
      const pointer = active ? '❯ ' : '  '
      const checkbox = this.selected.has(item.id) ? '[x] ' : '[ ] '
      const label = sanitizeLine(item.label)
      const description = item.description === undefined ? '' : ` — ${sanitizeLine(item.description)}`
      const line = fit(`${pointer}${checkbox}${label}${description}`, inner)
      body.push(active ? theme.selected(line) : line)
    }
    if (start > 0 || end < this.filtered.length) {
      body.push(theme.muted(`  (${this.cursor + 1}/${this.filtered.length})`))
    }
    body.push('')
    for (const line of hints) body.push(theme.muted(line))
    const fitted = Number.isFinite(maxRows) ? body.slice(0, Math.max(1, maxRows - 3)) : body
    return modalRows(
      this.options.title,
      fitted.map((line) => fit(line, inner)),
      width,
      theme,
    )
  }

  private hintLines(inner: number, allowed: number): string[] {
    if (allowed <= 0) return []
    const lines = wrapTextWithAnsi(this.options.hint, inner).map((line) => line.replace(/\s+$/u, ''))
    if (lines.length <= allowed) return [...lines]
    const kept = lines.slice(0, allowed)
    const last = kept[allowed - 1] ?? ''
    kept[allowed - 1] = truncateToWidth(`${last}…`, inner, '…')
    return kept
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}
