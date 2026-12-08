import {
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import type { GlobalSettings, SettingsKey, ToggleSetting } from '../dsh/defaults.js'
import { DEFAULT_SETTINGS } from '../dsh/defaults.js'
import type { I18n } from '../i18n/index.js'
import { modalRows, MODAL_CHROME_ROWS } from './modal.js'
import type { Theme } from './theme.js'

/** Rows in order; both settings are two-state, so one horizontal step toggles. */
const SETTINGS_ROWS: readonly SettingsKey[] = ['thinkingView', 'toolsView']

export interface SettingsModalOptions {
  /** Current values; the modal owns a copy and updates it after each apply. */
  values: GlobalSettings
  i18n: I18n
  theme: Theme
  /** Total dock rows allowed; long explanations are capped to fit. */
  maxRows?: () => number
  /** Called with one changed key; the app applies and persists it. */
  onChange: (next: Partial<GlobalSettings>) => void
  onCancel: () => void
}

/**
 * Single-level settings picker: ↑/↓ picks a row, ←/→ flips its value in place.
 * The hint bar explains the focused setting and both values, so no second step
 * or confirmation is needed — every change applies immediately.
 */
export class SettingsModal implements Component, Focusable {
  focused = false
  private readonly values: GlobalSettings
  private rowIndex = 0

  constructor(private readonly options: SettingsModalOptions) {
    this.values = { ...DEFAULT_SETTINGS, ...options.values }
  }

  invalidate(): void {}

  /** Close from any state; ctrl+c uses this instead of the Esc handling. */
  cancel(): void {
    this.options.onCancel()
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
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
    }
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const i18n = this.options.i18n
    const theme = this.options.theme
    const body: string[] = []
    for (let index = 0; index < SETTINGS_ROWS.length; index += 1) {
      const key = SETTINGS_ROWS[index]
      if (key === undefined) continue
      const active = index === this.rowIndex
      const label = `${active ? '❯ ' : '  '}${i18n.t(`modal.settings.${key}`)}`
      const line = fit(`${label}  ${this.valueLabel(key)}`, inner)
      body.push(active ? theme.selected(line) : line)
    }
    body.push('')
    for (const line of this.hintLines(inner)) body.push(theme.muted(line))
    return modalRows(i18n.t('modal.settings.title'), body, width, theme)
  }

  /**
   * Hint bar: what the focused setting does, what each value means, then the
   * keys. Lines are capped against the dock budget so a wrapped explanation
   * cannot push the modal past its rows.
   */
  private hintLines(inner: number): string[] {
    const i18n = this.options.i18n
    const key = SETTINGS_ROWS[this.rowIndex] ?? 'thinkingView'
    const lines = [
      ...wrap(i18n.t(`modal.settings.${key}.description`), inner),
      ...wrap(i18n.t('modal.settings.values'), inner),
      ...wrap(i18n.t('modal.settings.hint'), inner),
    ]
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    if (!Number.isFinite(maxRows)) return lines
    // Rule + title + blank, two rows, one blank, then the hint block.
    const budget = Math.max(1, Math.floor(maxRows) - MODAL_CHROME_ROWS - SETTINGS_ROWS.length - 1)
    return capLines(lines, budget, inner)
  }

  private valueLabel(key: SettingsKey): string {
    return this.options.i18n.t(`modal.settings.${this.values[key]}`)
  }

  private moveRow(direction: number): void {
    const count = SETTINGS_ROWS.length
    this.rowIndex = (this.rowIndex + direction + count) % count
  }

  private toggleValue(): void {
    const key = SETTINGS_ROWS[this.rowIndex]
    if (key === undefined) return
    const next: ToggleSetting = this.values[key] === 'fold' ? 'expand' : 'fold'
    this.values[key] = next
    this.options.onChange({ [key]: next })
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}

function wrap(value: string, width: number): string[] {
  return wrapTextWithAnsi(value, Math.max(1, width)).map((line) => line.replace(/\s+$/u, ''))
}

/** Keep at most `max` lines, marking a cut with a trailing ellipsis. */
function capLines(lines: readonly string[], max: number, inner: number): string[] {
  if (lines.length <= max) return [...lines]
  const kept = lines.slice(0, max)
  const last = kept[max - 1] ?? ''
  const width = Math.max(1, inner - 1)
  kept[max - 1] = truncateToWidth(`${last}…`, width, '…')
  return kept
}
