import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {
  FileDiff,
  ReadResultView,
  SearchResultView,
  ToolCallView,
  ToolResultView,
  WebResultView,
} from '../dsh/types.js'
import type { I18n } from '../i18n/index.js'
import { formatDuration } from '../dsh/messages.js'
import { MAX_SUB_CALL_DEPTH } from '../dsh/types.js'
import type { ToolCardData, ToolStatus } from '../dsh/types.js'
import { renderImageFallback, type ImageBlockRenderer } from './image-render.js'
import { isMarkedImageLine, sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

/** Collapsed fallback titles keep at most this many characters of arguments. */
const COLLAPSED_ARGS_CHARS = 100
const PADDING_X = 1
/** Below this width the card degrades to a single truncated title line. */
const MIN_BAND_WIDTH = 8

type Band = (value: string) => string

function statusLabel(i18n: I18n, status: ToolStatus): string {
  switch (status) {
    case 'running':
      return i18n.t('tool.running')
    case 'ok':
      return i18n.t('tool.ok')
    case 'failed':
      return i18n.t('tool.failed')
    case 'rejected':
      return i18n.t('tool.rejected')
    case 'cancelled':
      return i18n.t('tool.cancelled')
  }
}

/**
 * A tool card carries its status as a full-width background band, the way pi's
 * `ToolExecutionComponent` does: pending while running or cancelled, success
 * once ok, error for failures and rejections.
 */
function statusBand(theme: Theme, status: ToolStatus): Band {
  switch (status) {
    case 'ok':
      return theme.toolSuccessBg
    case 'failed':
    case 'rejected':
      return theme.toolErrorBg
    case 'running':
    case 'cancelled':
      return theme.toolPendingBg
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(sanitizeLine(value), Math.max(1, width), '…')
}

function wrap(value: string, width: number): string[] {
  if (width <= 0) return []
  return wrapTextWithAnsi(sanitizeLine(value), width).map((line) => line.replace(/\s+$/u, ''))
}

function padToWidth(value: string, width: number): string {
  return `${value}${' '.repeat(Math.max(0, width - visibleWidth(value)))}`
}

function simpleDiff(oldText: string | null, newText: string): Array<{ kind: 'add' | 'del' | 'same'; text: string }> {
  const oldLines = oldText === null ? [] : oldText.split('\n')
  const newLines = newText.split('\n')
  if (oldLines.length > 240 || newLines.length > 240) {
    return newLines.map((text) => ({ kind: 'add' as const, text }))
  }

  const dp: number[][] = Array.from({ length: oldLines.length + 1 }, () => new Array<number>(newLines.length + 1).fill(0))
  for (let i = oldLines.length - 1; i >= 0; i -= 1) {
    for (let j = newLines.length - 1; j >= 0; j -= 1) {
      dp[i][j] = oldLines[i] === newLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const output: Array<{ kind: 'add' | 'del' | 'same'; text: string }> = []
  let i = 0
  let j = 0
  while (i < oldLines.length && j < newLines.length) {
    if (oldLines[i] === newLines[j]) {
      output.push({ kind: 'same', text: oldLines[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      output.push({ kind: 'del', text: oldLines[i] })
      i += 1
    } else {
      output.push({ kind: 'add', text: newLines[j] })
      j += 1
    }
  }
  while (i < oldLines.length) {
    output.push({ kind: 'del', text: oldLines[i] })
    i += 1
  }
  while (j < newLines.length) {
    output.push({ kind: 'add', text: newLines[j] })
    j += 1
  }
  return output
}

function diffLines(theme: Theme, diffs: readonly FileDiff[]): string[] {
  const lines: string[] = []
  for (const diff of diffs) {
    lines.push(theme.muted(diff.path))
    for (const line of simpleDiff(diff.oldText, diff.newText)) {
      const marker = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '
      const text = `${marker} ${line.text}`
      lines.push(line.kind === 'add' ? theme.diffAdd(text) : line.kind === 'del' ? theme.diffDel(text) : theme.muted(text))
    }
  }
  return lines
}

function readLines(theme: Theme, i18n: I18n, view: ReadResultView): string[] {
  const lines = [theme.muted(view.path)]
  for (const line of view.lines) {
    lines.push(theme.muted(`${String(line.number).padStart(4, ' ')} ${line.text}`))
  }
  if (view.lines.length === 0) lines.push(theme.muted(i18n.t('tool.empty')))
  return lines
}

function searchLines(theme: Theme, view: SearchResultView): string[] {
  const lines: string[] = []
  // Search output is tool output: weak like the terminal/generic bodies. Only
  // the file group headers stay bold so files remain distinguishable.
  if (view.shape === 'paths') {
    for (const path of view.paths) lines.push(theme.muted(path))
    return lines
  }
  for (const file of view.files) {
    lines.push(theme.muted(file.path))
    for (const match of file.matches) {
      const number = theme.muted(String(match.lineNumber).padStart(4, ' '))
      lines.push(`${number} ${theme.muted(match.line)}`)
    }
  }
  return lines
}

function webLines(theme: Theme, view: WebResultView): string[] {
  const lines: string[] = []
  if (view.kind === 'fetch') {
    lines.push(theme.muted(`${view.url} (${view.statusCode})`))
    return lines
  }
  if (view.answer !== undefined && view.answer !== '') {
    lines.push(...wrap(view.answer, 120).map((line) => theme.muted(line)))
  }
  for (const source of view.sources) {
    lines.push(theme.muted(source.title ?? source.url))
    if (source.title !== undefined) lines.push(theme.muted(source.url))
    if (source.snippet !== undefined) lines.push(theme.muted(source.snippet))
  }
  return lines
}

function callBody(theme: Theme, view: ToolCallView): string[] {
  switch (view.card) {
    case 'terminal':
      // The command line is emitted as call info; the body is the result only.
      return []
    case 'diff':
      return diffLines(theme, view.diffs)
    case 'generic':
      // Generic arguments are rendered as the expanded call info, not the body.
      return []
  }
}

interface ResultParts {
  /** Output rows, rendered only on an expanded card. */
  lines: string[]
  /** Summary rows (exit code, match count) that close the expanded result. */
  footer: string[]
}

function resultParts(theme: Theme, i18n: I18n, view: ToolResultView, tool: ToolCardData): ResultParts {
  switch (view.card) {
    case 'terminal': {
      const body = view.output === undefined || view.output === '' ? [i18n.t('tool.noOutput')] : view.output.split('\n')
      const footer: string[] = []
      if (view.exitCode !== undefined) footer.push(theme.muted(i18n.t('tool.exitCode', { code: view.exitCode })))
      else if (view.signal !== undefined) footer.push(theme.muted(view.signal))
      return { lines: body.map((line) => theme.muted(line)), footer }
    }
    case 'diff':
      return { lines: diffLines(theme, view.diffs), footer: [] }
    case 'search':
      return { lines: searchLines(theme, view), footer: [theme.muted(i18n.t('tool.matches', { count: view.total }))] }
    case 'read':
      return { lines: readLines(theme, i18n, view), footer: [] }
    case 'web':
      return {
        lines: webLines(theme, view),
        footer:
          view.kind === 'search'
            ? [theme.muted(i18n.t('tool.sources', { count: view.sources.length }))]
            : [],
      }
    case 'generic': {
      if (tool.resultText === undefined || tool.resultText === '') return { lines: [], footer: [] }
      return { lines: tool.resultText.split('\n').map((line) => theme.muted(line)), footer: [] }
    }
  }
}

interface ArgumentEntry {
  key: string
  value: unknown
}

function argumentEntries(tool: ToolCardData): ArgumentEntry[] {
  const value = tool.argumentsValue
  if (value === undefined || value === null) return []
  if (typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value as Record<string, unknown>).map(([key, entry]) => ({ key, value: entry }))
  }
  return [{ key: 'args', value }]
}

/** Collapsed arguments follow pi: `key=value` pairs on the title row, cut at 100 chars. */
function collapsedArguments(entries: readonly ArgumentEntry[]): string {
  if (entries.length === 0) return ''
  const pairs = entries.map(({ key, value }) => `${key}=${JSON.stringify(value) ?? String(value)}`).join(' ')
  return pairs.length > COLLAPSED_ARGS_CHARS ? `${pairs.slice(0, COLLAPSED_ARGS_CHARS - 3)}...` : pairs
}

/** Expanded arguments follow pi: one `key: value` row per argument, continuations indented. */
function expandedArguments(theme: Theme, entries: readonly ArgumentEntry[]): string[] {
  const rows: string[] = []
  for (const { key, value } of entries) {
    const text = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? String(value))
    const [first = '', ...rest] = text.replace(/\t/g, '   ').replace(/\r/g, '').split('\n')
    rows.push(theme.muted(`  ${key}: ${first}`))
    for (const line of rest) rows.push(theme.muted(`    ${line}`))
  }
  return rows
}

/**
 * The title a presenter supplied for this call, or `undefined` when the card
 * has to build its own from the tool name and arguments. The folded default
 * call view titles itself with the tool name, which carries no information
 * beyond the header.
 */
function presentedTitle(tool: ToolCardData): string | undefined {
  const title = tool.resultView?.title ?? tool.callView?.title
  return title === undefined || title === '' || title === tool.name ? undefined : title
}

/** The presenter's one-line description for a terminal call, if it has one. */
function terminalDescription(tool: ToolCardData): string | undefined {
  if (tool.callView?.card !== 'terminal') return undefined
  const description = tool.callView.description?.trim()
  return description === undefined || description === '' ? undefined : description
}

/**
 * True when one argument value is already spelled out by the title, as grep's
 * `Grep /pattern/ in /path (glob)` does. Listing it again in the body would
 * only duplicate the call line.
 */
function valueCoveredByTitle(value: unknown, title: string): boolean {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))
  return text !== '' && title.includes(text)
}

function headerText(
  tool: ToolCardData,
  i18n: I18n,
  theme: Theme,
  now: number,
  inlineArgs: string,
): string {
  const description = terminalDescription(tool)
  const presented = presentedTitle(tool)
  const title =
    description !== undefined
      ? theme.bold(description)
      : presented === undefined
        ? theme.bold(tool.name)
        : tool.callView?.card === 'terminal'
          ? theme.bold(`$ ${presented}`)
          : theme.bold(presented)
  const durationMs = (tool.endedAt ?? now) - tool.startedAt
  const suffix = [durationMs >= 0 ? formatDuration(durationMs) : '', statusLabel(i18n, tool.status)].filter(
    (part) => part !== '',
  )
  return `${title}${inlineArgs === '' ? '' : ` ${theme.muted(inlineArgs)}`}${theme.muted(` · ${suffix.join(' · ')}`)}`
}

const BAND_CLOSE = '\u001b[49m'

/** The opening sequence of a band, so it can be re-applied after an inner reset. */
function bandOpen(band: Band): string {
  const sample = band('')
  return sample.endsWith(BAND_CLOSE) ? sample.slice(0, -BAND_CLOSE.length) : ''
}

/**
 * Pad and paint one row. Truncation inserts a full SGR reset around its `…`, and
 * hostile tool output can contain one too. Without re-opening the band, the rest
 * of the row — the ellipsis and the padding included — loses the card colour.
 */
function bandRow(row: string, width: number, band: Band, bgOpen: string): string {
  const padded = padToWidth(`${' '.repeat(PADDING_X)}${row}`, width)
  const restored = bgOpen === '' ? padded : padded.replace(/\u001b\[0m/gu, `\u001b[0m${bgOpen}`)
  return band(restored)
}

/**
 * The call information an expanded card shows above its result: the command
 * line when the title is a description, then every argument the title does not
 * already contain. Diff cards skip this block because their body already is the
 * call's content, so the raw argument would repeat the whole file.
 */
function callInfoRows(
  tool: ToolCardData,
  entries: readonly ArgumentEntry[],
  theme: Theme,
): string[] {
  if (tool.callView?.card === 'diff') return []
  const terminal = tool.callView?.card === 'terminal' ? tool.callView : undefined
  const description = terminalDescription(tool)
  const coverage = terminal === undefined ? (presentedTitle(tool) ?? tool.name) : description
  const rows: string[] = []
  if (terminal !== undefined && description !== undefined) rows.push(theme.muted(`$ ${terminal.title}`))
  const shown = entries.filter(({ key, value }) => {
    if (terminal !== undefined && (key === 'command' || key === 'description')) return false
    return coverage === undefined || !valueCoveredByTitle(value, coverage)
  })
  rows.push(...expandedArguments(theme, shown))
  return rows
}

/**
 * Render image blocks returned by a tool. The trusted renderer returns marked
 * pi-tui image rows; when no renderer is wired (tests, headless callers) the
 * card still explains what was returned instead of dropping it.
 */
function renderImageBlocks(
  images: readonly ImageAttachmentRef[] | undefined,
  width: number,
  theme: Theme,
  renderer: ImageBlockRenderer | undefined,
): string[] {
  if (images === undefined || images.length === 0) return []
  if (renderer !== undefined) return renderer(images, width)
  return renderImageFallback(images, width, theme)
}

/**
 * One nested PTC row: the child card rendered two columns narrower, with a
 * muted gutter connecting it to its parent. Fold keeps the children hidden, so
 * only an expanded parent grows the tree.
 */
function renderSubCalls(
  subCalls: readonly ToolCardData[] | undefined,
  width: number,
  i18n: I18n,
  theme: Theme,
  now: number,
  depth: number,
  band: Band,
  images: ImageBlockRenderer | undefined,
): string[] {
  if (subCalls === undefined || subCalls.length === 0 || depth >= MAX_SUB_CALL_DEPTH) return []
  const childWidth = Math.max(1, width - 2)
  // The gutter belongs to the parent card, so it carries the parent's band
  // colour; the child card's own band fills the remaining columns.
  const gutter = band(` ${theme.muted('│')}`)
  const rows: string[] = []
  for (const child of subCalls) {
    for (const row of renderToolCard(child, childWidth, i18n, theme, now, true, depth + 1, images)) {
      // Image rows are terminal-cell placements, not text; a gutter would both
      // hide the private marker and shift the image off its own coordinates.
      rows.push(isMarkedImageLine(row) ? row : `${gutter}${row}`)
    }
  }
  return rows
}

/**
 * Render one tool call as a full-width background band, matching pi's tool
 * rows: bold title, no border box.
 *
 * The title prefers the presenter's one-line description; without one it falls
 * back to the call line (`$ command` or the presenter title), and a card with
 * no presenter at all shows the tool name plus a muted `key=value` summary.
 * Folded cards keep only that title row. `expanded` adds the call information
 * the title does not already spell out, then the whole result.
 *
 * The result is deterministic and width-bounded; callers can snapshot it
 * without a terminal.
 */
export function renderToolCard(
  tool: ToolCardData,
  width: number,
  i18n: I18n,
  theme: Theme,
  now = Date.now(),
  expanded = false,
  depth = 0,
  images?: ImageBlockRenderer,
): string[] {
  if (width <= 0) return ['']
  const contentWidth = Math.max(1, width - PADDING_X * 2)
  const entries = argumentEntries(tool)
  const fallback = terminalDescription(tool) === undefined && presentedTitle(tool) === undefined
  // Only the fallback card has no presenter line; its folded title carries the
  // muted argument summary. Every other card lists arguments when expanded.
  const inlineArgs = !expanded && fallback ? collapsedArguments(entries) : ''
  const header = headerText(tool, i18n, theme, now, inlineArgs)
  const band = statusBand(theme, tool.status)
  const bgOpen = bandOpen(band)
  const paddingRow = band(' '.repeat(width))

  if (width < MIN_BAND_WIDTH) return [fit(header, width)]

  const imageRows = renderImageBlocks(tool.images, width, theme, images)

  if (!expanded) {
    const title = bandRow(fit(header, contentWidth), width, band, bgOpen)
    return [
      paddingRow,
      title,
      paddingRow,
      ...(imageRows.length === 0 ? [] : ['', ...imageRows]),
    ]
  }

  const rows: string[] = wrap(header, contentWidth)
  const output: string[] = []
  let footer: string[] = []
  if (tool.error !== undefined) output.push(...tool.error.split('\n').map((line) => theme.error(line)))
  if (tool.resultView !== undefined) {
    const parts = resultParts(theme, i18n, tool.resultView, tool)
    output.push(...parts.lines)
    footer = parts.footer
  } else if (tool.callView !== undefined && tool.callView.card !== 'generic') {
    output.push(...callBody(theme, tool.callView))
  }
  // Without a presenter result view the raw result text is all we have.
  if (tool.resultView === undefined && tool.resultText !== undefined) {
    output.push(...tool.resultText.split('\n').map((line) => theme.muted(line)))
  }

  const body = [...callInfoRows(tool, entries, theme), ...output]
  rows.push(...body.flatMap((line) => wrap(line, contentWidth)))
  const subCallRows = renderSubCalls(tool.subCalls, width, i18n, theme, now, depth, band, images)
  rows.push(...footer.flatMap((line) => wrap(line, contentWidth)))
  // Child cards keep their own status band; the two-column gutter is painted
  // with this card's band so the PTC column never shows the terminal background.
  // Image rows stay outside the band: they occupy cells, not text columns.
  return [
    paddingRow,
    ...rows.map((row) => bandRow(row, width, band, bgOpen)),
    ...subCallRows,
    paddingRow,
    ...(imageRows.length === 0 ? [] : ['', ...imageRows]),
  ]
}
