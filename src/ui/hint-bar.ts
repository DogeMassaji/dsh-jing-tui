import { truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { Theme } from './theme.js'

export type HintMode = 'chat' | 'dock'

export function hintText(i18n: I18n, mode: HintMode = 'chat'): string {
  if (mode === 'dock') {
    return [
      i18n.t('hint.dockBack'),
      i18n.t('hint.dockSwitch'),
      i18n.t('hint.dockClose'),
    ].join('  ')
  }
  return [
    i18n.t('hint.commands'),
    i18n.t('hint.newline'),
    i18n.t('hint.stop'),
    i18n.t('hint.send'),
    i18n.t('hint.thinking'),
    i18n.t('hint.dock'),
  ].join('  ')
}

export class HintBar implements Component {
  private mode: HintMode = 'chat'

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
  ) {}

  setMode(mode: HintMode): void {
    this.mode = mode
  }

  get currentMode(): HintMode {
    return this.mode
  }

  invalidate(): void {
    // Pure render.
  }

  render(width: number): readonly string[] {
    if (width <= 0) return ['']
    return [this.theme.muted(truncateToWidth(hintText(this.i18n, this.mode), width, '…'))]
  }
}
