/**
 * Dock second-row group rendering.
 *
 * `StatusBar` owns the final row layout; this module only turns a
 * {@link DockGroups} snapshot into styled, whole segments and decides which
 * whole segments must be dropped when the terminal is narrow. Group text is
 * never truncated: a half-visible `sessions(3:●` would read as a different
 * count, so the layout either shows a segment completely or hides it.
 *
 * @module ui/status-groups
 */
import { visibleWidth } from '@earendil-works/pi-tui'
import type { DockGroupCount, DockGroupKey, DockGroups } from '../dsh/dock-status.js'
import type { I18n } from '../i18n/index.js'
import type { Theme } from './theme.js'

/** One rendered group; `text` already contains its theme escapes. */
export interface DockGroupSegment {
  readonly key: DockGroupKey
  readonly text: string
}

/** Render order of the three groups. */
const GROUP_ORDER: readonly DockGroupKey[] = ['sessions', 'subagents', 'tasks']

/** Two spaces keep adjacent `)` and `(` from reading as one field. */
const GROUP_GAP = '  '

const DOT = '●'

/** One `label(total:●N|●N)` cell; only non-zero buckets are listed. */
export function renderDockGroup(
  key: DockGroupKey,
  count: DockGroupCount,
  i18n: I18n,
  theme: Theme,
): string {
  const parts: string[] = []
  if (count.completed > 0) {
    parts.push(`${theme.success(DOT)}${theme.muted(String(count.completed))}`)
  }
  if (count.running > 0) {
    parts.push(`${theme.warning(DOT)}${theme.muted(String(count.running))}`)
  }
  if (count.failed > 0) {
    parts.push(`${theme.error(DOT)}${theme.muted(String(count.failed))}`)
  }
  const label = theme.muted(i18n.t(`status.groups.${key}`))
  return `${label}${theme.muted(`(${count.total}:`)}${parts.join(theme.muted('|'))}${theme.muted(')')}`
}

/** Build whole segments for every present, non-empty group. */
export function dockGroupSegments(
  groups: DockGroups | undefined,
  i18n: I18n,
  theme: Theme,
): readonly DockGroupSegment[] {
  if (groups === undefined) return []
  const segments: DockGroupSegment[] = []
  for (const key of GROUP_ORDER) {
    const count = groups[key]
    if (count === undefined || count.total <= 0) continue
    segments.push({ key, text: renderDockGroup(key, count, i18n, theme) })
  }
  return segments
}

/**
 * Drop whole groups until `left + one column + right` fits, in the fixed order
 * tasks → subagents. The sessions group is never dropped here: when it alone is
 * still too wide the StatusBar truncates the session name first, and only then
 * falls back to hiding every group.
 */
export function fitDockGroups(
  segments: readonly DockGroupSegment[],
  rightWidth: number,
  width: number,
): readonly DockGroupSegment[] {
  const kept = [...segments]
  while (kept.length > 0 && groupWidth(kept) + 1 + rightWidth > width) {
    const tasks = kept.findIndex((segment) => segment.key === 'tasks')
    if (tasks >= 0) {
      kept.splice(tasks, 1)
      continue
    }
    const subagents = kept.findIndex((segment) => segment.key === 'subagents')
    if (subagents >= 0) {
      kept.splice(subagents, 1)
      continue
    }
    break
  }
  return kept
}

/** Join segments with the fixed inter-group gap. */
export function joinDockGroups(segments: readonly DockGroupSegment[]): string {
  return segments.map((segment) => segment.text).join(GROUP_GAP)
}

/** Visible width of a segment run, gaps included. */
export function groupWidth(segments: readonly DockGroupSegment[]): number {
  if (segments.length === 0) return 0
  let width = (segments.length - 1) * visibleWidth(GROUP_GAP)
  for (const segment of segments) width += visibleWidth(segment.text)
  return width
}
