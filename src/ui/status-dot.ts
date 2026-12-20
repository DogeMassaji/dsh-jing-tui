import type { SessionRunState } from '../core/session/status.js'
import type { Theme } from './theme.js'

/** One status dot cell: the three session outcomes plus a queued / not-started state. */
export type StatusDotState = SessionRunState | 'pending'

/**
 * One-column status dot. An unknown status returns a space so every row keeps
 * the same title column whether or not this process observed the session.
 *
 * Yellow is static: running and pending share the same cell, and the row text
 * carries the distinction. No view blinks, so there is no clock or repaint
 * contract for this function.
 */
export function statusDot(state: StatusDotState | undefined, theme: Theme): string {
  switch (state) {
    case 'completed':
      return theme.success('●')
    case 'running':
    case 'pending':
      return theme.warning('●')
    case 'failed':
      return theme.error('●')
    default:
      return ' '
  }
}
