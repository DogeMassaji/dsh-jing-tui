import {
  Input,
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { modalRows } from './modal.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

export interface TextPromptModalOptions {
  title: string
  /** One-line guidance under the field; wrapped and capped to the dock budget. */
  hint: string
  /** Prefilled value; the cursor starts after it. */
  value?: string
  placeholder?: string
  /** Allow submitting an empty value (optional wizard fields). */
  allowEmpty?: boolean
  i18n: I18n
  theme: Theme
  /** Total dock rows allowed; hints are the first thing cut. */
  maxRows?: () => number
  onSubmit: (value: string) => void
  onCancel: () => void
}

/**
 * One-line text prompt in the dock-modal style: title, the input row and a
 * hint. Enter submits the trimmed non-empty value; Esc cancels. Used for
 * workspace/session renames and for a new workspace's directory path.
 */
export class TextPromptModal implements Component, Focusable {
  private _focused = false
  private readonly input: Input

  constructor(private readonly options: TextPromptModalOptions) {
    this.input = new Input({
      ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
      placeholderStyle: options.theme.muted,
    })
    // A prefilled value can come from a registry title, so strip terminal
    // control bytes before it ever reaches the input buffer.
    const initial = options.value === undefined ? '' : sanitizeLine(options.value)
    this.input.setValue(initial)
    // setValue leaves the cursor at the start; a prefilled rename should type
    // at the end, so move it there once (ctrl+e is the Input line-end key).
    if (initial !== '') this.input.handleInput('\u0005')
    this.input.focused = true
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

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'enter')) {
      const value = sanitizeLine(this.input.getValue()).trim()
      if (value !== '' || this.options.allowEmpty === true) this.options.onSubmit(value)
      return
    }
    this.input.handleInput(data)
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const body = [
      // The input carries pi-tui's APC cursor markers; sanitizing it would
      // strip the marker the terminal uses to place the cursor.
      this.input.render(inner).join(' '),
      '',
      ...this.hintLines(inner),
    ].map((line) => this.fit(line, inner))
    return modalRows(this.options.title, body, width, this.options.theme)
  }

  /** Hint rows the dock budget leaves after the title, field and a blank. */
  private hintLines(inner: number): string[] {
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    const allowed = Number.isFinite(maxRows) ? Math.max(0, maxRows - 5) : 2
    if (allowed <= 0) return []
    const lines = wrapTextWithAnsi(this.options.hint, inner).map((line) =>
      line.replace(/\s+$/u, ''),
    )
    return capLines(lines, Math.min(2, allowed), inner)
  }

  private fit(value: string, inner: number): string {
    return truncateToWidth(value, Math.max(1, inner), '…')
  }
}

/** Keep at most `max` lines, marking a cut with a trailing ellipsis. */
function capLines(lines: readonly string[], max: number, inner: number): string[] {
  if (lines.length <= max) return [...lines]
  const kept = lines.slice(0, max)
  const last = kept[max - 1] ?? ''
  kept[max - 1] = truncateToWidth(`${last}…`, Math.max(1, inner), '…')
  return kept
}
