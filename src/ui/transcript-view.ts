import type { Component } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { StreamDraft } from '../dsh/stream-draft.js'
import { hasVisibleDraft } from '../dsh/stream-draft.js'
import type { TranscriptEntry, TranscriptState } from '../dsh/types.js'
import { renderAssistantBlock, renderNoticeEntry, renderTurnEntry, renderUserEntry, type CachedMarkdown } from './message-view.js'
import type { ImageBlockRenderer } from './image-render.js'
import { renderToolCard } from './tool-card-view.js'
import { sanitizeLines } from './sanitize.js'
import { renderStartupBanner, type StartupBannerData } from './startup-banner.js'
import type { Theme } from './theme.js'

interface CachedBlock {
  width: number
  thinking: boolean
  tools: boolean
  /** Coarse time bucket for running tool cards, whose duration keeps ticking. */
  bucket: number
  lines: readonly string[]
}

interface RenderedBlock {
  source: TranscriptEntry | 'draft'
  lines: readonly string[]
}

/** Render counters used by the performance tests. */
export interface TranscriptRenderStats {
  blocks: number
  renderedBlocks: number
  reusedBlocks: number
}

const DRAFT_SOURCE = 'draft' as const

/**
 * A user message is the only band that provides its own gap: its padded band
 * already separates it from the block above, so it gets no blank row of its own.
 * Tool cards also pad, but two cards would then touch with only their coloured
 * padding rows between them and read as one block, so they keep the separator.
 */
function noSeparatorBefore(source: TranscriptEntry | typeof DRAFT_SOURCE): boolean {
  // A text-only user message is a band with its own padding. An image-only
  // message has no band, so it keeps the normal separator.
  return source !== DRAFT_SOURCE && source.kind === 'user' && (source.images?.length ?? 0) === 0
}
const TIME_BUCKET_MS = 1_000
const MAX_MARKDOWN_CACHE = 512

function sameBanner(a: StartupBannerData | undefined, b: StartupBannerData | undefined): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  return a.version === b.version && a.dshVersion === b.dshVersion
}

/**
 * Transcript renderer with an incremental block cache.
 *
 * Folded entries are immutable: a changed tool card is a new object, and every
 * other entry keeps its reference. We therefore reuse the rendered lines of
 * unchanged entries and only rebuild the tail (or the one changed card). The
 * flat line buffer is truncated at the first changed block, so a streaming
 * append costs one block instead of the whole transcript.
 */
