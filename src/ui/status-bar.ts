import { truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { formatElapsed } from '../dsh/messages.js'
import type { StatusPhase, StatusSnapshot } from '../dsh/status-projector.js'
import type { Theme } from './theme.js'

export interface StatusBarData {
  appName: string
  workspace: string
  snapshot?: StatusSnapshot
}

export class StatusBar implements Component {
  private data: StatusBarData

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    data: StatusBarData,
  ) {
    this.data = data
  }

  setData(data: StatusBarData): void {
    this.data = data
  }

  invalidate(): void {
    // Pure render; nothing cached.
  }

  render(width: number): readonly string[] {
    if (width <= 0) return ['']
    const snapshot = this.data.snapshot
    const left = `${this.theme.bold(this.data.appName)} ${this.theme.muted('·')} ${this.theme.text(this.data.workspace)}`
    const rightParts: string[] = []
    rightParts.push(
      snapshot?.model === undefined
        ? this.theme.muted(this.i18n.t('status.modelUnknown'))
        : this.theme.accent(snapshot.model),
    )
    if (snapshot?.modelPending === true) {
      rightParts.push(this.theme.warning(this.i18n.t('status.modelPending')))
    }
    if (snapshot?.contextPercent !== undefined) {
      rightParts.push(this.theme.muted(this.i18n.t('status.context', { percent: snapshot.contextPercent })))
    } else {
      rightParts.push(this.theme.muted(this.i18n.t('status.contextUnknown')))
    }
    rightParts.push(this.statusText(snapshot?.phase ?? 'idle', snapshot?.elapsedMs ?? 0))
    const right = rightParts.join(this.theme.muted(' · '))

    const leftWidth = visibleWidth(left)
    const rightWidth = visibleWidth(right)
    if (leftWidth + rightWidth + 1 <= width) {
      return [`${left}${' '.repeat(width - leftWidth - rightWidth)}${right}`]
    }

    const rightBudget = Math.max(4, Math.min(rightWidth, Math.floor(width * 0.55)))
    const fittedRight = truncateToWidth(right, rightBudget, '…')
    const leftBudget = Math.max(1, width - visibleWidth(fittedRight) - 1)
    const fittedLeft = truncateToWidth(left, leftBudget, '…')
    const gap = Math.max(1, width - visibleWidth(fittedLeft) - visibleWidth(fittedRight))
    return [`${fittedLeft}${' '.repeat(gap)}${fittedRight}`]
  }

  private statusText(phase: StatusPhase, elapsedMs: number): string {
    switch (phase) {
      case 'running':
        return this.theme.success(this.i18n.t('status.running', { time: formatElapsed(elapsedMs) }))
      case 'cancelling':
        return this.theme.warning(this.i18n.t('status.cancelling'))
      case 'idle':
        return this.theme.muted(this.i18n.t('status.idle'))
    }
  }
}
