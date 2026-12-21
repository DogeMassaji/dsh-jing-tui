import {
  type Component,
  type Focusable,
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@earendil-works/pi-tui'
import type {
  ApprovalOutcome,
  ApprovalPrompt,
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequest,
} from '../core/interaction/types.js'
import type { I18n } from '../i18n/index.js'
import { fitHintBlock, renderInputRow, sanitizeExternalText, sanitizeModalLine } from './modal-primitives.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import type { Theme } from './theme.js'

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}

function wrap(value: string, width: number): string[] {
  return wrapTextWithAnsi(value, Math.max(1, width)).map((line) => line.replace(/\s+$/u, ''))
}

/** Rows a modal spends outside its body: the rule, the title and the blank separator. */
export const MODAL_CHROME_ROWS = 3

/**
 * Dock modal layout: one full-width rule that separates the modal from the
 * transcript, a bold title, a blank separator and the body. No box, no
 * background — the rule is the only border the modal draws.
 *
 * `aside` is optional content placed directly beside the title (the background
 * tabs), separated by a vertical rule. It is clipped before it can push the
 * title off the row; when the separator and a couple of columns do not fit,
 * the aside is dropped and the title keeps its space.
 */
export function modalRows(
  title: string,
  body: readonly string[],
  width: number,
  theme: Theme,
  aside?: string,
): string[] {
  if (width <= 0) return ['']
  const rule = theme.border('─'.repeat(width))
  const safeTitle = sanitizeExternalText(title)
  const safeAside = aside === undefined ? undefined : sanitizeExternalText(aside)
  // Too narrow for a margin on both sides: fall back to the rule and the title.
  if (width < 8) return [rule, theme.bold(fit(safeTitle, width))]
  const inner = width - 2
  const titleLine = titleRow(safeTitle, safeAside, inner, theme)
  const rows = [
    rule,
    ...[titleLine, '', ...body.map((line) => fit(sanitizeModalLine(line), inner))].map((line) => ` ${line}`),
  ]
  // truncateToWidth emits reset codes when it adds an ellipsis even though the
  // theme is colourless; strip SGR so disabled colours never leak ANSI while
  // leaving trusted cursor markers intact.
  return theme.color ? rows : rows.map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
}

/** Title, a vertical separator and the aside, clipped to `width` columns. */
function titleRow(title: string, aside: string | undefined, width: number, theme: Theme): string {
  const titleText = theme.bold(fit(title, width))
  if (aside === undefined || aside === '') return titleText
  const separator = ` ${theme.border('│')}`
  const room = width - visibleWidth(titleText) - visibleWidth(separator)
  // Keep a couple of readable aside columns; below that the tabs only add noise.
  if (room < 2) return titleText
  const clipped = truncateToWidth(aside, room, '…')
  if (visibleWidth(clipped) === 0) return titleText
  return `${titleText}${separator}${clipped}`
}

/** Keep at most `max` lines, marking a cut with a trailing ellipsis row. */
export function clampLines(lines: readonly string[], max: number): string[] {
  if (max <= 0) return []
  if (lines.length <= max) return [...lines]
  if (max === 1) return ['…']
  return [...lines.slice(0, max - 1), '…']
}

export class ApprovalModal implements Component, Focusable {
  focused = false
  private selected = 0
  private done = false
  private maxRows: (() => number) | undefined

  constructor(
    private readonly prompt: ApprovalPrompt,
    private readonly i18n: I18n,
    private readonly theme: Theme,
    private readonly onDecision: (outcome: ApprovalOutcome) => void,
  ) {}

  invalidate(): void {}

  /** Total modal rows allowed; a long reason is clipped instead of pushing past it. */
  setMaxRows(provider: () => number): void {
    this.maxRows = provider
  }

