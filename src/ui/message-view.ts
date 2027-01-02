import { Markdown, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import { formatDuration } from '../core/transcript/messages.js'
import { redactSecretText } from '../core/security/redact.js'
import type { TranscriptEntry } from '../core/transcript/types.js'
import type { I18n, MessageKey } from '../i18n/index.js'
import { formatMessageTime } from './format.js'
import { type ImageBlockRenderer, renderImageFallback } from './image-render.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import {
  type AssistantCodeHintSelection,
  type AssistantCodeBlock,
  applyAssistantCodeHints,
  createAssistantMarkdownTheme,
  processAssistantMarkdownLines,
} from './assistant-code-blocks.js'
import type { Theme } from './theme.js'

export interface CachedMarkdown {
  text: string
  width: number
  component: Markdown
  /** Cached assistant post-processing: stripped markers, hint-free base lines and code-block metadata. */
  assistantRender?: {
    source: string
    width: number
    theme: Theme
    i18n: I18n
    lines: readonly string[]
    codeBlocks: readonly AssistantCodeBlock[]
  }
}

const PENDING_MODE_KEYS: Readonly<Record<'interject' | 'queue', MessageKey>> = {
  interject: 'transcript.pending.interject',
  queue: 'transcript.pending.queue',
}

export interface CopyButtonSpan {
  /** Inclusive column of the button text. */
  start: number
  /** Exclusive column of the button text. */
  end: number
}

export interface UserEntryRender {
  lines: string[]
  copyButton?: CopyButtonSpan
}

