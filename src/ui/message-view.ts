import { Markdown, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { TranscriptEntry } from '../dsh/types.js'
import type { Theme } from './theme.js'

export interface CachedMarkdown {
  text: string
  width: number
  component: Markdown
}

function wrap(value: string, width: number): string[] {
  return wrapTextWithAnsi(value, Math.max(1, width)).map((line) => line.replace(/\s+$/u, ''))
}

function prefixLines(lines: readonly string[], prefix: string): string[] {
  return lines.map((line) => `${prefix}${line}`)
}

export function renderUserEntry(
  entry: Extract<TranscriptEntry, { kind: 'user' }>,
  inner: number,
  i18n: I18n,
  theme: Theme,
): string[] {
  const label = theme.bold(i18n.t('transcript.you'))
  const body = wrap(entry.text, Math.max(1, inner - 6))
  return body.map((line, index) => (index === 0 ? ` ${label}  ${line}` : `      ${line}`))
}

export function renderNoticeEntry(
  entry: Extract<TranscriptEntry, { kind: 'notice' }>,
  inner: number,
  i18n: I18n,
  theme: Theme,
): string[] {
  const text = entry.text ?? i18n.t(entry.messageKey ?? '', entry.params)
  const marker =
    entry.level === 'error' ? theme.error('!') : entry.level === 'warn' ? theme.warning('!') : theme.muted('·')
  const paint = entry.level === 'error' ? theme.error : entry.level === 'warn' ? theme.warning : theme.muted
  return wrap(text, Math.max(1, inner - 4)).map((line, index) =>
    index === 0 ? ` ${marker}  ${paint(line)}` : `    ${paint(line)}`,
  )
}

export function renderAssistantBlock(options: {
  key: string
  text: string
  thinking: string
  interrupted: boolean
  inner: number
  i18n: I18n
  theme: Theme
  thinkingExpanded: boolean
  cache: Map<string, CachedMarkdown>
}): string[] {
  const { key, text, thinking, interrupted, inner, i18n, theme, thinkingExpanded, cache } = options
  const lines: string[] = []
  const label = theme.bold(i18n.t('transcript.assistant'))
  lines.push(` ${label}${interrupted ? ` ${theme.warning(i18n.t('transcript.interrupted'))}` : ''}`)

  if (thinking !== '') {
    if (thinkingExpanded) {
      lines.push(`   ${theme.thinking(i18n.t('transcript.thinkingExpanded'))}`)
      lines.push(...prefixLines(wrap(thinking, Math.max(1, inner - 4)), '    ').map((line) => theme.dim(line)))
    } else {
      lines.push(`   ${theme.muted(i18n.t('transcript.thinkingCollapsed'))}`)
    }
  }

  if (text !== '') {
    let cached = cache.get(key)
    if (cached === undefined || cached.text !== text || cached.width !== inner) {
      cached = {
        text,
        width: inner,
        component: new Markdown(text, 0, 0, theme.markdown, undefined, { renderLatex: false }),
      }
      cache.set(key, cached)
    }
    lines.push(...prefixLines(cached.component.render(inner), ' '))
  }
  return lines
}
