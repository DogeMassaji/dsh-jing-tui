import { type Component, Container, type TuiMouseEvent, VStack } from '@earendil-works/pi-tui'
import type { Theme } from './theme.js'
import { type JumpToLatestHint, JumpToLatestHintRow, TranscriptScrollView } from './transcript-scroll.js'

export interface LayoutParts {
  transcript: Component
  /** Painted one-line hint shown when the transcript leaves the end. */
  jumpToLatestHint?: JumpToLatestHint
  /**
   * Called when the transcript starts or stops following the end. The hint row
   * changes the transcript viewport height, so the host must request a content
   * render instead of reusing the previous frame's measured composer height.
   */
  onFollowChange?: () => void
  /** Clear a hovered transcript copy label when the pointer is outside it. */
  clearTranscriptHover?: () => void
  /** One-row `Working…` label above the editor; renders nothing while idle. */
  working: Component
  /** Pending image chips between the working label and the editor. */
  attachments?: Component
  editor: Component
  statusBar: Component
  /** Theme used to paint the transcript scrollbar; omitted means no styling. */
  theme?: Pick<Theme, 'border' | 'muted'>
}

/**
 * Holds the active dock modal. Keeping the modal behind one stable host lets
 * the composer toggle between the editor and the modal without rebuilding the
 * layout tree or losing the transcript's scroll position. Extending Container
 * keeps the modal in pi-tui's mounted tree, so mouse dispatch and focus
 * restoration can find it.
 */
class DockModalHost extends Container {
  get active(): Component | undefined {
    return this.children[0]
  }

  set(modal: Component | undefined): void {
    if (this.children[0] === modal) return
    this.clear()
    if (modal !== undefined) this.addChild(modal)
  }
}

/**
 * Fullscreen layout: the transcript owns the remaining height, while the
 * composer keeps the working label, editor and two-row status bar at natural
 * height. A dock modal temporarily replaces the whole composer chrome (label,
 * editor and status), so the keyboard has one visible owner, the modal can use
 * the dock's height, and the status bar never competes with it.
 */
export class AppLayout extends VStack {
  private readonly modalHost: DockModalHost
  private readonly transcriptScroll: TranscriptScrollView
  private readonly clearTranscriptHover: (() => void) | undefined

  constructor(parts: LayoutParts) {
    const host = new DockModalHost()
    const theme = parts.theme
    const transcript = new TranscriptScrollView(
      parts.transcript,
      {
        follow: 'end',
        primary: true,
        overscroll: 'chain',
        scrollbar: 'auto',
        scrollbarTrackStyle: (value) => (theme === undefined ? value : theme.border(value)),
        scrollbarThumbStyle: (value) => (theme === undefined ? value : theme.muted(value)),
      },
      parts.onFollowChange,
    )
    const hint = parts.jumpToLatestHint
    const jumpToLatestHint = hint === undefined || hint.text === '' ? undefined : new JumpToLatestHintRow(hint)
    const composer = new VStack([
      {
        component: host,
        basis: 'auto',
        grow: 0,
        shrink: 1,
        minSize: 0,
        visible: () => host.active !== undefined,
      },
      ...(jumpToLatestHint === undefined
        ? []
        : [
            {
              component: jumpToLatestHint,
              basis: 'auto' as const,
              grow: 0,
              shrink: 0,
              // Showing the row shrinks the transcript viewport by one row, so the
              // hint never covers a transcript line and never enters its cache.
              visible: () => host.active === undefined && !transcript.isFollowingEnd,
            },
          ]),
      {
        component: parts.working,
        basis: 'auto',
        grow: 0,
        shrink: 0,
        visible: () => host.active === undefined,
      },
      ...(parts.attachments === undefined
        ? []
        : [
            {
              component: parts.attachments,
              basis: 'auto' as const,
              grow: 0,
              shrink: 0,
              visible: () => host.active === undefined,
            },
          ]),
      {
        component: parts.editor,
        basis: 'auto',
        grow: 0,
        shrink: 1,
        minSize: 3,
        visible: () => host.active === undefined,
      },
      {
        component: parts.statusBar,
        basis: 'auto',
        grow: 0,
        shrink: 0,
        visible: () => host.active === undefined,
      },
    ])
    super([
      { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: composer, basis: 'auto', grow: 0, shrink: 1, minSize: 1 },
    ])
    this.modalHost = host
    this.transcriptScroll = transcript
    this.clearTranscriptHover = parts.clearTranscriptHover
  }

  /** Only pointer motion is observed here; clicks and selection keep their normal dispatch. */
  override handleMouse(event: TuiMouseEvent): undefined {
    if (event.type === 'move' && event.button === 'none') this.clearTranscriptHover?.()
    return undefined
  }

  get modal(): Component | undefined {
    return this.modalHost.active
  }

  /** Replace the composer with `modal`, or restore the editor with `undefined`. */
  setModal(modal: Component | undefined): void {
    this.modalHost.set(modal)
  }

  /** Whether the transcript is pinned to its newest line. */
  get isFollowingEnd(): boolean {
    return this.transcriptScroll.isFollowingEnd
  }

  /** Whether the transcript's auto scrollbar is currently painted. */
  get isTranscriptScrollbarVisible(): boolean {
    return this.transcriptScroll.isScrollbarVisible
  }

  /** Scroll so `line` is near the top, keeping one row of context when possible. */
  scrollTranscriptToLine(line: number): void {
    this.transcriptScroll.scrollTo(Math.max(0, Math.floor(line) - 1))
  }

  scrollTranscriptToEnd(): void {
    this.transcriptScroll.scrollToEnd()
  }

  /** Snapshot the transcript viewport position for a failed switch rollback. */
  get transcriptScrollState(): { scrollTop: number; followingEnd: boolean } {
    return { scrollTop: this.transcriptScroll.scrollTop, followingEnd: this.transcriptScroll.isFollowingEnd }
  }

  restoreTranscriptScroll(state: { scrollTop: number; followingEnd: boolean }): void {
    if (state.followingEnd) this.transcriptScroll.scrollToEnd()
    else this.transcriptScroll.scrollTo(state.scrollTop, { disableFollow: true })
  }
}

export function createLayout(parts: LayoutParts): AppLayout {
  return new AppLayout(parts)
}
