import { matchesKey, truncateToWidth, visibleWidth, type Component, type Focusable } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { modalFrame } from './modal.js'
import type { Theme } from './theme.js'

export interface ChoiceItem {
  id: string
  label: string
  description?: string
}

export interface ChoiceModalOptions {
  /** Items rendered at once; the visible window follows the selection. */
  maxVisible?: number
}

export class ChoiceModal implements Component, Focusable {
  focused = false
  private selected = 0
  private readonly maxVisible: number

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
    this.maxVisible = Math.max(1, Math.floor(options.maxVisible ?? 8))
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.onCancel()
      return
    }
    if (this.items.length === 0) return
    if (matchesKey(data, 'up')) {
      this.selected = (this.selected - 1 + this.items.length) % this.items.length
      return
    }
    if (matchesKey(data, 'down')) {
      this.selected = (this.selected + 1) % this.items.length
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.selected = Math.max(0, this.selected - this.maxVisible)
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.selected = Math.min(this.items.length - 1, this.selected + this.maxVisible)
      return
    }
    if (matchesKey(data, 'enter')) {
      const item = this.items[this.selected]
      if (item !== undefined) this.onSelect(item)
    }
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 4)
    if (this.items.length === 0) {
      return modalFrame(this.title, [this.theme.muted(this.i18n.t('modal.resume.empty'))], width, this.theme)
    }

    // Render a window around the selection so long session lists never push the
    // cursor below the overlay's clipped height.
    const start = Math.max(
      0,
      Math.min(this.selected - Math.floor(this.maxVisible / 2), this.items.length - this.maxVisible),
    )
    const end = Math.min(start + this.maxVisible, this.items.length)

    const body: string[] = []
    for (let index = start; index < end; index += 1) {
      const item = this.items[index]
      if (item === undefined) continue
      const active = index === this.selected
      const prefix = active ? '❯ ' : '  '
      const label = truncateToWidth(`${prefix}${item.label}`, inner, '…')
      body.push(active ? this.theme.inverse(label) : label)
      if (item.description !== undefined) {
        body.push(this.theme.muted(truncateToWidth(`  ${item.description}`, inner, '…')))
      }
    }
    if (start > 0 || end < this.items.length) {
      body.push(this.theme.muted(`  (${this.selected + 1}/${this.items.length})`))
    }
    body.push('')
    body.push(this.theme.muted(truncateToWidth(this.hint, inner, '…')))
    const safeBody = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalFrame(this.title, safeBody, width, this.theme)
  }
}
