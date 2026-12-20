import {
  type Component,
  type Focusable,
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
} from '@earendil-works/pi-tui'
import type { GlobalSettings, SettingsKey, StepsViewSetting, ToggleSetting } from '../core/preferences/settings.js'
import { DEFAULT_SETTINGS } from '../core/preferences/settings.js'
import type { I18n, MessageKey } from '../i18n/index.js'
import { MODAL_CHROME_ROWS, modalRows } from './modal.js'
import { capLines, wrapHintLines } from './modal-primitives.js'
import type { Theme } from './theme.js'

/** Group-level step display first, then the two body-level view toggles and submission. */
const SETTINGS_ROWS: readonly SettingsKey[] = ['stepsView', 'thinkingView', 'toolsView', 'sendWhileRunning']

const SETTING_LABEL_KEYS: Readonly<Record<SettingsKey, MessageKey>> = {
  stepsView: 'modal.settings.stepsView',
  thinkingView: 'modal.settings.thinkingView',
  toolsView: 'modal.settings.toolsView',
  sendWhileRunning: 'modal.settings.sendWhileRunning',
}

const SETTING_DESCRIPTION_KEYS: Readonly<Record<SettingsKey, MessageKey>> = {
  stepsView: 'modal.settings.stepsView.description',
  thinkingView: 'modal.settings.thinkingView.description',
  toolsView: 'modal.settings.toolsView.description',
  sendWhileRunning: 'modal.settings.sendWhileRunning.description',
}

const STEPS_VALUE_KEYS: Readonly<Record<StepsViewSetting, MessageKey>> = {
  afterTurn: 'modal.settings.afterTurn',
  fold: 'modal.settings.alwaysFold',
  expand: 'modal.settings.alwaysShow',
}

const TOGGLE_VALUE_KEYS: Readonly<Record<ToggleSetting, MessageKey>> = {
  fold: 'modal.settings.fold',
  expand: 'modal.settings.expand',
}

const SEND_VALUE_KEYS: Readonly<Record<'interject' | 'queue', MessageKey>> = {
  interject: 'modal.settings.interject',
  queue: 'modal.settings.queue',
}

function settingValueKey(key: SettingsKey, values: GlobalSettings): MessageKey {
  if (key === 'stepsView') return STEPS_VALUE_KEYS[values.stepsView]
  if (key === 'sendWhileRunning') return SEND_VALUE_KEYS[values.sendWhileRunning]
  return TOGGLE_VALUE_KEYS[values[key]]
}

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
    const body: string[] = []
    body.push(theme.muted(truncateToWidth(this.input.render(inner).join(' '), inner, '…')))
    body.push('')

    if (this.filtered.length === 0) {
      body.push(theme.muted(truncateToWidth(i18n.t('modal.settings.noMatch'), inner, '…')))
    } else {
      // One label column keeps every value aligned, so the two settings read as
      // a key/value table instead of ragged sentences.
      const labelWidth = Math.max(...SETTINGS_ROWS.map((key) => visibleWidth(i18n.t(SETTING_LABEL_KEYS[key]))))
      for (let index = 0; index < this.filtered.length; index += 1) {
        const key = this.filtered[index]
        if (key === undefined) continue
        const active = index === this.rowIndex
        const label = i18n.t(SETTING_LABEL_KEYS[key])
        const gap = ' '.repeat(Math.max(1, labelWidth - visibleWidth(label) + 2))
        const line = fit(`${active ? '❯ ' : '  '}${label}${gap}${this.valueLabel(key)}`, inner)
        body.push(active ? theme.selected(line) : line)
      }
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
    const key = this.filtered[this.rowIndex]
    const description = key === undefined ? [] : wrap(i18n.t(SETTING_DESCRIPTION_KEYS[key]), inner)
    const valuesKey =
      key === 'stepsView'
        ? 'modal.settings.stepsValues'
        : key === 'sendWhileRunning'
          ? 'modal.settings.sendValues'
          : 'modal.settings.values'
    const content = [...description, ...wrap(i18n.t(valuesKey), inner)]
    const keys = wrap(i18n.t('modal.settings.hint'), inner)
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    if (!Number.isFinite(maxRows)) return [...content, ...keys]
    // Rule + title + blank, the search row and its blank, the visible rows, one
    // blank, then the hint block. Keep the key hints even when a narrow dock has
    // to drop explanation lines: they are the only discoverable controls.
    const rows = Math.max(1, this.filtered.length)
    const budget = Math.max(0, Math.floor(maxRows) - MODAL_CHROME_ROWS - 2 - rows - 1)
    const contentBudget = Math.max(0, budget - keys.length)
    return [...capLines(content, contentBudget, inner), ...keys.slice(0, budget - contentBudget)]
  }

  private valueLabel(key: SettingsKey): string {
    return this.options.i18n.t(settingValueKey(key, this.values))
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
            const label = this.options.i18n.t(SETTING_LABEL_KEYS[key])
            const description = this.options.i18n.t(SETTING_DESCRIPTION_KEYS[key])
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
  return wrapHintLines(value, width)
}