/** Visible label-row copy button shared by You and Assistant rows. */
export function renderCopyButton(i18n: I18n, theme: Theme): { text: string; width: number } {
  const text = `[${i18n.t('transcript.copy')}]`
  return { text: theme.accent(text), width: visibleWidth(text) }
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
 * A user message is a `You` header line followed by a one-column-indented body.
 * The badge keeps the theme's user blue with white text; the body shares the
 * assistant's one-column left padding, so Markdown wrapping gets the full
 * usable width without painting a left bar.
 */
export function renderUserEntryDetailed(
  entry: Extract<TranscriptEntry, { kind: 'user' }>,
  width: number,
  theme: Theme,
  cache: Map<string, CachedMarkdown>,
  now: number,
  images?: ImageBlockRenderer,
  i18n?: I18n,
  showCopy = true,
): UserEntryRender {
  const attached = entry.images ?? []
  const textLines =
    entry.text.trim() === '' && attached.length > 0
      ? []
      : [
          ...markdown(
            cache,
            `u:${entry.key}`,
            entry.text,
            width,
            (text) => new Markdown(text, 1, 0, theme.markdown, { color: theme.text }, { renderLatex: false }),
          ).render(width),
        ]
  let imageLines: string[] = []
  if (attached.length > 0) {
    imageLines = images === undefined ? renderImageFallback(attached, width, theme) : [...images(attached, width)]
  }
  const header = renderUserHeader(entry, width, theme, i18n, now, showCopy)
  const lines =
    imageLines.length === 0
      ? [header.line, '', ...textLines]
      : textLines.length === 0
        ? [header.line, '', ...imageLines]
        : [header.line, '', ...textLines, '', ...imageLines]
  return {
    lines,
    ...(header.copyButton === undefined ? {} : { copyButton: header.copyButton }),
  }
}

export function renderUserEntry(
  entry: Extract<TranscriptEntry, { kind: 'user' }>,
  width: number,
  theme: Theme,
  cache: Map<string, CachedMarkdown>,
  now: number,
  images?: ImageBlockRenderer,
  i18n?: I18n,
): string[] {
  return renderUserEntryDetailed(entry, width, theme, cache, now, images, i18n).lines
}

/**
 * ` You  HH:MM:SS [copy]` plus the pending-state hint. The clock is omitted
 * when the entry has no usable time; the copy button follows the clock and
 * stays before the pending hint. Empty (image-only / textless) entries omit it.
 */
function renderUserHeader(
  entry: Extract<TranscriptEntry, { kind: 'user' }>,
  width: number,
  theme: Theme,
  i18n: I18n | undefined,
  now: number,
  showCopy = true,
): { line: string; copyButton?: CopyButtonSpan } {
  const label = i18n?.t('transcript.userLabel') ?? 'You'
  const time = entry.time === undefined ? '' : formatMessageTime(entry.time, now)
  let pending = ''
  if (entry.pending !== undefined && i18n !== undefined) {
    const state = `${i18n.t(PENDING_MODE_KEYS[entry.pending.mode])} · ${i18n.t('transcript.pending.status')} · ${i18n.t('transcript.pending.undo', { key: 'esc' })}`
    pending = ` ${theme.muted(`· ${state}`)}`
  }
  const prefix = ` ${theme.userLabel(` ${label} `)}`
  const timePart = time === '' ? '' : ` ${theme.muted(time)}`
  const withCopy = showCopy && i18n !== undefined && entry.text.trim() !== ''
  if (!withCopy) {
    return {
      line: truncateToWidth(`${prefix}${timePart}${pending}`, Math.max(1, width), '…'),
    }
  }
  const button = renderCopyButton(i18n, theme)
  const prefixWidth = visibleWidth(prefix)
  const buttonGap = time === '' ? 0 : 1
  if (width < prefixWidth + buttonGap + button.width) {
    return {
      line: truncateToWidth(`${prefix}${timePart}${pending}`, Math.max(1, width), '…'),
    }
  }
  let shownTime = timePart
  if (time !== '') {
    const timeBudget = width - prefixWidth - buttonGap - button.width
    if (visibleWidth(timePart) > timeBudget) {
      shownTime = timeBudget > 0 ? truncateToWidth(timePart, timeBudget, '…') : ''
    }
  }
  const beforeButton = time === '' ? prefix : `${prefix}${shownTime}${shownTime === '' ? '' : ' '}`
  const start = visibleWidth(beforeButton)
  const end = start + button.width
  let line = `${beforeButton}${button.text}`
  const remaining = width - end
  if (pending !== '' && remaining > 0) {
    line += truncateToWidth(pending, remaining, '…')
  }
  return { line, copyButton: { start, end } }
}

/**
 * The one-line footer that closes a turn: a muted, read-only status row. A
 * completed turn carries its duration and the end clock; stopped/failed turns
 * only carry the outcome so the line stays short.
 */
export function renderTurnEntry(
  entry: Extract<TranscriptEntry, { kind: 'turn' }>,
  width: number,
  i18n: I18n,
  theme: Theme,
): string[] {
  let text: string
  if (entry.outcome === 'stopped') {
    text = i18n.t('transcript.turnStopped')
  } else if (entry.outcome === 'failed') {
    text = i18n.t('transcript.turnFailed')
  } else {
    text =
      entry.durationMs === undefined
        ? i18n.t('transcript.turnCompletedPlain')
        : i18n.t('transcript.turnCompleted', { duration: formatDuration(entry.durationMs) })
  }
  return [truncateToWidth(` ${theme.muted(text)}`, Math.max(1, width), '…')]
}

export function renderNoticeEntry(
  entry: Extract<TranscriptEntry, { kind: 'notice' }>,
  width: number,
  i18n: I18n,
  theme: Theme,
): string[] {
  const text = sanitizeLine(
    redactSecretText(entry.text ?? (entry.messageKey === undefined ? '' : i18n.t(entry.messageKey, entry.params))),
  )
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
 * `Thinking…` line, and the expanded run is italic Markdown in the thinking
 * colour. Blank lines separate the visible blocks.
 */
export interface AssistantBlockOptions {
  key: string
  text: string
  thinking: string
  interrupted: boolean
  width: number
  i18n: I18n
  theme: Theme
  thinkingExpanded: boolean
  cache: Map<string, CachedMarkdown>
  /** Hide the thinking step entirely while keeping the visible answer text. */
  showThinking?: boolean
  /** Render the `· ctrl+t` tail hint; false when fold mode forces the title-only row. */
  showThinkingToggleHint?: boolean
  /** True while the reasoning is still streaming; false once the entry settled. */
  thinkingRunning?: boolean
  /** Spinner frame supplied by the transcript clock. */
  thinkingFrame?: string
  /** Which fenced code blocks paint their copy hint; defaults to all of them. */
  showCodeHints?: AssistantCodeHintSelection
}

export interface AssistantRender {
  lines: string[]
  /** Line indexes inside `lines`, relative to the block start. */
  thinkingOffset?: number
  textOffset?: number
  /** Fenced code blocks inside the assistant body, relative to `lines`. */
  codeBlocks?: readonly AssistantCodeBlock[]
}

/**
 * Assistant block: optional thinking step, then the visible answer, then the
 * interrupted marker. The thinking step keeps a title row in both folded and
 * expanded states so its status prefix is always visible.
 */
export function renderAssistantBlockDetailed(options: AssistantBlockOptions): AssistantRender {
  const {
    key,
    text,
    thinking,
    interrupted,
    width,
    i18n,
    theme,
    thinkingExpanded,
    cache,
    showThinking = true,
    showThinkingToggleHint = true,
    thinkingRunning = false,
    thinkingFrame = '⠋',
    showCodeHints = 'all',
  } = options
  const lines: string[] = []
  let thinkingOffset: number | undefined
  let textOffset: number | undefined
  let codeBlocks: readonly AssistantCodeBlock[] | undefined
  const separate = (): void => {
    if (lines.length > 0) lines.push('')
  }

  const reasoning = thinking.trim()
  if (showThinking && reasoning !== '') {
    separate()
    thinkingOffset = lines.length
    const icon = thinkingRunning ? thinkingFrame : '•'
    const toggleHint = showThinkingToggleHint ? theme.muted(` · ${i18n.t('transcript.thinkingToggleKey')}`) : ''
    lines.push(
      truncateToWidth(
        ` ${theme.thinking(icon)} ${theme.italic(theme.thinking(i18n.t('transcript.thinkingCollapsed')))}${toggleHint}`,
        Math.max(1, width),
        '…',
      ),
    )
    if (thinkingExpanded) {
      const component = markdown(
        cache,
        `t:${key}`,
        reasoning,
        width,
        (value) =>
          new Markdown(value, 1, 0, theme.markdown, { color: theme.thinking, italic: true }, { renderLatex: false }),
      )
      lines.push(...component.render(width))
    }
  }

  const body = text.trim()
  if (body !== '') {
    separate()
    const bodyOffset = lines.length
    textOffset = bodyOffset
    const cacheKey = `a:${key}`
    const component = markdown(
      cache,
      cacheKey,
      body,
      width,
      (value) =>
        new Markdown(value, 1, 0, createAssistantMarkdownTheme(theme), { color: theme.text }, { renderLatex: false }),
    )
    const entry = cache.get(cacheKey)
    const cachedRender = entry?.assistantRender
    let baseLines: readonly string[]
    let baseCodeBlocks: readonly AssistantCodeBlock[]
    if (
      cachedRender !== undefined &&
      cachedRender.source === body &&
      cachedRender.width === width &&
      cachedRender.theme === theme &&
      cachedRender.i18n === i18n
    ) {
      baseLines = cachedRender.lines
      baseCodeBlocks = cachedRender.codeBlocks
    } else {
      const processed = processAssistantMarkdownLines(component.render(width), body)
      baseLines = processed.lines
      baseCodeBlocks = processed.codeBlocks
      if (entry !== undefined) {
        entry.assistantRender = {
          source: body,
          width,
          theme,
          i18n,
          lines: baseLines,
          codeBlocks: baseCodeBlocks,
        }
      }
    }
    const rendered = applyAssistantCodeHints(
      { lines: baseLines, codeBlocks: baseCodeBlocks },
      width,
      theme,
      i18n,
      showCodeHints,
    )
    const renderedLines = rendered.lines
    const renderedCodeBlocks = rendered.codeBlocks
    lines.push(...renderedLines)
    if (renderedCodeBlocks.length > 0) {
      codeBlocks = renderedCodeBlocks.map((block) => ({ ...block, offset: block.offset + bodyOffset }))
    }
  }

  if (interrupted) {
    separate()
    lines.push(` ${theme.warning(i18n.t('transcript.interrupted'))}`)
  }
  return {
    lines,
    ...(thinkingOffset === undefined ? {} : { thinkingOffset }),
    ...(textOffset === undefined ? {} : { textOffset }),
    ...(codeBlocks === undefined ? {} : { codeBlocks }),
  }
}

/** Backwards-compatible line-only wrapper. */
export function renderAssistantBlock(options: AssistantBlockOptions): string[] {
  return renderAssistantBlockDetailed(options).lines
}

/** One full-width `──── turn N ────` divider; view chrome, not a transcript entry. */
export function renderTurnDivider(index: number, width: number, i18n: I18n, theme: Theme): string[] {
  if (width <= 0) return ['']
  const label = i18n.t('transcript.turnDivider', { index })
  const labelWidth = visibleWidth(label)
  if (width <= labelWidth + 2) return [truncateToWidth(theme.muted(label), width, '…')]
  const remaining = width - labelWidth - 2
  const left = Math.floor(remaining / 2)
  const right = remaining - left
  return [`${theme.border('─'.repeat(left))} ${theme.muted(label)} ${theme.border('─'.repeat(right))}`]
}

/** One collapsed/expanded turn summary row; `bottom` closes an expanded group and flips its marker. */
export function renderStepSummary(options: {
  count: number
  expanded: boolean
  /** Show the `ctrl+e` hint only on the latest settled turn. */
  hint: boolean
  width: number
  i18n: I18n
  theme: Theme
  /** `top` sits under the prompt; `bottom` repeats the control under the expanded content. */
  position?: 'top' | 'bottom'
}): string[] {
  const { count, expanded, hint, width, i18n, theme, position = 'top' } = options
  const marker = position === 'bottom' ? '▴' : expanded ? '▾' : '▸'
  const label = i18n.t(expanded ? 'transcript.stepsCollapse' : 'transcript.stepsExpand')
  const countText = i18n.t('transcript.stepsCount', { count })
  const tail = hint ? theme.muted(` · ${i18n.t('transcript.stepsToggleKey')}`) : ''
  const line = ` ${theme.accent(`${marker} ${label}`)} ${theme.muted(countText)}${tail}`
  return [truncateToWidth(line, Math.max(1, width), '…')]
}
