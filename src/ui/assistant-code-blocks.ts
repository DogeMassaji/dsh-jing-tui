import {
  Marked,
  type MarkdownTheme,
  stripTerminalSequences,
  type Token,
  type Tokens,
  truncateToWidth,
  visibleWidth,
} from '@earendil-works/pi-tui'
import { sanitizeCodeCopyText } from '../core/transcript/copy.js'
import type { I18n } from '../i18n/index.js'
import type { Theme } from './theme.js'

export interface AssistantCodeBlock {
  /** First rendered row of the fenced block, relative to the Markdown lines. */
  offset: number
  /** Rows from the opening fence through the closing fence, inclusive. */
  rows: number
  /** Sanitized code text between the fences. */
  text: string
}

export interface AssistantMarkdownRender {
  lines: string[]
  codeBlocks: AssistantCodeBlock[]
}

export type AssistantCodeHintSelection = 'all' | ReadonlySet<number>

const CODE_BLOCK_NONCE = globalThis.crypto.randomUUID()
const CODE_BLOCK_OPEN_MARKER = `\x1b]9999;jing-code-block:${CODE_BLOCK_NONCE}:open\x07`
const CODE_BLOCK_CLOSE_MARKER = `\x1b]9999;jing-code-block:${CODE_BLOCK_NONCE}:close\x07`
const LEGACY_CODE_BLOCK_MARKER = '\x1b]9999;jing-code-block\x07'
const MAX_PARSED_SOURCES = 256
const markdownParser = new Marked()
const parsedSourceCache = new Map<string, readonly ParsedCodeBlock[]>()

function looksLikePendingDollarMath(source: string): boolean {
  return /\\[A-Za-z]+|[_^=+*/<>()[\]|±≤≥≠≈∈→⇒∞∫∑√-]/.test(source)
}

const TABLE_DELIMITER_ROW_REGEX = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/

function containsTableStart(source: string): boolean {
  const lines = source.split('\n')
  for (let index = 0; index < lines.length - 1; index += 1) {
    const delimiterRow = lines[index + 1] ?? ''
    if (
      (delimiterRow.includes('|') || (lines[index] ?? '').includes('|')) &&
      TABLE_DELIMITER_ROW_REGEX.test(delimiterRow)
    ) {
      return true
    }
  }
  return false
}

/** Mirror pi-tui's block-level LaTeX tokenizer so source parsing matches Markdown's renderer. */
function tokenizeBlockLatex(source: string): Tokens.Generic | undefined {
  const dollarMatch = /^ {0,3}\$\$[ \t]*(?:\n)?([\s\S]*?)\$\$[ \t]*(?:\n|$)/.exec(source)
  if (dollarMatch?.[1] && !containsTableStart(dollarMatch[1])) {
    return { type: 'latexBlock', raw: dollarMatch[0], text: dollarMatch[1].trim() }
  }
  const bracketMatch = /^ {0,3}\\\[[ \t]*(?:\n)?([\s\S]*?)\\\][ \t]*(?:\n|$)/.exec(source)
  if (bracketMatch?.[1] && !containsTableStart(bracketMatch[1])) {
    return { type: 'latexBlock', raw: bracketMatch[0], text: bracketMatch[1].trim() }
  }
  const pendingBracket = /^ {0,3}\\\[[ \t]*(?:\n)?([\s\S]*)$/.exec(source)
  if (pendingBracket?.[1] && !containsTableStart(pendingBracket[1])) {
    return { type: 'latexBlock', raw: pendingBracket[0], text: pendingBracket[1], pending: true }
  }
  const pendingDollar = /^ {0,3}\$\$[ \t]*(?:\n)?([\s\S]*)$/.exec(source)
  if (pendingDollar?.[1] && looksLikePendingDollarMath(pendingDollar[1]) && !containsTableStart(pendingDollar[1])) {
    return { type: 'latexBlock', raw: pendingDollar[0], text: pendingDollar[1], pending: true }
  }
  return undefined
}

markdownParser.use({
  extensions: [
    {
      name: 'latexBlock',
      level: 'block',
      start(source) {
        const match = /(?:^|\n) {0,3}(?:\$\$|\\\[)/.exec(source)
        return match ? match.index + (match[0].startsWith('\n') ? 1 : 0) : undefined
      },
      tokenizer: tokenizeBlockLatex,
    },
  ],
})

interface ParsedCodeBlock {
  fenced: boolean
  text: string
}

interface SourceCodeToken {
  raw: string
  text: string
  fenced: boolean
}

interface MarkerEvent {
  kind: 'open' | 'close'
  row: number
}

/** Wrap the assistant Markdown theme so rendered code-block borders carry a private marker. */
export function createAssistantMarkdownTheme(theme: Theme): MarkdownTheme {
  let nextMarker = CODE_BLOCK_OPEN_MARKER
  return {
    ...theme.markdown,
    codeBlockBorder: (text) => {
      const marker = nextMarker
      nextMarker = nextMarker === CODE_BLOCK_OPEN_MARKER ? CODE_BLOCK_CLOSE_MARKER : CODE_BLOCK_OPEN_MARKER
      return `${marker}${theme.markdown.codeBlockBorder(text)}`
    },
  }
}

/** Mirror pi-tui's streamed partial closing-fence trimming on our parsed tokens. */
function trimPartialClosingFences(tokens: readonly Token[]): void {
  const token = tokens[tokens.length - 1]
  if (token === undefined) return
  if (token.type === 'list') {
    const list = token as Tokens.List
    trimPartialClosingFences(list.items[list.items.length - 1]?.tokens ?? [])
    return
  }
  if (token.type === 'blockquote') {
    trimPartialClosingFences((token as Tokens.Blockquote).tokens ?? [])
    return
  }
  if (token.type !== 'code') return
  const code = token as Tokens.Code
  const marker = /^(`{3,}|~{3,})/.exec(code.raw)?.[1]
  const lastLine = code.raw.split('\n').pop()
  if (!marker || !lastLine || lastLine.length >= marker.length || lastLine !== marker[0]?.repeat(lastLine.length)) {
    return
  }
  code.text = code.text.slice(0, -lastLine.length).replace(/\n$/, '')
}

function collectCodeTokens(tokens: readonly Token[]): SourceCodeToken[] {
  const result: SourceCodeToken[] = []
  const visit = (children: readonly Token[]): void => {
    for (const token of children) {
      if (token.type === 'code') {
        const code = token as Tokens.Code
        const fenced = code.codeBlockStyle !== 'indented' && /^ {0,3}(`{3,}|~{3,})/.test(code.raw)
        result.push({ raw: code.raw, text: code.text, fenced })
      } else if (token.type === 'list') {
        for (const item of (token as Tokens.List).items) visit(item.tokens)
      } else if (token.type === 'blockquote') {
        visit((token as Tokens.Blockquote).tokens)
      }
    }
  }
  visit(tokens)
  return result
}

