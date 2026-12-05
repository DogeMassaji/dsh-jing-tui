import {
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { ModelChoice, ModelSelectionChoice } from '../dsh/model-catalog.js'
import { sameSelection } from '../dsh/model-catalog.js'
import { modalRows } from './modal.js'
import type { Theme } from './theme.js'

export interface ModelModalOptions {
  rows: readonly ModelChoice[]
  /** Selection the live agent currently reports, used for the current marker. */
  current?: ModelSelectionChoice
  i18n: I18n
  theme: Theme
  /** False when the DSH LLM service itself is missing. */
  available?: boolean
  /** Rows to render at once; a function lets the dock reflow on resize. */
  maxVisible?: number | (() => number)
  onApply: (choice: ModelChoice, selection: ModelSelectionChoice) => void
  onCancel: () => void
}

/** Searchable model / reasoning-effort picker. */
export class ModelModal implements Component, Focusable {
  private _focused = true
  private rows: readonly ModelChoice[]
  private readonly filtered: ModelChoice[]
  private selected = 0
  private effortIndex = 0
  private readonly input: Input
  private readonly maxVisible: number | (() => number)
  private loading = true
  private error: string | undefined
  private readonly current: ModelSelectionChoice | undefined

  constructor(private readonly options: ModelModalOptions) {
    this.rows = options.rows
    this.loading = options.rows.length === 0
    this.maxVisible = options.maxVisible ?? 8
    this.current = options.current
    this.input = new Input({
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
    this.rows = rows
    this.loading = false
    this.recompute()
    this.syncSelectionToCurrent()
  }

  setError(error: string | undefined): void {
    this.error = error
    this.loading = false
  }

  handleInput(data: string): void {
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
    if (matchesKey(data, 'left')) {
      this.cycleEffort(-1)
      return
    }
    if (matchesKey(data, 'right')) {
      this.cycleEffort(1)
      return
    }
    if (matchesKey(data, 'enter')) {
      this.apply()
      return
    }
    this.input.handleInput(data)
    this.selected = 0
    this.recompute()
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const body: string[] = []
    // Input draws its own `> ` prompt and pads to width; adding a second one
    // produced `> > Search …`.
    body.push(fit(this.input.render(inner).join(' '), inner))
    body.push('')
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
      body.push(this.options.theme.muted(this.options.i18n.t('modal.resume.noMatch')))
    } else {
      const windowSize = this.rowWindow()
      const start = Math.max(
        0,
        Math.min(this.selected - Math.floor(windowSize / 2), this.filtered.length - windowSize),
      )
      const end = Math.min(start + windowSize, this.filtered.length)
      for (let index = start; index < end; index += 1) {
        const row = this.filtered[index]
        if (row === undefined) continue
        const active = index === this.selected
        const isCurrent =
          this.current !== undefined &&
          this.current.provider === row.provider &&
          this.current.model === row.model
        // One row per model: identity, description, context and effort share
        // the line so the half-screen budget shows more choices.
        const label = `${active ? '❯ ' : '  '}${row.provider}/${row.model}${isCurrent ? ` · ${this.options.i18n.t('modal.model.current')}` : ''} · ${this.rowMeta(row, active)}`
        body.push(active ? this.options.theme.selected(fit(label, inner)) : fit(label, inner))
      }
      if (start > 0 || end < this.filtered.length) {
        body.push(this.options.theme.muted(`  (${this.selected + 1}/${this.filtered.length})`))
      }
    }
    body.push('')
    body.push(this.options.theme.muted(fit(this.options.i18n.t('modal.model.hint'), inner)))
    const safe = body.map((line) => (visibleWidth(line) > inner ? truncateToWidth(line, inner, '…') : line))
    return modalRows(this.options.i18n.t('modal.model.title'), safe, width, this.options.theme)
  }

  private rowMeta(row: ModelChoice, active: boolean): string {
    const pieces: string[] = [row.name]
    if (row.contextWindow !== undefined) {
      pieces.push(this.options.i18n.t('modal.model.context', { tokens: row.contextWindow }))
    }
    if (row.efforts.length > 0) {
      const effort = active ? this.effortFor(row) : this.defaultEffortFor(row)
      pieces.push(
        effort === undefined
          ? this.options.i18n.t('modal.model.effortNone')
          : this.options.i18n.t('modal.model.effort', { effort: effort.name }),
      )
    }
    return pieces.filter((piece) => piece.trim() !== '').join(' · ')
  }

  private effortFor(row: ModelChoice): { id: string; name: string } | undefined {
    if (row.efforts.length === 0) return undefined
    const optionCount = row.efforts.length + 1
    const index = ((this.effortIndex % optionCount) + optionCount) % optionCount
    if (index === 0) return undefined
    return row.efforts[index - 1]
  }

  private defaultEffortFor(row: ModelChoice): { id: string; name: string } | undefined {
    if (row.defaultEffort === undefined) return undefined
    return row.efforts.find((effort) => effort.id === row.defaultEffort)
  }

  private cycleEffort(delta: number): void {
    const row = this.filtered[this.selected]
    if (row === undefined || row.efforts.length === 0) return
    const optionCount = row.efforts.length + 1
    this.effortIndex = ((this.effortIndex + delta) % optionCount + optionCount) % optionCount
  }

  private apply(): void {
    const row = this.filtered[this.selected]
    if (row === undefined) return
    const effort = this.effortFor(row)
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
    this.syncEffortToRow()
  }

  private move(delta: number): void {
    if (this.filtered.length === 0) return
    this.selected = Math.max(0, Math.min(this.filtered.length - 1, this.selected + delta))
    this.syncEffortToRow()
  }

  private syncSelectionToCurrent(): void {
    if (this.current !== undefined) {
      const index = this.filtered.findIndex(
        (row) => row.provider === this.current?.provider && row.model === this.current?.model,
      )
      if (index >= 0) this.selected = index
    }
    this.syncEffortToRow()
  }

  /**
   * Point the effort selector at the row under the cursor: the session's
   * recorded effort for the current model, its declared default otherwise, and
   * only "default" when the row declares none. Resetting to index 0 instead
   * made the current model flip from `effort High` to `effort default` as soon
   * as the cursor moved onto it.
   */
  private syncEffortToRow(): void {
    const row = this.filtered[this.selected]
    if (row === undefined) {
      this.effortIndex = 0
      return
    }
    const isCurrent =
      this.current !== undefined && row.provider === this.current.provider && row.model === this.current.model
    const preferred = isCurrent ? this.current?.reasoningEffort : undefined
    if (preferred !== undefined) {
      const index = row.efforts.findIndex((effort) => effort.id === preferred)
      if (index >= 0) {
        this.effortIndex = index + 1
        return
      }
    }
    if (row.defaultEffort !== undefined) {
      const index = row.efforts.findIndex((effort) => effort.id === row.defaultEffort)
      if (index >= 0) {
        this.effortIndex = index + 1
        return
      }
    }
    this.effortIndex = 0
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}
