import { stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import { workspaceLabel } from '../core/session/catalog.js'
import { sanitizeCopyText } from '../core/transcript/copy.js'
import type { PresentedFile, TodoItem } from '../core/transcript/types.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import type { I18n } from '../i18n/index.js'
import type { Theme } from './theme.js'

export interface TodoBlockOptions {
  todos: readonly TodoItem[]
  collapsed?: boolean
  width: number
  home?: string
  i18n: I18n
  theme: Theme
}

export interface PresentedBlockOptions {
  files: readonly PresentedFile[]
  width: number
  home?: string
  i18n: I18n
  theme: Theme
  /** Paint the `[click below to copy]` hint in the header; defaults to true. */
  showCopyHint?: boolean
}

export interface PresentedFileRow {
  /** Zero-based line offset of this file row inside `lines`. */
  offset: number
  /** Sanitized full path written to the clipboard on click. */
  path: string
}

export interface PresentedBlockRender {
  lines: string[]
  fileRows: PresentedFileRow[]
}

function cleanExternalText(value: string): string {
  return sanitizeLine(stripTerminalSequences(value))
}

function todoStatusSymbol(status: TodoItem['status'], theme: Theme): string {
  switch (status) {
    case 'completed':
      return theme.success('✓')
    case 'in_progress':
      return theme.warning('●')
    case 'pending':
      return theme.muted('○')
  }
}

/**
 * Render the current todo snapshot block. The title row is a plain heading;
 * each item carries a semantic status glyph and wrapped text indented below.
 */
export function renderTodoBlock(options: TodoBlockOptions): string[] {
  const { todos, collapsed = false, width, i18n, theme } = options
  if (width <= 0) return []
  const done = todos.filter((item) => item.status === 'completed').length
  const marker = theme.muted(collapsed ? '▸' : '▾')
  const title = theme.bold(theme.warning(i18n.t('transcript.todo.title')))
  const progress = theme.muted(i18n.t('transcript.todo.progress', { done, total: todos.length }))
  const toggleKey = theme.muted(i18n.t('transcript.todo.toggleKey'))
  const header = truncateToWidth(
    ` ${marker} ${title} ${theme.muted('·')} ${progress} ${theme.muted('·')} ${toggleKey}`,
    width,
    '…',
  )
  if (collapsed) return [header]

  const lines = [header]
  const contentWidth = Math.max(1, width - 4)
  for (const item of todos) {
    const symbol = todoStatusSymbol(item.status, theme)
    const content = cleanExternalText(item.content)
    const wrapped = wrapTextWithAnsi(content, contentWidth)
    const rows = wrapped.length === 0 ? [''] : wrapped
    for (let index = 0; index < rows.length; index += 1) {
      const row = (rows[index] ?? '').replace(/\s+$/u, '')
      const prefix = index === 0 ? `  ${symbol} ` : '    '
      const text = row === '' ? '' : theme.text(row)
      lines.push(truncateToWidth(`${prefix}${text}`, width, '…'))
    }
  }
  return lines
}

function fileName(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return at === -1 ? path : path.slice(at + 1)
}

/**
 * Render one presented-files block: a heading plus one width-bounded row per
 * declared file, and the copyable absolute path offsets for click handling.
 */
export function renderPresentedBlock(options: PresentedBlockOptions): PresentedBlockRender {
  const { files, width, home, i18n, theme, showCopyHint = true } = options
  if (files.length === 0 || width <= 0) return { lines: [], fileRows: [] }
  const marker = theme.success('◆')
  const title = theme.bold(theme.success(i18n.t('transcript.presented.title')))
  const count = theme.muted(i18n.t('transcript.presented.count', { count: files.length }))
  const hint = showCopyHint ? ` ${theme.accent(`[${i18n.t('transcript.presented.copyHint')}]`)}` : ''
  const lines = [truncateToWidth(` ${marker} ${title} ${count}${hint}`, width, '…')]
  const fileRows: PresentedFileRow[] = []
  for (const file of files) {
    const fullPath = sanitizeCopyText(file.path)
    const safePath = cleanExternalText(file.path)
    const displayPath = workspaceLabel(safePath, home)
    const name = fileName(safePath) || safePath
    const description = file.description === undefined ? '' : cleanExternalText(file.description).trim()
    const suffix = description === '' ? '' : `— ${description}`
    const line = `  ${theme.muted('-')} ${theme.accent(name)} ${theme.muted('·')} ${theme.muted(displayPath)}${suffix === '' ? '' : ` ${theme.muted(suffix)}`}`
    fileRows.push({ offset: lines.length, path: fullPath })
    lines.push(truncateToWidth(line, width, '…'))
  }
  return { lines, fileRows }
}
