import {
  type Input,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@earendil-works/pi-tui'
import { redactSecretText } from '../core/security/redact.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import { sanitizePreservingCursorMarkers, stripCursorMarkers, stripFakeCursorMarkers } from './runtime/pi-tui-compat.js'
import type { Theme } from './theme.js'

/**
 * Sanitize and redact untrusted external text before it enters a view model.
 * Private pi-tui cursor markers are never preserved on this path.
 */
export function sanitizeExternalText(value: string): string {
  return sanitizeLine(stripCursorMarkers(redactSecretText(value)))
}

/**
 * Sanitize one rendered modal line while preserving trusted pi-tui cursor
 * markers. Callers must pass a line produced by a pi-tui component from
 * already-sanitized fields; external fields use {@link sanitizeExternalText}.
 */
export function sanitizeModalLine(value: string): string {
  return sanitizePreservingCursorMarkers(value, sanitizeLine)
}

/** One ordered input or paste segment produced by the bracketed-paste parser. */
export type PasteSegment =
  { readonly kind: 'input'; readonly data: string } | { readonly kind: 'paste'; readonly data: string }

/**
 * Split terminal input into ordered input and bracketed-paste segments.
 *
 * Partial `\x1b[200~`/`\x1b[201~` sequences are buffered across calls so a
 * paste split over multiple chunks is still delivered as one paste payload.
 */
const PASTE_START = '\u001b[200~'
const PASTE_END = '\u001b[201~'

export class BracketedPasteParser {
  private buffer: string | undefined
  private prefix = ''

  /** Whether a paste start marker was seen and its end marker is still owed. */
  get pending(): boolean {
    return this.buffer !== undefined
  }

  feed(data: string): PasteSegment[] {
    const out: PasteSegment[] = []
    const combined = this.prefix + data
    this.prefix = ''
    this.feedInto(combined, out)
    return out
  }

  reset(): void {
    this.buffer = undefined
    this.prefix = ''
  }

  private feedInto(data: string, out: PasteSegment[]): void {
    if (data === '' && this.buffer === undefined) return
    if (this.buffer !== undefined) {
      this.buffer += data
      const end = this.buffer.indexOf(PASTE_END)
      if (end === -1) return
      const content = this.buffer.slice(0, end)
      const rest = this.buffer.slice(end + PASTE_END.length)
      this.buffer = undefined
      out.push({ kind: 'paste', data: content })
      if (rest !== '') this.feedInto(rest, out)
      return
    }
    if (data === '') return
    const start = data.indexOf(PASTE_START)
    if (start === -1) {
      const keep = partialStartSuffix(data)
      const body = keep === 0 ? data : data.slice(0, data.length - keep)
      if (body !== '') out.push({ kind: 'input', data: body })
      if (keep > 0) this.prefix = data.slice(-keep)
      return
    }
    const before = data.slice(0, start)
    if (before !== '') out.push({ kind: 'input', data: before })
    this.buffer = ''
    const rest = data.slice(start + PASTE_START.length)
    if (rest !== '') this.feedInto(rest, out)
  }
}

/**
 * Length of the longest suffix that is a partial start marker worth keeping
 * for the next chunk. A lone ESC stays ordinary input so Escape keys work.
 */
function partialStartSuffix(data: string): number {
  const max = Math.min(PASTE_START.length - 1, data.length)
  for (let length = max; length >= 2; length -= 1) {
    if (data.endsWith(PASTE_START.slice(0, length))) return length
  }
  return 0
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
export function resolveRowWindow(maxVisible: number | (() => number) | undefined, fallback = 8): number {
  const value = typeof maxVisible === 'function' ? maxVisible() : (maxVisible ?? fallback)
  return Math.max(1, Math.floor(value))
}

/** Resolve the total dock row budget; Infinity when unconstrained. */
export function resolveRowBudget(maxRows: (() => number) | undefined): number {
  const value = maxRows?.() ?? Number.POSITIVE_INFINITY
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : Number.POSITIVE_INFINITY
}

/**
 * One hand-written modal search row: a weak `> ` prompt, a weak placeholder
 * when empty, and normal text for the entered query. The query is truncated
 * (with an ellipsis) before painting, so the prompt always stays visible.
 */
export function renderSearchRow(value: string, placeholder: string, width: number, theme: Theme): string {
  const max = Math.max(0, Math.floor(width))
  if (max <= 0) return ''
  if (max === 1) return theme.muted('>')
  const prefix = theme.muted('> ')
  const contentWidth = max - 2
  const safeValue = sanitizeExternalText(value)
  if (safeValue !== '') {
    const truncated = contentWidth > 0 ? truncateToWidth(safeValue, contentWidth, '…') : ''
    return truncated === '' ? prefix : `${prefix}${theme.text(truncated)}`
  }
  const truncatedPlaceholder =
    contentWidth > 0 ? truncateToWidth(sanitizeExternalText(placeholder), contentWidth, '…') : ''
  return truncatedPlaceholder === '' ? prefix : `${prefix}${theme.muted(truncatedPlaceholder)}`
}

/**
 * One pi-tui Input row: the caller constructs the Input with
 * `prompt: theme.muted('> ')` and `placeholderStyle: theme.muted`. The prompt
 * stays weak, while everything after it is wrapped in `theme.text`; inner
 * placeholder painting and trusted cursor markers remain intact.
 */
export function renderInputRow(input: Input, width: number, theme: Theme): string {
  const max = Math.max(0, Math.floor(width))
  if (max <= 0) return ''
  const prompt = (input as unknown as { prompt?: string }).prompt ?? '> '
  const promptWidth = visibleWidth(prompt)
  if (max < promptWidth) return truncateToWidth(prompt, max, '')
  const rendered = input.render(max)[0] ?? ''
  const raw = input.focused ? rendered : stripFakeCursorMarkers(rendered)
  if (prompt !== '' && raw.startsWith(prompt)) {
    const rest = raw.slice(prompt.length)
    return rest === '' ? prompt : `${prompt}${theme.text(rest)}`
  }
  return raw.startsWith(prompt) || raw === '' ? raw : theme.text(raw)
}

/** Truncate plain text to a width without injecting SGR reset codes. */
export function truncatePlain(value: string, width: number, ellipsis = '…'): string {
  const max = Math.max(0, Math.floor(width))
  if (max <= 0) return ''
  return truncateToWidth(stripTerminalSequences(value), max, ellipsis).replace(/\u001b\[[0-9;]*m/gu, '')
}

/** Shared weak pager row: `  (current/total)`, indented two columns. */
export function pagerLine(current: number, total: number, theme: Theme): string {
  return theme.muted(`  (${current}/${total})`)
}

export interface HintBlockOptions {
  /** Explanation shown before the keys; truncated first when rows are scarce. */
  readonly description?: string | readonly string[]
  /** Key guidance; wrapped at ` · ` boundaries and kept ahead of the description. */
  readonly keys?: string | readonly string[]
  readonly width: number
  readonly maxLines?: number
}

function hintInputLines(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return []
  const values = typeof value === 'string' ? [value] : value
  return values.filter((entry) => entry.trim() !== '')
}

function wrapDescriptionLines(value: string | readonly string[] | undefined, width: number): string[] {
  return hintInputLines(value).flatMap((entry) =>
    wrapTextWithAnsi(entry, width).map((line) => line.replace(/\s+$/u, '')),
  )
}

function wrapKeyHintLines(value: string | readonly string[] | undefined, width: number): string[] {
  const segments = hintInputLines(value).flatMap((entry) =>
    entry
      .split(' · ')
      .map((segment) => segment.trim())
      .filter((segment) => segment !== ''),
  )
  const lines: string[] = []
  let current = ''
  const flush = (): void => {
    if (current !== '') {
      lines.push(current)
      current = ''
    }
  }
  for (const segment of segments) {
    const candidate = current === '' ? segment : `${current} · ${segment}`
    if (visibleWidth(candidate) <= width) {
      current = candidate
      continue
    }
    flush()
    if (visibleWidth(segment) <= width) {
      current = segment
      continue
    }
    const wrapped = wrapTextWithAnsi(segment, width).map((line) => line.replace(/\s+$/u, ''))
    for (const line of wrapped.slice(0, -1)) lines.push(line)
    current = wrapped[wrapped.length - 1] ?? ''
  }
  flush()
  return lines
}

/**
 * Fit one modal hint block into `maxLines`: explanations wrap and may be cut
 * with an ellipsis, while key guidance wraps only between ` · ` segments and
 * gets the row budget first. Description lines always precede key lines.
 */
export function fitHintBlock(options: HintBlockOptions): string[] {
  const width = Math.max(1, Math.floor(options.width))
  const description = wrapDescriptionLines(options.description, width)
  const keys = wrapKeyHintLines(options.keys, width)
  if (options.maxLines === undefined || !Number.isFinite(options.maxLines)) return [...description, ...keys]
  const max = Math.max(0, Math.floor(options.maxLines))
  if (max === 0) return []
  const keptKeys = keys.slice(0, max)
  const room = max - keptKeys.length
  const keptDescription = room <= 0 ? [] : capLines(description, room, width)
  return [...keptDescription, ...keptKeys]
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
