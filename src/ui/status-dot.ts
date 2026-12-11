import type { SessionRunState } from '../dsh/session-status.js'
import type { Theme } from './theme.js'

/**
 * One-column status dot. An unknown status returns a space so every row keeps
 * the same title column whether or not this process observed the session.
 */
export function statusDot(state: SessionRunState | undefined, theme: Theme): string {
  switch (state) {
    case 'completed':
      return theme.success('●')
    case 'running':
      return theme.warning('●')
    case 'failed':
      return theme.error('●')
    default:
      return ' '
  }
}
