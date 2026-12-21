/**
 * Pure projection from the visited session rows to the grouped resume view.
 *
 * The modal owns selection, cursor and painting; this module only decides
 * group order, the flat display order (workspace heading followed by its
 * sessions) and the activity clock fallback, so grouping and time selection
 * stay testable without a terminal or live DSH services.
 *
 * @module ui/resume-view
 */
import type { SessionRow } from '../core/session/catalog.js'

/** One workspace heading and the visited sessions under it, in display order. */
export interface ResumeGroup {
  readonly cwd: string
  readonly sessions: readonly SessionRow[]
}

/** One row of the grouped display: a heading or a selectable session child. */
export type ResumeDisplayRow =
  | { readonly kind: 'group'; readonly cwd: string }
  | { readonly kind: 'session'; readonly row: SessionRow; readonly sessionIndex: number }

/**
 * Group rows by exact cwd.
 *
 * Group order follows the first session of each workspace in the incoming
 * display order, and sessions keep their order inside the group. Two
 * workspaces with the same directory name but different paths stay separate.
 */
export function groupResumeRows(rows: readonly SessionRow[]): ResumeGroup[] {
  const groups = new Map<string, SessionRow[]>()
  for (const row of rows) {
    const existing = groups.get(row.cwd)
    if (existing === undefined) groups.set(row.cwd, [row])
    else existing.push(row)
  }
  return [...groups].map(([cwd, sessions]) => ({ cwd, sessions }))
}

/** Flatten groups into parent headings and indented session rows. */
export function flattenResumeGroups(groups: readonly ResumeGroup[]): ResumeDisplayRow[] {
  const display: ResumeDisplayRow[] = []
  let sessionIndex = 0
  for (const group of groups) {
    display.push({ kind: 'group', cwd: group.cwd })
    for (const row of group.sessions) {
      display.push({ kind: 'session', row, sessionIndex })
      sessionIndex += 1
    }
  }
  return display
}

/** Session rows in grouped display order; headings are not part of selection. */
export function resumeSessionRows(groups: readonly ResumeGroup[]): SessionRow[] {
  return groups.flatMap((group) => [...group.sessions])
}

/**
 * Activity clock fallback: newest observed event time, then the persisted
 * artifact mtime, then the session creation time. Only finite numbers count so
 * a bad timestamp never prints `NaN`.
 */
export function resumeActivityAt(
  observed: number | undefined,
  persisted: number | undefined,
  createdAt: number,
): number | undefined {
  for (const candidate of [observed, persisted, createdAt]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate
  }
  return undefined
}
