import { truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { Theme } from './theme.js'

export function hintText(i18n: I18n): string {
  return [
    i18n.t('hint.commands'),
    i18n.t('hint.newline'),
    i18n.t('hint.stop'),
    i18n.t('hint.send'),
    i18n.t('hint.thinking'),
    i18n.t('hint.tools'),
  ].join('  ')
}

export class HintBar implements Component {
  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
  ) {}

  invalidate(): void {
    // Pure render.
  }

  render(width: number): readonly string[] {
    if (width <= 0) return ['']
    return [this.theme.muted(truncateToWidth(hintText(this.i18n), width, '…'))]
  }
}
