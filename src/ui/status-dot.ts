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

/**
 * Paint a selected row while leaving its status dot in the semantic colour.
 *
 * `fitted` is the width-bounded plain row, `prefix` the plain text before the
 * dot cell, `dotCellPlain` the plain dot cell and `dotCell` the same cell with
 * the dot already painted by {@link statusDot}. Rows whose dot cell is blank
 * (no status) are selected as one span, as are rows too narrow to contain the
 * full prefix and dot.
 */
export function selectedRowWithStatusDot(
  fitted: string,
  prefix: string,
  dotCellPlain: string,
  dotCell: string,
  theme: Theme,
): string {
  if (!dotCellPlain.includes('●') || !fitted.startsWith(prefix)) return theme.selected(fitted)
  const rest = fitted.slice(prefix.length)
  if (!rest.startsWith(dotCellPlain)) return theme.selected(fitted)
  const tail = rest.slice(dotCellPlain.length)
  return `${theme.selected(prefix)}${dotCell}${tail === '' ? '' : theme.selected(tail)}`
}
