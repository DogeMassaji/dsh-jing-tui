import { type Component, type Focusable, matchesKey, visibleWidth } from '@earendil-works/pi-tui'
import type { I18n, MessageKey } from '../i18n/index.js'
import { MODAL_CHROME_ROWS, modalRows } from './modal.js'
import { fitHintBlock, resolveRowBudget, truncatePlain } from './modal-primitives.js'
import type { Theme } from './theme.js'

export interface HelpShortcutRow {
  /** Technical key label(s); never translated. */
  readonly keys: string
  readonly descriptionKey: MessageKey
}

export interface HelpSection {
  readonly titleKey: MessageKey
  readonly rows: readonly HelpShortcutRow[]
}

/** Every keyboard shortcut in the TUI, grouped by the context that owns it. */
export const HELP_SECTIONS: readonly HelpSection[] = [
  {
    titleKey: 'modal.help.section.global',
    rows: [
      { keys: 'enter', descriptionKey: 'modal.help.item.submit' },
      { keys: 'ctrl+j / shift+enter', descriptionKey: 'modal.help.item.newline' },
      { keys: '↑ / ↓', descriptionKey: 'modal.help.item.history' },
      { keys: 'pgup / pgdn', descriptionKey: 'modal.help.item.scrollTranscript' },
      { keys: 'ctrl+v', descriptionKey: 'modal.help.item.paste' },
      { keys: 'tab / shift+tab', descriptionKey: 'modal.help.item.quickSwitch' },
      { keys: 'ctrl+z', descriptionKey: 'modal.help.item.undoPending' },
      { keys: 'ctrl+t', descriptionKey: 'modal.help.item.thinking' },
      { keys: 'ctrl+o', descriptionKey: 'modal.help.item.tools' },
      { keys: 'ctrl+e', descriptionKey: 'modal.help.item.steps' },
      { keys: 'ctrl+l', descriptionKey: 'modal.help.item.todo' },
      { keys: 'ctrl+end', descriptionKey: 'modal.help.item.jumpLatest' },
      { keys: 'ctrl+q', descriptionKey: 'modal.help.item.parent' },
      { keys: 'esc', descriptionKey: 'modal.help.item.escape' },
      { keys: 'ctrl+c', descriptionKey: 'modal.help.item.ctrlC' },
      { keys: 'ctrl+d', descriptionKey: 'modal.help.item.ctrlD' },
    ],
  },
  {
    titleKey: 'modal.help.section.completion',
    rows: [
      { keys: '↑ / ↓', descriptionKey: 'modal.help.item.completionMove' },
      { keys: 'tab / enter', descriptionKey: 'modal.help.item.completionAccept' },
      { keys: 'esc', descriptionKey: 'modal.help.item.completionClose' },
      { keys: 'alt+h', descriptionKey: 'modal.help.item.completionHidden' },
    ],
  },
  {
    titleKey: 'modal.help.section.attachments',
    rows: [
      { keys: 'shift+tab', descriptionKey: 'modal.help.item.attachEnter' },
      { keys: '↑ / ↓', descriptionKey: 'modal.help.item.attachMove' },
      { keys: 'backspace / delete', descriptionKey: 'modal.help.item.attachRemove' },
      { keys: 'shift+tab / esc', descriptionKey: 'modal.help.item.attachExit' },
    ],
  },
  {
    titleKey: 'modal.help.section.dialogs',
    rows: [
      { keys: '↑ / ↓', descriptionKey: 'modal.help.item.dialogMove' },
      { keys: 'pgup / pgdn', descriptionKey: 'modal.help.item.dialogPage' },
      { keys: 'enter', descriptionKey: 'modal.help.item.dialogConfirm' },
      { keys: 'shift+enter', descriptionKey: 'modal.help.item.dialogDefault' },
      { keys: '← / →', descriptionKey: 'modal.help.item.dialogSetting' },
      { keys: 'space', descriptionKey: 'modal.help.item.dialogSpace' },
      { keys: 'backspace', descriptionKey: 'modal.help.item.dialogBackspace' },
      { keys: 'ctrl+u', descriptionKey: 'modal.help.item.dialogClear' },
      { keys: 'o', descriptionKey: 'modal.help.item.dialogAuthUrl' },
      { keys: 'esc / ctrl+c', descriptionKey: 'modal.help.item.dialogClose' },
    ],
  },
  {
    titleKey: 'modal.help.section.text',
    rows: [
      { keys: '← / →', descriptionKey: 'modal.help.item.textMove' },
      { keys: 'home / end', descriptionKey: 'modal.help.item.textLine' },
      { keys: 'ctrl+a / ctrl+e', descriptionKey: 'modal.help.item.textLine' },
      { keys: 'backspace / delete', descriptionKey: 'modal.help.item.textDelete' },
      { keys: 'ctrl+u', descriptionKey: 'modal.help.item.textDeleteStart' },
      { keys: 'ctrl+k', descriptionKey: 'modal.help.item.textDeleteEnd' },
    ],
  },
  {
    titleKey: 'modal.help.section.session',
    rows: [
      { keys: 'ctrl+d', descriptionKey: 'modal.help.item.resumeRemove' },
      { keys: 'ctrl+x', descriptionKey: 'modal.help.item.resumeClear' },
      { keys: '← / →', descriptionKey: 'modal.help.item.settingsChange' },
      { keys: '← / →', descriptionKey: 'modal.help.item.treeFold' },
      { keys: 'enter', descriptionKey: 'modal.help.item.treeJump' },
      { keys: '↑ / ↓', descriptionKey: 'modal.help.item.branchMove' },
      { keys: 'enter', descriptionKey: 'modal.help.item.branchPick' },
    ],
  },
  {
    titleKey: 'modal.help.section.background',
    rows: [
      { keys: 'tab / shift+tab', descriptionKey: 'modal.help.item.bgTab' },
      { keys: '↑ / ↓', descriptionKey: 'modal.help.item.bgMove' },
      { keys: 'pgup / pgdn', descriptionKey: 'modal.help.item.bgPage' },
      { keys: 'enter', descriptionKey: 'modal.help.item.bgOpen' },
      { keys: '← / →', descriptionKey: 'modal.help.item.bgTree' },
      { keys: 'ctrl+a', descriptionKey: 'modal.help.item.bgExpandAll' },
      { keys: 'ctrl+z', descriptionKey: 'modal.help.item.bgFullscreen' },
      { keys: 'ctrl+n', descriptionKey: 'modal.help.item.bgNew' },
      { keys: 'ctrl+r', descriptionKey: 'modal.help.item.bgRename' },
      { keys: 'ctrl+d', descriptionKey: 'modal.help.item.bgArchive' },
      { keys: 'ctrl+p', descriptionKey: 'modal.help.item.bgPin' },
      { keys: 'alt+n', descriptionKey: 'modal.help.item.bgAdd' },
      { keys: 'alt+d', descriptionKey: 'modal.help.item.bgRemove' },
      { keys: 'alt+a', descriptionKey: 'modal.help.item.bgArchived' },
      { keys: 'k', descriptionKey: 'modal.help.item.bgStop' },
      { keys: 'ctrl+x', descriptionKey: 'modal.help.item.bgStopAll' },
      { keys: 'esc / ctrl+c', descriptionKey: 'modal.help.item.bgClose' },
    ],
  },
  {
    titleKey: 'modal.help.section.approval',
    rows: [
      { keys: '← / →', descriptionKey: 'modal.help.item.approvalChoice' },
      { keys: 'enter', descriptionKey: 'modal.help.item.approvalConfirm' },
      { keys: 'esc', descriptionKey: 'modal.help.item.approvalCancel' },
      { keys: '↑ / ↓', descriptionKey: 'modal.help.item.questionMove' },
      { keys: 'space', descriptionKey: 'modal.help.item.questionToggle' },
      { keys: 'enter', descriptionKey: 'modal.help.item.questionNext' },
      { keys: 'esc', descriptionKey: 'modal.help.item.questionEscape' },
    ],
  },
]

