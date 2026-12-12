import type { SessionRunState } from '../dsh/session-status.js'
import type { Theme } from './theme.js'

/** One status dot cell: the three session outcomes plus a queued / not-started state. */
export type StatusDotState = SessionRunState | 'pending'

/** Half-period of the working dot: 500 ms lit, 500 ms dark. */
export const BLINK_INTERVAL_MS = 500

/**
 * Whether a blinking dot is lit at `now`.
 *
 * The caller owns the clock and the repaint timer; keeping the phase a pure
 * function makes both halves assertable without a real terminal or timers.
 */
export function blinkLit(now: number): boolean {
  return Math.floor(now / BLINK_INTERVAL_MS) % 2 === 0
}

/**
 * One-column status dot. An unknown status returns a space so every row keeps
 * the same title column whether or not this process observed the session.
 *
 * `now` opts a `running` dot into blinking; omit it for static yellow (resume
 * and other callers that have no animation loop). `pending` is always static:
 * queued work is not running, so it must not claim the working phase.
 */
export function statusDot(
  state: StatusDotState | undefined,
  theme: Theme,
  now?: number,
): string {
  switch (state) {
    case 'completed':
      return theme.success('●')
    case 'running':
      return now !== undefined && !blinkLit(now) ? ' ' : theme.warning('●')
    case 'pending':
      return theme.warning('●')
    case 'failed':
      return theme.error('●')
    default:
      return ' '
  }
}