  handleInput(data: string): void {
    if (this.done) return
    if (matchesKey(data, 'left') || matchesKey(data, 'right')) {
      this.selected = this.selected === 0 ? 1 : 0
      return
    }
    if (matchesKey(data, 'enter')) {
      this.decide(this.selected === 0 ? 'allowed-once' : 'rejected')
      return
    }
    if (matchesKey(data, 'escape')) this.decide('cancelled')
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const options = [this.i18n.t('modal.approval.allowOnce'), this.i18n.t('modal.approval.deny')]
    const optionLine = options
      .map((label, index) =>
        index === this.selected ? this.theme.selected(` ${label} `) : this.theme.muted(` ${label} `),
      )
      .join('  ')
    const reasonLines =
      this.prompt.reason === undefined
        ? []
        : wrap(
            this.i18n.t('modal.approval.reason', { reason: sanitizeLine(this.prompt.reason) }),
            Math.max(1, width - 4),
          ).map((line) => this.theme.muted(line))
    const hintLines = fitHintBlock({
      keys: this.i18n.t('modal.approval.hint'),
      width: inner,
    }).map((line) => this.theme.muted(line))
    // tool line + blank + options + hints are fixed; the reason absorbs the rest.
    const reasonBudget =
      this.maxRows === undefined ? reasonLines.length : this.maxRows() - MODAL_CHROME_ROWS - 3 - hintLines.length
    const body = [
      this.theme.muted(this.i18n.t('modal.approval.tool', { tool: sanitizeLine(this.prompt.toolName) })),
      ...clampLines(reasonLines, reasonBudget),
      '',
      optionLine,
      ...hintLines,
    ]
    return modalRows(this.i18n.t('modal.approval.title'), body, width, this.theme)
  }

  private decide(outcome: ApprovalOutcome): void {
    if (this.done) return
    this.done = true
    this.onDecision(outcome)
  }
}

export class QuestionModal implements Component, Focusable {
  private _focused = false
  private index = 0
  private selected = 0
  private customMode = false
  private done = false
  private readonly selections = new Map<number, Set<string>>()
  private readonly customs = new Map<number, string>()
  private readonly answers: AskUserQuestionAnswer['answers'] = []
  private readonly input: Input
  private maxRows: (() => number) | undefined

