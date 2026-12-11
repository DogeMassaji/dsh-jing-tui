import { truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { alignStatusRow } from './status-bar.js'
import { spinnerFrame } from './tool-card-view.js'
import type { Theme } from './theme.js'

/** Which row the dock shows: busy with a spinner, settled, or idle hints. */
export type WorkingIndicator = 'idle' | 'working' | 'compacting' | 'interrupted'

/** Colour of the transient startup notice; `Working…` is always success. */
export type WorkingNoticeTone = 'warning' | 'success'

/**
 * One-row label above the composer.
 *
 * `compacting` and `working` are busy states and carry the same loading
 * spinner as thinking; `interrupted` remembers that the last turn ended
 * abnormally and stays until the next turn starts or a compaction finishes.
 * The app owns the state and the repaint timer; this component only renders a
 * clock-derived frame.
 */
export class WorkingLabel implements Component {
  private indicator: WorkingIndicator = 'idle'
  private transient: { text: string; tone: WorkingNoticeTone } | undefined

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    private readonly clock: () => number = Date.now,
  ) {}

  setIndicator(indicator: WorkingIndicator): void {
    this.indicator = indicator
  }

  /** True while the loading spinner still needs a repaint. */
  get needsAnimationTick(): boolean {
    return this.indicator === 'working' || this.indicator === 'compacting'
  }

  /** Show one notice while the row would otherwise be empty. */
  setTransient(text: string | undefined, tone: WorkingNoticeTone = 'warning'): void {
    this.transient = text === undefined ? undefined : { text, tone }
  }

  invalidate(): void {
    // Pure render; nothing cached.
  }

  render(width: number): readonly string[] {
    if (width <= 0) return []
    if (width === 1) return ['…']
    if (this.indicator === 'working' || this.indicator === 'compacting') {
      const compacting = this.indicator === 'compacting'
      const paint = compacting ? this.theme.accent : this.theme.success
      const text = this.i18n.t(compacting ? 'status.compacting' : 'status.working')
      const label = truncateToWidth(text, width - 1, '…')
      const hint = this.theme.muted(this.i18n.t('status.workingHints'))
      // Shortcuts available right now sit on the same row, right-aligned; the
      // shared status-row aligner truncates the hint first on narrow terminals.
      return [alignStatusRow(` ${paint(spinnerFrame(this.clock()))} ${paint(label)}`, hint, width)]
    }
    if (this.transient !== undefined) {
      const notice = truncateToWidth(this.transient.text, width - 1, '…')
      const paint = this.transient.tone === 'success' ? this.theme.success : this.theme.warning
      return [` ${paint(notice)}`]
    }
    if (this.indicator === 'interrupted') {
      // The turn is over, so the working shortcut set no longer applies.
      return [
        alignStatusRow(
          ` ${this.theme.warning(this.i18n.t('status.interrupted'))}`,
          this.theme.muted(this.i18n.t('status.idleHints')),
          width,
        ),
      ]
    }
    // Idle keeps the row so the available shortcuts stay discoverable; there is
    // no `Working…` label, only the idle hint set, right-aligned.
    return [alignStatusRow('', this.theme.muted(this.i18n.t('status.idleHints')), width)]
  }
}
