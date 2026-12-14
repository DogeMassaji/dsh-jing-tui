/**
 * Pure layout for one workspace / session row body.
 *
 * The modal owns the cursor, fold marker and status dot; this module lays out
 * only the text after the dot. It measures plain text and truncates before any
 * theme escape is applied, so an ANSI code can never eat a column budget.
 *
 * Roles let the modal brighten only the title on the selected row while tags,
 * paths and times stay muted.
 *
 * @module ui/workspace-row
 */
import { stripTerminalSequences, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'

export type RowSegmentRole = 'title' | 'text' | 'muted'

export interface RowSegment {
  readonly text: string
  readonly role: RowSegmentRole
}

export interface WorkspaceBodyInput {
  /** Active session count; rendered as `[N]` even when zero. */
  readonly count: number
  readonly title: string
  /** Localized status tags such as `[current]`; already sanitized. */
  readonly tags: readonly string[]
  /** Shortened workspace path (`~/...`). */
  readonly path: string
}

export interface SessionBodyInput {
  readonly pinned: boolean
  readonly title: string
  readonly tags: readonly string[]
  /** Relative activity time; empty hides the right-aligned cell. */
  readonly time: string
}

const SEPARATOR = ' · '
const MIN_TITLE = 1
/** Below this a truncated path is only an ellipsis, so drop the whole cell. */
const MIN_PATH = 3

/** `[N] title tags · path`, with the path giving up columns before the title. */
export function layoutWorkspaceBody(input: WorkspaceBodyInput, width: number): RowSegment[] {
  if (width <= 0) return []
  const countText = fit(`[${input.count}]`, width)
  if (countText === '') return []
  if (visibleWidth(countText) >= width) return [{ text: countText, role: 'text' }]

  const available = width - visibleWidth(countText) - 1
  if (available <= 0) return [{ text: countText, role: 'text' }]
  const tags = input.tags.filter((tag) => tag !== '').join(' ')
  const tagText = tags === '' ? '' : ` ${tags}`
  // Tags are fixed until they would leave no title column; only then clip them.
  const tagOut = visibleWidth(tagText) > available - MIN_TITLE
    ? fit(tagText, Math.max(0, available - MIN_TITLE))
    : tagText
  const textBudget = available - visibleWidth(tagOut)
  const titleWidth = visibleWidth(input.title)

  let titleOut = fit(input.title, textBudget)
  let pathOut = ''
  if (input.path !== '') {
    const pathBudget = textBudget - titleWidth - visibleWidth(SEPARATOR)
    if (pathBudget >= MIN_PATH) {
      // The full title fits, so the path absorbs the remaining columns.
      titleOut = input.title
      pathOut = fit(input.path, pathBudget)
    }
  }

  const segments: RowSegment[] = [
    { text: countText, role: 'text' },
    { text: ' ', role: 'text' },
    { text: titleOut, role: 'title' },
  ]
  if (tagOut !== '') segments.push({ text: tagOut, role: 'muted' })
  if (pathOut !== '') segments.push({ text: SEPARATOR, role: 'muted' }, { text: pathOut, role: 'muted' })
  return trimTrailing(segments)
}

/** `★ title tags · time`, with the time pinned to the right edge. */
export function layoutSessionBody(input: SessionBodyInput, width: number): RowSegment[] {
  if (width <= 0) return []
  // The star is decoration: drop it before it can push the title out.
  const star = input.pinned && width >= 3 ? '★ ' : ''
  const tags = input.tags.filter((tag) => tag !== '').join(' ')
  const tagText = tags === '' ? '' : ` ${tags}`
  const starWidth = visibleWidth(star)
  const tagWidth = visibleWidth(tagText)
  const timeText = input.time

  let time = timeText
  if (time !== '') {
    const minimum = starWidth + MIN_TITLE + tagWidth + visibleWidth(SEPARATOR) + visibleWidth(time)
    if (minimum > width) time = ''
  }

  if (time === '') {
    const tagBudget = Math.max(0, width - starWidth - MIN_TITLE)
    const tagOut = tagText === '' ? '' : fit(tagText, tagBudget)
    const titleBudget = width - starWidth - visibleWidth(tagOut)
    const segments: RowSegment[] = [
      ...(star === '' ? [] : [{ text: star, role: 'text' as const }]),
      { text: fit(input.title, titleBudget), role: 'title' },
    ]
    if (tagOut !== '') segments.push({ text: tagOut, role: 'muted' })
    return trimTrailing(segments)
  }

  const gapAndSeparator = visibleWidth(SEPARATOR) + visibleWidth(time)
  const titleBudget = width - starWidth - tagWidth - gapAndSeparator
  const title = fit(input.title, titleBudget)
  const gap = Math.max(0, width - starWidth - visibleWidth(title) - tagWidth - gapAndSeparator)
  const segments: RowSegment[] = [
    ...(star === '' ? [] : [{ text: star, role: 'text' as const }]),
    { text: title, role: 'title' },
  ]
  if (tagText !== '') segments.push({ text: tagText, role: 'muted' })
  if (gap > 0) segments.push({ text: ' '.repeat(gap), role: 'text' })
  segments.push({ text: SEPARATOR, role: 'muted' }, { text: time, role: 'muted' })
  return trimTrailing(segments)
}

/** Concatenate segments for tests and plain-text measurement. */
export function rowSegmentsText(segments: readonly RowSegment[]): string {
  return segments.map((segment) => segment.text).join('')
}

/**
 * Truncate without inheriting pi-tui's style-reset markers. Inputs here are
 * already sanitized plain text; dropping resets keeps segments paintable as a
 * whole by the modal instead of nesting escapes around every ellipsis.
 */
function fit(value: string, width: number): string {
  const budget = Math.floor(width)
  if (value === '' || budget <= 0) return ''
  return stripTerminalSequences(truncateToWidth(value, budget, '…'))
}

function trimTrailing(segments: RowSegment[]): RowSegment[] {
  while (segments.length > 0) {
    const last = segments.at(-1)
    if (last === undefined) break
    if (last.text === '') {
      segments.pop()
      continue
    }
    const text = last.text.replace(/\s+$/u, '')
    if (text === last.text) break
    if (text === '') segments.pop()
    else {
      segments[segments.length - 1] = { ...last, text }
      break
    }
  }
  return segments
}
