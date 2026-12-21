import {
  type Component,
  type Focusable,
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
} from '@earendil-works/pi-tui'
import type { ModelChoice, ModelSelectionChoice } from '../core/provider/model-catalog.js'
import { sameSelection } from '../core/provider/model-catalog.js'
import type { I18n } from '../i18n/index.js'
import { formatTokenCount } from './format.js'
import { MODAL_CHROME_ROWS, modalRows } from './modal.js'
import { fitHintBlock, pagerLine, renderInputRow, resolveRowBudget } from './modal-primitives.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import type { Theme } from './theme.js'

export interface ModelModalOptions {
  rows: readonly ModelChoice[]
  /** Selection the live agent currently reports, used for the current marker. */
  current?: ModelSelectionChoice
  /** User-set global default; absent until one is chosen. */
  defaultSelection?: ModelSelectionChoice
  i18n: I18n
  theme: Theme
  /** False when the DSH LLM service itself is missing. */
  available?: boolean
  /** Rows to render at once; a function lets the dock reflow on resize. */
  maxVisible?: number | (() => number)
  /** Total dock rows allowed; hints/descriptions are trimmed to fit. */
  maxRows?: () => number
  onApply: (choice: ModelChoice, selection: ModelSelectionChoice) => void
  onCancel: () => void
  /**
   * esc on the effort step. Defaults to returning to the model list; the
   * `/provider` flow passes this to unwind the whole model step instead.
   */
  onEffortCancel?: () => void
}

/**
 * Searchable model picker.
 *
 * enter on a model moves to a second, short step that lists its reasoning
 * efforts — the model list itself stays a plain model list (no per-row context
 * window or effort), and the effort choice is made explicitly instead of being
 * cycled with arrow keys while the row label changes under the cursor.
 */
export class ModelModal implements Component, Focusable {
  private _focused = true
  private rows: readonly ModelChoice[]
  private readonly filtered: ModelChoice[]
  private selected = 0
  private effortIndex = 0
  private mode: 'model' | 'effort' = 'model'
  private pending: ModelChoice | undefined
  private readonly input: Input
  private readonly maxVisible: number | (() => number)
  private loading = true
  private error: string | undefined
  private readonly current: ModelSelectionChoice | undefined

  constructor(private readonly options: ModelModalOptions) {
    this.rows = sanitizeModelChoices(options.rows)
    this.loading = options.rows.length === 0
    this.maxVisible = options.maxVisible ?? 8
    this.current = options.current
    this.input = new Input({
      prompt: options.theme.muted('> '),
      placeholder: options.i18n.t('modal.model.search'),
      placeholderStyle: options.theme.muted,
    })
    this.input.focused = true
    this.filtered = this.computeFiltered()
    this.syncSelectionToCurrent()
  }

  /** Evaluated on every render so a dock resize never keeps a stale window. */
  private rowWindow(): number {
    const value = typeof this.maxVisible === 'function' ? this.maxVisible() : this.maxVisible
    return Math.max(1, Math.floor(value))
  }

