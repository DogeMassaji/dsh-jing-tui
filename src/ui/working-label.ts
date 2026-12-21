import { type Component, truncateToWidth } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import { alignStatusRow } from './status-bar.js'
import type { Theme } from './theme.js'
import { spinnerFrame } from './tool-card-view.js'

/** Subagent identity shown in the dock above the composer. */
export interface WorkingLabelContext {
  readonly path: string
  readonly readOnly: boolean
}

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
  private context: WorkingLabelContext | undefined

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

  /** Show the bound subagent's path and read-only state while entered. */
  setContext(context: WorkingLabelContext | undefined): void {
    this.context = context
  }

  invalidate(): void {
    // Pure render; nothing cached.
  }

  render(width: number): readonly string[] {
    if (width <= 0) return []
    if (width === 1) return ['…']
    const context = this.context === undefined ? undefined : this.contextText(this.context)
    if (this.indicator === 'working' || this.indicator === 'compacting') {
      const compacting = this.indicator === 'compacting'
      const paint = compacting ? this.theme.accent : this.theme.success
      const text = this.i18n.t(compacting ? 'status.compacting' : 'status.working')
      const label = truncateToWidth(text, width - 1, '…')
      const hintText =
        context === undefined
          ? this.i18n.t('status.workingHints')
          : `${this.i18n.t('status.subagent.hint')} · ${this.i18n.t('status.workingHints')}`
      const hint = this.theme.muted(hintText)
      const left =
        context === undefined
          ? ` ${paint(spinnerFrame(this.clock()))} ${paint(label)}`
          : ` ${paint(spinnerFrame(this.clock()))} ${paint(label)} · ${this.theme.muted(context)}`
      // Shortcuts available right now sit on the same row, right-aligned; the
      // shared status-row aligner truncates the hint first on narrow terminals.
      return [alignStatusRow(left, hint, width)]
    }
    if (this.transient !== undefined) {
      const notice = truncateToWidth(this.transient.text, width - 1, '…')
      const paint = this.transient.tone === 'success' ? this.theme.success : this.theme.warning
      return [` ${paint(notice)}`]
    }
    if (this.indicator === 'interrupted') {
      // The turn is over, so the working shortcut set no longer applies.
      const left =
        context === undefined
          ? ` ${this.theme.warning(this.i18n.t('status.interrupted'))}`
          : ` ${this.theme.warning(this.i18n.t('status.interrupted'))} · ${this.theme.muted(context)}`
      return [
        alignStatusRow(
          left,
          this.theme.muted(this.i18n.t(context === undefined ? 'status.idleHints' : 'status.subagent.hint')),
          width,
        ),
      ]
    }
    if (context !== undefined) {
      return [
        alignStatusRow(` ${this.theme.text(context)}`, this.theme.muted(this.i18n.t('status.subagent.hint')), width),
      ]
    }
    // Idle keeps the row so the available shortcuts stay discoverable; there is
    // no `Working…` label, only the idle hint set, right-aligned.
    return [alignStatusRow('', this.theme.muted(this.i18n.t('status.idleHints')), width)]
  }

  private contextText(context: WorkingLabelContext): string {
    const path = sanitizeLine(context.path)
    return this.i18n.t(context.readOnly ? 'status.subagent.readOnlyContext' : 'status.subagent.context', { path })
  }
}
