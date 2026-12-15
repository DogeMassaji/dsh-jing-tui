import { truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { StepsViewSetting } from '../dsh/defaults.js'
import type { I18n } from '../i18n/index.js'
import type { StreamDraft } from '../dsh/stream-draft.js'
import { hasVisibleDraft } from '../dsh/stream-draft.js'
import type { TranscriptEntry, TranscriptState } from '../dsh/types.js'
import {
  renderAssistantBlockDetailed,
  renderNoticeEntry,
  renderStepSummary,
  renderTurnDivider,
  renderTurnEntry,
  renderUserEntry,
  type CachedMarkdown,
} from './message-view.js'
import type { ImageBlockRenderer } from './image-render.js'
import { SPINNER_FRAME_MS, renderToolCard, spinnerFrame } from './tool-card-view.js'
import { sanitizeLines } from './sanitize.js'
import { renderStartupBanner, type StartupBannerData } from './startup-banner.js'
import { buildStepPlan, type StepPlan } from './step-view.js'
import type { Theme } from './theme.js'

interface CachedBlock {
  width: number
  thinking: boolean
  tools: boolean
  /** Coarse time bucket for running tool cards / streaming thinking. */
  bucket: number
  lines: readonly string[]
  thinkingOffset?: number
  textOffset?: number
}

interface RenderedBlock {
  source: TranscriptEntry | 'draft'
  lines: readonly string[]
  /** Line index in `flat` where this block starts (includes its turn divider). */
  start: number
  thinkingOffset?: number
  textOffset?: number
}

/** A tree jump target: one entry, optionally the thinking/text part of it. */
export interface TranscriptTarget {
  entryKey: string
  part?: 'thinking' | 'text'
}

/** Render counters used by the performance tests. */
export interface TranscriptRenderStats {
  blocks: number
  renderedBlocks: number
  reusedBlocks: number
}

const DRAFT_SOURCE = 'draft' as const
const MAX_MARKDOWN_CACHE = 512
const EMPTY_PLAN: StepPlan = {
  hiddenTools: new Set(),
  hiddenThinking: new Set(),
  summaries: new Map(),
  assistantContinuations: new Set(),
  signature: 'empty',
}

function renderAssistantLabel(i18n: I18n, theme: Theme, width: number): string {
  const line = ` ${theme.assistantLabel(` ${i18n.t('transcript.assistantLabel')} `)}`
  return truncateToWidth(line, Math.max(1, width), '…')
}

/** Numeric local calendar day, used to expire same-day-only clocks at midnight. */
function localDayKey(timestamp: number): number {
  const date = new Date(timestamp)
  return date.getFullYear() * 10_000 + (date.getMonth() + 1) * 100 + date.getDate()
}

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
 *
 * Step visibility is a pure plan (`buildStepPlan`): when its signature changes,
 * the block cache is dropped because a settled turn can hide previously visible
 * tool/thinking blocks.
 */
export class TranscriptView implements Component {
  private state: TranscriptState | undefined
  private draft: StreamDraft | undefined
  private thinkingExpanded = false
  private toolsExpanded = false
  private stepsView: StepsViewSetting = 'afterTurn'
  private readonly revealedTurns = new Set<number>()
  private readonly revealedTools = new Set<string>()
  private readonly revealedThinking = new Set<string>()
  private planCache:
    | { state: TranscriptState | undefined; stepsView: StepsViewSetting; revealKey: string; plan: StepPlan }
    | undefined
  private planSignature = ''
  private previousPlan: StepPlan | undefined
  private firstEntryTurn = new Map<string, number>()
  private firstUserTurn = new Map<string, number>()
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
  private lastDay: number | undefined
  private sources: ReadonlyArray<TranscriptEntry | typeof DRAFT_SOURCE> = []
  private sourcesEntries: readonly TranscriptEntry[] | undefined
  private sourcesHasDraft = false
  private stats: TranscriptRenderStats = { blocks: 0, renderedBlocks: 0, reusedBlocks: 0 }
  private draftCacheKey = ''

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
    this.revealedThinking.clear()
    this.invalidate()
  }

  get isThinkingExpanded(): boolean {
    return this.thinkingExpanded
  }

  setToolsExpanded(expanded: boolean): void {
    if (this.toolsExpanded === expanded) return
    this.toolsExpanded = expanded
    this.revealedTools.clear()
    this.invalidate()
  }

  get isToolsExpanded(): boolean {
    return this.toolsExpanded
  }

  setStepsView(view: StepsViewSetting): void {
    if (this.stepsView === view) return
    this.stepsView = view
    this.revealedTurns.clear()
    this.planCache = undefined
    this.invalidate()
  }

  get currentStepsView(): StepsViewSetting {
    return this.stepsView
  }

  /** Toggle the newest settled turn that has at least one step. */
  toggleLatestSteps(): boolean {
    if (this.state?.turnOpen === true) return false
    const plan = this.stepPlan()
    const latest = [...plan.summaries.values()].find((summary) => summary.latest)
    if (latest === undefined) return false
    if (this.revealedTurns.has(latest.turn)) this.revealedTurns.delete(latest.turn)
    else this.revealedTurns.add(latest.turn)
    this.planCache = undefined
    this.invalidate()
    return true
  }

  /**
   * Reveal one target without changing persisted view settings. A tool or
   * thinking step also opens its turn's step group; the caller still needs to
   * render and ask for `lineOf`.
   */
  reveal(target: TranscriptTarget): boolean {
    const entry = this.state?.entries.find((candidate) => candidate.key === target.entryKey)
    if (entry === undefined) return false
    let changed = false
    if (target.part === 'thinking') {
      this.revealedThinking.add(entry.key)
      changed = true
    }
    if (entry.kind === 'tool') {
      this.revealedTools.add(entry.key)
      changed = true
    }
    // Only a tool card or a thinking block is a step; user/assistant text and
    // notices are already visible and must not open their turn's step group.
    if (entry.kind === 'tool' || target.part === 'thinking') {
      const turn = this.state?.turnIndexByKey.get(entry.key)
      if (turn !== undefined) this.revealedTurns.add(turn)
      changed = true
    }
    if (changed) {
      this.planCache = undefined
      this.invalidate()
    }
    return true
  }

  /** Resolve a target to a 0-based line in the last rendered flat buffer. */
  lineOf(target: TranscriptTarget): number | undefined {
    const block = this.blocks.find(
      (candidate) => candidate.source !== DRAFT_SOURCE && candidate.source.key === target.entryKey,
    )
    if (block === undefined) return undefined
    if (target.part === 'thinking' && block.thinkingOffset !== undefined) return block.start + block.thinkingOffset
    if (target.part === 'text' && block.textOffset !== undefined) return block.start + block.textOffset
    return block.start
  }

  get renderStats(): TranscriptRenderStats {
    return this.stats
  }

  /** True while a spinner or streaming-thinking frame still needs repainting. */
  get needsAnimationTick(): boolean {
    if (this.draftThinkingRunning()) return true
    return this.state?.entries.some(
      (entry) => entry.kind === 'tool' && entry.tool.status === 'running',
    ) ?? false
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
    this.revealedTurns.clear()
    this.revealedTools.clear()
    this.revealedThinking.clear()
    this.planCache = undefined
    this.planSignature = ''
    this.previousPlan = undefined
    this.firstEntryTurn.clear()
    this.firstUserTurn.clear()
    this.invalidate()
  }

  render(width: number): readonly string[] {
    if (width <= 0) return ['']
    const now = this.now()
    const day = localDayKey(now)
    // User headers show only the clock on the current day; a date rollover
    // therefore invalidates every cached user block once.
    if (day !== this.lastDay) {
      this.lastDay = day
      this.invalidate()
    }
    const plan = this.stepPlan()
    if (plan.signature !== this.planSignature) {
      const dirtyTurn = this.changedTurn(this.previousPlan, plan)
      this.planSignature = plan.signature
      this.previousPlan = plan
      if (dirtyTurn === undefined) this.invalidate()
      else this.invalidateFromTurn(dirtyTurn)
    }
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
      this.rebuildFirstEntryTurns()
    }
    const sources = this.sources

    const bucket = Math.floor(now / SPINNER_FRAME_MS)
    const frame = spinnerFrame(now)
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
      const draftAnimating = this.draftThinkingRunning()
      if (running < 0 && !draftAnimating) {
        this.lastBucket = bucket
        this.stats = { blocks: sources.length, renderedBlocks: 0, reusedBlocks: sources.length }
        return this.flat
      }
      first = running >= 0 ? running : sources.length - 1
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
      const block =
        source === DRAFT_SOURCE
          ? this.renderDraft(width, bucket, frame)
          : this.renderEntry(source, width, now, bucket, frame, plan)
      renderedBlocks += 1
      const separator = block.lines.length > 0 && this.flat.length > 0
      if (separator) this.flat.push('')
      const start = this.flat.length
      this.flat.push(...block.lines)
      this.blocks.push({ ...block, start })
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

  private rebuildFirstEntryTurns(): void {
    this.firstEntryTurn.clear()
    this.firstUserTurn.clear()
    const seen = new Set<number>()
    const seenUserTurns = new Set<number>()
    for (const entry of this.state?.entries ?? []) {
      const turn = this.state?.turnIndexByKey.get(entry.key)
      if (turn === undefined) continue
      if (!seen.has(turn)) {
        seen.add(turn)
        this.firstEntryTurn.set(entry.key, turn)
      }
      // The turn summary renders under the first user prompt of its turn, even
      // when a turn/start-first sequence put a tool/assistant row above it.
      if (entry.kind === 'user' && !seenUserTurns.has(turn)) {
        seenUserTurns.add(turn)
        this.firstUserTurn.set(entry.key, turn)
      }
    }
  }

  private stepPlan(): StepPlan {
    const state = this.state
    const revealKey = [...this.revealedTurns].sort((a, b) => a - b).join(',')
    const cache = this.planCache
    if (
      cache !== undefined &&
      cache.state === state &&
      cache.stepsView === this.stepsView &&
      cache.revealKey === revealKey
    ) {
      return cache.plan
    }
    const plan = state === undefined ? EMPTY_PLAN : buildStepPlan(state, this.stepsView, this.revealedTurns)
    this.planCache = { state, stepsView: this.stepsView, revealKey, plan }
    return plan
  }

  /** Earliest turn whose visibility/summary changed between two plans. */
  private changedTurn(previous: StepPlan | undefined, next: StepPlan): number | undefined {
    if (previous === undefined) return undefined
    const turns = new Set<number>()
    for (const summary of previous.summaries.values()) {
      const after = next.summaries.get(summary.turn)
      if (after === undefined || after.count !== summary.count || after.expanded !== summary.expanded || after.latest !== summary.latest) {
        turns.add(summary.turn)
      }
    }
    for (const summary of next.summaries.values()) {
      if (!previous.summaries.has(summary.turn)) turns.add(summary.turn)
    }
    const state = this.state
    if (state === undefined) return undefined
    for (const key of previous.hiddenTools) {
      if (!next.hiddenTools.has(key)) {
        const turn = state.turnIndexByKey.get(key)
        if (turn !== undefined) turns.add(turn)
      }
    }
    for (const key of next.hiddenTools) {
      if (!previous.hiddenTools.has(key)) {
        const turn = state.turnIndexByKey.get(key)
        if (turn !== undefined) turns.add(turn)
      }
    }
    for (const key of previous.hiddenThinking) {
      if (!next.hiddenThinking.has(key)) {
        const turn = state.turnIndexByKey.get(key)
        if (turn !== undefined) turns.add(turn)
      }
    }
    for (const key of next.hiddenThinking) {
      if (!previous.hiddenThinking.has(key)) {
        const turn = state.turnIndexByKey.get(key)
        if (turn !== undefined) turns.add(turn)
      }
    }
    if (turns.size === 0) return undefined
    return Math.min(...turns)
  }

  /** Drop rendered blocks from `turn` onward while keeping the earlier prefix. */
  private invalidateFromTurn(turn: number): void {
    const state = this.state
    let first = this.blocks.length
    for (let index = 0; index < this.blocks.length; index += 1) {
      const block = this.blocks[index]
      if (block === undefined) continue
      if (block.source === DRAFT_SOURCE) {
        first = index
        break
      }
      const entryTurn = state?.turnIndexByKey.get(block.source.key)
      if (entryTurn !== undefined && entryTurn >= turn) {
        first = index
        break
      }
    }
    if (first <= 0) {
      this.invalidate()
      return
    }
    const prefixEnd = this.blockEnds[first - 1] ?? 0
    this.blocks.length = first
    this.blockEnds.length = first
    this.flat.length = prefixEnd
    // Prefix lines stay; a fresh cache forces only the rebuilt suffix to render.
    this.blockCache = new WeakMap()
  }

  private bannerLines(width: number): readonly string[] {
    if (this.startupBanner === undefined) return []
    const cached = this.bannerCache
    if (cached !== undefined && cached.width === width) return cached.lines
    const lines = sanitizeLines(renderStartupBanner(this.startupBanner, width, this.i18n, this.theme))
    this.bannerCache = { width, lines }
    return lines
  }

  private renderEntry(
    entry: TranscriptEntry,
    width: number,
    now: number,
    bucket: number,
    frame: string,
    plan: StepPlan,
  ): Omit<RenderedBlock, 'start'> {
    const turn = this.state?.turnIndexByKey.get(entry.key)
    const divider = turn !== undefined && this.firstEntryTurn.has(entry.key)
      ? renderTurnDivider(turn, width, this.i18n, this.theme)
      : []

    if (entry.kind === 'tool' && plan.hiddenTools.has(entry.key)) {
      return { source: entry, lines: sanitizeLines(divider) }
    }
    const showThinking = entry.kind !== 'assistant' || !plan.hiddenThinking.has(entry.key)

    const cacheable = entry.kind !== 'tool' || entry.tool.status !== 'running'
    const cached = this.blockCache.get(entry)
    if (
      cached !== undefined &&
      cached.width === width &&
      cached.thinking === this.thinkingExpanded &&
      cached.tools === this.toolsExpanded
    ) {
      if (cacheable || cached.bucket === bucket) {
        return {
          source: entry,
          lines: cached.lines,
          ...(cached.thinkingOffset === undefined ? {} : { thinkingOffset: cached.thinkingOffset }),
          ...(cached.textOffset === undefined ? {} : { textOffset: cached.textOffset }),
        }
      }
    }

    let lines: readonly string[] = []
    let thinkingOffset: number | undefined
    let textOffset: number | undefined
    if (entry.kind === 'user') {
      const summary = turn !== undefined && this.firstUserTurn.get(entry.key) === turn
        ? plan.summaries.get(turn)
        : undefined
      const summaryLines = summary === undefined
        ? []
        : renderStepSummary({
            count: summary.count,
            expanded: summary.expanded,
            hint: summary.latest,
            width,
            i18n: this.i18n,
            theme: this.theme,
          })
      lines = [
        ...divider,
        ...renderUserEntry(entry, width, this.theme, this.markdownCache, now, this.images, this.i18n),
        ...(summaryLines.length === 0 ? [] : ['', ...summaryLines]),
      ]
    } else if (entry.kind === 'assistant') {
      const detailed = renderAssistantBlockDetailed({
        key: entry.key,
        text: entry.text,
        thinking: entry.thinking,
        interrupted: entry.interrupted,
        width,
        i18n: this.i18n,
        theme: this.theme,
        thinkingExpanded: this.thinkingExpanded || this.revealedThinking.has(entry.key),
        cache: this.markdownCache,
        showThinking,
      })
      const labelText = !plan.assistantContinuations.has(entry.key)
      const insertLabel = detailed.textOffset !== undefined && labelText
      const labelLines = insertLabel ? [renderAssistantLabel(this.i18n, this.theme, width)] : []
      const thinkingHeight = divider.length
      const textShift = divider.length + (insertLabel ? 1 : 0)
      thinkingOffset = detailed.thinkingOffset === undefined ? undefined : detailed.thinkingOffset + thinkingHeight
      textOffset = detailed.textOffset === undefined ? undefined : detailed.textOffset + textShift
      if (insertLabel && detailed.textOffset !== undefined) {
        lines = [
          ...divider,
          ...detailed.lines.slice(0, detailed.textOffset),
          ...labelLines,
          ...detailed.lines.slice(detailed.textOffset),
        ]
      } else {
        lines = [...divider, ...detailed.lines]
      }
    } else if (entry.kind === 'tool') {
      const toolLines = renderToolCard(
        entry.tool,
        width,
        this.i18n,
        this.theme,
        now,
        this.toolsExpanded || this.revealedTools.has(entry.key),
        0,
        this.images,
        frame,
      )
      lines = [...divider, ...toolLines]
    } else if (entry.kind === 'turn') {
      lines = [...divider, ...renderTurnEntry(entry, width, this.i18n, this.theme, now)]
    } else {
      lines = [...divider, ...renderNoticeEntry(entry, width, this.i18n, this.theme)]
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
      ...(thinkingOffset === undefined ? {} : { thinkingOffset }),
      ...(textOffset === undefined ? {} : { textOffset }),
    })
    return {
      source: entry,
      lines: safe,
      ...(thinkingOffset === undefined ? {} : { thinkingOffset }),
      ...(textOffset === undefined ? {} : { textOffset }),
    }
  }

  private draftThinkingRunning(): boolean {
    const draft = this.draft
    return draft !== undefined && draft.thinking.trim() !== '' && draft.text.trim() === ''
  }

  private renderDraft(width: number, bucket: number, frame: string): Omit<RenderedBlock, 'start'> {
    const draft = this.draft
    if (draft === undefined) return { source: DRAFT_SOURCE, lines: [] }
    const cached = this.draftBlock
    if (
      cached !== undefined &&
      cached.width === width &&
      cached.thinking === this.thinkingExpanded &&
      cached.bucket === bucket &&
      this.draftCacheKey === `${draft.text}\u0000${draft.thinking}`
    ) {
      return { source: DRAFT_SOURCE, lines: cached.lines }
    }
    const detailed = renderAssistantBlockDetailed({
      key: '__draft__',
      text: draft.text,
      thinking: draft.thinking,
      interrupted: false,
      width,
      i18n: this.i18n,
      theme: this.theme,
      thinkingExpanded: this.thinkingExpanded,
      cache: this.markdownCache,
      thinkingRunning: this.draftThinkingRunning(),
      thinkingFrame: frame,
    })
    this.draftCacheKey = `${draft.text}\u0000${draft.thinking}`
    const labelLines =
      detailed.textOffset !== undefined ? [renderAssistantLabel(this.i18n, this.theme, width)] : []
    const safe = sanitizeLines(
      detailed.textOffset === undefined
        ? detailed.lines
        : [
            ...detailed.lines.slice(0, detailed.textOffset),
            ...labelLines,
            ...detailed.lines.slice(detailed.textOffset),
          ],
    )
    this.draftBlock = {
      width,
      thinking: this.thinkingExpanded,
      tools: this.toolsExpanded,
      bucket,
      lines: safe,
    }
    return { source: DRAFT_SOURCE, lines: safe }
  }

  private draftMatches(): boolean {
    return this.draftBlock !== undefined && this.draftCacheKey === `${this.draft?.text ?? ''}\u0000${this.draft?.thinking ?? ''}`
  }
}
