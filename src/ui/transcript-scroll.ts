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

const TERMINAL_IMAGE_LINE = /^(?:\u001b\[\d+A)?\u001b(?:_G|\]1337;File=)/u

/**
 * True for a raw Kitty/iTerm row. `sanitizeLines()` preserves the trusted image
 * bytes but strips the private marker, so the marker alone cannot be used here.
 */
function isImageRow(value: string): boolean {
  return isMarkedImageLine(value) || TERMINAL_IMAGE_LINE.test(value)
}

interface HintState {
  view: ScrollView | undefined
  hint: string
}

/**
 * Wraps the transcript document. pi-tui's layout renderer draws a ScrollView's
 * child directly and never calls `ScrollView.render`, so the hint has to be
 * composited by the child that actually participates in layout.
 */
class JumpHintDocument implements Component {
  constructor(
    private readonly child: Component,
    private readonly state: HintState,
  ) {}

  render(width: number): readonly string[] {
    const lines = this.child.render(width)
    const view = this.state.view
    const hint = this.state.hint
    if (view === undefined || hint === '' || !view.followEnd || view.isFollowingEnd || lines.length === 0 || width < 3) {
      return lines
    }
    const viewport = view.viewportHeight
    if (viewport <= 0) return lines
    const row = Math.min(lines.length - 1, view.scrollTop + viewport - 1)
    const base = lines[row] ?? ''
    if (isImageRow(base)) return lines
    const text = truncateToWidth(hint, Math.max(1, width - 1), '…')
    const textWidth = visibleWidth(text)
    if (textWidth === 0) return lines
    const result = [...lines]
    result[row] = compositeTuiLine(base, text, 0, textWidth, width)
    return result
  }

  invalidate(): void {
    this.child.invalidate?.()
  }
}

/**
 * The transcript's primary scroll view. The child document composites the
 * jump-to-latest hint on the visible last row when the user scrolled away from
 * the end; the hint never captures keys and never changes the scroll extent.
 */
export class TranscriptScrollView extends ScrollView {
  private readonly document: JumpHintDocument
  private readonly hintState: HintState

  constructor(child: Component, options: ScrollViewOptions = {}, hint = '') {
    const state: HintState = { view: undefined, hint }
    const document = new JumpHintDocument(child, state)
    super(document, options)
    this.hintState = state
    this.document = document
    state.view = this
  }

  setJumpToLatestHint(hint: string): void {
    this.hintState.hint = hint
    this.document.invalidate()
  }
}
