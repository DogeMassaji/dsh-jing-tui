import { stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import { redactSecretText } from '../dsh/provider-admin.js'
import { sanitizeLine } from './sanitize.js'

/** pi-tui's zero-width cursor/fake-cursor APC markers inside Input renders. */
const TRUSTED_CURSOR_MARKERS = /\u001b_pi:(?:c|\/?fc)\u0007/g

/** Sanitize and redact external text before it enters a view model. */
export function sanitizeExternalText(value: string): string {
  return sanitizeLine(redactSecretText(value))
}

/** Sanitize one modal line while preserving trusted pi-tui cursor markers. */
export function sanitizeModalLine(value: string): string {
  let out = ''
  let last = 0
  for (const match of value.matchAll(TRUSTED_CURSOR_MARKERS)) {
    const index = match.index ?? 0
    out += sanitizeLine(value.slice(last, index))
    out += match[0]
    last = index + match[0].length
  }
  return out + sanitizeLine(value.slice(last))
}

/** One ordered input or paste segment produced by the bracketed-paste parser. */
export type PasteSegment = { readonly kind: 'input'; readonly data: string } | { readonly kind: 'paste'; readonly data: string }

/**
 * Split terminal input into ordered input and bracketed-paste segments.
 *
 * Partial `\x1b[200~`/`\x1b[201~` sequences are buffered across calls so a
 * paste split over multiple chunks is still delivered as one paste payload.
 */
export class BracketedPasteParser {
  private buffer: string | undefined

  /** Whether a paste start marker was seen and its end marker is still owed. */
  get pending(): boolean {
    return this.buffer !== undefined
  }

  feed(data: string): PasteSegment[] {
    const out: PasteSegment[] = []
    this.feedInto(data, out)
    return out
  }

  reset(): void {
    this.buffer = undefined
  }

  private feedInto(data: string, out: PasteSegment[]): void {
    if (data === '' && this.buffer === undefined) return
    if (this.buffer !== undefined) {
      this.buffer += data
      const end = this.buffer.indexOf('\u001b[201~')
      if (end === -1) return
      const content = this.buffer.slice(0, end)
      const rest = this.buffer.slice(end + 6)
      this.buffer = undefined
      out.push({ kind: 'paste', data: content })
      if (rest !== '') this.feedInto(rest, out)
      return
    }
    const start = data.indexOf('\u001b[200~')
    if (start === -1) {
      if (data !== '') out.push({ kind: 'input', data })
      return
    }
    const before = data.slice(0, start)
    if (before !== '') out.push({ kind: 'input', data: before })
    this.buffer = ''
    const rest = data.slice(start + 6)
    if (rest !== '') this.feedInto(rest, out)
  }
}

/** Whether every character in `data` is a printable, non-control character. */
export function isPrintableInput(data: string): boolean {
  if (data === '') return false
  return [...data].every((char) => {
    const code = char.charCodeAt(0)
    return code >= 32 && code !== 127 && !(code >= 0x80 && code <= 0x9f)
  })
}

/** Truncate hint/list lines to at most `max`, marking a cut with an ellipsis. */
export function capLines(
  lines: readonly string[],
  max: number,
  inner: number,
  options: { readonly stripAnsi?: boolean } = {},
): string[] {
  if (max <= 0) return []
  if (lines.length <= max) return [...lines]
  const kept = lines.slice(0, max)
  const last = kept[max - 1] ?? ''
  const width = Math.max(1, inner)
  const cut = truncateToWidth(`${last}…`, width, '…')
  kept[max - 1] = options.stripAnsi === true ? stripTerminalSequences(cut) : cut
  return kept
}

/** Wrap guidance text and optionally cap it to a row budget. */
export function wrapHintLines(
  text: string,
  width: number,
  options: { readonly maxLines?: number; readonly stripAnsi?: boolean } = {},
): string[] {
  const lines = wrapTextWithAnsi(text, Math.max(1, width)).map((line) => line.replace(/\s+$/u, ''))
  if (options.maxLines === undefined) return lines
  return capLines(lines, options.maxLines, width, options.stripAnsi === true ? { stripAnsi: true } : {})
}

/** Resolve a static or reflowing row-visibility limit. */
export function resolveRowWindow(
  maxVisible: number | (() => number) | undefined,
  fallback = 8,
): number {
  const value = typeof maxVisible === 'function' ? maxVisible() : (maxVisible ?? fallback)
  return Math.max(1, Math.floor(value))
}

/** Resolve the total dock row budget; Infinity when unconstrained. */
export function resolveRowBudget(maxRows: (() => number) | undefined): number {
  const value = maxRows?.() ?? Number.POSITIVE_INFINITY
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : Number.POSITIVE_INFINITY
}

export interface ListWindow {
  readonly start: number
  readonly end: number
}

/** Window of one-row entries centered on the selection within `count`. */
export function listWindow(count: number, selected: number, requested: number): ListWindow {
  if (count <= 0) return { start: 0, end: 0 }
  const size = Math.max(1, Math.min(Math.floor(requested), count))
  const anchor = Math.max(0, Math.min(selected, count - 1))
  const start = Math.max(0, Math.min(anchor - Math.floor(size / 2), count - size))
  return { start, end: Math.min(start + size, count) }
}
