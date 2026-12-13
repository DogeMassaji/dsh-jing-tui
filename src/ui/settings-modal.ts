import {
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import type { GlobalSettings, SettingsKey, StepsViewSetting, ToggleSetting } from '../dsh/defaults.js'
import { DEFAULT_SETTINGS } from '../dsh/defaults.js'
import type { I18n } from '../i18n/index.js'
import { modalRows, MODAL_CHROME_ROWS } from './modal.js'
import type { Theme } from './theme.js'

/** Group-level step display first, then body-level views, submission, notifications. */
const SETTINGS_ROWS: readonly SettingsKey[] = [
  'stepsView',
  'thinkingView',
  'toolsView',
  'sendWhileRunning',
  'notifyWhenFocusUnknown',
]

export interface SettingsModalOptions {
  /** Current values; missing keys fall back to defaults inside the modal. */
  values: Partial<GlobalSettings>
  i18n: I18n
  theme: Theme
  /** Total dock rows allowed; long explanations are capped to fit. */
  maxRows?: () => number
  /** Called with one changed key; the app applies and persists it. */
  onChange: (next: Partial<GlobalSettings>) => void
  onCancel: () => void
}

/**
 * Searchable settings picker: typing filters the rows, ↑/↓ picks one and ←/→
 * steps its value in place. Every change applies immediately; the hint bar
 * explains the focused setting, its values and the keys.
 */
export class SettingsModal implements Component, Focusable {
  private _focused = false
  private readonly values: GlobalSettings
  private readonly input: Input
  private readonly filtered: SettingsKey[] = []
  private rowIndex = 0

  constructor(private readonly options: SettingsModalOptions) {
    this.values = { ...DEFAULT_SETTINGS, ...options.values }
    this.input = new Input({
      placeholder: options.i18n.t('modal.settings.search'),
      placeholderStyle: options.theme.muted,
    })
    this.input.focused = true
    this.recompute()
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

  /** Close from any state; ctrl+c uses this instead of the Esc handling. */
  cancel(): void {
    this.options.onCancel()
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'tab')) {
      // The picker filters by typing; a stray Tab must not edit the query.
      return
    }
    if (matchesKey(data, 'up')) {
      this.moveRow(-1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.moveRow(1)
      return
    }
    if (matchesKey(data, 'left') || matchesKey(data, 'right')) {
      this.toggleValue()
      return
    }
    this.input.handleInput(data)
    this.rowIndex = 0
    this.recompute()
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const i18n = this.options.i18n
    const theme = this.options.theme
    const visible = this.visibleRows()
    const body: string[] = []
    body.push(theme.muted(truncateToWidth(this.input.render(inner).join(' '), inner, '…')))
    body.push('')

    if (this.filtered.length === 0) {
      body.push(theme.muted(truncateToWidth(i18n.t('modal.settings.noMatch'), inner, '…')))
    } else {
      // One label column keeps every value aligned, so the settings read as a
      // key/value table instead of ragged sentences.
      const labelWidth = Math.max(...SETTINGS_ROWS.map((key) => visibleWidth(i18n.t(`modal.settings.${key}`))))
      for (let offset = 0; offset < visible.keys.length; offset += 1) {
        const key = visible.keys[offset]
        if (key === undefined) continue
        const active = visible.start + offset === this.rowIndex
        const label = i18n.t(`modal.settings.${key}`)
        const gap = ' '.repeat(Math.max(1, labelWidth - visibleWidth(label) + 2))
        const line = fit(`${active ? '❯ ' : '  '}${label}${gap}${this.valueLabel(key)}`, inner)
        body.push(active ? theme.selected(line) : line)
      }
    }

    body.push('')
    for (const line of this.hintLines(inner, visible.keys.length)) body.push(theme.muted(line))
    return modalRows(i18n.t('modal.settings.title'), body, width, theme)
  }

  /**
   * Hint bar: what the focused setting does, what each value means, then the
   * keys. Lines are capped against the dock budget so a wrapped explanation
   * cannot push the modal past its rows.
   */
  private hintLines(inner: number, visibleRows: number): string[] {
    const i18n = this.options.i18n
    const key = this.filtered[this.rowIndex]
    const description = key === undefined ? [] : wrap(i18n.t(`modal.settings.${key}.description`), inner)
    const valuesKey =
      key === 'stepsView'
        ? 'modal.settings.stepsValues'
        : key === 'sendWhileRunning'
          ? 'modal.settings.sendValues'
          : key === 'notifyWhenFocusUnknown'
            ? 'modal.settings.notifyValues'
            : 'modal.settings.values'
    const content = [...description, ...wrap(i18n.t(valuesKey), inner)]
    const keys = wrap(i18n.t('modal.settings.hint'), inner)
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    if (!Number.isFinite(maxRows)) return [...content, ...keys]
    // Rule + title + blank, the search row and its blank, the visible rows, one
    // blank, then the hint block. Keep the key hints even when a narrow dock has
    // to drop explanation lines: they are the only discoverable controls.
    const rows = Math.max(1, visibleRows)
    const budget = Math.max(0, Math.floor(maxRows) - MODAL_CHROME_ROWS - 2 - rows - 1)
    const contentBudget = Math.max(0, budget - keys.length)
    return [...capLines(content, contentBudget, inner), ...keys.slice(0, budget - contentBudget)]
  }

  /**
   * Rows that fit in the dock after the fixed chrome. A short terminal scrolls
   * the list around the cursor instead of overflowing the declared budget; a
   * search query still narrows it to the matching rows.
   */
  private visibleRows(): { start: number; keys: readonly SettingsKey[] } {
    const count = this.filtered.length
    if (count === 0) return { start: 0, keys: [] }
    const maxRows = this.options.maxRows?.()
    if (maxRows === undefined || !Number.isFinite(maxRows)) {
      return { start: 0, keys: [...this.filtered] }
    }
    // Fixed chrome + search + blank + blank before the hints + two hint lines
    // (a description line and the key hints). Rows beyond that scroll instead
    // of pushing the explanation out of a standard 24-row dock.
    const budget = Math.max(1, Math.floor(maxRows) - MODAL_CHROME_ROWS - 2 - 1 - 2)
    const visible = Math.min(count, budget)
    const start = Math.min(
      Math.max(0, this.rowIndex - Math.floor(visible / 2)),
      Math.max(0, count - visible),
    )
    return { start, keys: this.filtered.slice(start, start + visible) }
  }

  private valueLabel(key: SettingsKey): string {
    if (key === 'stepsView') {
      const value = this.values.stepsView
      const label = value === 'afterTurn' ? 'afterTurn' : value === 'fold' ? 'alwaysFold' : 'alwaysShow'
      return this.options.i18n.t(`modal.settings.${label}`)
    }
    if (key === 'notifyWhenFocusUnknown') {
      return this.options.i18n.t(`modal.settings.${this.values[key] ? 'on' : 'off'}`)
    }
    return this.options.i18n.t(`modal.settings.${this.values[key]}`)
  }

  private moveRow(direction: number): void {
    const count = this.filtered.length
    if (count === 0) return
    this.rowIndex = (this.rowIndex + direction + count) % count
  }

  private toggleValue(): void {
    const key = this.filtered[this.rowIndex]
    if (key === undefined) return
    if (key === 'stepsView') {
      const next = nextStepsView(this.values.stepsView)
      this.values.stepsView = next
      this.options.onChange({ stepsView: next })
      return
    }
    if (key === 'sendWhileRunning') {
      const next = this.values.sendWhileRunning === 'interject' ? 'queue' : 'interject'
      this.values.sendWhileRunning = next
      this.options.onChange({ sendWhileRunning: next })
      return
    }
    if (key === 'notifyWhenFocusUnknown') {
      const next = !this.values.notifyWhenFocusUnknown
      this.values.notifyWhenFocusUnknown = next
      this.options.onChange({ notifyWhenFocusUnknown: next })
      return
    }
    const next: ToggleSetting = this.values[key] === 'fold' ? 'expand' : 'fold'
    this.values[key] = next
    this.options.onChange({ [key]: next })
  }

  /** Rebuild the row list; a new query always starts from the first row. */
  private recompute(): void {
    const query = this.input.getValue().trim().toLocaleLowerCase()
    const next =
      query === ''
        ? [...SETTINGS_ROWS]
        : SETTINGS_ROWS.filter((key) => {
            const label = this.options.i18n.t(`modal.settings.${key}`)
            const description = this.options.i18n.t(`modal.settings.${key}.description`)
            return `${label} ${description}`.toLocaleLowerCase().includes(query)
          })
    this.filtered.length = 0
    this.filtered.push(...next)
    if (this.rowIndex >= this.filtered.length) this.rowIndex = Math.max(0, this.filtered.length - 1)
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}

function nextStepsView(value: StepsViewSetting): StepsViewSetting {
  switch (value) {
    case 'afterTurn':
      return 'fold'
    case 'fold':
      return 'expand'
    case 'expand':
      return 'afterTurn'
  }
}

function wrap(value: string, width: number): string[] {
  return wrapTextWithAnsi(value, Math.max(1, width)).map((line) => line.replace(/\s+$/u, ''))
}

/** Keep at most `max` lines, marking a cut with a trailing ellipsis. */
function capLines(lines: readonly string[], max: number, inner: number): string[] {
  if (max <= 0) return []
  if (lines.length <= max) return [...lines]
  const kept = lines.slice(0, max)
  const last = kept[max - 1] ?? ''
  kept[max - 1] = truncateToWidth(`${last}…`, Math.max(1, inner - 1), '…')
  return kept
}
