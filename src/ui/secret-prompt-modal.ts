import { type Component, CURSOR_MARKER, type Focusable, matchesKey, visibleWidth } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { modalRows } from './modal.js'
import {
  BracketedPasteParser,
  fitHintBlock,
  isPrintableInput,
  sanitizeExternalText,
  truncatePlain,
} from './modal-primitives.js'
import type { Theme } from './theme.js'

export interface SecretPromptModalOptions {
  title: string
  /** One-line guidance under the field; wrapped and capped to the dock budget. */
  hint: string
  placeholder?: string
  i18n: I18n
  theme: Theme
  maxRows?: () => number
  /** Receives the trimmed non-empty secret; the raw value is never rendered. */
  onSubmit: (value: string) => void
  onCancel: () => void
}

/**
 * Masked single-line prompt. Editing is local and the rendered line only ever
 * contains one mask glyph per typed grapheme; the secret is never echoed,
 * stored in history, or passed to the terminal.
 */
export class SecretPromptModal implements Component, Focusable {
  private _focused = false
  private chars: string[] = []
  private cursor = 0
  private readonly paste = new BracketedPasteParser()

  constructor(private readonly options: SecretPromptModalOptions) {}

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
  }

  invalidate(): void {}

  private value(): string {
    return this.chars.join('')
  }

  private clear(): void {
    this.chars = []
    this.cursor = 0
    this.paste.reset()
  }

  handleInput(data: string): void {
    for (const segment of this.paste.feed(data)) {
      if (segment.kind === 'paste') this.insertPaste(segment.data)
      else this.handleKey(segment.data)
    }
  }

  private handleKey(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.clear()
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'enter')) {
      const value = this.value().trim()
      if (value !== '') {
        this.clear()
        this.options.onSubmit(value)
      }
      return
    }
    if (matchesKey(data, 'backspace')) {
      if (this.cursor > 0) {
        this.chars.splice(this.cursor - 1, 1)
        this.cursor -= 1
      }
      return
    }
    if (matchesKey(data, 'delete')) {
      if (this.cursor < this.chars.length) this.chars.splice(this.cursor, 1)
      return
    }
    if (matchesKey(data, 'left')) {
      if (this.cursor > 0) this.cursor -= 1
      return
    }
    if (matchesKey(data, 'right')) {
      if (this.cursor < this.chars.length) this.cursor += 1
      return
    }
    if (matchesKey(data, 'home') || matchesKey(data, 'ctrl+a')) {
      this.cursor = 0
      return
    }
    if (matchesKey(data, 'end') || matchesKey(data, 'ctrl+e')) {
      this.cursor = this.chars.length
      return
    }
    if (matchesKey(data, 'ctrl+u')) {
      this.chars.splice(0, this.cursor)
      this.cursor = 0
      return
    }
    if (matchesKey(data, 'ctrl+k')) {
      this.chars.splice(this.cursor)
      return
    }
    if (!isPrintableInput(data)) return
    const inserted = [...data]
    this.chars.splice(this.cursor, 0, ...inserted)
    this.cursor += inserted.length
  }

  private insertPaste(content: string): void {
    if (content === '') return
    // Keep the raw pasted text so validation can reject control characters
    // instead of silently rewriting a malformed secret.
    const inserted = [...content]
    this.chars.splice(this.cursor, 0, ...inserted)
    this.cursor += inserted.length
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const body = [this.renderInput(inner), '', ...this.hintLines(inner).map((line) => this.options.theme.muted(line))]
    return modalRows(this.options.title, body, width, this.options.theme)
  }

  private renderInput(inner: number): string {
    const theme = this.options.theme
    const prompt = theme.muted('> ')
    const available = Math.max(1, inner - visibleWidth(prompt))
    if (this.chars.length === 0) {
      const placeholder =
        this.options.placeholder === undefined
          ? ''
          : truncatePlain(sanitizeExternalText(this.options.placeholder), available)
      return placeholder === '' ? `${prompt} ` : `${prompt}${theme.muted(placeholder)}`
    }
    const cursorAtEnd = this.cursor === this.chars.length
    const windowWidth = Math.max(1, available - (cursorAtEnd ? 1 : 0))
    let start = 0
    if (this.chars.length > windowWidth) {
      if (this.cursor < Math.floor(windowWidth / 2)) start = 0
      else if (this.cursor > this.chars.length - Math.ceil(windowWidth / 2)) {
        start = Math.max(0, this.chars.length - windowWidth)
      } else {
        start = Math.max(0, this.cursor - Math.floor(windowWidth / 2))
      }
    }
    const end = Math.min(this.chars.length, start + windowWidth)
    let masked = ''
    for (let index = start; index < end; index += 1) {
      const cursor = index === this.cursor
      const glyph = theme.text('•')
      masked += cursor ? `${this._focused ? CURSOR_MARKER : ''}${glyph}` : glyph
    }
    if (cursorAtEnd) {
      masked += `${this._focused ? CURSOR_MARKER : ''}${theme.text(' ')}`
    }
    const line = `${prompt}${masked}`
    const pad = Math.max(0, inner - visibleWidth(line))
    return `${line}${' '.repeat(pad)}`
  }

  private hintLines(inner: number): string[] {
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    const allowed = Number.isFinite(maxRows) ? Math.max(0, maxRows - 5) : 2
    if (allowed <= 0) return []
    return fitHintBlock({
      keys: this.options.hint,
      width: Math.max(1, inner),
      maxLines: Math.min(2, allowed),
    })
  }
}
