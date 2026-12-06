import { truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { StatusSnapshot } from '../dsh/status-projector.js'
import { formatTokenCount } from './format.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

export interface StatusBarData {
  workspace: string
  /** DSH permission preset in effect, e.g. `workspace-write` or `danger-full-access`. */
  permission?: string
  /** Git branch of the workspace; absent when it is not a repository. */
  gitBranch?: string
  snapshot?: StatusSnapshot
  /** Reasoning effort of the current model selection. */
  effort?: string
  /** Composed agent preset of the live session. */
  preset?: string
  /** Session title; absent until the session is named. */
  sessionName?: string
  /** Transient dock hint on row 2's left side, e.g. the startup notice. */
  hint?: string
}

/**
 * Two-row dock status.
 *
 * Row 1 — environment left, model right:
 *   `~/w/dsh-jing-tui · workspace-write · main        deepseek-v3 · effort high · preset standard`
 * Row 2 — transient dock hint left (startup notices; empty while idle),
 * session right:
 *   `DSH started.                              修复登录页样式 · ctx 12% (123k/1m)`
 *
 * Missing values degrade to `--` instead of disappearing or inventing a value.
 * Everything is a pure render: the App resolves services and passes a snapshot,
 * so this component neither reads DSH state nor touches the file system.
 */
export class StatusBar implements Component {
  private data: StatusBarData

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    data: StatusBarData,
  ) {
    this.data = normalizeData(data)
  }

  setData(data: StatusBarData): void {
    this.data = normalizeData(data)
  }

  invalidate(): void {
    // Pure render; nothing cached.
  }

  render(width: number): readonly string[] {
    if (width <= 0) return ['', '']
    const unknown = this.theme.muted(this.i18n.t('status.unknown'))
    const right = this.modelLine(unknown)
    let left = this.environmentLine(unknown)
    // The workspace path is the only field a user can infer from context, so a
    // narrow terminal shortens it from the head before anything else loses room.
    const overflow = visibleWidth(left) + visibleWidth(right) + 1 - width
    if (overflow > 0) {
      const workspaceWidth = visibleWidth(this.data.workspace)
      const budget = Math.max(MIN_WORKSPACE_WIDTH, workspaceWidth - overflow)
      if (budget < workspaceWidth) left = this.environmentLine(unknown, budget)
    }
    return [alignStatusRow(left, right, width), this.sessionLine(width, unknown)]
  }

  private environmentLine(unknown: string, workspaceWidth?: number): string {
    const permission = this.data.permission
    const branch = this.data.gitBranch
    const workspace =
      workspaceWidth === undefined ? this.data.workspace : truncateHead(this.data.workspace, workspaceWidth)
    return [
      this.theme.text(workspace),
      permission === undefined
        ? unknown
        : permission === FULL_ACCESS
          ? this.theme.warning(permission)
          : this.theme.muted(permission),
      branch === undefined ? unknown : this.theme.muted(branch),
    ].join(this.theme.muted(' · '))
  }

  private modelLine(unknown: string): string {
    const snapshot = this.data.snapshot
    const parts = [
      snapshot?.model === undefined ? unknown : this.theme.accent(snapshot.model),
    ]
    if (snapshot?.modelPending === true) {
      parts.push(this.theme.warning(this.i18n.t('status.modelPending')))
    }
    parts.push(
      this.theme.muted(
        this.i18n.t('status.effort', { effort: this.data.effort ?? this.i18n.t('status.unknown') }),
      ),
    )
    parts.push(
      this.theme.muted(
        this.i18n.t('status.preset', { preset: this.data.preset ?? this.i18n.t('status.unknown') }),
      ),
    )
    return parts.join(this.theme.muted(' · '))
  }

  /**
   * Session row: the context detail is the one field that must survive a narrow
   * terminal, so the title is truncated first and the row is right-aligned.
   */
  private sessionLine(width: number, unknown: string): string {
    const right = this.sessionContent(width, unknown)
    const hint = this.data.hint
    if (hint === undefined || hint === '') return alignStatusRow('', right, width)
    // The hint yields first: the session title and context detail are the
    // information the row exists for.
    const budget = width - visibleWidth(right) - 1
    const label = budget <= 0 ? '' : truncateToWidth(hint, budget, '…')
    return alignStatusRow(label === '' ? '' : this.theme.muted(label), right, width)
  }

  /** Unaligned session content; truncates the title before the context detail. */
  private sessionContent(width: number, unknown: string): string {
    const name = this.data.sessionName
    const separator = this.theme.muted(' · ')
    const ctx = this.contextText()
    const full = `${name === undefined ? unknown : this.theme.text(name)}${separator}${ctx}`
    if (visibleWidth(full) + 1 <= width) return full

    const nameBudget = width - visibleWidth(separator) - visibleWidth(ctx) - 1
    if (nameBudget < MIN_SESSION_NAME_WIDTH) return full
    const fitted = truncateToWidth(name ?? '', nameBudget, '…')
    return `${fitted === '' ? unknown : this.theme.text(fitted)}${separator}${ctx}`
  }

  private contextText(): string {
    const snapshot = this.data.snapshot
    if (
      snapshot?.contextPercent === undefined ||
      snapshot.contextTokens === undefined ||
      snapshot.contextWindow === undefined
    ) {
      return this.theme.muted(this.i18n.t('status.contextUnknown'))
    }
    return this.theme.muted(
      this.i18n.t('status.contextDetail', {
        percent: snapshot.contextPercent,
        tokens: formatTokenCount(snapshot.contextTokens),
        window: formatTokenCount(snapshot.contextWindow),
      }),
    )
  }
}