export class TranscriptView implements Component {
  private state: TranscriptState | undefined
  private draft: StreamDraft | undefined
  private thinkingExpanded = false
  private toolsExpanded = false
  private startupBanner: StartupBannerData | undefined
  private bannerCache: { width: number; lines: readonly string[] } | undefined
  private readonly markdownCache = new Map<string, CachedMarkdown>()
  private blockCache = new WeakMap<TranscriptEntry, CachedBlock>()
  private draftBlock: CachedBlock | undefined
  private blocks: RenderedBlock[] = []
  private flat: string[] = []
  private blockEnds: number[] = []
  private layoutWidth = -1
  private layoutThinking = false
  private layoutTools = false
  private lastBucket = -1
  private sources: ReadonlyArray<TranscriptEntry | typeof DRAFT_SOURCE> = []
  private sourcesEntries: readonly TranscriptEntry[] | undefined
  private sourcesHasDraft = false
  private stats: TranscriptRenderStats = { blocks: 0, renderedBlocks: 0, reusedBlocks: 0 }

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    private readonly now: () => number = Date.now,
    private readonly images?: ImageBlockRenderer,
  ) {}

  setState(state: TranscriptState, draft: StreamDraft | undefined): void {
    if (draft !== undefined && !hasVisibleDraft(draft)) draft = undefined
    this.state = state
    this.draft = draft
  }

  /**
   * Install the one-off startup banner. It is view chrome, not a transcript
   * entry: it stays out of `TranscriptState.entries`, survives `reset()` and is
   * rendered once before every entry in this process.
   */
  setBanner(banner: StartupBannerData | undefined): void {
    if (sameBanner(this.startupBanner, banner)) return
    this.startupBanner = banner
    this.bannerCache = undefined
    this.invalidate()
  }

  setThinkingExpanded(expanded: boolean): void {
    if (this.thinkingExpanded === expanded) return
    this.thinkingExpanded = expanded
    this.invalidate()
  }

  get isThinkingExpanded(): boolean {
    return this.thinkingExpanded
  }

  setToolsExpanded(expanded: boolean): void {
    if (this.toolsExpanded === expanded) return
    this.toolsExpanded = expanded
    this.invalidate()
  }

  get isToolsExpanded(): boolean {
    return this.toolsExpanded
  }

  get renderStats(): TranscriptRenderStats {
    return this.stats
  }

  invalidate(): void {
    this.blocks = []
    this.flat = []
    this.blockEnds = []
    this.blockCache = new WeakMap()
    this.layoutWidth = -1
  }

  reset(): void {
    this.markdownCache.clear()
    this.invalidate()
  }

  render(width: number): readonly string[] {
    if (width <= 0) return ['']
    if (
      width !== this.layoutWidth ||
      this.thinkingExpanded !== this.layoutThinking ||
      this.toolsExpanded !== this.layoutTools
    ) {
      this.invalidate()
      this.layoutWidth = width
      this.layoutThinking = this.thinkingExpanded
      this.layoutTools = this.toolsExpanded
    }

    const banner = this.bannerLines(width)

    const entries = this.state?.entries ?? []
    const hasDraft = this.draft !== undefined
    if (this.sourcesEntries !== entries || this.sourcesHasDraft !== hasDraft) {
      this.sources = hasDraft ? [...entries, DRAFT_SOURCE] : entries
      this.sourcesEntries = entries
      this.sourcesHasDraft = hasDraft
    }
    const sources = this.sources

    const now = this.now()
    const bucket = Math.floor(now / TIME_BUCKET_MS)
    // An empty transcript is still a complete frame: seed it with the banner
    // and return. The append path below only runs once an entry exists, so the
    // banner has exactly one writer per path.
    if (sources.length === 0) {
      this.blocks.length = 0
      this.blockEnds.length = 0
      this.flat = banner.length === 0 ? [] : [...banner]
      this.lastBucket = bucket
      this.stats = { blocks: 0, renderedBlocks: 0, reusedBlocks: 0 }
      return this.flat
    }

    let first = 0
    const limit = Math.min(this.blocks.length, sources.length)
    while (first < limit) {
      const block = this.blocks[first]
      const source = sources[first]
      if (block === undefined || block.source !== source) break
      if (source === DRAFT_SOURCE && !this.draftMatches()) break
      first += 1
    }
    if (first === this.blocks.length && sources.length === this.blocks.length) {
      if (bucket === this.lastBucket) {
        this.stats = { blocks: sources.length, renderedBlocks: 0, reusedBlocks: sources.length }
        return this.flat
      }
      const running = this.blocks.findIndex(
        (block) => block.source !== DRAFT_SOURCE && block.source.kind === 'tool' && block.source.tool.status === 'running',
      )
      if (running < 0) {
        this.lastBucket = bucket
        this.stats = { blocks: sources.length, renderedBlocks: 0, reusedBlocks: sources.length }
        return this.flat
      }
      first = running
    }
    this.lastBucket = bucket

    const prefixEnd = first === 0 ? 0 : (this.blockEnds[first - 1] ?? 0)
    this.blocks.length = first
    this.blockEnds.length = first
    this.flat.length = prefixEnd
    // A full rebuild starts the flat buffer with the banner, so the retained
    // prefix and the freshly rendered blocks share one coordinate space.
    if (first === 0 && banner.length > 0) this.flat.push(...banner)

    let renderedBlocks = 0
    for (let index = first; index < sources.length; index += 1) {
      const source = sources[index]
      const lines =
        source === DRAFT_SOURCE
          ? this.renderDraft(width, bucket)
          : this.renderEntry(source, width, bucket)
      renderedBlocks += 1
      if (lines.length > 0 && this.flat.length > 0 && !noSeparatorBefore(source)) this.flat.push('')
      this.flat.push(...lines)
      this.blocks.push({ source, lines })
      this.blockEnds.push(this.flat.length)
    }

    if (this.markdownCache.size > MAX_MARKDOWN_CACHE) {
      for (const key of this.markdownCache.keys()) {
        if (this.markdownCache.size <= MAX_MARKDOWN_CACHE) break
        this.markdownCache.delete(key)
      }
    }
    this.stats = {
      blocks: sources.length,
      renderedBlocks,
      reusedBlocks: first,
    }
    return this.flat
  }

  private bannerLines(width: number): readonly string[] {
    if (this.startupBanner === undefined) return []
    const cached = this.bannerCache
    if (cached !== undefined && cached.width === width) return cached.lines
    const lines = sanitizeLines(renderStartupBanner(this.startupBanner, width, this.i18n, this.theme))
    this.bannerCache = { width, lines }
    return lines
  }

  private renderEntry(entry: TranscriptEntry, width: number, bucket: number): readonly string[] {
    const cacheable = entry.kind !== 'tool' || entry.tool.status !== 'running'
    const cached = this.blockCache.get(entry)
    if (
      cached !== undefined &&
      cached.width === width &&
      cached.thinking === this.thinkingExpanded &&
      cached.tools === this.toolsExpanded
    ) {
      if (cacheable || cached.bucket === bucket) return cached.lines
    }

    let lines: readonly string[]
    if (entry.kind === 'user') {
      lines = renderUserEntry(entry, width, this.theme, this.markdownCache, this.images)
    } else if (entry.kind === 'assistant') {
      lines = renderAssistantBlock({
        key: entry.key,
        text: entry.text,
        thinking: entry.thinking,
        interrupted: entry.interrupted,
        width,
        i18n: this.i18n,
        theme: this.theme,
        thinkingExpanded: this.thinkingExpanded,
        cache: this.markdownCache,
      })
    } else if (entry.kind === 'tool') {
      lines = renderToolCard(entry.tool, width, this.i18n, this.theme, this.now(), this.toolsExpanded, 0, this.images)
    } else if (entry.kind === 'turn') {
      lines = renderTurnEntry(entry, width, this.i18n, this.theme)
    } else {
      lines = renderNoticeEntry(entry, width, this.i18n, this.theme)
    }
    // Never let a block emit cursor-moving bytes: a stray newline or escape
    // writes into the rows below, which the frame diff skips when unchanged.
    const safe = sanitizeLines(lines)
    this.blockCache.set(entry, {
      width,
      thinking: this.thinkingExpanded,
      tools: this.toolsExpanded,
      bucket,
      lines: safe,
    })
    return safe
  }

  private renderDraft(width: number, bucket: number): readonly string[] {
    const draft = this.draft
    if (draft === undefined) return []
    const cached = this.draftBlock
    if (
      cached !== undefined &&
      cached.width === width &&
      cached.thinking === this.thinkingExpanded &&
      cached.bucket === bucket &&
      this.draftCacheKey === `${draft.text}\u0000${draft.thinking}`
    ) {
      return cached.lines
    }
    const lines = renderAssistantBlock({
      key: '__draft__',
      text: draft.text,
      thinking: draft.thinking,
      interrupted: false,
      width,
      i18n: this.i18n,
      theme: this.theme,
      thinkingExpanded: this.thinkingExpanded,
      cache: this.markdownCache,
    })
    this.draftCacheKey = `${draft.text}\u0000${draft.thinking}`
    const safe = sanitizeLines(lines)
    this.draftBlock = { width, thinking: this.thinkingExpanded, tools: this.toolsExpanded, bucket, lines: safe }
    return safe
  }

  private draftCacheKey = ''

  private draftMatches(): boolean {
    return this.draftBlock !== undefined && this.draftCacheKey === `${this.draft?.text ?? ''}\u0000${this.draft?.thinking ?? ''}`
  }
}
