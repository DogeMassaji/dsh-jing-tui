import { matchesKey, truncateToWidth, type Component, type Focusable } from '@earendil-works/pi-tui'
import type { GlobalSettings, SettingsKey, ToggleSetting } from '../dsh/defaults.js'
import { DEFAULT_SETTINGS } from '../dsh/defaults.js'
import type { I18n } from '../i18n/index.js'
import { modalRows } from './modal.js'
import type { Theme } from './theme.js'

/** Rows in order; both settings are two-state, so no extra list state is needed. */
const SETTINGS_ROWS: readonly SettingsKey[] = ['thinkingView', 'toolsView']
const TOGGLE_VALUES: readonly ToggleSetting[] = ['fold', 'expand']

export interface SettingsModalOptions {
  /** Current values; the modal owns a copy and updates it after each apply. */
  values: GlobalSettings
  i18n: I18n
  theme: Theme
  /** Called with one changed key; the app applies and persists it. */
  onChange: (next: Partial<GlobalSettings>) => void
  onCancel: () => void
}

/**
 * Two-level settings picker: a two-row list showing the current value of each
 * setting, and a fold/expand step entered with Enter. Esc steps back one level
 * so a user can change both views without reopening the command.
 */
export class SettingsModal implements Component, Focusable {
  focused = false
  private readonly values: GlobalSettings
  private step: 'list' | 'value' = 'list'
  private rowIndex = 0
  private valueIndex = 0

  constructor(private readonly options: SettingsModalOptions) {
    this.values = { ...DEFAULT_SETTINGS, ...options.values }
  }

  invalidate(): void {}

  /** Close from either step; ctrl+c uses this instead of the Esc step-back. */
  cancel(): void {
    this.options.onCancel()
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      if (this.step === 'value') {
        this.step = 'list'
        return
      }
      this.options.onCancel()
      return
    }
    const count = this.step === 'list' ? SETTINGS_ROWS.length : TOGGLE_VALUES.length
    if (matchesKey(data, 'up')) {
      this.move(-1, count)
      return
    }
    if (matchesKey(data, 'down')) {
      this.move(1, count)
      return
    }
    if (matchesKey(data, 'enter')) {
      if (this.step === 'list') {
        this.enterValue()
        return
      }
      this.applyValue()
    }
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const i18n = this.options.i18n
    const theme = this.options.theme
    const body: string[] = []
    if (this.step === 'list') {
      for (let index = 0; index < SETTINGS_ROWS.length; index += 1) {
        const key = SETTINGS_ROWS[index]
        if (key === undefined) continue
        const active = index === this.rowIndex
        const label = `${active ? '❯ ' : '  '}${i18n.t(`modal.settings.${key}`)}`
        const line = fit(`${label}  ${this.valueLabel(key)}`, inner)
        body.push(active ? theme.selected(line) : line)
      }
      body.push('')
      body.push(theme.muted(fit(i18n.t('modal.settings.hint'), inner)))
      return modalRows(i18n.t('modal.settings.title'), body, width, theme)
    }

    const key = SETTINGS_ROWS[this.rowIndex] ?? 'thinkingView'
    for (let index = 0; index < TOGGLE_VALUES.length; index += 1) {
      const value = TOGGLE_VALUES[index]
      if (value === undefined) continue
      const active = index === this.valueIndex
      const line = fit(`${active ? '❯ ' : '  '}${this.valueLabelFrom(value)}`, inner)
      body.push(active ? theme.selected(line) : line)
    }
    body.push('')
    body.push(theme.muted(fit(i18n.t('modal.settings.valueHint'), inner)))
    return modalRows(`${i18n.t('modal.settings.title')} · ${i18n.t(`modal.settings.${key}`)}`, body, width, theme)
  }

  private valueLabel(key: SettingsKey): string {
    return this.valueLabelFrom(this.values[key])
  }

  private valueLabelFrom(value: ToggleSetting): string {
    return this.options.i18n.t(`modal.settings.${value}`)
  }

  private move(direction: number, count: number): void {
    if (count === 0) return
    if (this.step === 'list') {
      this.rowIndex = (this.rowIndex + direction + count) % count
      return
    }
    this.valueIndex = (this.valueIndex + direction + count) % count
  }

  private enterValue(): void {
    const key = SETTINGS_ROWS[this.rowIndex]
    if (key === undefined) return
    this.step = 'value'
    this.valueIndex = Math.max(0, TOGGLE_VALUES.indexOf(this.values[key]))
  }

  private applyValue(): void {
    const key = SETTINGS_ROWS[this.rowIndex]
    const value = TOGGLE_VALUES[this.valueIndex]
    if (key === undefined || value === undefined) return
    this.values[key] = value
    this.options.onChange({ [key]: value })
    this.step = 'list'
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}
