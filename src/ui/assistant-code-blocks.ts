import {
  Marked,
  type MarkdownTheme,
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

const CODE_BLOCK_MARKER = '\x1b]9999;jing-code-block\x07'
const MAX_PARSED_SOURCES = 256
const markdownParser = new Marked()
const parsedSourceCache = new Map<string, readonly ParsedCodeBlock[]>()

interface ParsedCodeBlock {
  fenced: boolean
  text: string
}

interface SourceCodeToken {
  raw: string
  text: string
  fenced: boolean
}

/** Wrap the assistant Markdown theme so rendered code-block borders carry a private marker. */
export function createAssistantMarkdownTheme(theme: Theme): MarkdownTheme {
  return {
    ...theme.markdown,
    codeBlockBorder: (text) => `${CODE_BLOCK_MARKER}${theme.markdown.codeBlockBorder(text)}`,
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

export function processAssistantMarkdownLines(
  rendered: readonly string[],
  source: string,
  width: number,
  theme: Theme,
  i18n: I18n,
): AssistantMarkdownRender {
  const markerRows: number[] = []
  for (const [index, line] of rendered.entries()) {
    if (line.includes(CODE_BLOCK_MARKER)) markerRows.push(index)
  }
  const lines = rendered.map((line) => line.split(CODE_BLOCK_MARKER).join(''))
  const parsed = parseSource(source)
  const pairs = markerRows.length / 2
  if (markerRows.length % 2 !== 0 || pairs !== parsed.length) {
    return { lines, codeBlocks: [] }
  }
  const pairsValid = parsed.every((token, index) => {
    if (!token.fenced) return true
    const openRow = markerRows[index * 2]
    const closeRow = markerRows[index * 2 + 1]
    return openRow !== undefined && closeRow !== undefined && closeRow > openRow
  })
  if (!pairsValid) return { lines, codeBlocks: [] }

  const hint = theme.muted(` · ${i18n.t('transcript.codeBlock.copyHint')}`)
  const codeBlocks: AssistantCodeBlock[] = []
  for (const [index, token] of parsed.entries()) {
    if (!token.fenced) continue
    const openRow = markerRows[index * 2]
    const closeRow = markerRows[index * 2 + 1]
    if (openRow === undefined || closeRow === undefined) continue
    const content = (lines[openRow] ?? '').replace(/ +$/u, '')
    const remaining = width - visibleWidth(content)
    if (remaining > 0) {
      let line = content + truncateToWidth(hint, remaining, '…')
      const padding = width - visibleWidth(line)
      if (padding > 0) line += ' '.repeat(padding)
      lines[openRow] = line
    }
    codeBlocks.push({ offset: openRow, rows: closeRow - openRow + 1, text: token.text })
  }
  return { lines, codeBlocks }
}
