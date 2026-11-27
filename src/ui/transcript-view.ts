import type { Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { StreamDraft } from '../dsh/stream-draft.js'
import { hasVisibleDraft } from '../dsh/stream-draft.js'
import type { TranscriptState } from '../dsh/types.js'
import { renderAssistantBlock, renderNoticeEntry, renderUserEntry, type CachedMarkdown } from './message-view.js'
import { renderToolCard } from './tool-card-view.js'
import type { Theme } from './theme.js'

export class TranscriptView implements Component {
  private state: TranscriptState | undefined
  private draft: StreamDraft | undefined
  private thinkingExpanded = false
  private readonly markdownCache = new Map<string, CachedMarkdown>()
  private cacheKey = ''
  private cachedLines: readonly string[] = []

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    private readonly now: () => number = Date.now,
  ) {}

  setState(state: TranscriptState, draft: StreamDraft | undefined): void {
    if (draft !== undefined && !hasVisibleDraft(draft)) draft = undefined
    this.state = state
    this.draft = draft
    this.cacheKey = ''
    this.cachedLines = []
  }

  setThinkingExpanded(expanded: boolean): void {
    this.thinkingExpanded = expanded
    this.cacheKey = ''
    this.cachedLines = []
  }

  get isThinkingExpanded(): boolean {
    return this.thinkingExpanded
  }

  invalidate(): void {
    this.cacheKey = ''
    this.cachedLines = []
  }

  reset(): void {
    this.markdownCache.clear()
    this.invalidate()
  }

  render(width: number): readonly string[] {
    if (width <= 0) return ['']
    const marker = `${width}:${this.thinkingExpanded}:${this.state?.entries.length ?? 0}:${this.state?.lastSeq ?? 0}:${this.draft?.text.length ?? 0}:${this.draft?.thinking.length ?? 0}:${this.state?.entries.at(-1)?.seq ?? 0}`
    if (marker === this.cacheKey) return this.cachedLines

    const inner = Math.max(1, width - 2)
    const blocks: string[][] = []
    const cache = this.markdownCache

    for (const entry of this.state?.entries ?? []) {
      if (entry.kind === 'user') {
        blocks.push(renderUserEntry(entry, inner, this.i18n, this.theme))
      } else if (entry.kind === 'assistant') {
        blocks.push(
          renderAssistantBlock({
            key: entry.key,
            text: entry.text,
            thinking: entry.thinking,
            interrupted: entry.interrupted,
            inner,
            i18n: this.i18n,
            theme: this.theme,
            thinkingExpanded: this.thinkingExpanded,
            cache,
          }),
        )
      } else if (entry.kind === 'tool') {
        blocks.push(renderToolCard(entry.tool, inner, this.i18n, this.theme, this.now()))
      } else {
        blocks.push(renderNoticeEntry(entry, inner, this.i18n, this.theme))
      }
    }

    if (this.draft !== undefined) {
      blocks.push(
        renderAssistantBlock({
          key: '__draft__',
          text: this.draft.text,
          thinking: this.draft.thinking,
          interrupted: false,
          inner,
          i18n: this.i18n,
          theme: this.theme,
          thinkingExpanded: this.thinkingExpanded,
          cache,
        }),
      )
    }

    const lines: string[] = []
    for (const block of blocks) {
      if (block.length === 0) continue
      if (lines.length > 0) lines.push('')
      lines.push(...block)
    }
    this.cacheKey = marker
    this.cachedLines = lines
    return lines
  }
}