  constructor(
    private readonly request: AskUserQuestionRequest,
    private readonly i18n: I18n,
    private readonly theme: Theme,
    private readonly onAnswer: (answer: AskUserQuestionAnswer) => void,
    private readonly onCancel: () => void,
  ) {
    this.input = new Input({
      prompt: theme.muted('> '),
      placeholder: i18n.t('modal.question.customPlaceholder'),
      placeholderStyle: theme.muted,
    })
    this.input.onSubmit = (value) => this.commitCustom(value)
    this.input.onEscape = () => {
      this.customMode = false
      this.input.focused = false
    }
  }

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
    this.input.focused = value && this.customMode
  }

  invalidate(): void {
    this.input.invalidate()
  }

  /** Total modal rows allowed (title, chrome and body); the options window follows it. */
  setMaxRows(provider: () => number): void {
    this.maxRows = provider
  }

  private rowBudget(): number {
    const value = this.maxRows?.() ?? Number.POSITIVE_INFINITY
    return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : Number.POSITIVE_INFINITY
  }

  handleInput(data: string): void {
    if (this.done) return
    const question = this.request.questions[this.index]
    if (question === undefined) return

    if (this.customMode) {
      if (matchesKey(data, 'escape')) {
        this.customMode = false
        this.input.focused = false
        return
      }
      this.input.handleInput(data)
      return
    }

    if (matchesKey(data, 'escape')) {
      this.cancel()
      return
    }

    const optionCount = (question.options?.length ?? 0) + 1
    if (matchesKey(data, 'up')) {
      this.selected = (this.selected - 1 + optionCount) % optionCount
      return
    }
    if (matchesKey(data, 'down')) {
      this.selected = (this.selected + 1) % optionCount
      return
    }
    if (matchesKey(data, 'space')) {
      if (this.selected === optionCount - 1) {
        this.enterCustom()
      } else {
        this.toggle(question, this.selected)
      }
      return
    }
    if (matchesKey(data, 'enter')) {
      if (this.selected === optionCount - 1) {
        this.enterCustom()
        return
      }
      if (question.multiSelect === true) {
        this.advance(question)
      } else {
        this.selections.set(this.index, new Set([question.options?.[this.selected]?.label ?? '']))
        this.advance(question)
      }
    }
  }

  render(width: number): readonly string[] {
    const question = this.request.questions[this.index]
    if (question === undefined) return ['']
    const inner = Math.max(1, width - 2)
    const options = question.options ?? []
    const body: string[] = []

    const header: string[] = []
    if (question.header !== undefined) header.push(this.theme.muted(sanitizeLine(question.header)))
    header.push(...wrap(sanitizeLine(question.question), inner).map((line) => this.theme.text(line)))
    if (question.detail !== undefined)
      header.push(...wrap(sanitizeLine(question.detail), inner).map((line) => this.theme.muted(line)))
    if (options.length === 0) header.push(this.theme.muted(this.i18n.t('modal.question.noOptions')))

    const hintLines = this.customMode
      ? [
          renderInputRow(this.input, inner, this.theme),
          ...fitHintBlock({ keys: this.i18n.t('modal.question.customHint'), width: inner }).map((line) =>
            this.theme.muted(line),
          ),
        ]
      : fitHintBlock({
          keys: this.i18n.t(question.multiSelect === true ? 'modal.question.multiHint' : 'modal.question.singleHint'),
          width: inner,
        }).map((line) => this.theme.muted(line))
    const maxRows = this.rowBudget()
    // Rows outside the option window: title + blank, two spacers, the custom
    // row and the hint block; one option row is always reserved.
    const headerBudget = Number.isFinite(maxRows)
      ? Math.max(1, maxRows - MODAL_CHROME_ROWS - 4 - hintLines.length)
      : Number.POSITIVE_INFINITY
    body.push(...clampLines(header, headerBudget))
    const budget = Number.isFinite(maxRows)
      ? Math.max(0, maxRows - MODAL_CHROME_ROWS - 3 - hintLines.length - body.length)
      : options.length

    body.push('')
    const chosen = this.selections.get(this.index) ?? new Set<string>()
    const start = Math.max(0, Math.min(this.selected - Math.floor(budget / 2), options.length - budget))
    const end = Math.min(start + budget, options.length)
    for (let optionIndex = start; optionIndex < end; optionIndex += 1) {
      const option = options[optionIndex]
      if (option === undefined) continue
      const active = optionIndex === this.selected
      // One pointer glyph everywhere; the checkbox is a multi-select state
      // column, not a second pointer.
      const pointer = active ? '❯ ' : '  '
      const checkbox = question.multiSelect === true ? `${chosen.has(option.label) ? '[x]' : '[ ]'} ` : ''
      const label = sanitizeLine(option.label)
      const description = option.description === undefined ? undefined : sanitizeLine(option.description)
      const plainLine = `${pointer}${checkbox}${label}${description === undefined ? '' : ` — ${description}`}`
      if (active) {
        body.push(this.theme.selected(fit(plainLine, inner)))
      } else {
        const mutedCheckbox = checkbox === '' ? '' : this.theme.muted(checkbox)
        const mutedPointer = pointer.trim() === '' ? pointer : this.theme.muted(pointer)
        const coloured = `${mutedPointer}${mutedCheckbox}${this.theme.text(label)}${
          description === undefined ? '' : this.theme.muted(` — ${description}`)
        }`
        body.push(fit(coloured, inner))
      }
    }

    const custom = sanitizeLine(this.customs.get(this.index) ?? '')
    const customActive = this.selected === options.length
    const customLine = `${customActive ? '❯ ' : '  '}${this.i18n.t('modal.question.customOption')}${custom === '' ? '' : `: ${custom}`}`
    body.push(customActive ? this.theme.selected(fit(customLine, inner)) : this.theme.muted(fit(customLine, inner)))

    body.push('')
    body.push(...hintLines)

    const title = `${this.i18n.t('modal.question.title')} ${this.i18n.t('modal.question.progress', {
      current: this.index + 1,
      total: this.request.questions.length,
    })}`
    return modalRows(title, body, width, this.theme)
  }

  private toggle(question: AskUserQuestionItem, optionIndex: number): void {
    const option = question.options?.[optionIndex]
    if (option === undefined) return
    const chosen = new Set(this.selections.get(this.index) ?? [])
    if (question.multiSelect === true) {
      if (chosen.has(option.label)) chosen.delete(option.label)
      else chosen.add(option.label)
    } else {
      chosen.clear()
      chosen.add(option.label)
    }
    this.selections.set(this.index, chosen)
  }

  private enterCustom(): void {
    this.customMode = true
    this.input.focused = this._focused
    this.input.setValue(this.customs.get(this.index) ?? '')
  }

  private commitCustom(value: string): void {
    const question = this.request.questions[this.index]
    if (question === undefined) return
    this.customs.set(this.index, value)
    this.customMode = false
    this.input.focused = false
    this.advance(question)
  }

  private advance(question: AskUserQuestionItem): void {
    const custom = this.customs.get(this.index)
    const selected =
      question.multiSelect === true || custom === undefined || custom === ''
        ? [...(this.selections.get(this.index) ?? [])]
        : []
    this.answers.push({
      id: question.id,
      selected,
      ...(custom === undefined || custom === '' ? {} : { custom }),
    })
    if (this.index + 1 >= this.request.questions.length) {
      this.done = true
      this.onAnswer({ answers: this.answers })
      return
    }
    this.index += 1
    this.selected = 0
  }

  private cancel(): void {
    if (this.done) return
    this.done = true
    this.onCancel()
  }
}