/** Width of the widest key label, so descriptions align across all sections. */
const KEY_COLUMN_WIDTH = Math.max(
  ...HELP_SECTIONS.flatMap((section) => section.rows.map((row) => visibleWidth(row.keys))),
)

export interface HelpModalOptions {
  i18n: I18n
  theme: Theme
  /** Total dock rows allowed; the list windows and scrolls when it does not fit. */
  maxRows?: () => number
  onCancel: () => void
}

/**
 * Scrollable keyboard-shortcut reference. Sections are separated by a blank
 * row and aligned key/description columns; ↑/↓ scroll one row and PgUp/PgDn
 * scroll one window, with a `(start-end/total)` pager when the list overflows.
 */
export class HelpModal implements Component, Focusable {
  private _focused = false
  private offset = 0
  private maxOffset = 0
  private pageStep = 1

  constructor(private readonly options: HelpModalOptions) {}

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'tab')) return
    if (matchesKey(data, 'up')) {
      this.move(-1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.move(1)
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.move(-this.pageStep)
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.move(this.pageStep)
    }
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const { i18n, theme } = this.options
    const content = this.contentLines(inner)
    const total = content.length
    const hint = fitHintBlock({
      keys: i18n.t('modal.help.hint'),
      width: inner,
      maxLines: 2,
    })
    const budget = resolveRowBudget(this.options.maxRows)
    let visible = total
    let showPager = false
    if (Number.isFinite(budget)) {
      const capacity = Math.max(1, Math.floor(budget) - MODAL_CHROME_ROWS - 1 - hint.length)
      if (total > capacity) {
        visible = Math.max(1, capacity - 1)
        showPager = capacity > 1
      }
    }
    this.maxOffset = Math.max(0, total - visible)
    this.pageStep = Math.max(1, visible)
    this.offset = Math.min(Math.max(0, this.offset), this.maxOffset)

    const body: string[] = []
    const end = Math.min(total, this.offset + visible)
    for (let index = this.offset; index < end; index += 1) body.push(content[index] ?? '')
    if (showPager) {
      body.push(theme.muted(`  (${this.offset + 1}-${end}/${total})`))
    }
    body.push('')
    for (const line of hint) body.push(theme.muted(line))
    return modalRows(i18n.t('modal.help.title'), body, width, theme)
  }

  private move(delta: number): void {
    this.offset = Math.max(0, Math.min(this.maxOffset, this.offset + delta))
  }

  private contentLines(inner: number): string[] {
    const { i18n, theme } = this.options
    const keyWidth = Math.min(KEY_COLUMN_WIDTH, Math.max(1, inner - 4))
    const lines: string[] = []
    for (let sectionIndex = 0; sectionIndex < HELP_SECTIONS.length; sectionIndex += 1) {
      const section = HELP_SECTIONS[sectionIndex]
      if (section === undefined) continue
      lines.push(theme.accent(truncatePlain(i18n.t(section.titleKey), inner)))
      for (const row of section.rows) {
        const key = padKey(truncatePlain(row.keys, keyWidth), keyWidth)
        const descriptionWidth = Math.max(1, inner - 2 - keyWidth - 2)
        const description = truncatePlain(i18n.t(row.descriptionKey), descriptionWidth)
        lines.push(`  ${theme.bold(key)}  ${theme.text(description)}`)
      }
      if (sectionIndex < HELP_SECTIONS.length - 1) lines.push('')
    }
    return lines
  }
}

function padKey(key: string, width: number): string {
  return `${key}${' '.repeat(Math.max(0, width - visibleWidth(key)))}`
}
