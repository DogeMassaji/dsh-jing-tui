/**
 * Pure column layout for one session-tree / branch-picker row.
 *
 * Labels vary in width (`user`, `assistant`, `thinking`, tool names, CJK
 * translations), so the modal cannot simply pad with two spaces after each
 * label. This module measures a fixed label column over the complete row set
 * and lays out plain text plus role-tagged segments; the modal only paints the
 * roles and never recalculates columns.
 *
 * Roles: `muted` covers the prefix and the padded label field, `user` is user
 * message content, and `default` covers the gap plus every other content kind.
 * Selected and muted rows override these roles as a whole in the modal.
 *
 * @module ui/session-tree-layout
 */
import { sliceByColumn, visibleWidth } from '@earendil-works/pi-tui'
import { sanitizeLine } from './sanitize.js'
import type { TreeRow } from './session-tree.js'

export const TREE_LABEL_MAX_WIDTH = 12
export const TREE_LABEL_MIN_WIDTH = 4
export const TREE_LABEL_GAP = 2

export type TreeSegmentRole = 'muted' | 'user' | 'default'

export interface TreeLineSegment {
  readonly text: string
  readonly role: TreeSegmentRole
}

export interface TreeRowLayout {
  /** Equal-width plain line, trailing padding removed and bounded by `inner`. */
  readonly plain: string
  /** Same text as `plain`, split into style roles. */
  readonly segments: readonly TreeLineSegment[]
}

export interface TreeRowLayoutOptions {
  readonly selected: boolean
  /** Usable modal width, already excluding the modal margin. */
  readonly inner: number
  /** Column width returned by {@link treeLabelWidth} for the complete row set. */
  readonly labelWidth: number
}

/** Two-space indentation for one tree depth level. */
export function treeIndent(depth: number): string {
  return '  '.repeat(Math.max(0, depth))
}

/**
 * Fixed label column width for one complete, unwindowed row set.
 *
 * Labels are measured together with their depth indent; the result has a
 * regular lower bound of 4, an upper bound of 12, and is tightened to
 * `floor(inner / 3)` on narrow widths (never below one column).
 */
export function treeLabelWidth(rows: readonly TreeRow[], inner: number): number {
  let widest = TREE_LABEL_MIN_WIDTH
  for (const row of rows) {
    const width = visibleWidth(`${treeIndent(row.depth)}${sanitizeLine(row.label)}`)
    if (width > widest) widest = width
  }
  const bounded = Math.min(
    TREE_LABEL_MAX_WIDTH,
    Math.max(TREE_LABEL_MIN_WIDTH, widest),
  )
  const narrowLimit = Math.max(1, Math.floor(Math.max(1, inner) / 3))
  return Math.max(1, Math.min(bounded, narrowLimit))
}

/**
 * Lay out one row: `indent + cursor(2) + marker(2) + labelField + gap(2) + content`.
 *
 * The label field includes the two-space indent in its `labelWidth` budget, so
 * depth 0 and depth 1 rows place content at the same column while the indent
 * itself is rendered exactly once (inside the prefix).
 */
export function formatTreeRow(row: TreeRow, options: TreeRowLayoutOptions): TreeRowLayout {
  const inner = Math.max(1, Math.floor(options.inner))
  const labelWidth = Math.max(1, Math.floor(options.labelWidth))
  const indent = treeIndent(row.depth)
  const indentWidth = visibleWidth(indent)
  const cursor = options.selected ? '❯ ' : '  '
  const marker = row.foldable ? (row.expanded ? '▾ ' : '▸ ') : '  '
  const prefix = `${indent}${cursor}${marker}`
  const prefixWidth = visibleWidth(prefix)

  // Even the cursor / marker prefix cannot fit: clip it and keep the row bounded.
  if (prefixWidth > inner) return singleMuted(fit(prefix, inner))

  const labelBudget = Math.max(1, labelWidth - indentWidth)
  const labelText = fit(sanitizeLine(row.label), labelBudget)
  const labelPad = ' '.repeat(Math.max(0, labelBudget - visibleWidth(labelText)))
  const labelField = labelText + labelPad
  const contentText = row.text === '' ? '' : sanitizeLine(row.text)

  // Empty content ends at the label column; padding would be trailing spaces.
  if (contentText === '') return singleMuted(fit(prefix + labelText, inner))

  const contentBudget = inner - prefixWidth - labelBudget - TREE_LABEL_GAP
  if (contentBudget < 1) return singleMuted(fit(prefix + labelText, inner))
  const content = fit(contentText, contentBudget)
  if (content === '') return singleMuted(fit(prefix + labelText, inner))

  const segments: TreeLineSegment[] = [
    { text: prefix, role: 'muted' },
    { text: labelField, role: 'muted' },
    { text: ' '.repeat(TREE_LABEL_GAP), role: 'default' },
    { text: content, role: row.kind === 'user' ? 'user' : 'default' },
  ]
  const plain = segments.map((segment) => segment.text).join('')
  return { plain, segments }
}

function fit(value: string, width: number): string {
  const budget = Math.max(0, Math.floor(width))
  if (value === '' || budget <= 0) return ''
  if (visibleWidth(value) <= budget) return value
  if (budget <= 1) return '…'
  // Keep the input's own SGR styling intact while clipping to the visible
  // width. Slicing ourselves avoids the reset markers truncateToWidth adds
  // around its ellipsis, so color-off rows stay ANSI-free and themed segments
  // are not interrupted by an injected reset.
  return `${sliceByColumn(value, 0, budget - 1, true)}…`
}

function singleMuted(text: string): TreeRowLayout {
  const plain = text.replace(/\s+$/u, '')
  return {
    plain,
    segments: plain === '' ? [] : [{ text: plain, role: 'muted' }],
  }
}
