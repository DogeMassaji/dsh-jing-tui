import {
  CURSOR_MARKER,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type Focusable,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { modalRows } from './modal.js'
import { sanitizeLine } from './sanitize.js'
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

const PRINTABLE = (value: string): boolean =>
  [...value].every((char) => {
    const code = char.charCodeAt(0)
    return code >= 32 && code !== 127 && !(code >= 0x80 && code <= 0x9f)
  })

/**
 * Masked single-line prompt. Editing is local and the rendered line only ever
 * contains one mask glyph per typed grapheme; the secret is never echoed,
 * stored in history, or passed to the terminal.
 */
export class SecretPromptModal implements Component, Focusable {
  private _focused = false
  private chars: string[] = []
  private cursor = 0
  private pasteBuffer: string | undefined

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
    this.pasteBuffer = undefined
  }

  handleInput(data: string): void {
    if (this.pasteBuffer !== undefined) {
      this.pasteBuffer += data
      const end = this.pasteBuffer.indexOf('\u001b[201~')
      if (end === -1) return
      const content = this.pasteBuffer.slice(0, end)
      const rest = this.pasteBuffer.slice(end + 6)
      this.pasteBuffer = undefined
      this.insertPaste(content)
      if (rest !== '') this.handleInput(rest)
      return
    }
    const start = data.indexOf('\u001b[200~')
    if (start !== -1) {
      const before = data.slice(0, start)
      if (before !== '') this.handleKey(before)
      this.pasteBuffer = ''
      const rest = data.slice(start + 6)
      if (rest !== '') this.handleInput(rest)
      return
    }
    this.handleKey(data)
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
    if (data === '' || !PRINTABLE(data)) return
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
    const body = [
      this.renderInput(inner),
      '',
      ...this.hintLines(inner),
    ]
    return modalRows(this.options.title, body, width, this.options.theme)
  }

  private renderInput(inner: number): string {
    const prompt = '> '
    const available = Math.max(1, inner - visibleWidth(prompt))
    if (this.chars.length === 0) {
      const placeholder = this.options.placeholder === undefined
        ? ''
        : truncateToWidth(sanitizeLine(this.options.placeholder), available, '…')
      const line = placeholder === ''
        ? `${prompt} `
        : `${prompt}${this.options.theme.muted(placeholder)}`
      return line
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
      const glyph = this.options.theme.selected('•')
      masked += cursor
        ? `${this._focused ? CURSOR_MARKER : ''}${glyph}`
        : '•'
    }
    if (cursorAtEnd) {
      masked += `${this._focused ? CURSOR_MARKER : ''}${this.options.theme.selected(' ')}`
    }
    const line = `${prompt}${masked}`
    const pad = Math.max(0, inner - visibleWidth(line))
    return `${line}${' '.repeat(pad)}`
  }

  private hintLines(inner: number): string[] {
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    const allowed = Number.isFinite(maxRows) ? Math.max(0, maxRows - 5) : 2
    if (allowed <= 0) return []
    const lines = wrapTextWithAnsi(this.options.hint, Math.max(1, inner)).map((line) =>
      line.replace(/\s+$/u, ''),
    )
    return capLines(lines, Math.min(2, allowed), inner)
  }
}

function capLines(lines: readonly string[], max: number, inner: number): string[] {
  if (lines.length <= max) return [...lines]
  const kept = lines.slice(0, max)
  const last = kept[max - 1] ?? ''
  kept[max - 1] = truncateToWidth(`${last}…`, Math.max(1, inner), '…')
  return kept
}
