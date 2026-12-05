import { truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { StatusSnapshot } from '../dsh/status-projector.js'
import { formatTokenCount } from './format.js'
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
}

/**
 * Two-row dock status.
 *
 * Row 1 — environment left, model right:
 *   `~/w/dsh-jing-tui · workspace-write · main        deepseek-v3 · effort high · preset standard`
 * Row 2 — work phase (reserved, currently empty) left, session right:
 *   `                                         修复登录页样式 · ctx 12% (123k/1m)`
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
    this.data = data
  }

  setData(data: StatusBarData): void {
    this.data = data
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
    return [
      alignStatusRow(left, right, width),
      alignStatusRow('', this.sessionLine(unknown), width),
    ]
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

  private sessionLine(unknown: string): string {
    const name = this.data.sessionName
    return [
      name === undefined ? unknown : this.theme.text(name),
      this.contextText(),
    ].join(this.theme.muted(' · '))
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

/**
 * Shorten a path from the head so its leaf directory stays visible:
 * `~/workspace/dsh-jing-tui` → `…e/dsh-jing-tui`. The visible width is capped
 * exactly; wide characters count as their terminal cell width.
 */
export function truncateHead(text: string, width: number): string {
  if (width <= 0) return ''
  if (visibleWidth(text) <= width) return text
  if (width === 1) return '…'
  const characters = [...text]
  let tail = ''
  for (let index = characters.length - 1; index >= 0; index -= 1) {
    const next = `${characters[index]}${tail}`
    if (visibleWidth(next) + 1 > width) break
    tail = next
  }
  return `…${tail}`
}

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

  const rightBudget = Math.max(4, Math.min(rightWidth, Math.floor(width * 0.55)))
  const fittedRight = truncateToWidth(right, rightBudget, '…')
  const fittedRightWidth = visibleWidth(fittedRight)
  if (left === '') return `${' '.repeat(Math.max(0, width - fittedRightWidth))}${fittedRight}`

  const leftBudget = Math.max(1, width - fittedRightWidth - 1)
  const fittedLeft = truncateToWidth(left, leftBudget, '…')
  const gap = Math.max(1, width - visibleWidth(fittedLeft) - fittedRightWidth)
  return `${fittedLeft}${' '.repeat(gap)}${fittedRight}`
}
