import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type {
  FileDiff,
  ReadResultView,
  SearchResultView,
  ToolCallView,
  ToolResultView,
  WebResultView,
} from '../dsh/types.js'
import type { I18n } from '../i18n/index.js'
import { formatDuration, summarizeValue } from '../dsh/messages.js'
import type { ToolCardData, ToolStatus } from '../dsh/types.js'
import type { Theme } from './theme.js'

const MAX_RESULT_LINES = 8
const MAX_ERROR_LINES = 20
const MAX_DIFF_LINES = 14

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

function statusPaint(theme: Theme, status: ToolStatus, text: string): string {
  switch (status) {
    case 'running':
      return theme.accent(text)
    case 'ok':
      return theme.success(text)
    case 'failed':
      return theme.error(text)
    case 'rejected':
      return theme.warning(text)
    case 'cancelled':
      return theme.muted(text)
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}

function wrap(value: string, width: number): string[] {
  if (width <= 0) return []
  return wrapTextWithAnsi(value, width).map((line) => line.replace(/\s+$/u, ''))
}

function frame(title: string, body: readonly string[], width: number, theme: Theme): string[] {
  if (width < 12) return [fit(title, width)]
  const inner = width - 4
  const heading = fit(title, width - 5)
  const dashes = '─'.repeat(Math.max(0, width - 5 - visibleWidth(heading)))
  const top = `${theme.border('╭─ ')}${heading}${theme.border(` ${dashes}╮`)}`
  const rows = body.map((line) => {
    const content = fit(line, inner)
    return `${theme.border('│')} ${content}${' '.repeat(Math.max(0, inner - visibleWidth(content)))} ${theme.border('│')}`
  })
  const bottom = `╰${'─'.repeat(width - 2)}╯`
  return [top, ...rows, theme.border(bottom)]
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
    lines.push(theme.bold(diff.path))
    for (const line of simpleDiff(diff.oldText, diff.newText)) {
      const marker = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '
      const text = `${marker} ${line.text}`
      lines.push(line.kind === 'add' ? theme.diffAdd(text) : line.kind === 'del' ? theme.diffDel(text) : theme.muted(text))
    }
  }
  return lines
}

function readLines(theme: Theme, i18n: I18n, view: ReadResultView): string[] {
  const lines = [theme.bold(view.path)]
  for (const line of view.lines) {
    lines.push(`${theme.muted(String(line.number).padStart(4, ' '))} ${line.text}`)
  }
  if (view.lines.length === 0) lines.push(theme.muted(i18n.t('tool.empty')))
  return lines
}

function searchLines(theme: Theme, view: SearchResultView): string[] {
  const lines: string[] = []
  if (view.shape === 'paths') {
    for (const path of view.paths) lines.push(path)
    return lines
  }
  for (const file of view.files) {
    lines.push(theme.bold(file.path))
    for (const match of file.matches) {
      lines.push(`${theme.muted(String(match.lineNumber).padStart(4, ' '))} ${match.line}`)
    }
  }
  return lines
}

function webLines(theme: Theme, view: WebResultView): string[] {
  const lines: string[] = []
  if (view.kind === 'fetch') {
    lines.push(`${view.url} ${theme.muted(`(${view.statusCode})`)}`)
    return lines
  }
  if (view.answer !== undefined && view.answer !== '') lines.push(...wrap(view.answer, 120))
  for (const source of view.sources) {
    lines.push(theme.bold(source.title ?? source.url))
    if (source.title !== undefined) lines.push(theme.muted(source.url))
    if (source.snippet !== undefined) lines.push(source.snippet)
  }
  return lines
}

function callBody(theme: Theme, i18n: I18n, view: ToolCallView): string[] {
  switch (view.card) {
    case 'terminal':
      return [`${theme.muted('$')} ${view.title}`]
    case 'diff':
      return diffLines(theme, view.diffs)
    case 'generic': {
      const raw = summarizeValue(view.rawInput)
      if (raw === '') return []
      return [`${i18n.t('tool.arguments')}: ${raw}`]
    }
  }
}

function resultBody(theme: Theme, i18n: I18n, view: ToolResultView, tool: ToolCardData): string[] {
  switch (view.card) {
    case 'terminal': {
      const body = view.output === undefined || view.output === '' ? [i18n.t('tool.noOutput')] : view.output.split('\n')
      if (view.exitCode !== undefined) body.push(i18n.t('tool.exitCode', { code: view.exitCode }))
      else if (view.signal !== undefined) body.push(view.signal)
      return body
    }
    case 'diff':
      return diffLines(theme, view.diffs)
    case 'search': {
      const lines = searchLines(theme, view)
      lines.push(i18n.t('tool.matches', { count: view.total }))
      return lines
    }
    case 'read':
      return readLines(theme, i18n, view)
    case 'web': {
      const lines = webLines(theme, view)
      if (view.kind === 'search') lines.push(i18n.t('tool.sources', { count: view.sources.length }))
      return lines
    }
    case 'generic': {
      if (tool.resultText !== undefined && tool.resultText !== '') return tool.resultText.split('\n')
      return []
    }
  }
}

function collapse(lines: readonly string[], limit: number, i18n: I18n): string[] {
  if (lines.length <= limit) return [...lines]
  return [...lines.slice(0, limit), lines.length - limit === 1 ? i18n.t('tool.lineOmitted') : i18n.t('tool.linesOmitted', { count: lines.length - limit })]
}

/**
 * Render one tool call as a bordered card. The result is deterministic and
 * width-bounded; callers can snapshot it without a terminal.
 */
export function renderToolCard(
  tool: ToolCardData,
  width: number,
  i18n: I18n,
  theme: Theme,
  now = Date.now(),
): string[] {
  const title = tool.resultView?.title ?? tool.callView?.title ?? tool.name
  const durationMs = (tool.endedAt ?? now) - tool.startedAt
  const parts = [theme.muted(i18n.t('tool.header', { name: tool.name }))]
  if (title !== '' && title !== tool.name) parts.push(theme.text(title))
  if (durationMs >= 0) parts.push(theme.muted(formatDuration(durationMs)))
  parts.push(statusPaint(theme, tool.status, statusLabel(i18n, tool.status)))
  const header = parts.join(theme.muted(' · '))

  let body: string[] = []
  if (tool.error !== undefined) {
    body.push(theme.error(tool.error))
  }
  if (tool.resultView !== undefined) {
    body.push(...resultBody(theme, i18n, tool.resultView, tool))
  } else if (tool.callView !== undefined) {
    body.push(...callBody(theme, i18n, tool.callView))
  }
  if (tool.resultView === undefined && tool.error === undefined && tool.resultText !== undefined) {
    body.push(...tool.resultText.split('\n'))
  }
  if (body.length === 0 && tool.status === 'running') {
    body.push(theme.muted(i18n.t('tool.running')))
  }

  const wrapped: string[] = []
  for (const line of body) {
    wrapped.push(...wrap(line, Math.max(1, width - 5)))
  }
  const limit = tool.status === 'failed' || tool.status === 'rejected' ? MAX_ERROR_LINES : tool.resultView?.card === 'diff' ? MAX_DIFF_LINES : MAX_RESULT_LINES
  return frame(header, collapse(wrapped, limit, i18n), width, theme)
}
