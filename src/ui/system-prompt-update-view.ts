import { stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type {
  SystemPromptSectionChangeKind,
  SystemPromptUpdate,
  SystemPromptUpdateMessage,
} from '../core/transcript/types.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import type { I18n, MessageKey } from '../i18n/index.js'
import type { Theme } from './theme.js'

export interface SystemPromptUpdateBlockOptions {
  update: SystemPromptUpdate
  collapsed?: boolean
  width: number
  i18n: I18n
  theme: Theme
}

const CHANGE_LABEL_KEYS: Readonly<Record<SystemPromptSectionChangeKind, MessageKey>> = {
  added: 'transcript.systemPrompt.added',
  updated: 'transcript.systemPrompt.updated',
  cleared: 'transcript.systemPrompt.cleared',
  reordered: 'transcript.systemPrompt.reordered',
  removed: 'transcript.systemPrompt.removed',
  unchanged: 'transcript.systemPrompt.unchanged',
}

function cleanInline(value: string): string {
  return sanitizeLine(stripTerminalSequences(value)).trim()
}

function cleanMultiline(value: string): string {
  return stripTerminalSequences(value)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => sanitizeLine(line).replace(/\s+$/u, ''))
    .join('\n')
}

function wrapStyled(text: string, width: number, indent: number, style: (value: string) => string): string[] {
  if (width <= 0) return []
  const prefix = ' '.repeat(Math.min(indent, Math.max(0, width - 1)))
  const contentWidth = Math.max(1, width - prefix.length)
  const lines: string[] = []
  for (const raw of text.split('\n')) {
    if (raw === '') {
      lines.push('')
      continue
    }
    for (const row of wrapTextWithAnsi(raw, contentWidth)) {
      lines.push(truncateToWidth(`${prefix}${row === '' ? '' : style(row)}`, width, '…'))
    }
  }
  return lines
}

function renderStructuredMessage(
  message: SystemPromptUpdateMessage,
  width: number,
  i18n: I18n,
  theme: Theme,
): string[] {
  const lines: string[] = []
  if (message.reset) {
    lines.push(...wrapStyled(i18n.t('transcript.systemPrompt.reset'), width, 2, theme.text))
  }
  for (const notice of message.notices) {
    const clean = cleanMultiline(notice)
    if (clean.trim() === '') continue
    lines.push(...wrapStyled(clean, width, 2, theme.text))
  }
  for (const change of message.changes) {
    const name = cleanInline(change.name)
    const heading = i18n.t(CHANGE_LABEL_KEYS[change.change], { name })
    lines.push(...wrapStyled(heading, width, 2, (value) => theme.bold(theme.accent(value))))
    for (const notice of change.notices) {
      const clean = cleanMultiline(notice)
      if (clean.trim() === '') continue
      lines.push(...wrapStyled(clean, width, 4, theme.text))
    }
    const text = cleanMultiline(change.text)
    if (text.trim() !== '') {
      lines.push(...wrapStyled(text, width, 4, theme.text))
    }
  }
  return lines
}

/**
 * Render a system prompt update block: a one-line disclosure header and, when
 * expanded, the reset marker, unattributed notices and per-source changes.
 */
export function renderSystemPromptUpdateBlock(options: SystemPromptUpdateBlockOptions): string[] {
  const { update, collapsed = false, width, i18n, theme } = options
  if (width <= 0) return []
  const marker = theme.muted(collapsed ? '▸' : '▾')
  const title = theme.bold(theme.warning(i18n.t('transcript.systemPrompt.title')))
  const names = (update.message?.changes ?? []).map((change) => cleanInline(change.name))
  const summary =
    names.length > 2 ? i18n.t('transcript.systemPrompt.sections', { count: names.length }) : names.join(', ')
  const summaryPart = summary === '' ? '' : ` ${theme.muted('·')} ${theme.muted(summary)}`
  const header = truncateToWidth(` ${marker} ${title}${summaryPart}`, width, '…')
  if (collapsed) return [header]

  const lines = [header]
  if (update.message === undefined) {
    const text = cleanMultiline(update.text)
    if (text.trim() !== '') {
      lines.push(...wrapStyled(text, width, 2, theme.text))
    }
    return lines
  }
  lines.push(...renderStructuredMessage(update.message, width, i18n, theme))
  return lines
}
