import {
  ScrollView,
  compositeTuiLine,
  truncateToWidth,
  visibleWidth,
  type Component,
  type ScrollViewOptions,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { isMarkedImageLine } from './sanitize.js'
import type { Theme } from './theme.js'

/** One-line jump-to-latest label, already painted for the transcript viewport. */
export function renderJumpToLatestHint(i18n: I18n, theme: Theme): string {
  const label = theme.accent(`↓ ${i18n.t('transcript.jumpToLatest')}`)
  const key = theme.muted(` · ${i18n.t('transcript.jumpToLatestKey')}`)
  return theme.overlayBg(` ${label}${key} `)
}

/**
 * The transcript's primary scroll view. When the user has scrolled away from
 * the end, composite a one-line "jump to latest" hint onto the last visible
 * row, one column from the left. The hint is view-only: it never captures keys
 * and never changes the scroll extent.
 */
export class TranscriptScrollView extends ScrollView {
  private hint: string

  constructor(child: Component, options: ScrollViewOptions = {}, hint = '') {
    super(child, options)
    this.hint = hint
  }

  setJumpToLatestHint(hint: string): void {
    this.hint = hint
  }

  override render(width: number): readonly string[] {
    const lines = super.render(width)
    const viewport = this.viewportHeight
    if (this.hint === '' || !this.followEnd || this.isFollowingEnd || lines.length === 0 || width < 3 || viewport <= 0) {
      return lines
    }
    const row = Math.min(lines.length - 1, this.scrollTop + viewport - 1)
    const base = lines[row] ?? ''
    // Kitty/iTerm image rows are terminal-cell placements; compositing text
    // over them would corrupt the placement.
    if (isMarkedImageLine(base)) return lines
    const text = truncateToWidth(this.hint, Math.max(1, width - 1), '…')
    const textWidth = visibleWidth(text)
    if (textWidth === 0) return lines
    const result = [...lines]
    result[row] = compositeTuiLine(base, text, 0, textWidth, width)
    return result
  }
}
