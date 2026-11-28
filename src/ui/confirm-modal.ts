import { matchesKey, truncateToWidth, type Component, type Focusable } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { modalFrame } from './modal.js'
import type { Theme } from './theme.js'

export interface ConfirmModalOptions {
  title: string
  message: string
  hint: string
  i18n: I18n
  theme: Theme
  onConfirm: () => void
  onCancel: () => void
}

/** Small keyboard-only confirmation overlay. */
export class ConfirmModal implements Component, Focusable {
  focused = true

  constructor(private readonly options: ConfirmModalOptions) {}

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, 'escape') || matchesKey(data, 'n')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'enter') || matchesKey(data, 'y')) {
      this.options.onConfirm()
    }
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 4)
    const fit = (value: string): string => truncateToWidth(value, inner, '…')
    const body = [
      ...this.wrap(this.options.message, inner),
      '',
      this.options.theme.muted(fit(this.options.hint)),
    ]
    return modalFrame(this.options.title, body, width, this.options.theme)
  }

  private wrap(text: string, width: number): string[] {
    const lines: string[] = []
    let current = ''
    for (const word of text.split(/\s+/u)) {
      const candidate = current === '' ? word : `${current} ${word}`
      if (candidate.length > width && current !== '') {
        lines.push(truncateToWidth(current, width, '…'))
        current = word
      } else {
        current = candidate
      }
    }
    if (current !== '') lines.push(truncateToWidth(current, width, '…'))
    return lines
  }
}
