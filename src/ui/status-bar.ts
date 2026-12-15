import { truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { DockGroups } from '../dsh/dock-status.js'
import type { StatusSnapshot } from '../dsh/status-projector.js'
import { formatTokenCount } from './format.js'
import { sanitizeLine } from './sanitize.js'
import { dockGroupSegments, fitDockGroups, joinDockGroups } from './status-groups.js'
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
  /** Live counts for the second-row status groups; absent hides all groups. */
  groups?: DockGroups
}

const SEPARATOR = ' · '

/**
 * Two-row dock status.
 *
 * Row 1 — environment left, session right:
 *   `dsh-jing-tui · workspace-write · main       修复登录页 · ctx 12% (123k/1m)`
 * Row 2 — observed status groups left, model right:
 *   `sessions(●:1) · subagents(●:1) · jobs(●:1)      deepseek-v3 · high · standard`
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
    const unknownText = this.i18n.t('status.unknown')
    return [
      this.environmentAndSessionLine(width, unknownText),
      this.groupsAndModelLine(width, unknownText),
    ]
  }

  /**
   * Row 1: workspace/permission/branch on the left, session name + ctx on the
   * right. A narrow row shrinks the workspace name first (keeping its tail),
   * then the session name; the context detail is preserved.
   */
  private environmentAndSessionLine(width: number, unknownText: string): string {
    const sep = this.theme.muted(SEPARATOR)
    const permission = this.permissionText(unknownText)
    const branch = this.branchText(unknownText)
    const workspacePlain = this.data.workspace.trim() === '' ? unknownText : this.data.workspace
    const workspaceStyled = this.theme.text(workspacePlain)
    const rawName =
      this.data.sessionName !== undefined && this.data.sessionName.trim() !== ''
        ? this.data.sessionName
        : undefined
    const sessionStyled = rawName === undefined ? this.theme.muted(unknownText) : this.theme.text(rawName)
    const ctx = this.contextText()
    const rightFull = `${sessionStyled}${sep}${ctx}`
    const leftFull = `${workspaceStyled}${sep}${permission}${sep}${branch}`

    if (visibleWidth(leftFull) + visibleWidth(rightFull) + 1 <= width) {
      return alignStatusRow(leftFull, rightFull, width)
    }

    const leftFixed = `${permission}${sep}${branch}`
    const fmtWidth = visibleWidth(sep) + visibleWidth(leftFixed)
    const rightWidth = visibleWidth(rightFull)
    let left: string
    const workspaceBudget = width - fmtWidth - rightWidth - 1
    if (workspaceBudget >= 1) {
      const fitted = truncateHead(workspacePlain, workspaceBudget)
      left = `${this.theme.text(fitted)}${sep}${leftFixed}`
    } else {
      left = leftFixed
    }
    if (visibleWidth(left) + rightWidth + 1 <= width) {
      return alignStatusRow(left, rightFull, width)
    }

    // Even with the workspace removed the row is too wide: shorten the
    // session name next while keeping ctx intact.
    const leftWidth = visibleWidth(left)
    const availableRight = width - leftWidth - 1
    const ctxWidth = visibleWidth(ctx)
    const sepWidth = visibleWidth(sep)
    if (availableRight >= sepWidth + ctxWidth + 1) {
      const nameBudget = availableRight - sepWidth - ctxWidth
      const fittedName =
        rawName === undefined
          ? visibleWidth(unknownText) <= nameBudget
            ? this.theme.muted(unknownText)
            : ''
          : this.theme.text(truncateToWidth(rawName, Math.max(1, nameBudget), '…'))
      if (fittedName !== '') {
        return alignStatusRow(left, `${fittedName}${sep}${ctx}`, width)
      }
    }
    // Extreme widths: keep ctx, dropping the left side before it if needed.
    if (leftWidth + 1 + ctxWidth <= width) return alignStatusRow(left, ctx, width)
    return alignStatusRow('', ctx, width)
  }

  /**
   * Row 2: status groups on the left, model/effort/preset on the right. A
   * narrow row first drops whole groups (jobs → subagents → sessions), then
   * drops preset → effort before truncating the model field itself.
   */
  private groupsAndModelLine(width: number, unknownText: string): string {
    const sep = this.theme.muted(SEPARATOR)
    const fields = this.modelFields(unknownText)
    const fullRight = fields.join(sep)
    const segments = dockGroupSegments(this.data.groups, this.i18n, this.theme)
    const kept = fitDockGroups(segments, visibleWidth(fullRight), width)
    if (kept.length > 0) {
      const left = joinDockGroups(kept, sep)
      const gap = width - visibleWidth(left) - visibleWidth(fullRight)
      if (gap >= 1) return `${left}${' '.repeat(gap)}${fullRight}`
    }
    const fitted = fitModelFields(fields, sep, width)
    return alignStatusRow('', fitted, width)
  }

  private permissionText(unknownText: string): string {
    const permission = this.data.permission
    if (permission === undefined) return this.theme.muted(unknownText)
    return permission === FULL_ACCESS
      ? this.theme.warning(permission)
      : this.theme.muted(permission)
  }

  private branchText(unknownText: string): string {
    const branch = this.data.gitBranch
    return branch === undefined ? this.theme.muted(unknownText) : this.theme.muted(branch)
  }

  private modelFields(unknownText: string): string[] {
    const snapshot = this.data.snapshot
    const model = snapshot?.model
    const modelPart =
      model === undefined || model === '' ? this.theme.muted(unknownText) : this.theme.accent(model)
    const pending =
      snapshot?.modelPending === true
        ? ` ${this.theme.warning(this.i18n.t('status.modelPending'))}`
        : ''
    const effort =
      this.data.effort === undefined || this.data.effort.trim() === ''
        ? this.theme.muted(unknownText)
        : this.theme.muted(this.data.effort)
    const preset =
      this.data.preset === undefined || this.data.preset.trim() === ''
        ? this.theme.muted(unknownText)
        : this.theme.muted(this.data.preset)
    return [`${modelPart}${pending}`, effort, preset]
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

/**
 * Fit the model/effort/preset fields into `width`: remove preset first, then
 * effort, then truncate the model group (including its pending warning).
 */
function fitModelFields(fields: readonly string[], separator: string, width: number): string {
  const kept = [...fields]
  while (kept.length > 1) {
    const candidate = kept.join(separator)
    if (visibleWidth(candidate) <= width) return candidate
    kept.pop()
  }
  const only = kept[0] ?? ''
  if (visibleWidth(only) <= width) return only
  return truncateToWidth(only, Math.max(1, width), '…')
}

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
    ...(data.groups === undefined ? {} : { groups: data.groups }),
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
  if (leftWidth === 0 ? rightWidth <= width : leftWidth + rightWidth + 1 <= width) {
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
