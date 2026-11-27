import { matchesKey, truncateToWidth, visibleWidth, type Component, type Focusable } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { modalFrame } from './modal.js'
import type { Theme } from './theme.js'

export interface ChoiceItem {
  id: string
  label: string
  description?: string
}

export class ChoiceModal implements Component, Focusable {
  focused = false
  private selected = 0

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    private readonly title: string,
    private readonly items: readonly ChoiceItem[],
    private readonly hint: string,
    private readonly onSelect: (item: ChoiceItem) => void,
    private readonly onCancel: () => void,
  ) {}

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
    const body: string[] = []
    for (let index = 0; index < this.items.length; index += 1) {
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
    body.push('')
    body.push(this.theme.muted(truncateToWidth(this.hint, inner, '…')))
    const safeBody = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalFrame(this.title, safeBody, width, this.theme)
  }
}
