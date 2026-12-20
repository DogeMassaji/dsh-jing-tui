/**
 * Dock second-row group rendering.
 *
 * `StatusBar` owns the final row layout; this module only turns a
 * {@link DockGroups} snapshot into styled, whole segments and decides which
 * whole segments must be dropped when the terminal is narrow. Group text is
 * never truncated: a half-visible `sessions(●:1|` would read as a different
 * count, so the layout either shows a segment completely or hides it.
 *
 * @module ui/status-groups
 */
import { visibleWidth } from '@earendil-works/pi-tui'
import type { DockGroupCount, DockGroupKey, DockGroups } from '../core/session/dock.js'
import type { I18n, MessageKey } from '../i18n/index.js'
import type { Theme } from './theme.js'

const GROUP_LABEL_KEYS: Readonly<Record<DockGroupKey, MessageKey>> = {
  sessions: 'status.groups.sessions',
  subagents: 'status.groups.subagents',
  jobs: 'status.groups.jobs',
}

/** One rendered group; `text` already contains its theme escapes. */
export interface DockGroupSegment {
  readonly key: DockGroupKey
  readonly text: string
}

/** Render order of the three groups. */
const GROUP_ORDER: readonly DockGroupKey[] = ['sessions', 'subagents', 'jobs']

/** Drop order when the row is too narrow: least important group first. */
const DROP_ORDER: readonly DockGroupKey[] = ['jobs', 'subagents', 'sessions']

/** Plain separator between adjacent groups; `StatusBar` styles it muted. */
export const DOCK_GROUP_SEPARATOR = ' · '

const SEPARATOR_WIDTH = visibleWidth(DOCK_GROUP_SEPARATOR)

const DOT = '●'

/** One `label(●:N|●:N)` cell; only non-zero buckets are listed. */
export function renderDockGroup(key: DockGroupKey, count: DockGroupCount, i18n: I18n, theme: Theme): string {
  const parts: string[] = []
  if (count.completed > 0) {
    parts.push(`${theme.success(DOT)}${theme.muted(`:${count.completed}`)}`)
  }
  if (count.running > 0) {
    parts.push(`${theme.warning(DOT)}${theme.muted(`:${count.running}`)}`)
  }
  if (count.failed > 0) {
    parts.push(`${theme.error(DOT)}${theme.muted(`:${count.failed}`)}`)
  }
  const label = theme.muted(i18n.t(GROUP_LABEL_KEYS[key]))
  return `${label}${theme.muted('(')}${parts.join(theme.muted('|'))}${theme.muted(')')}`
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
 * jobs → subagents → sessions. The caller falls back to truncating the right
 * side when even an empty group row is too wide.
 */
export function fitDockGroups(
  segments: readonly DockGroupSegment[],
  rightWidth: number,
  width: number,
): readonly DockGroupSegment[] {
  const kept = [...segments]
  for (const key of DROP_ORDER) {
    if (kept.length === 0 || groupWidth(kept) + 1 + rightWidth <= width) break
    const index = kept.findIndex((segment) => segment.key === key)
    if (index >= 0) kept.splice(index, 1)
  }
  return kept
}

/** Join segments with the fixed inter-group separator. */
export function joinDockGroups(
  segments: readonly DockGroupSegment[],
  separator: string = DOCK_GROUP_SEPARATOR,
): string {
  return segments.map((segment) => segment.text).join(separator)
}

/** Visible width of a segment run, separators included. */
export function groupWidth(segments: readonly DockGroupSegment[]): number {
  if (segments.length === 0) return 0
  let width = (segments.length - 1) * SEPARATOR_WIDTH
  for (const segment of segments) width += visibleWidth(segment.text)
  return width
}
