import {
  type Component,
  ScrollView,
  type ScrollViewOptions,
  truncateToWidth,
  visibleWidth,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { Theme } from './theme.js'

/** One painted badge label; the whole text shares one badge background. */
export interface OverlayBadge {
  /** Plain label text; truncation happens before painting so the ellipsis keeps the badge. */
  readonly text: string
  readonly paint: (value: string) => string
}

/** One-line jump-to-latest badge, painted for the transcript overlay. */
export type JumpToLatestHint = OverlayBadge

export function renderJumpToLatestHint(i18n: I18n, theme: Theme): JumpToLatestHint {
  return {
    text: ` ↓ ${i18n.t('transcript.jumpToLatest')} · ${i18n.t('transcript.jumpToLatestKey')} `,
    paint: (value) => theme.userLabel(value),
  }
}

/**
 * Fit a badge to `width` columns and return its centered overlay placement.
 * Truncation happens before painting so the ellipsis keeps the badge
 * background; only the badge's own columns are later composited over the row.
 */
export function layoutCenteredBadge(
  badge: OverlayBadge,
  width: number,
): { readonly text: string; readonly col: number } | undefined {
  if (width <= 0 || badge.text === '') return undefined
  const plain = visibleWidth(badge.text) <= width ? badge.text : truncateToWidth(badge.text, width, '…')
  const text = badge.paint(plain)
  const badgeWidth = visibleWidth(text)
  if (badgeWidth <= 0 || badgeWidth > width) return undefined
  return { text, col: Math.floor((width - badgeWidth) / 2) }
}

/**
 * The transcript's primary scroll view.
 *
 * In `auto` scrollbar mode it reserves the rightmost column while content
 * overflows and keeps the bar visible for as long as that remains true.
 */
export class TranscriptScrollView extends ScrollView {
  private overflowing: boolean

  constructor(child: Component, options: ScrollViewOptions = {}) {
    super(child, options)
    // Content height is unknown until the first layout pass. Assume overflow
    // for auto so the first frame already reserves the scrollbar column;
    // updateLayout corrects it (and requests a repaint) when the content fits.
    this.overflowing = this.scrollbar === 'auto'
  }

  /**
   * In `auto` mode the transcript keeps the scrollbar visible for as long as
   * its content overflows the viewport, instead of only revealing it briefly
   * after scroll activity.
   */
  override get isScrollbarVisible(): boolean {
    if (this.scrollbar === 'auto') return this.overflowing
    return super.isScrollbarVisible
  }

  /** Reserve one column for the auto scrollbar so content wraps inside it. */
  override getContentWidth(width: number): number {
    if (this.scrollbar === 'auto' && this.overflowing && width > 1) return width - 1
    return super.getContentWidth(width)
  }

  override updateLayout(contentHeight: number, viewportHeight: number, requestRender: () => void): void {
    super.updateLayout(contentHeight, viewportHeight, requestRender)
    const overflowing = viewportHeight > 0 && contentHeight > viewportHeight
    if (overflowing !== this.overflowing) {
      this.overflowing = overflowing
      requestRender()
    }
  }
}
