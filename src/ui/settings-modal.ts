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
import { fitHintBlock, renderInputRow } from './modal-primitives.js'
import type { Theme } from './theme.js'

/** Group-level step display first, then the two body-level view toggles and submission. */
const SETTINGS_ROWS: readonly SettingsKey[] = ['stepsView', 'thinkingView', 'toolsView', 'sendWhileRunning']
const SUBAGENT_MODEL_SELECTION_ROW = 'subagentModelSelection' as const
type SettingsRowKey = SettingsKey | typeof SUBAGENT_MODEL_SELECTION_ROW

const SETTING_LABEL_KEYS: Readonly<Record<SettingsRowKey, MessageKey>> = {
  stepsView: 'modal.settings.stepsView',
  thinkingView: 'modal.settings.thinkingView',
  toolsView: 'modal.settings.toolsView',
  sendWhileRunning: 'modal.settings.sendWhileRunning',
  [SUBAGENT_MODEL_SELECTION_ROW]: 'modal.settings.subagentModelSelection',
}

const SETTING_DESCRIPTION_KEYS: Readonly<Record<SettingsRowKey, MessageKey>> = {
  stepsView: 'modal.settings.stepsView.description',
  thinkingView: 'modal.settings.thinkingView.description',
  toolsView: 'modal.settings.toolsView.description',
  sendWhileRunning: 'modal.settings.sendWhileRunning.description',
  [SUBAGENT_MODEL_SELECTION_ROW]: 'modal.settings.subagentModelSelection.description',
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

const HOST_TOGGLE_VALUE_KEYS: Readonly<Record<'off' | 'on', MessageKey>> = {
  off: 'modal.settings.off',
  on: 'modal.settings.on',
}

function settingValueKey(key: SettingsKey, values: GlobalSettings): MessageKey {
  if (key === 'stepsView') return STEPS_VALUE_KEYS[values.stepsView]
  if (key === 'sendWhileRunning') return SEND_VALUE_KEYS[values.sendWhileRunning]
  return TOGGLE_VALUE_KEYS[values[key]]
}

export interface SubagentModelSelectionControl {
  readonly enabled: boolean
  /** Persist the new switch value; resolve true when the new value is in effect. */
  readonly onToggle: (enabled: boolean) => Promise<boolean> | boolean
  /** Called after a toggle settles so the owner can repaint the modal. */
  readonly onSettled?: () => void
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
  /** Host-owned subagent model selection switch; absent when unavailable. */
  subagentModelSelection?: SubagentModelSelectionControl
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
  private readonly rows: readonly SettingsRowKey[]
  private readonly filtered: SettingsRowKey[] = []
  private hostSelectionEnabled: boolean
  private hostSelectionPending = false
  private rowIndex = 0

  constructor(private readonly options: SettingsModalOptions) {
    this.values = { ...DEFAULT_SETTINGS, ...options.values }
    this.rows =
      options.subagentModelSelection === undefined
        ? [...SETTINGS_ROWS]
        : [...SETTINGS_ROWS, SUBAGENT_MODEL_SELECTION_ROW]
    this.hostSelectionEnabled = options.subagentModelSelection?.enabled === true
    this.input = new Input({
      prompt: options.theme.muted('> '),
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

  /** Close from any state; ctrl+c uses this instead of the esc handling. */
  cancel(): void {
    this.options.onCancel()
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'tab')) {
      // The picker filters by typing; a stray tab must not edit the query.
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
    body.push(renderInputRow(this.input, inner, theme))
    body.push('')

    if (this.filtered.length === 0) {
      body.push(theme.muted(truncateToWidth(i18n.t('modal.settings.noMatch'), inner, '…')))
    } else {
      // One label column keeps every value aligned, so the two settings read as
      // a key/value table instead of ragged sentences.
      const labelWidth = Math.max(...this.rows.map((key) => visibleWidth(i18n.t(SETTING_LABEL_KEYS[key]))))
      for (let index = 0; index < this.filtered.length; index += 1) {
        const key = this.filtered[index]
        if (key === undefined) continue
        const active = index === this.rowIndex
        const label = i18n.t(SETTING_LABEL_KEYS[key])
        const gap = ' '.repeat(Math.max(1, labelWidth - visibleWidth(label) + 2))
        const line = fit(`${active ? '❯ ' : '  '}${label}${gap}${this.valueLabel(key)}`, inner)
        body.push(active ? theme.selected(line) : theme.text(line))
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
    const description = key === undefined ? [] : [i18n.t(SETTING_DESCRIPTION_KEYS[key])]
    const valuesKey =
      key === 'stepsView'
        ? 'modal.settings.stepsValues'
        : key === 'sendWhileRunning'
          ? 'modal.settings.sendValues'
          : key === SUBAGENT_MODEL_SELECTION_ROW
            ? 'modal.settings.subagentModelSelection.values'
            : 'modal.settings.values'
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    if (!Number.isFinite(maxRows)) {
      return fitHintBlock({
        description: [...description, i18n.t(valuesKey)],
        keys: i18n.t('modal.settings.hint'),
        width: inner,
      })
    }
    // Rule + title + blank, the search row and its blank, the visible rows, one
    // blank, then the hint block. Keep the key hints even when a narrow dock has
    // to drop explanation lines: they are the only discoverable controls.
    const rows = Math.max(1, this.filtered.length)
    const budget = Math.max(0, Math.floor(maxRows) - MODAL_CHROME_ROWS - 2 - rows - 1)
    return fitHintBlock({
      description: [...description, i18n.t(valuesKey)],
      keys: i18n.t('modal.settings.hint'),
      width: inner,
      maxLines: budget,
    })
  }

  private valueLabel(key: SettingsRowKey): string {
    if (key === SUBAGENT_MODEL_SELECTION_ROW) {
      return this.options.i18n.t(this.hostSelectionEnabled ? HOST_TOGGLE_VALUE_KEYS.on : HOST_TOGGLE_VALUE_KEYS.off)
    }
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
    if (key === SUBAGENT_MODEL_SELECTION_ROW) {
      this.toggleHostSelection()
      return
    }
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

  private toggleHostSelection(): void {
    const control = this.options.subagentModelSelection
    if (control === undefined || this.hostSelectionPending) return
    const next = !this.hostSelectionEnabled
    this.hostSelectionPending = true
    let result: Promise<boolean> | boolean
    try {
      result = control.onToggle(next)
    } catch {
      this.hostSelectionPending = false
      return
    }
    void Promise.resolve(result)
      .then(
        (applied) => {
          if (applied) this.hostSelectionEnabled = next
        },
        () => {},
      )
      .finally(() => {
        this.hostSelectionPending = false
        control.onSettled?.()
      })
  }

  /** Rebuild the row list; a new query always starts from the first row. */
  private recompute(): void {
    const query = this.input.getValue().trim().toLocaleLowerCase()
    const next =
      query === ''
        ? [...this.rows]
        : this.rows.filter((key) => {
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