/** Preset that grants unrestricted file access; surfaced as a warning. */
const FULL_ACCESS = 'danger-full-access'

/** Smallest workspace cell worth showing when a narrow row must shrink. */
const MIN_WORKSPACE_WIDTH = 8

/** Below this the session title is dropped instead of shown as an ellipsis. */
const MIN_SESSION_NAME_WIDTH = 4

/**
 * Every field comes from outside the TUI (session header cwd, `.git/HEAD`, the
 * session log title, request headers, plugin-provided preset names), so it is
 * sanitized at the component boundary: no newlines, tabs, or cursor-moving
 * escapes. SGR styling is applied afterwards, never trusted from the input.
 */
function normalizeData(data: StatusBarData): StatusBarData {
  return {
    workspace: sanitizeLine(data.workspace),
    ...(data.permission === undefined ? {} : { permission: sanitizeLine(data.permission) }),
    ...(data.gitBranch === undefined ? {} : { gitBranch: sanitizeLine(data.gitBranch) }),
    ...(data.effort === undefined ? {} : { effort: sanitizeLine(data.effort) }),
    ...(data.preset === undefined ? {} : { preset: sanitizeLine(data.preset) }),
    ...(data.sessionName === undefined ? {} : { sessionName: sanitizeLine(data.sessionName) }),
    ...(data.hint === undefined ? {} : { hint: sanitizeLine(data.hint) }),
    ...(data.snapshot === undefined
      ? {}
      : {
          snapshot: {
            ...data.snapshot,
            ...(data.snapshot.model === undefined ? {} : { model: sanitizeLine(data.snapshot.model) }),
          },
        }),
  }
}

/**
 * Shorten a path from the head so its leaf directory stays visible:
 * `~/workspace/dsh-jing-tui` → `…e/dsh-jing-tui`. The visible width is capped
 * exactly; wide characters count as their terminal cell width.
 */
export function truncateHead(text: string, width: number): string {
  if (width <= 0) return ''
  if (visibleWidth(text) <= width) return text
  if (width === 1) return '…'
  const segments = [...GRAPHEMES.segment(text)].map((entry) => entry.segment)
  let tail = ''
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const next = `${segments[index]}${tail}`
    if (visibleWidth(next) + 1 > width) break
    tail = next
  }
  return `…${tail}`
}

/** Grapheme segmentation so truncation never splits a combining sequence. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * One left/right-aligned row. The right side is truncated first (to at most 55%
 * of the width) so a long model/preset never pushes the environment off-screen
 * entirely; a still-too-wide left side is truncated after it.
 */
export function alignStatusRow(left: string, right: string, width: number): string {
  if (width <= 0) return ''
  const leftWidth = visibleWidth(left)
  const rightWidth = visibleWidth(right)
  if (leftWidth + rightWidth + 1 <= width) {
    return `${left}${' '.repeat(width - leftWidth - rightWidth)}${right}`
  }

  const rightBudget = Math.min(width, Math.max(4, Math.min(rightWidth, Math.floor(width * 0.55))))
  const fittedRight = truncateToWidth(right, rightBudget, '…')
  const fittedRightWidth = visibleWidth(fittedRight)
  if (left === '') return `${' '.repeat(Math.max(0, width - fittedRightWidth))}${fittedRight}`

  const leftBudget = width - fittedRightWidth - 1
  // Too narrow for two cells: keep the right side, which carries the model.
  if (leftBudget <= 1) return `${' '.repeat(Math.max(0, width - fittedRightWidth))}${fittedRight}`
  const fittedLeft = truncateToWidth(left, leftBudget, '…')
  const gap = Math.max(1, width - visibleWidth(fittedLeft) - fittedRightWidth)
  return `${fittedLeft}${' '.repeat(gap)}${fittedRight}`
}
