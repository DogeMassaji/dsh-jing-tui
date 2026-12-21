import { type Component, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'
import type { DockGroups } from '../core/session/dock.js'
import type { StatusSnapshot } from '../core/transcript/status.js'
import type { I18n } from '../i18n/index.js'
import { formatTokenCount, formatTokenRate } from './format.js'
import { sanitizeLine } from '../core/text/sanitize.js'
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
 * Row 1 — workspace/session/branch left, permission/preset right:
 *   `dsh-jing-tui · 修复登录页 · main        workspace-write · standard`
 * Row 2 — observed status groups left, model right:
 *   `sessions(●:1) · subagents(●:1) · jobs(●:1)      deepseek-v3 · high · ctx 12% (123k/1m) · 42 tok/s`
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
    return [this.environmentAndSessionLine(width, unknownText), this.groupsAndModelLine(width, unknownText)]
  }

  /**
   * Row 1: workspace/session/branch on the left, permission/preset on the
   * right. A narrow row shortens the workspace name first (keeping its tail),
   * then drops it, then shortens the session name, then the branch; the right
   * side is preserved until the final alignment fallback.
   */
  private environmentAndSessionLine(width: number, unknownText: string): string {
    const sep = this.theme.muted(SEPARATOR)
    const permission = this.permissionText(unknownText)
    const preset = this.presetText(unknownText)
    const branch = this.branchText(unknownText)
    const branchPlain = this.data.gitBranch ?? unknownText
    const workspaceValid = this.data.workspace.trim() !== ''
    const workspacePlain = workspaceValid ? this.data.workspace : unknownText
    const workspaceStyled = workspaceValid ? this.theme.accent(workspacePlain) : this.theme.muted(unknownText)
    const rawName =
      this.data.sessionName !== undefined && this.data.sessionName.trim() !== '' ? this.data.sessionName : undefined
    const sessionPlain = rawName ?? unknownText
    const sessionStyled = rawName === undefined ? this.theme.muted(unknownText) : this.theme.text(rawName)
    const right = `${permission}${sep}${preset}`
    const rightWidth = visibleWidth(right)
    const sepWidth = visibleWidth(sep)

    const leftFull = `${workspaceStyled}${sep}${sessionStyled}${sep}${branch}`
    if (visibleWidth(leftFull) + rightWidth + 1 <= width) {
      return alignStatusRow(leftFull, right, width)
    }

    // Shorten the workspace from its head first while keeping session and branch.
    const tailWidth = visibleWidth(sessionStyled) + sepWidth + visibleWidth(branch)
    const workspaceBudget = width - rightWidth - 1 - sepWidth - tailWidth
    if (workspaceBudget >= 1) {
      const fittedPlain = truncateHead(workspacePlain, workspaceBudget)
      const fittedStyled = workspaceValid ? this.theme.accent(fittedPlain) : this.theme.muted(fittedPlain)
      return alignStatusRow(`${fittedStyled}${sep}${sessionStyled}${sep}${branch}`, right, width)
    }

    // Drop the workspace, then shorten the session while keeping the branch.
    const withoutWorkspace = `${sessionStyled}${sep}${branch}`
    if (visibleWidth(withoutWorkspace) + rightWidth + 1 <= width) {
      return alignStatusRow(withoutWorkspace, right, width)
    }
    const branchWidth = visibleWidth(branch)
    const sessionBudget = width - rightWidth - 1 - sepWidth - branchWidth
    if (sessionBudget >= 1) {
      const fittedPlain = truncateToWidth(sessionPlain, sessionBudget, '…')
      const fittedStyled = rawName === undefined ? this.theme.muted(fittedPlain) : this.theme.text(fittedPlain)
      return alignStatusRow(`${fittedStyled}${sep}${branch}`, right, width)
    }

    // Shorten the branch next; then drop it and shorten the session alone.
    const branchBudget = width - rightWidth - 1 - sepWidth - visibleWidth(sessionStyled)
    if (branchBudget >= 1) {
      const fittedBranch = this.theme.muted(truncateToWidth(branchPlain, branchBudget, '…'))
      return alignStatusRow(`${sessionStyled}${sep}${fittedBranch}`, right, width)
    }
    const sessionOnlyBudget = width - rightWidth - 1
    if (sessionOnlyBudget >= 1) {
      const fittedPlain = truncateToWidth(sessionPlain, sessionOnlyBudget, '…')
      const fittedStyled = rawName === undefined ? this.theme.muted(fittedPlain) : this.theme.text(fittedPlain)
      return alignStatusRow(fittedStyled, right, width)
    }

    // Extreme widths: keep the right side and let alignment truncate it if needed.
    return alignStatusRow('', right, width)
  }

  /**
   * Row 2: status groups on the left, model/effort/ctx/rate on the right. A
   * narrow row first drops whole groups (jobs → subagents → sessions), then
   * drops rate → effort → ctx before truncating the model field itself.
   */
  private groupsAndModelLine(width: number, unknownText: string): string {
    const sep = this.theme.muted(SEPARATOR)
    const fields = this.modelFields(unknownText)
    const fullRight = fields.map((field) => field.text).join(sep)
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
    return permission === FULL_ACCESS ? this.theme.warning(permission) : this.theme.muted(permission)
  }

  private branchText(unknownText: string): string {
    const branch = this.data.gitBranch
    return branch === undefined ? this.theme.muted(unknownText) : this.theme.muted(branch)
  }

  private presetText(unknownText: string): string {
    const preset = this.data.preset
    if (preset === undefined || preset.trim() === '') return this.theme.muted(unknownText)
    return this.theme.muted(preset)
  }

  private modelFields(unknownText: string): RightField[] {
    const snapshot = this.data.snapshot
    const model = snapshot?.model
    const modelPart = model === undefined || model === '' ? this.theme.muted(unknownText) : this.theme.accent(model)
    const pending = snapshot?.modelPending === true ? ` ${this.theme.warning(this.i18n.t('status.modelPending'))}` : ''
    const effort =
      this.data.effort === undefined || this.data.effort.trim() === ''
        ? this.theme.muted(unknownText)
        : this.theme.muted(this.data.effort)
    return [
      { key: 'model', text: `${modelPart}${pending}` },
      { key: 'effort', text: effort },
      { key: 'ctx', text: this.contextText() },
      { key: 'rate', text: this.tokenRateText() },
    ]
  }

  private tokenRateText(): string {
    const rate = this.data.snapshot?.tokenRate
    if (rate === undefined) return this.theme.muted(this.i18n.t('status.tokenRateUnknown'))
    return this.theme.muted(this.i18n.t('status.tokenRate', { rate: formatTokenRate(rate) }))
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

type RightFieldKey = 'model' | 'effort' | 'ctx' | 'rate'

interface RightField {
  readonly key: RightFieldKey
  readonly text: string
}

/** Narrow-row priority on row two: rate first, then effort, then ctx; model last. */
const RIGHT_FIELD_DROP_ORDER: readonly RightFieldKey[] = ['rate', 'effort', 'ctx']

/**
 * Fit the model/effort/ctx/rate fields into `width`: remove rate first, then
 * effort, then ctx, then truncate the model group (including its pending
 * warning).
 */
function fitModelFields(fields: readonly RightField[], separator: string, width: number): string {
  const kept = [...fields]
  const join = (): string => kept.map((field) => field.text).join(separator)
  let candidate = join()
  if (visibleWidth(candidate) <= width) return candidate
  for (const key of RIGHT_FIELD_DROP_ORDER) {
    const index = kept.findIndex((field) => field.key === key)
    if (index < 0) continue
    kept.splice(index, 1)
    candidate = join()
    if (visibleWidth(candidate) <= width) return candidate
  }
  return truncateToWidth(candidate, Math.max(1, width), '…')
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
 * of the width) so a long model/ctx never pushes the environment off-screen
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