function normalizedLine(line: string): string {
  return line.replace(/\t/g, '   ')
}

function rawLinesOf(raw: string): string[] {
  const trimmed = raw.endsWith('\n') ? raw.slice(0, -1) : raw
  return trimmed.split('\n')
}

/** Prefix left after stripping a dedented token line: only blockquote/list containers and indentation. */
function isContainerPrefix(prefix: string): boolean {
  return /^[ \t>*+\-0-9.)]*$/u.test(prefix)
}

interface AlignedLines {
  indexes: number[]
  nextCursor: number
}

function alignRawLines(sourceLines: readonly string[], raw: string, startCursor: number): AlignedLines | undefined {
  const rawLines = rawLinesOf(raw)
  const indexes: number[] = []
  let cursor = startCursor
  for (const rawLine of rawLines) {
    let found = -1
    for (let index = cursor; index < sourceLines.length; index += 1) {
      const normalized = normalizedLine(sourceLines[index] ?? '')
      const prefix = normalized.slice(0, normalized.length - rawLine.length)
      if (normalized.endsWith(rawLine) && isContainerPrefix(prefix)) {
        found = index
        break
      }
    }
    if (found < 0) return undefined
    indexes.push(found)
    cursor = found + 1
  }
  return { indexes, nextCursor: cursor }
}

/** Recover the original slice (tabs included) matching a normalized token line. */
function originalLineSuffix(sourceLine: string, normalizedTokenLine: string): string {
  const normalized = normalizedLine(sourceLine)
  if (!normalized.endsWith(normalizedTokenLine)) return normalizedTokenLine
  const cut = normalized.length - normalizedTokenLine.length
  let normalizedPosition = 0
  let originalIndex = 0
  while (originalIndex < sourceLine.length && normalizedPosition < cut) {
    const width = sourceLine[originalIndex] === '\t' ? 3 : 1
    if (normalizedPosition + width > cut) break
    normalizedPosition += width
    originalIndex += 1
  }
  return sourceLine.slice(originalIndex)
}

function extractFencedPayload(
  sourceLines: readonly string[],
  token: SourceCodeToken,
  cursor: number,
): { text: string; nextCursor: number } {
  const aligned = alignRawLines(sourceLines, token.raw, cursor)
  if (aligned === undefined) return { text: token.text, nextCursor: cursor }
  if (token.text === '') return { text: '', nextCursor: aligned.nextCursor }
  const openingIndex = aligned.indexes[0] ?? cursor - 1
  const originalLines = token.text.split('\n').map((line, offset) => {
    const sourceIndex = aligned.indexes[offset + 1] ?? openingIndex + 1 + offset
    const sourceLine = sourceLines[sourceIndex]
    if (sourceLine === undefined) return line
    return originalLineSuffix(sourceLine, line)
  })
  return { text: originalLines.join('\n'), nextCursor: aligned.nextCursor }
}

