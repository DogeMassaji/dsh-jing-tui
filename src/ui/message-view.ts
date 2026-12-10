import { Markdown, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { TranscriptEntry } from '../dsh/types.js'
import { formatDuration } from '../dsh/messages.js'
import { renderImageFallback, type ImageBlockRenderer } from './image-render.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

export interface CachedMarkdown {
  text: string
  width: number
  component: Markdown
}

function wrap(value: string, width: number): string[] {
  return wrapTextWithAnsi(sanitizeLine(value), Math.max(1, width)).map((line) => line.replace(/\s+$/u, ''))
}

/**
 * Reuse one Markdown component per (entry, block) until its text or width
 * changes. Markdown caches its parsed blocks internally, so keeping the
 * component alive is what makes streaming and scrolling cheap.
 */
function markdown(
  cache: Map<string, CachedMarkdown>,
  key: string,
  text: string,
  width: number,
  create: (text: string) => Markdown,
): Markdown {
  const cached = cache.get(key)
  if (cached !== undefined && cached.text === text && cached.width === width) return cached.component
  const component = create(text)
  cache.set(key, { text, width, component })
  return component
}

/**
 * A user message is one full-width band, exactly like pi's `UserMessage`:
 * Markdown renders the text with `paddingX=1`/`paddingY=1` and paints every
 * padded line with the user background, so the band spans the whole row.
 */
export function renderUserEntry(
  entry: Extract<TranscriptEntry, { kind: 'user' }>,
  width: number,
  theme: Theme,
  cache: Map<string, CachedMarkdown>,
  images?: ImageBlockRenderer,
): string[] {
  const attached = entry.images ?? []
  const textLines =
    entry.text.trim() === '' && attached.length > 0
      ? []
      : [...markdown(cache, `u:${entry.key}`, entry.text, width, (text) =>
          new Markdown(text, 1, 1, theme.markdown, { color: theme.text, bgColor: theme.userBg }, { renderLatex: false }),
        ).render(width)]
  let imageLines: string[] = []
  if (attached.length > 0) {
    imageLines = images === undefined
      ? renderImageFallback(attached, width, theme)
      : [...images(attached, width)]
  }
  if (imageLines.length === 0) return textLines
  if (textLines.length === 0) return imageLines
  return [...textLines, '', ...imageLines]
}

/**
 * The one-line footer that closes a turn: a muted, read-only status row. A
 * completed turn carries its duration; stopped/failed turns only carry the
 * outcome so the line stays short.
 */
export function renderTurnEntry(
  entry: Extract<TranscriptEntry, { kind: 'turn' }>,
  width: number,
  i18n: I18n,
  theme: Theme,
): string[] {
  const text =
    entry.outcome === 'stopped'
      ? i18n.t('transcript.turnStopped')
      : entry.outcome === 'failed'
        ? i18n.t('transcript.turnFailed')
        : entry.durationMs === undefined
          ? i18n.t('transcript.turnCompletedPlain')
          : i18n.t('transcript.turnCompleted', { duration: formatDuration(entry.durationMs) })
  return [truncateToWidth(` ${theme.muted(text)}`, Math.max(1, width), '…')]
}

export function renderNoticeEntry(
  entry: Extract<TranscriptEntry, { kind: 'notice' }>,
  width: number,
  i18n: I18n,
  theme: Theme,
): string[] {
  const text = entry.text ?? i18n.t(entry.messageKey ?? '', entry.params)
  const marker =
    entry.level === 'error' ? theme.error('!') : entry.level === 'warn' ? theme.warning('!') : theme.muted('·')
  const paint = entry.level === 'error' ? theme.error : entry.level === 'warn' ? theme.warning : theme.muted
  return wrap(text, Math.max(1, width - 4)).map((line, index) =>
    index === 0 ? ` ${marker}  ${paint(line)}` : `    ${paint(line)}`,
  )
}

/**
 * An assistant turn: optional thinking, then the visible text. Following pi,
 * neither carries a role label; the folded thinking run is a single italic
 * `Thinking...` line, and the expanded run is italic Markdown in the thinking
 * colour. Blank lines separate the visible blocks.
 */
export function renderAssistantBlock(options: {
  key: string
  text: string
  thinking: string
  interrupted: boolean
  width: number
  i18n: I18n
  theme: Theme
  thinkingExpanded: boolean
  cache: Map<string, CachedMarkdown>
}): string[] {
  const { key, text, thinking, interrupted, width, i18n, theme, thinkingExpanded, cache } = options
  const lines: string[] = []
  const separate = (): void => {
    if (lines.length > 0) lines.push('')
  }

  const reasoning = thinking.trim()
  if (reasoning !== '') {
    separate()
    if (thinkingExpanded) {
      const component = markdown(cache, `t:${key}`, reasoning, width, (value) =>
        new Markdown(value, 1, 0, theme.markdown, { color: theme.thinking, italic: true }, { renderLatex: false }),
      )
      lines.push(...component.render(width))
    } else {
      lines.push(` ${theme.italic(theme.thinking(i18n.t('transcript.thinkingCollapsed')))}`)
    }
  }

  const body = text.trim()
  if (body !== '') {
    separate()
    const component = markdown(cache, `a:${key}`, body, width, (value) =>
      new Markdown(value, 1, 0, theme.markdown, undefined, { renderLatex: false }),
    )
    lines.push(...component.render(width))
  }

  if (interrupted) {
    separate()
    lines.push(` ${theme.warning(i18n.t('transcript.interrupted'))}`)
  }
  return lines
}
