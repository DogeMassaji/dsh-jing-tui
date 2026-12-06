import { truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { Theme } from './theme.js'

/**
 * One-row label above the composer while a turn is running.
 *
 * It renders no rows when idle, so the dock keeps its height between turns;
 * the app owns the visibility flag from the status snapshot. A transient
 * message (startup health notices) shares the same row and yields to a
 * running turn. The leading space lines the label up with the editor's
 * `paddingX`.
 */
export class WorkingLabel implements Component {
  private visible = false
  private transient: string | undefined

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
  ) {}

  setVisible(visible: boolean): void {
    this.visible = visible
  }

  /** Show one muted notice while the row would otherwise be empty. */
  setTransient(text: string | undefined): void {
    this.transient = text
  }

  get isVisible(): boolean {
    return this.visible
  }

  invalidate(): void {
    // Pure render; nothing cached.
  }

  render(width: number): readonly string[] {
    if (width <= 0) return []
    if (this.visible) {
      if (width === 1) return ['…']
      const label = truncateToWidth(this.i18n.t('status.working'), width - 1, '…')
      return [` ${this.theme.success(label)}`]
    }
    if (this.transient === undefined) return []
    if (width === 1) return ['…']
    const notice = truncateToWidth(this.transient, width - 1, '…')
    return [` ${this.theme.muted(notice)}`]
  }
}