  /** Total dock rows allowed; Infinity when the dock is unconstrained. */
  private rowBudget(): number {
    return resolveRowBudget(this.options.maxRows)
  }

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
    this.input.focused = value
  }

  invalidate(): void {
    this.input.invalidate()
  }

  setRows(rows: readonly ModelChoice[]): void {
    this.rows = sanitizeModelChoices(rows)
    this.loading = false
    this.recompute()
    this.syncSelectionToCurrent()
  }

  setError(error: string | undefined): void {
    this.error = error === undefined ? undefined : sanitizeLine(error)
    this.loading = false
  }

  handleInput(data: string): void {
    if (this.mode === 'effort') {
      this.handleEffortInput(data)
      return
    }
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'up')) {
      this.move(-1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.move(1)
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.move(-this.rowWindow())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.move(this.rowWindow())
      return
    }
    if (matchesKey(data, 'enter')) {
      this.choose()
      return
    }
    this.input.handleInput(data)
    this.selected = 0
    this.recompute()
  }

  render(width: number): readonly string[] {
    return this.mode === 'effort' && this.pending !== undefined
      ? this.renderEffort(this.pending, width)
      : this.renderModels(width)
  }

  private renderModels(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const body: string[] = []
    body.push(renderInputRow(this.input, inner, this.options.theme))
    body.push('')
    const hasList = this.error === undefined && this.rows.length > 0 && this.filtered.length > 0
    const maxRows = this.rowBudget()
    // Body rows: search block (2), list rows, optional pager, blank before hint
    // and hint lines. Keys keep priority; descriptions are trimmed first.
    const fixedRows = MODAL_CHROME_ROWS + 2 + 1
    let windowSize = hasList ? Math.min(this.rowWindow(), this.filtered.length) : 0
    let hints: string[]
    if (Number.isFinite(maxRows)) {
      const room = Math.max(0, Math.floor(maxRows) - fixedRows)
      // Always reserve one state/list row plus an optional pager row; hints get
      // whatever remains (keys inside fitHintBlock outrank the description).
      const pagerReserve = hasList && this.filtered.length > 1 ? 1 : 0
      const hintCap = Math.max(0, room - 1 - pagerReserve)
      hints = this.modelHintLines(inner, hintCap)
      const remaining = Math.max(0, room - hints.length)
      if (hasList) {
        if (this.filtered.length <= remaining) windowSize = this.filtered.length
        else if (remaining >= 2) windowSize = Math.min(this.rowWindow(), remaining - 1)
        else windowSize = 0
      }
    } else {
      hints = this.modelHintLines(inner)
    }
    if (this.error !== undefined) {
      body.push(this.options.theme.error(fit(this.error, inner)))
    } else if (this.rows.length === 0) {
      body.push(
        this.options.theme.muted(
          this.options.i18n.t(
            this.options.available === false
              ? 'modal.model.unavailable'
              : this.loading
                ? 'modal.model.loading'
                : 'modal.model.empty',
          ),
        ),
      )
    } else if (this.filtered.length === 0) {
      body.push(this.options.theme.muted(this.options.i18n.t('modal.model.noMatch')))
    } else if (windowSize > 0) {
      const start = Math.max(0, Math.min(this.selected - Math.floor(windowSize / 2), this.filtered.length - windowSize))
      const end = Math.min(start + windowSize, this.filtered.length)
      for (let index = start; index < end; index += 1) {
        const row = this.filtered[index]
        if (row === undefined) continue
        const active = index === this.selected
        const isCurrent =
          this.current !== undefined && this.current.provider === row.provider && this.current.model === row.model
        // One row per model: identity and tags only. Context window and effort
        // belong to the second step or the focused hint.
        const isDefault =
          this.options.defaultSelection !== undefined &&
          this.options.defaultSelection.provider === row.provider &&
          this.options.defaultSelection.model === row.model
        const core = `${row.provider}/${row.model}`
        const namePart = row.name.trim() === '' ? '' : ` · ${row.name}`
        const tags = `${isCurrent ? ` ${this.options.i18n.t('modal.model.current')}` : ''}${isDefault ? ` ${this.options.i18n.t('modal.model.default')}` : ''}`
        if (active) {
          const label = `❯ ${core}${namePart}${tags}`
          body.push(this.options.theme.selected(fit(label, inner)))
        } else {
          const label = `${this.options.theme.text(core)}${namePart === '' ? '' : this.options.theme.muted(namePart)}${tags === '' ? '' : this.options.theme.muted(tags)}`
          body.push(fit(`  ${label}`, inner))
        }
      }
      if (start > 0 || end < this.filtered.length) {
        body.push(pagerLine(this.selected + 1, this.filtered.length, this.options.theme))
      }
    }
    body.push('')
    for (const line of hints) body.push(this.options.theme.muted(line))
    const safe = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalRows(this.options.i18n.t('modal.model.title'), safe, width, this.options.theme)
  }

  private modelHintLines(inner: number, maxLines?: number): string[] {
    const focused = this.filtered[this.selected]
    const description =
      focused?.description === undefined || focused.description.trim() === '' ? undefined : focused.description.trim()
    const context =
      focused?.contextWindow === undefined
        ? undefined
        : this.options.i18n.t('modal.model.contextWindow', {
            window: formatTokenCount(focused.contextWindow),
          })
    if (maxLines === undefined) {
      const meta = [description, context].filter((entry): entry is string => entry !== undefined)
      return fitHintBlock({
        ...(meta.length === 0 ? {} : { description: meta.join(' · ') }),
        keys: this.options.i18n.t('modal.model.hint'),
        width: inner,
      })
    }
    // Under a row budget keep the structured context first, then the longer
    // prose description; key hints still outrank both inside fitHintBlock.
    const meta = [context, description].filter((entry): entry is string => entry !== undefined)
    return fitHintBlock({
      ...(meta.length === 0 ? {} : { description: meta }),
      keys: this.options.i18n.t('modal.model.hint'),
      width: inner,
      maxLines,
    })
  }

  private effortHintLines(inner: number, row: ModelChoice, maxLines?: number): string[] {
    const focused = row.efforts[this.effortIndex]
    const description =
      focused?.description === undefined || focused.description.trim() === '' ? undefined : focused.description.trim()
    return fitHintBlock({
      ...(description === undefined ? {} : { description }),
      keys: this.options.i18n.t('modal.model.effortHint'),
      width: inner,
      ...(maxLines === undefined ? {} : { maxLines }),
    })
  }

  private renderEffort(row: ModelChoice, width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const body: string[] = []
    const options = this.effortOptions(row)
    const currentOnModel =
      this.current !== undefined && this.current.provider === row.provider && this.current.model === row.model
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index]
      if (option === undefined) continue
      const active = index === this.effortIndex
      const isCurrent = currentOnModel && this.current?.reasoningEffort === option.id
      const isDefault =
        this.options.defaultSelection !== undefined &&
        this.options.defaultSelection.provider === row.provider &&
        this.options.defaultSelection.model === row.model &&
        this.options.defaultSelection.reasoningEffort === row.efforts[index]?.id
      const tags = `${isCurrent ? ` ${this.options.i18n.t('modal.model.current')}` : ''}${isDefault ? ` ${this.options.i18n.t('modal.model.default')}` : ''}`
      if (active) {
        body.push(this.options.theme.selected(fit(`❯ ${option.name}${tags}`, inner)))
      } else {
        const colored = `${this.options.theme.text(option.name)}${tags === '' ? '' : this.options.theme.muted(tags)}`
        body.push(fit(`  ${colored}`, inner))
      }
    }
    body.push('')
    const maxRows = this.rowBudget()
    const hintCap = Number.isFinite(maxRows)
      ? Math.max(0, Math.floor(maxRows) - MODAL_CHROME_ROWS - options.length - 1)
      : undefined
    for (const line of this.effortHintLines(inner, row, hintCap)) body.push(this.options.theme.muted(line))
    const title = `${this.options.i18n.t('modal.model.effortTitle')} · ${row.provider}/${row.model}`
    const safe = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalRows(title, safe, width, this.options.theme)
  }

  /** enter on a model: apply directly when it has no efforts, otherwise ask. */
  private choose(): void {
    const row = this.filtered[this.selected]
    if (row === undefined) return
    if (row.efforts.length === 0) {
      this.apply(row, undefined)
      return
    }
    this.pending = row
    this.mode = 'effort'
    this.effortIndex = this.initialEffortIndex(row)
  }

  private handleEffortInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      if (this.options.onEffortCancel !== undefined) {
        this.options.onEffortCancel()
        return
      }
      this.mode = 'model'
      this.pending = undefined
      return
    }
    const row = this.pending
    if (row === undefined) return
    const count = row.efforts.length
    if (count === 0) return
    if (matchesKey(data, 'up')) {
      this.effortIndex = (this.effortIndex - 1 + count) % count
      return
    }
    if (matchesKey(data, 'down')) {
      this.effortIndex = (this.effortIndex + 1) % count
      return
    }
    if (matchesKey(data, 'enter')) this.apply(row, this.effortAt(this.effortIndex))
  }

  private effortOptions(row: ModelChoice): ModelChoice['efforts'] {
    return row.efforts
  }

  private effortAt(index: number): { id: string; name: string } | undefined {
    return this.pending?.efforts[index]
  }

  /**
   * Preselect the effort that would apply without a change: the session's
   * recorded effort for this model, else the model's declared default, else
   * the first advertised effort.
   */
  private initialEffortIndex(row: ModelChoice): number {
    const isCurrent =
      this.current !== undefined && row.provider === this.current.provider && row.model === this.current.model
    const preferred = isCurrent ? this.current?.reasoningEffort : row.defaultEffort
    if (preferred !== undefined) {
      const index = row.efforts.findIndex((effort) => effort.id === preferred)
      if (index >= 0) return index
    }
    return 0
  }

  private apply(row: ModelChoice, effort: { id: string } | undefined): void {
    const selection: ModelSelectionChoice = {
      provider: row.provider,
      model: row.model,
      ...(effort === undefined ? {} : { reasoningEffort: effort.id }),
    }
    if (sameSelection(this.current, selection)) {
      this.options.onCancel()
      return
    }
    this.options.onApply(row, selection)
  }

  private computeFiltered(): ModelChoice[] {
    const query = this.input.getValue().trim().toLocaleLowerCase()
    if (query === '') return [...this.rows]
    return this.rows.filter((row) => {
      const haystack = `${row.provider} ${row.providerName} ${row.model} ${row.name}`.toLocaleLowerCase()
      return haystack.includes(query)
    })
  }

  private recompute(): void {
    const next = this.computeFiltered()
    this.filtered.length = 0
    this.filtered.push(...next)
    if (this.selected >= this.filtered.length) this.selected = Math.max(0, this.filtered.length - 1)
  }

  private move(delta: number): void {
    if (this.filtered.length === 0) return
    this.selected = Math.max(0, Math.min(this.filtered.length - 1, this.selected + delta))
  }

  private syncSelectionToCurrent(): void {
    if (this.current !== undefined) {
      const index = this.filtered.findIndex(
        (row) => row.provider === this.current?.provider && row.model === this.current?.model,
      )
      if (index >= 0) this.selected = index
    }
  }
}

function sanitizeModelChoices(rows: readonly ModelChoice[]): ModelChoice[] {
  return rows.map((row) => ({
    ...row,
    provider: sanitizeLine(row.provider),
    providerName: sanitizeLine(row.providerName),
    model: sanitizeLine(row.model),
    name: sanitizeLine(row.name),
    ...(row.description === undefined ? {} : { description: sanitizeLine(row.description) }),
    efforts: row.efforts.map((effort) => ({
      ...effort,
      name: sanitizeLine(effort.name),
      ...(effort.description === undefined ? {} : { description: sanitizeLine(effort.description) }),
    })),
  }))
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}
