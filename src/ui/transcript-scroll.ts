import {
  ScrollView,
  truncateToWidth,
  visibleWidth,
  type Component,
  type ScrollViewOptions,
  type ScrollViewScrollToOptions,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { Theme } from './theme.js'

/** Separate badge and key-hint segments so narrow rows can drop the key hint first. */
export interface JumpToLatestHint {
  readonly badge: string
  readonly key: string
}

/** One-line jump-to-latest badge plus muted key hint, painted for the hint row. */
export function renderJumpToLatestHint(i18n: I18n, theme: Theme): JumpToLatestHint {
  const label = ` ↓ ${i18n.t('transcript.jumpToLatest')} `
  const key = `· ${i18n.t('transcript.jumpToLatestKey')}`
  return { badge: theme.userLabel(label), key: theme.muted(key) }
}

/**
 * The row below the transcript that carries the jump-to-latest label.
 *
 * It is a real layout row instead of a line composited onto the transcript:
 * pi-tui reuses a scroll view's previous component output for wheel frames, so
 * a hint baked into that output keeps its old content row and drifts through
 * the transcript as the viewport scrolls. A separate row is static while
 * visible; the layout hides it as soon as the scroll view follows the end.
 *
 * The row changes the transcript viewport height, so its owner must ask for a
 * content re-render when follow state flips; see {@link TranscriptScrollView}.
 */
export class JumpToLatestHintRow implements Component {
  constructor(private readonly hint: JumpToLatestHint) {}

  render(width: number): readonly string[] {
    if (width <= 0) return []
    const badgeWidth = visibleWidth(this.hint.badge)
    const keyWidth = visibleWidth(this.hint.key)
    if (badgeWidth === 0 && keyWidth === 0) return []
    if (width < badgeWidth) return [truncateToWidth(this.hint.badge, width, '…')]
    const keyBudget = width - badgeWidth
    if (this.hint.key === '' || keyBudget <= 0) return [this.hint.badge]
    const key = keyWidth <= keyBudget ? this.hint.key : truncateToWidth(this.hint.key, keyBudget, '…')
    return [`${this.hint.badge}${key}`]
  }

  invalidate(): void {}
}

/**
 * The transcript's primary scroll view.
 *
 * Follow state decides whether the jump hint row exists. A pure wheel frame
 * reuses the previous frame's component output, including the composer height
 * measured before the hint appeared, so a flip has to request a full content
 * render; otherwise the hint row could be laid out into a stale spare row and
 * squeeze the status bar. Ordinary scroll frames keep the fast path.
 */
export class TranscriptScrollView extends ScrollView {
  private lastFollowingEnd: boolean
  private readonly onFollowChange: (() => void) | undefined
  private overflowing: boolean

  constructor(child: Component, options: ScrollViewOptions = {}, onFollowChange?: () => void) {
    super(child, options)
    this.lastFollowingEnd = this.isFollowingEnd
    this.onFollowChange = onFollowChange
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

  override scrollTo(scrollTop: number, options: ScrollViewScrollToOptions = {}): void {
    super.scrollTo(scrollTop, options)
    this.syncFollowState()
  }

  override scrollBy(lines: number): number {
    const result = super.scrollBy(lines)
    this.syncFollowState()
    return result
  }

  override scrollToStart(): void {
    super.scrollToStart()
    this.syncFollowState()
  }

  override scrollToEnd(): void {
    super.scrollToEnd()
    this.syncFollowState()
  }

  override updateLayout(contentHeight: number, viewportHeight: number, requestRender: () => void): void {
    super.updateLayout(contentHeight, viewportHeight, requestRender)
    const overflowing = viewportHeight > 0 && contentHeight > viewportHeight
    if (overflowing !== this.overflowing) {
      this.overflowing = overflowing
      requestRender()
    }
    this.syncFollowState()
  }

  private syncFollowState(): void {
    const following = this.isFollowingEnd
    if (following === this.lastFollowingEnd) return
    this.lastFollowingEnd = following
    this.onFollowChange?.()
  }
}
