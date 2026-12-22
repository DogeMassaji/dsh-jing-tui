import { type Component, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { sanitizeLine } from '../core/text/sanitize.js'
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

/** Key waiting for a second press to confirm quitting. */
export type ExitConfirmKey = 'ctrl+c' | 'ctrl+d'

/** Why quitting needs confirmation, and which key arms it. */
export interface WorkingExitConfirm {
  readonly key: ExitConfirmKey
  readonly input: boolean
  readonly working: boolean
}

function exitConfirmMessageKey(
  input: boolean,
  working: boolean,
): 'status.exitConfirm.both' | 'status.exitConfirm.input' | 'status.exitConfirm.working' {
  if (input && working) return 'status.exitConfirm.both'
  return input ? 'status.exitConfirm.input' : 'status.exitConfirm.working'
}

/**
 * Place a shortcut hint immediately after the status label (or at column zero
 * when there is no label) and pad the row to the dock width. Short hints keep
 * a wide-terminal cap on narrow screens so a long subagent path cannot push
 * the shortcut off-screen.
 */
function layoutHintRow(left: string, hint: string, width: number, theme: Theme): string {
  const separator = theme.muted(' · ')
  const separatorWidth = visibleWidth(' · ')
  const pad = (line: string): string => {
    if (line === '') return ''
    const remaining = width - visibleWidth(line)
    return remaining > 0 ? `${line}${' '.repeat(remaining)}` : line
  }
  if (left === '') return pad(truncateToWidth(hint, width, '…'))
  const leftWidth = visibleWidth(left)
  const hintWidth = visibleWidth(hint)
  if (leftWidth + separatorWidth + hintWidth <= width) return pad(`${left}${separator}${hint}`)
  const hintBudget = Math.min(width, Math.max(4, Math.min(hintWidth, Math.floor(width * 0.55))))
  const fittedHint = truncateToWidth(hint, hintBudget, '…')
  const leftBudget = width - visibleWidth(fittedHint) - separatorWidth
  if (leftBudget <= 1) return pad(truncateToWidth(hint, width, '…'))
  return pad(`${truncateToWidth(left, leftBudget, '…')}${separator}${fittedHint}`)
}

/**
 * One-row label above the composer.
 *
 * `compacting` and `working` are busy states and carry the same loading
 * spinner as thinking; `interrupted` remembers that the last turn ended
 * abnormally and stays until the next turn starts or a compaction finishes.
 * The app owns the state and the repaint timer; this component only renders a
 * clock-derived frame, including any armed exit confirmation in the hint slot.
 */
export class WorkingLabel implements Component {
  private indicator: WorkingIndicator = 'idle'
  private transient: { text: string; tone: WorkingNoticeTone } | undefined
  private context: WorkingLabelContext | undefined
  private exitConfirm: WorkingExitConfirm | undefined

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

  /** Replace the shortcut hint while an exit press awaits confirmation. */
  setExitConfirm(confirm: WorkingExitConfirm | undefined): void {
    this.exitConfirm = confirm
  }

  invalidate(): void {
    // Pure render; nothing cached.
  }

  render(width: number): readonly string[] {
    if (width <= 0) return []
    if (width === 1) return ['…']
    const context = this.context === undefined ? undefined : this.contextText(this.context)
    const confirm = this.confirmText()
    if (this.indicator === 'working' || this.indicator === 'compacting') {
      const compacting = this.indicator === 'compacting'
      const paint = compacting ? this.theme.accent : this.theme.success
      const text = this.i18n.t(compacting ? 'status.compacting' : 'status.working')
      const label = truncateToWidth(text, width - 1, '…')
      const hintText =
        confirm ??
        (context === undefined
          ? this.i18n.t('status.workingHints')
          : `${this.i18n.t('status.subagent.hint')} · ${this.i18n.t('status.workingHints')}`)
      const hint = this.theme.muted(hintText)
      const left =
        context === undefined
          ? ` ${paint(spinnerFrame(this.clock()))} ${paint(label)}`
          : ` ${paint(spinnerFrame(this.clock()))} ${paint(label)}${this.theme.muted(' · ')}${this.theme.muted(context)}`
      // Shortcuts available right now follow the status label on the same row.
      return [layoutHintRow(left, hint, width, this.theme)]
    }
    if (this.transient !== undefined) {
      const notice = truncateToWidth(this.transient.text, width - 1, '…')
      const paint = this.transient.tone === 'success' ? this.theme.success : this.theme.warning
      const left = ` ${paint(notice)}`
      if (confirm === undefined) return [left]
      return [layoutHintRow(left, this.theme.muted(confirm), width, this.theme)]
    }
    if (this.indicator === 'interrupted') {
      // The turn is over, so the working shortcut set no longer applies.
      const left =
        context === undefined
          ? ` ${this.theme.warning(this.i18n.t('status.interrupted'))}`
          : ` ${this.theme.warning(this.i18n.t('status.interrupted'))}${this.theme.muted(' · ')}${this.theme.muted(context)}`
      const hint = confirm ?? this.i18n.t(context === undefined ? 'status.idleHints' : 'status.subagent.hint')
      return [layoutHintRow(left, this.theme.muted(hint), width, this.theme)]
    }
    if (context !== undefined) {
      const hint = confirm ?? this.i18n.t('status.subagent.hint')
      return [layoutHintRow(` ${this.theme.text(context)}`, this.theme.muted(hint), width, this.theme)]
    }
    // Idle keeps the row so the available shortcuts stay discoverable; there is
    // no `Working…` label, so the idle hint set starts at the left edge.
    const hint = confirm ?? this.i18n.t('status.idleHints')
    return [layoutHintRow('', this.theme.muted(hint), width, this.theme)]
  }

  private confirmText(): string | undefined {
    const confirm = this.exitConfirm
    if (confirm === undefined || (!confirm.input && !confirm.working)) return undefined
    return this.i18n.t(exitConfirmMessageKey(confirm.input, confirm.working), { key: confirm.key })
  }

  private contextText(context: WorkingLabelContext): string {
    const path = sanitizeLine(context.path)
    return this.i18n.t(context.readOnly ? 'status.subagent.readOnlyContext' : 'status.subagent.context', { path })
  }
}
