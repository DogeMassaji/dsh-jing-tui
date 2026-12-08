import { truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { alignStatusRow } from './status-bar.js'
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
/** Colour of the transient startup notice; `Working…` is always success. */
export type WorkingNoticeTone = 'warning' | 'success'

export class WorkingLabel implements Component {
  private visible = false
  private transient: { text: string; tone: WorkingNoticeTone } | undefined

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
  ) {}

  setVisible(visible: boolean): void {
    this.visible = visible
  }

  /** Show one notice while the row would otherwise be empty. */
  setTransient(text: string | undefined, tone: WorkingNoticeTone = 'warning'): void {
    this.transient = text === undefined ? undefined : { text, tone }
  }

  get isVisible(): boolean {
    return this.visible
  }

  invalidate(): void {
    // Pure render; nothing cached.
  }

  render(width: number): readonly string[] {
    if (width <= 0) return []
    if (width === 1) return ['…']
    if (this.visible) {
      const label = truncateToWidth(this.i18n.t('status.working'), width - 1, '…')
      // Shortcuts available right now sit on the same row, right-aligned; the
      // shared status-row aligner truncates the hint first on narrow terminals.
      const hint = this.theme.muted(this.i18n.t('status.workingHints'))
      return [alignStatusRow(` ${this.theme.success(label)}`, hint, width)]
    }
    if (this.transient !== undefined) {
      const notice = truncateToWidth(this.transient.text, width - 1, '…')
      const paint = this.transient.tone === 'success' ? this.theme.success : this.theme.warning
      return [` ${paint(notice)}`]
    }
    // Idle keeps the row so the available shortcuts stay discoverable; there is
    // no `Working…` label, only the idle hint set, right-aligned.
    return [alignStatusRow('', this.theme.muted(this.i18n.t('status.idleHints')), width)]
  }
}