function parseSource(source: string): readonly ParsedCodeBlock[] {
  const cached = parsedSourceCache.get(source)
  if (cached !== undefined) {
    parsedSourceCache.delete(source)
    parsedSourceCache.set(source, cached)
    return cached
  }
  const normalized = source.replace(/\t/g, '   ')
  const tokens = markdownParser.lexer(normalized)
  trimPartialClosingFences(tokens)
  const codeTokens = collectCodeTokens(tokens)
  const sourceLines = source.split(/\r\n|\r|\n/)
  const parsed: ParsedCodeBlock[] = []
  let cursor = 0
  for (const token of codeTokens) {
    if (!token.fenced) {
      const aligned = alignRawLines(sourceLines, token.raw, cursor)
      if (aligned !== undefined) cursor = aligned.nextCursor
      parsed.push({ fenced: false, text: '' })
      continue
    }
    const extracted = extractFencedPayload(sourceLines, token, cursor)
    cursor = extracted.nextCursor
    parsed.push({ fenced: true, text: sanitizeCodeCopyText(extracted.text) })
  }
  parsedSourceCache.set(source, parsed)
  if (parsedSourceCache.size > MAX_PARSED_SOURCES) {
    for (const key of parsedSourceCache.keys()) {
      if (parsedSourceCache.size <= MAX_PARSED_SOURCES) break
      parsedSourceCache.delete(key)
    }
  }
  return parsed
}

export function processAssistantMarkdownLines(rendered: readonly string[], source: string): AssistantMarkdownRender {
  const events: MarkerEvent[] = []
  let markersValid = true
  for (const [row, line] of rendered.entries()) {
    const opens = countOccurrences(line, CODE_BLOCK_OPEN_MARKER)
    const closes = countOccurrences(line, CODE_BLOCK_CLOSE_MARKER)
    if (opens + closes > 1) markersValid = false
    if (opens > 0) events.push({ kind: 'open', row })
    if (closes > 0) events.push({ kind: 'close', row })
  }
  const lines = rendered.map(stripCodeBlockMarkers)
  const parsed = parseSource(source)
  if (!markersValid || events.length % 2 !== 0 || events.length / 2 !== parsed.length) {
    return { lines, codeBlocks: [] }
  }
  for (let index = 0; index < parsed.length; index += 1) {
    const open = events[index * 2]
    const close = events[index * 2 + 1]
    if (
      open === undefined ||
      close === undefined ||
      open.kind !== 'open' ||
      close.kind !== 'close' ||
      close.row <= open.row ||
      !stripTerminalSequences(lines[open.row] ?? '').includes('```') ||
      !stripTerminalSequences(lines[close.row] ?? '').includes('```')
    ) {
      return { lines, codeBlocks: [] }
    }
  }

  const codeBlocks: AssistantCodeBlock[] = []
  for (const [index, token] of parsed.entries()) {
    if (!token.fenced) continue
    const open = events[index * 2]
    const close = events[index * 2 + 1]
    if (open === undefined || close === undefined) continue
    codeBlocks.push({ offset: open.row, rows: close.row - open.row + 1, text: token.text })
  }
  return { lines, codeBlocks }
}

/**
 * Apply the accent `[click below to copy]` hint to the opening fence of the
 * selected code blocks without re-parsing the Markdown source or mutating the
 * cached base lines.
 */
export function applyAssistantCodeHints(
  render: { lines: readonly string[]; codeBlocks: readonly AssistantCodeBlock[] },
  width: number,
  theme: Theme,
  i18n: I18n,
  selection: AssistantCodeHintSelection,
): AssistantMarkdownRender {
  const lines = [...render.lines]
  const hint = theme.accent(`[${i18n.t('transcript.codeBlock.copyHint')}]`)
  for (let index = 0; index < render.codeBlocks.length; index += 1) {
    if (selection !== 'all' && !selection.has(index)) continue
    const block = render.codeBlocks[index]
    if (block === undefined) continue
    const row = block.offset
    const content = (lines[row] ?? '').replace(/ +$/u, '')
    const remaining = width - visibleWidth(content)
    if (remaining <= 0) continue
    let line = content + truncateToWidth(` ${hint}`, remaining, '…')
    const padding = width - visibleWidth(line)
    if (padding > 0) line += ' '.repeat(padding)
    lines[row] = line
  }
  return { lines, codeBlocks: [...render.codeBlocks] }
}

function countOccurrences(line: string, needle: string): number {
  let count = 0
  let index = line.indexOf(needle)
  while (index >= 0) {
    count += 1
    index = line.indexOf(needle, index + needle.length)
  }
  return count
}

function stripCodeBlockMarkers(line: string): string {
  return line
    .split(CODE_BLOCK_OPEN_MARKER)
    .join('')
    .split(CODE_BLOCK_CLOSE_MARKER)
    .join('')
    .split(LEGACY_CODE_BLOCK_MARKER)
    .join('')
}
