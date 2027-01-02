import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
} from '@earendil-works/pi-tui'
import type { StepsViewSetting } from '../core/preferences/settings.js'
import type { StreamDraft } from '../core/transcript/stream-draft.js'
import { hasVisibleDraft } from '../core/transcript/stream-draft.js'
import type { TranscriptEntry, TranscriptState } from '../core/transcript/types.js'
import type { Scheduler, ScheduledTimer } from '../core/ports/scheduler.js'
import { type ImageLineCodec, sanitizeLine } from '../core/text/sanitize.js'
import { fallbackScheduler } from './runtime-defaults.js'
import type { I18n } from '../i18n/index.js'
import { formatMessageTime } from './format.js'
import type { ImageBlockRenderer } from './image-render.js'
import {
  type CachedMarkdown,
  type CopyButtonSpan,
  renderAssistantBlockDetailed,
  renderCopyButton,
  renderNoticeEntry,
  renderStepSummary,
  renderTurnDivider,
  renderTurnEntry,
  renderUserEntryDetailed,
} from './message-view.js'
import type { AssistantCodeBlock, AssistantCodeHintSelection } from './assistant-code-blocks.js'
import { renderStartupBanner, type StartupBannerData } from './startup-banner.js'
import { buildStepPlan, type StepPlan } from '../core/transcript/step-view.js'
import type { Theme } from './theme.js'
import { renderToolCard, SPINNER_FRAME_MS, spinnerFrame } from './tool-card-view.js'
import { type PresentedFileRow, renderPresentedBlock, renderTodoBlock } from './transcript-extras-view.js'
import { renderSystemPromptUpdateBlock } from './system-prompt-update-view.js'
import {
  DRAFT_LABEL_ID,
  hitTestTranscriptMouse,
  type LabelCopyPayload,
  resolveDraftLabelCopyPayload,
  resolveLabelCopyPayload,
  type TranscriptHitRegion,
} from '../core/transcript/copy.js'

export type CopyButtonMode = 'always' | 'hover'

export const COPY_HOVER_KEEP_MS = 2_000

export interface TranscriptViewOptions {
  /** `always` keeps `[copy]` visible; `hover` reveals it only over the matching text. */
  copyButtonMode?: CopyButtonMode
  /** Live image-line marker codec injected by the composition root. */
  imageLineCodec?: ImageLineCodec
  /** How long `[copy]` stays after the pointer leaves the text; defaults to 2000 ms. */
  copyHoverKeepMs?: number
  /** Repaint hook used when the delayed hover clear fires. */
  onHoverChange?: () => void
  /** Notified when temporary expand/fold overlay state changes. */
  onExpandChange?: () => void
  /** Home directory used to shorten displayed delivery paths. */
  home?: string
  /** Called when a presented file row is clicked, with its full absolute path. */
  onCopyPath?: (path: string) => void
  /** Called when an assistant fenced code block is clicked, with its sanitised code text. */
  onCopyCode?: (text: string) => void
  /** Timer source for hover cleanup; defaults to the system scheduler. */
  scheduler?: Scheduler
}

/** Column span of a copy button within its row. */
interface CopyButtonBox extends CopyButtonSpan {
  /** Row offset relative to the block's lines. */
  offset: number
}

interface CachedBlock {
  width: number
  /** Effective expansion state for this block (override > global, or forced fold). */
  thinking: boolean
  tools: boolean
  /** True while fold mode forces the live step title-only (hides toggle hints). */
  forced: boolean
  showThinking: boolean
  /** Whether the label row currently paints `[copy]`. */
  copyShown: boolean
  /** Whether the Presented header currently paints `[click below to copy]`. */
  presentedHintShown: boolean
  /** Code-block hint state key: `all`, the hovered block index, or `none`. */
  codeHintsKey: string
  /** Completed-turn clock shown after the Assistant label, when this entry owns it. */
  labelTime?: number
  /** Plan-dependent inputs such as the step summary or label grouping. */
  planKey: string
  /** Coarse time bucket for running tool cards / streaming thinking. */
  bucket: number
  lines: readonly string[]
  thinkingOffset?: number
  textOffset?: number
  stepSummaryOffset?: number
  stepFooterOffset?: number
  toolTitleOffset?: number
  todoHeaderOffset?: number
  systemPromptHeaderOffset?: number
  presentedRows?: readonly PresentedFileRow[]
  codeBlocks?: readonly AssistantCodeBlock[]
  copyButton?: CopyButtonBox
  /** Label row offset used to map hover ranges to their copy label. */
  labelOffset?: number
}

type DraftCachedBlock = Omit<CachedBlock, 'tools'>

interface RenderedBlock {
  source: TranscriptEntry | typeof DRAFT_LABEL_ID
  lines: readonly string[]
  /** Line index in `flat` where this block starts (includes its turn divider). */
  start: number
  thinkingOffset?: number
  textOffset?: number
  stepSummaryOffset?: number
  stepFooterOffset?: number
  toolTitleOffset?: number
  todoHeaderOffset?: number
  systemPromptHeaderOffset?: number
  presentedRows?: readonly PresentedFileRow[]
  codeBlocks?: readonly AssistantCodeBlock[]
  copyButton?: CopyButtonBox
  labelOffset?: number
  /** True when this block reused cached lines instead of rendering fresh. */
  reused?: boolean
}

interface TranscriptHoverRegion {
  startY: number
  endY: number
  labelId: string
}

interface TranscriptAuxHoverTarget {
  id: string
  entryKey: string
  kind: 'code' | 'presented'
  index: number
}

interface TranscriptAuxHoverRegion {
  startY: number
  endY: number
  target: TranscriptAuxHoverTarget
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

const DRAFT_SOURCE = DRAFT_LABEL_ID
const MAX_MARKDOWN_CACHE = 512
const EMPTY_CODE_HINTS: ReadonlySet<number> = new Set()
const EMPTY_PLAN: StepPlan = {
  hiddenTools: new Set(),
  hiddenThinking: new Set(),
  summaries: new Map(),
  assistantContinuations: new Set(),
  signature: 'empty',
}

function renderAssistantLabel(
  i18n: I18n,
  theme: Theme,
  width: number,
  showCopy = true,
  time = '',
): { line: string; copyButton?: CopyButtonSpan } {
  const badge = ` ${theme.assistantLabel(` ${i18n.t('transcript.assistantLabel')} `)}`
  const timePart = time === '' ? '' : ` ${theme.muted(time)}`
  if (!showCopy) {
    return { line: truncateToWidth(`${badge}${timePart}`, Math.max(1, width), '…') }
  }
  const button = renderCopyButton(i18n, theme)
  const prefixWidth = visibleWidth(badge)
  const buttonGap = time === '' ? 0 : 1
  if (width < prefixWidth + buttonGap + button.width) {
    return { line: truncateToWidth(`${badge}${timePart}`, Math.max(1, width), '…') }
  }
  let shownTime = timePart
  if (time !== '') {
    const timeBudget = width - prefixWidth - buttonGap - button.width
    if (visibleWidth(timePart) > timeBudget) {
      shownTime = timeBudget > 0 ? truncateToWidth(timePart, timeBudget, '…') : ''
    }
  }
  const beforeButton = time === '' ? badge : `${badge}${shownTime}${shownTime === '' ? '' : ' '}`
  const start = visibleWidth(beforeButton)
  const end = start + button.width
  return { line: `${beforeButton}${button.text}`, copyButton: { start, end } }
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
  private readonly thinkingOverrides = new Map<string, boolean>()
  private readonly toolOverrides = new Map<string, boolean>()
  private planCache:
    | {
        state: TranscriptState | undefined
        stepsView: StepsViewSetting
        revealKey: string
        draftVisible: boolean
        plan: StepPlan
      }
    | undefined
  private planSignature = ''
  private previousPlan: StepPlan | undefined
  private firstEntryTurn = new Map<string, number>()
  /** Entry that renders the top step-summary row: first user prompt, else the turn's first entry. */
  private firstSummaryTurn = new Map<string, number>()
  private startupBanner: StartupBannerData | undefined
  private bannerCache: { width: number; lines: readonly string[] } | undefined
  private readonly markdownCache = new Map<string, CachedMarkdown>()
  private blockCache = new WeakMap<TranscriptEntry, CachedBlock>()
  private draftBlock: DraftCachedBlock | undefined
  private blocks: RenderedBlock[] = []
  private flat: string[] = []
  private blockEnds: number[] = []
  /** Indices of rendered blocks whose tool is still running (animated per bucket). */
  private runningBlockIndices: number[] = []
  private layoutWidth = -1
  private layoutThinking = false
  private layoutTools = false
  private lastBucket = -1
  private lastDay: number | undefined
  private sources: ReadonlyArray<TranscriptEntry | typeof DRAFT_LABEL_ID> = []
  private sourcesEntries: readonly TranscriptEntry[] | undefined
  private sourcesHasDraft = false
  private stats: TranscriptRenderStats = { blocks: 0, renderedBlocks: 0, reusedBlocks: 0 }
  private draftCacheKey = ''
  private hitWidth = 0
  /** Hit regions from the last rendered frame; consecutive clicks before a repaint still resolve. */
  private renderedHitRegions: TranscriptHitRegion[] = []
  private readonly copyButtonMode: CopyButtonMode
  private readonly copyHoverKeepMs: number
  private readonly onHoverChange: (() => void) | undefined
  private readonly onExpandChange: (() => void) | undefined
  private readonly home: string | undefined
  private readonly onCopyPath: ((path: string) => void) | undefined
  private readonly onCopyCode: ((text: string) => void) | undefined
  private readonly scheduler: Scheduler
  private readonly imageLineCodec: ImageLineCodec | undefined
  private readonly collapsedTodoKeys = new Set<string>()
  private readonly expandedSystemPromptKeys = new Set<string>()
  private hoveredLabelId: string | undefined
  private hoveredAux: TranscriptAuxHoverTarget | undefined
  private hoverClearTimer: ScheduledTimer | undefined
  private readonly pendingHoverEntries = new Set<string>()
  private renderedHoverRegions: TranscriptHoverRegion[] = []
  private renderedAuxHoverRegions: TranscriptAuxHoverRegion[] = []
  private assistantLabelCache:
    | {
        state: TranscriptState | undefined
        signature: string
        map: ReadonlyMap<string, string>
        times: ReadonlyMap<string, number>
      }
    | undefined
  private previousLabelTimes: ReadonlyMap<string, number> = new Map()

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    private readonly now: () => number = Date.now,
    private readonly images?: ImageBlockRenderer,
    private readonly onCopyLabel?: (payload: LabelCopyPayload) => void,
    options: TranscriptViewOptions = {},
  ) {
    this.copyButtonMode = options.copyButtonMode ?? 'always'
    this.copyHoverKeepMs = Math.max(0, options.copyHoverKeepMs ?? COPY_HOVER_KEEP_MS)
    this.onHoverChange = options.onHoverChange
    this.onExpandChange = options.onExpandChange
    this.home = options.home
    this.onCopyPath = options.onCopyPath
    this.onCopyCode = options.onCopyCode
    this.scheduler = options.scheduler ?? fallbackScheduler
    this.imageLineCodec = options.imageLineCodec
  }

  private sanitizeLines(lines: readonly string[]): string[] {
    return this.imageLineCodec === undefined ? lines.map(sanitizeLine) : this.imageLineCodec.sanitizeLines(lines)
  }

  setState(state: TranscriptState, draft: StreamDraft | undefined): void {
    if (draft !== undefined && !hasVisibleDraft(draft)) draft = undefined
    const previous = this.draft
    const previousKey =
      previous === undefined ? undefined : `${previous.attemptId}\u0000${previous.turn}\u0000${previous.step}`
    const nextKey = draft === undefined ? undefined : `${draft.attemptId}\u0000${draft.turn}\u0000${draft.step}`
    if (previousKey !== nextKey) {
      for (const key of [...this.thinkingOverrides.keys()]) {
        if (this.isDraftKey(key)) this.thinkingOverrides.delete(key)
      }
    }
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
    this.thinkingOverrides.clear()
    this.invalidate()
  }

  get isThinkingExpanded(): boolean {
    return this.thinkingExpanded
  }

  setToolsExpanded(expanded: boolean): void {
    if (this.toolsExpanded === expanded) return
    this.toolsExpanded = expanded
    this.toolOverrides.clear()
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
    return this.toggleTurnSteps(latest.turn)
  }

  /** Toggle a settled turn's step group (any turn, not only the latest). */
  toggleTurnSteps(turn: number): boolean {
    if (!this.stepPlan().summaries.has(turn)) return false
    if (this.revealedTurns.has(turn)) this.revealedTurns.delete(turn)
    else this.revealedTurns.add(turn)
    this.planCache = undefined
    this.onExpandChange?.()
    return true
  }

  /** Toggle one thinking block's temporary override. Returns false when fold mode forces it collapsed. */
  toggleThinkingEntry(entryKey: string): boolean {
    const key = entryKey === DRAFT_SOURCE ? this.draftOverrideKey() : entryKey
    if (this.isForcedCollapsed(key)) return false
    this.thinkingOverrides.set(key, !this.effectiveThinkingExpanded(key))
    this.invalidateFromEntry(key)
    this.onExpandChange?.()
    return true
  }

  /** Toggle one tool card's temporary override. Returns false when fold mode forces it collapsed. */
  toggleToolEntry(entryKey: string): boolean {
    if (this.isForcedCollapsed(entryKey)) return false
    this.toolOverrides.set(entryKey, !this.effectiveToolsExpanded(entryKey))
    this.invalidateFromEntry(entryKey)
    this.onExpandChange?.()
    return true
  }

  /** Collapse every displayed todo block, or expand them all when already collapsed. */
  toggleTodo(): boolean {
    const todoEntries = (this.state?.entries ?? []).filter(
      (entry): entry is Extract<TranscriptEntry, { kind: 'todo' }> => entry.kind === 'todo',
    )
    if (todoEntries.length === 0) return false
    const allCollapsed = todoEntries.every((entry) => this.collapsedTodoKeys.has(entry.key))
    for (const entry of todoEntries) {
      if (allCollapsed) this.collapsedTodoKeys.delete(entry.key)
      else this.collapsedTodoKeys.add(entry.key)
    }
    const first = todoEntries[0]
    if (first !== undefined) this.invalidateFromEntry(first.key)
    this.onExpandChange?.()
    return true
  }

  /** Toggle one todo block's temporary fold state. */
  toggleTodoEntry(entryKey: string): boolean {
    if (this.state?.entries.some((entry) => entry.kind === 'todo' && entry.key === entryKey) !== true) return false
    if (this.collapsedTodoKeys.has(entryKey)) this.collapsedTodoKeys.delete(entryKey)
    else this.collapsedTodoKeys.add(entryKey)
    this.invalidateFromEntry(entryKey)
    this.onExpandChange?.()
    return true
  }

  /** Toggle one system prompt update block's temporary fold state. */
  toggleSystemPromptEntry(entryKey: string): boolean {
    if (this.state?.entries.some((entry) => entry.kind === 'systemPrompt' && entry.key === entryKey) !== true) {
      return false
    }
    if (this.expandedSystemPromptKeys.has(entryKey)) this.expandedSystemPromptKeys.delete(entryKey)
    else this.expandedSystemPromptKeys.add(entryKey)
    this.invalidateFromEntry(entryKey)
    this.onExpandChange?.()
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
      this.thinkingOverrides.set(entry.key, true)
      changed = true
    }
    if (entry.kind === 'tool') {
      this.toolOverrides.set(entry.key, true)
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
      this.onExpandChange?.()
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

  /** Number of parsed Markdown components currently retained (bounded). */
  get markdownCacheSize(): number {
    return this.markdownCache.size
  }

  /** Clear transient copy-button hover (called when the pointer leaves the transcript). */
  clearHover(): boolean {
    return this.setHoverTargets(undefined, undefined)
  }

  /**
   * Handle an unmodified left click on a transcript hit target. Press, drag,
   * wheel and clicks outside the title / button regions stay unhandled so
   * pi-tui's selection, auto-scroll and wheel paths keep working. In hover mode
   * `move` updates the hovered copy label and requests a repaint only on change.
   */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === 'move') {
      if (this.copyButtonMode !== 'hover' || event.button !== 'none') return undefined
      const changed = this.setHoverTargets(this.hoveredLabelAt(event.y), this.hoveredAuxAt(event.y))
      return { handled: true, render: changed }
    }
    if (event.type !== 'click' || event.button !== 'left') return undefined
    const target = hitTestTranscriptMouse(this.renderedHitRegions, event)
    if (target === undefined) return undefined
    switch (target.kind) {
      case 'steps':
        this.toggleTurnSteps(target.turn)
        break
      case 'thinking':
        this.toggleThinkingEntry(target.entryKey)
        break
      case 'tool':
        this.toggleToolEntry(target.entryKey)
        break
      case 'copy': {
        const payload =
          target.labelKind === 'assistant' && target.labelId === DRAFT_LABEL_ID
            ? resolveDraftLabelCopyPayload(this.draft)
            : resolveLabelCopyPayload(this.state, this.stepPlan(), target.labelId, target.labelKind)
        if (payload !== undefined && payload.text.trim() !== '') this.onCopyLabel?.(payload)
        break
      }
      case 'todo':
        this.toggleTodoEntry(target.entryKey)
        break
      case 'systemPrompt':
        this.toggleSystemPromptEntry(target.entryKey)
        break
      case 'copyPath':
        if (target.path.trim() !== '') this.onCopyPath?.(target.path)
        break
      case 'copyCode':
        if (target.text.trim() !== '') this.onCopyCode?.(target.text)
        break
    }
    return { handled: true }
  }

  private buildHitRegions(): TranscriptHitRegion[] {
    const regions: TranscriptHitRegion[] = []
    const width = Math.max(1, this.hitWidth)
    for (const block of this.blocks) {
      const addCopy = (labelId: string, labelKind: 'user' | 'assistant', turn: number): void => {
        const copy = block.copyButton
        if (copy === undefined) return
        regions.push({
          y: block.start + copy.offset,
          xStart: copy.start,
          xEnd: copy.end,
          target: { kind: 'copy', labelId, labelKind, turn },
        })
      }
      if (block.codeBlocks !== undefined) {
        for (const code of block.codeBlocks) {
          for (let offset = 0; offset < code.rows; offset += 1) {
            regions.push({
              y: block.start + code.offset + offset,
              xStart: 0,
              xEnd: width,
              target: { kind: 'copyCode', text: code.text },
            })
          }
        }
      }
      if (block.source === DRAFT_SOURCE) {
        if (block.thinkingOffset !== undefined) {
          regions.push({
            y: block.start + block.thinkingOffset,
            xStart: 0,
            xEnd: width,
            target: { kind: 'thinking', entryKey: DRAFT_SOURCE },
          })
        }
        addCopy(DRAFT_LABEL_ID, 'assistant', this.draft?.turn ?? 0)
        continue
      }
      const entry = block.source
      const turn = this.state?.turnIndexByKey.get(entry.key) ?? 0
      if (block.stepSummaryOffset !== undefined && turn !== 0) {
        regions.push({
          y: block.start + block.stepSummaryOffset,
          xStart: 0,
          xEnd: width,
          target: { kind: 'steps', turn },
        })
      }
      if (entry.kind === 'turn' && block.stepFooterOffset !== undefined && turn !== 0) {
        regions.push({
          y: block.start + block.stepFooterOffset,
          xStart: 0,
          xEnd: width,
          target: { kind: 'steps', turn },
        })
      }
      if (entry.kind === 'assistant' && block.thinkingOffset !== undefined) {
        regions.push({
          y: block.start + block.thinkingOffset,
          xStart: 0,
          xEnd: width,
          target: { kind: 'thinking', entryKey: entry.key },
        })
      }
      if (entry.kind === 'tool' && block.toolTitleOffset !== undefined) {
        regions.push({
          y: block.start + block.toolTitleOffset,
          xStart: 0,
          xEnd: width,
          target: { kind: 'tool', entryKey: entry.key },
        })
      }
      if (entry.kind === 'todo' && block.todoHeaderOffset !== undefined) {
        regions.push({
          y: block.start + block.todoHeaderOffset,
          xStart: 0,
          xEnd: width,
          target: { kind: 'todo', entryKey: entry.key },
        })
      }
      if (entry.kind === 'systemPrompt' && block.systemPromptHeaderOffset !== undefined) {
        regions.push({
          y: block.start + block.systemPromptHeaderOffset,
          xStart: 0,
          xEnd: width,
          target: { kind: 'systemPrompt', entryKey: entry.key },
        })
      }
      if (entry.kind === 'presented' && block.presentedRows !== undefined) {
        for (const row of block.presentedRows) {
          regions.push({
            y: block.start + row.offset,
            xStart: 0,
            xEnd: width,
            target: { kind: 'copyPath', path: row.path },
          })
        }
      }
      if (entry.kind === 'user') addCopy(entry.key, 'user', turn)
      else if (entry.kind === 'assistant') addCopy(entry.key, 'assistant', turn)
    }
    return regions
  }

  private shouldShowCopy(labelId: string): boolean {
    return this.copyButtonMode === 'always' || this.hoveredLabelId === labelId
  }

  private shouldShowPresentedHint(entryKey: string): boolean {
    if (this.copyButtonMode === 'always') return true
    const aux = this.hoveredAux
    return aux !== undefined && aux.kind === 'presented' && aux.entryKey === entryKey
  }

  private codeHintsKeyFor(entryKey: string): string {
    if (this.copyButtonMode === 'always') return 'all'
    const aux = this.hoveredAux
    return aux !== undefined && aux.kind === 'code' && aux.entryKey === entryKey ? `index:${aux.index}` : 'none'
  }

  private codeHintSelectionFor(entryKey: string): AssistantCodeHintSelection {
    if (this.copyButtonMode === 'always') return 'all'
    const aux = this.hoveredAux
    if (aux !== undefined && aux.kind === 'code' && aux.entryKey === entryKey) return new Set([aux.index])
    return EMPTY_CODE_HINTS
  }

  private cancelHoverClear(): void {
    if (this.hoverClearTimer === undefined) return
    this.hoverClearTimer.cancel()
    this.hoverClearTimer = undefined
  }

  private sameAuxTarget(other: TranscriptAuxHoverTarget | undefined): boolean {
    if (this.hoveredAux === other) return true
    if (this.hoveredAux === undefined || other === undefined) return false
    return (
      this.hoveredAux.id === other.id &&
      this.hoveredAux.entryKey === other.entryKey &&
      this.hoveredAux.kind === other.kind &&
      this.hoveredAux.index === other.index
    )
  }

  private setHoverTargets(labelId: string | undefined, aux: TranscriptAuxHoverTarget | undefined): boolean {
    if (this.copyButtonMode !== 'hover') return false
    if (labelId === undefined && aux === undefined) return this.leaveHoverTargets()
    this.cancelHoverClear()
    const labelChanged = this.hoveredLabelId !== labelId
    const auxChanged = !this.sameAuxTarget(aux)
    if (!labelChanged && !auxChanged) return false
    if (labelChanged) {
      const previous = this.hoveredLabelId
      this.hoveredLabelId = labelId
      if (previous !== undefined) this.pendingHoverEntries.add(previous)
      if (labelId !== undefined) this.pendingHoverEntries.add(labelId)
    }
    if (auxChanged) {
      const previous = this.hoveredAux
      this.hoveredAux = aux
      if (previous !== undefined) this.pendingHoverEntries.add(previous.entryKey)
      if (aux !== undefined) this.pendingHoverEntries.add(aux.entryKey)
    }
    return true
  }

  private leaveHoverTargets(): boolean {
    const activeLabel = this.hoveredLabelId
    const activeAux = this.hoveredAux
    if (activeLabel === undefined && activeAux === undefined) {
      this.cancelHoverClear()
      return false
    }
    if (this.copyHoverKeepMs <= 0) {
      this.hoveredLabelId = undefined
      this.hoveredAux = undefined
      if (activeLabel !== undefined) this.pendingHoverEntries.add(activeLabel)
      if (activeAux !== undefined) this.pendingHoverEntries.add(activeAux.entryKey)
      return true
    }
    if (this.hoverClearTimer === undefined) {
      const timer = this.scheduler.setTimeout(() => {
        this.hoverClearTimer = undefined
        const previousLabel = this.hoveredLabelId
        const previousAux = this.hoveredAux
        if (previousLabel === undefined && previousAux === undefined) return
        this.hoveredLabelId = undefined
        this.hoveredAux = undefined
        if (previousLabel !== undefined) this.pendingHoverEntries.add(previousLabel)
        if (previousAux !== undefined) this.pendingHoverEntries.add(previousAux.entryKey)
        this.onHoverChange?.()
      }, this.copyHoverKeepMs)
      timer.unref?.()
      this.hoverClearTimer = timer
    }
    return false
  }

  private hoveredLabelAt(y: number): string | undefined {
    const regions = this.renderedHoverRegions
    let low = 0
    let high = regions.length - 1
    let match = -1
    while (low <= high) {
      const middle = (low + high) >> 1
      const region = regions[middle]
      if (region === undefined) break
      if (region.startY <= y) {
        match = middle
        low = middle + 1
      } else {
        high = middle - 1
      }
    }
    if (match < 0) return undefined
    const region = regions[match]
    return region !== undefined && y < region.endY ? region.labelId : undefined
  }

  private hoveredAuxAt(y: number): TranscriptAuxHoverTarget | undefined {
    const regions = this.renderedAuxHoverRegions
    let low = 0
    let high = regions.length - 1
    let match = -1
    while (low <= high) {
      const middle = (low + high) >> 1
      const region = regions[middle]
      if (region === undefined) break
      if (region.startY <= y) {
        match = middle
        low = middle + 1
      } else {
        high = middle - 1
      }
    }
    if (match < 0) return undefined
    const region = regions[match]
    return region !== undefined && y < region.endY ? region.target : undefined
  }

  private assistantLabels(plan: StepPlan): { map: ReadonlyMap<string, string>; times: ReadonlyMap<string, number> } {
    const cached = this.assistantLabelCache
    if (cached !== undefined && cached.state === this.state && cached.signature === plan.signature) {
      return cached
    }
    const map = new Map<string, string>()
    const times = new Map<string, number>()
    const state = this.state
    if (state !== undefined) {
      const hiddenTools = plan.hiddenTools
      const hiddenThinking = plan.hiddenThinking
      const continuations = plan.assistantContinuations
      let active: string | undefined
      for (const entry of state.entries) {
        if (entry.kind === 'user') {
          active = undefined
          continue
        }
        if (entry.kind === 'assistant') {
          const visibleThinking = !hiddenThinking.has(entry.key) && entry.thinking.trim() !== ''
          if (visibleThinking) active = undefined
          if (entry.text.trim() !== '') {
            if (continuations.has(entry.key) && active !== undefined) {
              map.set(entry.key, active)
            } else {
              active = entry.key
              map.set(entry.key, entry.key)
            }
            if (entry.interrupted) active = undefined
          } else if (entry.interrupted) {
            active = undefined
          }
          continue
        }
        if (entry.kind === 'tool' && hiddenTools.has(entry.key)) continue
        active = undefined
      }
      // Completed-turn clocks attach to the last visible Assistant label of
      // that turn, which is also the shared label in collapsed step groups.
      const completedEnd = new Map<number, number>()
      const lastLabelByTurn = new Map<number, string>()
      for (const entry of state.entries) {
        const turn = state.turnIndexByKey.get(entry.key)
        if (turn === undefined) continue
        if (entry.kind === 'turn' && entry.outcome === 'completed' && entry.endedAt !== undefined) {
          completedEnd.set(turn, entry.endedAt)
        } else if (entry.kind === 'assistant') {
          const labelId = map.get(entry.key)
          if (labelId !== undefined) lastLabelByTurn.set(turn, labelId)
        }
      }
      for (const [turn, labelId] of lastLabelByTurn) {
        const endedAt = completedEnd.get(turn)
        if (endedAt !== undefined) times.set(labelId, endedAt)
      }
    }
    this.assistantLabelCache = { state: this.state, signature: plan.signature, map, times }
    return this.assistantLabelCache
  }

  private assistantLabelIds(plan: StepPlan): ReadonlyMap<string, string> {
    return this.assistantLabels(plan).map
  }

  /** Earliest turn whose Assistant completion clock changed, or `null` for a full invalidation. */
  private changedCompletionTurn(next: ReadonlyMap<string, number>): number | undefined | null {
    const previous = this.previousLabelTimes
    let earliest: number | undefined
    for (const [labelId, time] of next) {
      if (previous.get(labelId) === time) continue
      const turn = this.state?.turnIndexByKey.get(labelId)
      if (turn === undefined) return null
      earliest = earliest === undefined ? turn : Math.min(earliest, turn)
    }
    for (const labelId of previous.keys()) {
      if (next.has(labelId)) continue
      const turn = this.state?.turnIndexByKey.get(labelId)
      if (turn === undefined) return null
      earliest = earliest === undefined ? turn : Math.min(earliest, turn)
    }
    return earliest
  }

  private buildHoverRegions(plan: StepPlan): TranscriptHoverRegion[] {
    if (this.copyButtonMode !== 'hover') return []
    const regions: TranscriptHoverRegion[] = []
    const labelIds = this.assistantLabelIds(plan)
    for (let index = 0; index < this.blocks.length; index += 1) {
      const block = this.blocks[index]
      if (block === undefined) continue
      const blockEnd = this.blockEnds[index] ?? block.start + block.lines.length
      if (block.source === DRAFT_SOURCE) {
        if (block.labelOffset !== undefined && this.draft !== undefined && this.draft.text.trim() !== '') {
          const startY = block.start + block.labelOffset
          if (blockEnd > startY) regions.push({ startY, endY: blockEnd, labelId: DRAFT_LABEL_ID })
        }
        continue
      }
      const entry = block.source
      if (entry.kind === 'user') {
        if (entry.text.trim() === '') continue
        const divider = this.firstEntryTurn.has(entry.key) ? 1 : 0
        const startY = block.start + divider
        const endY = block.stepSummaryOffset === undefined ? blockEnd : block.start + block.stepSummaryOffset - 1
        if (endY > startY) regions.push({ startY, endY, labelId: entry.key })
        continue
      }
      if (entry.kind !== 'assistant') continue
      const labelId = labelIds.get(entry.key)
      if (labelId === undefined) continue
      if (!plan.assistantContinuations.has(entry.key)) {
        if (block.labelOffset === undefined) continue
        const startY = block.start + block.labelOffset
        if (blockEnd > startY) regions.push({ startY, endY: blockEnd, labelId })
      } else {
        const divider = this.firstEntryTurn.has(entry.key) ? 1 : 0
        const startY = block.start + divider
        if (blockEnd > startY) regions.push({ startY, endY: blockEnd, labelId })
      }
    }
    return regions
  }

  private buildAuxHoverRegions(): TranscriptAuxHoverRegion[] {
    if (this.copyButtonMode !== 'hover') return []
    const regions: TranscriptAuxHoverRegion[] = []
    for (const block of this.blocks) {
      const entryKey = block.source === DRAFT_SOURCE ? DRAFT_SOURCE : block.source.key
      if (block.codeBlocks !== undefined) {
        for (const [index, code] of block.codeBlocks.entries()) {
          const startY = block.start + code.offset
          const endY = startY + code.rows
          if (endY > startY) {
            regions.push({
              startY,
              endY,
              target: { id: `${entryKey}:code:${index}`, entryKey, kind: 'code', index },
            })
          }
        }
      }
      if (
        block.source !== DRAFT_SOURCE &&
        block.source.kind === 'presented' &&
        block.presentedRows !== undefined &&
        block.presentedRows.length > 0
      ) {
        const firstRow = block.presentedRows[0]
        const lastRow = block.presentedRows[block.presentedRows.length - 1]
        if (firstRow !== undefined && lastRow !== undefined) {
          const startY = block.start + firstRow.offset - 1
          const endY = block.start + lastRow.offset + 1
          if (endY > startY) {
            regions.push({
              startY,
              endY,
              target: { id: `${block.source.key}:presented`, entryKey: block.source.key, kind: 'presented', index: 0 },
            })
          }
        }
      }
    }
    regions.sort((left, right) => left.startY - right.startY)
    return regions
  }

  private applyPendingHoverInvalidation(): void {
    if (this.pendingHoverEntries.size === 0) return
    let first = this.blocks.length
    for (let index = 0; index < this.blocks.length; index += 1) {
      const block = this.blocks[index]
      if (block === undefined) continue
      const key = block.source === DRAFT_SOURCE ? DRAFT_SOURCE : block.source.key
      if (this.pendingHoverEntries.has(key)) {
        first = index
        break
      }
    }
    this.pendingHoverEntries.clear()
    if (first >= this.blocks.length) return
    const prefixEnd = first <= 0 ? 0 : (this.blockEnds[first - 1] ?? 0)
    this.blocks.length = first
    this.blockEnds.length = first
    this.flat.length = prefixEnd
    this.runningBlockIndices = this.runningBlockIndices.filter((index) => index < first)
  }

  /** True while a spinner or streaming-thinking frame still needs repainting. */
  get needsAnimationTick(): boolean {
    if (this.draftThinkingRunning()) return true
    const state = this.state
    if (state === undefined) return false
    // The fold maintains this count; never scan every transcript entry here.
    return state.runningToolCount > 0
  }

  invalidate(): void {
    this.blocks = []
    this.flat = []
    this.blockEnds = []
    this.runningBlockIndices = []
    this.blockCache = new WeakMap()
    this.draftBlock = undefined
    this.draftCacheKey = ''
    this.renderedHitRegions = []
    this.renderedHoverRegions = []
    this.renderedAuxHoverRegions = []
    this.pendingHoverEntries.clear()
    this.layoutWidth = -1
  }

  reset(): void {
    this.markdownCache.clear()
    this.revealedTurns.clear()
    this.thinkingOverrides.clear()
    this.toolOverrides.clear()
    this.collapsedTodoKeys.clear()
    this.expandedSystemPromptKeys.clear()
    this.planCache = undefined
    this.planSignature = ''
    this.previousPlan = undefined
    this.firstEntryTurn.clear()
    this.firstSummaryTurn.clear()
    this.cancelHoverClear()
    this.hoveredLabelId = undefined
    this.hoveredAux = undefined
    this.assistantLabelCache = undefined
    this.previousLabelTimes = new Map()
    this.invalidate()
  }

  /** Release timers and transient hover/markdown state when the shell tears down. */
  dispose(): void {
    this.cancelHoverClear()
    this.hoveredLabelId = undefined
    this.hoveredAux = undefined
    this.pendingHoverEntries.clear()
    this.renderedHoverRegions = []
    this.renderedAuxHoverRegions = []
    this.markdownCache.clear()
    this.revealedTurns.clear()
    this.thinkingOverrides.clear()
    this.toolOverrides.clear()
    this.collapsedTodoKeys.clear()
    this.expandedSystemPromptKeys.clear()
    this.firstEntryTurn.clear()
    this.firstSummaryTurn.clear()
    this.planCache = undefined
    this.assistantLabelCache = undefined
    this.invalidate()
  }

  render(width: number): readonly string[] {
    if (width <= 0) {
      this.renderedHitRegions = []
      this.renderedHoverRegions = []
      this.renderedAuxHoverRegions = []
      return ['']
    }
    this.hitWidth = width
    const now = this.now()
    const day = localDayKey(now)
    // User headers show only the clock on the current day; a date rollover
    // therefore invalidates every cached user block once.
    if (day !== this.lastDay) {
      this.lastDay = day
      this.invalidate()
    }
    const plan = this.stepPlan()
    const labelInfo = this.assistantLabels(plan)
    const completionTurn = this.changedCompletionTurn(labelInfo.times)
    if (completionTurn === null) this.invalidate()
    else if (completionTurn !== undefined) this.invalidateFromTurn(completionTurn)
    this.previousLabelTimes = labelInfo.times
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
      let todoIndex = -1
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        if (entries[index]?.kind === 'todo') {
          todoIndex = index
          break
        }
      }
      const latestTodo = todoIndex >= 0 ? entries[todoIndex] : undefined
      const state = this.state
      const currentTodoTurn = state?.turnOpen === true ? state.turnCount : undefined
      if (
        latestTodo !== undefined &&
        currentTodoTurn !== undefined &&
        state?.turnIndexByKey.get(latestTodo.key) === currentTodoTurn
      ) {
        const withoutTodo = [...entries.slice(0, todoIndex), ...entries.slice(todoIndex + 1)]
        this.sources = hasDraft ? [...withoutTodo, DRAFT_SOURCE, latestTodo] : [...withoutTodo, latestTodo]
      } else {
        this.sources = hasDraft ? [...entries, DRAFT_SOURCE] : entries
      }
      this.sourcesEntries = entries
      this.sourcesHasDraft = hasDraft
      this.rebuildFirstEntryTurns()
    }
    const sources = this.sources
    this.applyPendingHoverInvalidation()

    const bucket = Math.floor(now / SPINNER_FRAME_MS)
    const frame = spinnerFrame(now)
    // An empty transcript is still a complete frame: seed it with the banner
    // and return. The append path below only runs once an entry exists, so the
    // banner has exactly one writer per path.
    if (sources.length === 0) {
      this.blocks.length = 0
      this.blockEnds.length = 0
      this.runningBlockIndices = []
      this.flat = banner.length === 0 ? [] : [...banner]
      this.lastBucket = bucket
      this.renderedHitRegions = []
      this.renderedHoverRegions = []
      this.renderedAuxHoverRegions = []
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
        this.syncToolTrailingPadding()
        return this.flat
      }
      const animated = this.animatedBlockIndices(sources)
      if (animated.length === 0) {
        this.lastBucket = bucket
        this.stats = { blocks: sources.length, renderedBlocks: 0, reusedBlocks: sources.length }
        this.syncToolTrailingPadding()
        return this.flat
      }
      this.lastBucket = bucket
      this.renderAnimatedBlocks(animated, width, now, bucket, frame, plan, banner.length)
      this.trimMarkdownCache()
      this.syncToolTrailingPadding()
      return this.flat
    }
    this.lastBucket = bucket

    const prefixEnd = first === 0 ? 0 : (this.blockEnds[first - 1] ?? 0)
    this.blocks.length = first
    this.blockEnds.length = first
    this.runningBlockIndices = this.runningBlockIndices.filter((index) => index < first)
    this.flat.length = prefixEnd
    // A full rebuild starts the flat buffer with the banner, so the retained
    // prefix and the freshly rendered blocks share one coordinate space.
    if (first === 0 && banner.length > 0) this.flat.push(...banner)

    let renderedBlocks = 0
    let reusedBlocks = first
    for (let index = first; index < sources.length; index += 1) {
      const source = sources[index]
      const block =
        source === DRAFT_SOURCE
          ? this.renderDraft(width, bucket, frame)
          : this.renderEntry(source, width, now, bucket, frame, plan)
      if (block.reused === true) reusedBlocks += 1
      else renderedBlocks += 1
      const separator = block.lines.length > 0 && this.flat.length > 0
      if (separator) this.flat.push('')
      const start = this.flat.length
      this.flat.push(...block.lines)
      this.blocks.push({ ...block, start })
      this.blockEnds.push(this.flat.length)
      if (source !== DRAFT_SOURCE && source.kind === 'tool' && source.tool.status === 'running') {
        this.runningBlockIndices.push(index)
      }
    }

    this.trimMarkdownCache()
    this.stats = {
      blocks: sources.length,
      renderedBlocks,
      reusedBlocks,
    }
    this.renderedHitRegions = this.buildHitRegions()
    this.renderedHoverRegions = this.buildHoverRegions(plan)
    this.renderedAuxHoverRegions = this.buildAuxHoverRegions()
    this.syncToolTrailingPadding()
    return this.flat
  }

  /**
   * Trailing blank rows needed to keep a fixed live step area when thinking is folded:
   * four after a user row, two after a tool row, and two after a thinking-only draft
   * unless a tool row already occupies the preceding step slot.
   */
  private trailingPaddingRows(): number {
    if (this.state?.turnOpen !== true) return 0
    if (this.stepsView === 'fold') {
      let lastIndex = -1
      for (let index = this.blocks.length - 1; index >= 0; index -= 1) {
        const block = this.blocks[index]
        if (block === undefined || block.lines.length === 0) continue
        lastIndex = index
        break
      }
      if (lastIndex < 0) return 0
      const last = this.blocks[lastIndex]
      if (last === undefined || last.source === DRAFT_SOURCE) return 0
      return last.source.kind === 'user' ? 2 : 0
    }
    if (!this.draftThinkingFolded()) return 0
    let lastIndex = -1
    for (let index = this.blocks.length - 1; index >= 0; index -= 1) {
      const block = this.blocks[index]
      if (block === undefined || block.lines.length === 0) continue
      lastIndex = index
      break
    }
    if (lastIndex < 0) return 0
    const last = this.blocks[lastIndex]
    if (last === undefined) return 0
    if (last.source === DRAFT_SOURCE) {
      const draft = this.draft
      const thinkingOnly = draft !== undefined && draft.thinking.trim() !== '' && draft.text.trim() === ''
      if (!thinkingOnly) return 0
      for (let index = lastIndex - 1; index >= 0; index -= 1) {
        const block = this.blocks[index]
        if (block === undefined || block.lines.length === 0) continue
        return block.source !== DRAFT_SOURCE && block.source.kind === 'tool' ? 0 : 2
      }
      return 2
    }
    if (last.source.kind === 'tool') return 2
    if (last.source.kind === 'user') return 4
    return 0
  }

  /** Mirror renderDraft's thinking fold decision, including fold mode before a draft exists. */
  private draftThinkingFolded(): boolean {
    const overrideKey = this.draftOverrideKey()
    const forcedCollapsed =
      this.isForcedCollapsed(overrideKey) ||
      (this.draft === undefined && this.stepsView === 'fold' && this.state?.turnOpen === true)
    const thinkingExpanded = forcedCollapsed ? false : this.effectiveThinkingExpanded(overrideKey)
    return !thinkingExpanded
  }

  /**
   * Keep the placeholder rows at the end of `flat` only. Block ends, cache,
   * hit regions and hover regions stay untouched because they exclude the tail.
   */
  private syncToolTrailingPadding(): void {
    const baseEnd =
      this.blocks.length === 0 ? this.flat.length : (this.blockEnds[this.blockEnds.length - 1] ?? this.flat.length)
    const padding = this.flat.length - baseEnd
    const target = this.trailingPaddingRows()
    if (padding === target) return
    this.flat.length = baseEnd
    for (let index = 0; index < target; index += 1) this.flat.push('')
  }

  /** Indices whose spinner/streaming-thinking frame changes with the bucket. */
  private animatedBlockIndices(sources: readonly (TranscriptEntry | typeof DRAFT_SOURCE)[]): number[] {
    const indices = [...this.runningBlockIndices]
    const draftIndex = sources.indexOf(DRAFT_SOURCE)
    if (draftIndex >= 0 && this.draftThinkingRunning() && !indices.includes(draftIndex)) {
      indices.push(draftIndex)
    }
    indices.sort((left, right) => left - right)
    return indices
  }

  /**
   * Re-render only the blocks whose animation changed this frame, patching the
   * flat buffer around them. Settled blocks before and after keep their cached
   * lines and offsets, so an early running tool no longer rebuilds the tail on
   * every spinner frame.
   */
  private renderAnimatedBlocks(
    indices: readonly number[],
    width: number,
    now: number,
    bucket: number,
    frame: string,
    plan: StepPlan,
    bannerLength: number,
  ): void {
    let renderedBlocks = 0
    let layoutChanged = false
    for (const index of indices) {
      const oldBlock = this.blocks[index]
      const source = this.sources[index]
      if (oldBlock === undefined || source === undefined) continue
      const oldStart = oldBlock.start
      const oldEnd = this.blockEnds[index] ?? oldStart + oldBlock.lines.length
      const previousEnd = index === 0 ? bannerLength : (this.blockEnds[index - 1] ?? 0)
      const oldSeparator = oldBlock.lines.length > 0 && oldStart > previousEnd ? 1 : 0
      const removeStart = oldStart - oldSeparator
      const rendered =
        source === DRAFT_SOURCE
          ? this.renderDraft(width, bucket, frame)
          : this.renderEntry(source, width, now, bucket, frame, plan)
      if (rendered.reused !== true) renderedBlocks += 1
      const separator = rendered.lines.length > 0 && previousEnd > 0 ? 1 : 0
      const newStart = previousEnd + separator
      const newEnd = newStart + rendered.lines.length
      const replacement: string[] = []
      if (separator === 1) replacement.push('')
      replacement.push(...rendered.lines)
      this.flat.splice(removeStart, oldEnd - removeStart, ...replacement)
      const nextBlock: RenderedBlock = { ...rendered, start: newStart }
      this.blocks[index] = nextBlock
      this.blockEnds[index] = newEnd
      const delta = newEnd - oldEnd
      if (
        delta !== 0 ||
        oldBlock.thinkingOffset !== nextBlock.thinkingOffset ||
        oldBlock.textOffset !== nextBlock.textOffset ||
        oldBlock.stepSummaryOffset !== nextBlock.stepSummaryOffset ||
        oldBlock.stepFooterOffset !== nextBlock.stepFooterOffset ||
        oldBlock.toolTitleOffset !== nextBlock.toolTitleOffset ||
        oldBlock.todoHeaderOffset !== nextBlock.todoHeaderOffset ||
        oldBlock.systemPromptHeaderOffset !== nextBlock.systemPromptHeaderOffset ||
        oldBlock.labelOffset !== nextBlock.labelOffset ||
        JSON.stringify(oldBlock.copyButton) !== JSON.stringify(nextBlock.copyButton) ||
        JSON.stringify(oldBlock.codeBlocks) !== JSON.stringify(nextBlock.codeBlocks)
      ) {
        layoutChanged = true
      }
      if (delta !== 0) {
        for (let next = index + 1; next < this.blocks.length; next += 1) {
          const block = this.blocks[next]
          if (block !== undefined) this.blocks[next] = { ...block, start: block.start + delta }
          this.blockEnds[next] = (this.blockEnds[next] ?? 0) + delta
        }
      }
    }
    this.stats = {
      blocks: this.sources.length,
      renderedBlocks,
      reusedBlocks: this.sources.length - renderedBlocks,
    }
    if (layoutChanged) {
      this.renderedHitRegions = this.buildHitRegions()
      this.renderedHoverRegions = this.buildHoverRegions(plan)
      this.renderedAuxHoverRegions = this.buildAuxHoverRegions()
    }
  }

  private trimMarkdownCache(): void {
    if (this.markdownCache.size > MAX_MARKDOWN_CACHE) {
      for (const key of this.markdownCache.keys()) {
        if (this.markdownCache.size <= MAX_MARKDOWN_CACHE) break
        this.markdownCache.delete(key)
      }
    }
  }

  private rebuildFirstEntryTurns(): void {
    this.firstEntryTurn.clear()
    this.firstSummaryTurn.clear()
    const firstEntry = new Map<number, string>()
    const firstUser = new Map<number, string>()
    for (const entry of this.state?.entries ?? []) {
      const turn = this.state?.turnIndexByKey.get(entry.key)
      if (turn === undefined) continue
      if (!firstEntry.has(turn)) firstEntry.set(turn, entry.key)
      // The turn summary renders under the first user prompt of its turn, even
      // when a turn/start-first sequence put a tool/assistant row above it.
      if (entry.kind === 'user' && !firstUser.has(turn)) firstUser.set(turn, entry.key)
    }
    for (const [turn, firstKey] of firstEntry) {
      this.firstEntryTurn.set(firstKey, turn)
      // A turn with no user input (for example a synthetic or resumed turn)
      // still anchors its summary at the first entry so collapsed steps remain
      // discoverable and clickable.
      const summaryKey = firstUser.get(turn) ?? firstKey
      this.firstSummaryTurn.set(summaryKey, turn)
    }
  }

  private stepPlan(): StepPlan {
    const state = this.state
    const revealKey = [...this.revealedTurns].sort((a, b) => a - b).join(',')
    const draftVisible = this.draft !== undefined
    const cache = this.planCache
    if (
      cache !== undefined &&
      cache.state === state &&
      cache.stepsView === this.stepsView &&
      cache.revealKey === revealKey &&
      cache.draftVisible === draftVisible
    ) {
      return cache.plan
    }
    const plan =
      state === undefined ? EMPTY_PLAN : buildStepPlan(state, this.stepsView, this.revealedTurns, draftVisible)
    this.planCache = { state, stepsView: this.stepsView, revealKey, draftVisible, plan }
    return plan
  }

  /** Earliest turn whose visibility/summary changed between two plans. */
  private changedTurn(previous: StepPlan | undefined, next: StepPlan): number | undefined {
    if (previous === undefined) return undefined
    const turns = new Set<number>()
    for (const summary of previous.summaries.values()) {
      const after = next.summaries.get(summary.turn)
      if (
        after === undefined ||
        after.count !== summary.count ||
        after.expanded !== summary.expanded ||
        after.latest !== summary.latest
      ) {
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

  /** Drop rendered blocks from `turn` onward while keeping the earlier prefix and cache. */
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
    const prefixEnd = first <= 0 ? 0 : (this.blockEnds[first - 1] ?? 0)
    this.blocks.length = first
    this.blockEnds.length = first
    this.runningBlockIndices = this.runningBlockIndices.filter((index) => index < first)
    this.flat.length = prefixEnd
  }

  /** Drop rendered blocks from one entry onward; other blocks stay cached for reuse. */
  private invalidateFromEntry(entryKey: string): void {
    if (this.isDraftKey(entryKey)) {
      this.draftBlock = undefined
      this.draftCacheKey = ''
      return
    }
    const index = this.blocks.findIndex((block) => block.source !== DRAFT_SOURCE && block.source.key === entryKey)
    if (index < 0) {
      this.invalidate()
      return
    }
    const prefixEnd = index === 0 ? 0 : (this.blockEnds[index - 1] ?? 0)
    this.blocks.length = index
    this.blockEnds.length = index
    this.runningBlockIndices = this.runningBlockIndices.filter((running) => running < index)
    this.flat.length = prefixEnd
  }

  private isDraftKey(entryKey: string): boolean {
    return entryKey === DRAFT_SOURCE || entryKey.startsWith(`${DRAFT_SOURCE}:`)
  }

  /** Override key scoped to one streaming draft attempt, so a new draft never inherits one. */
  private draftOverrideKey(draft = this.draft): string {
    if (draft === undefined) return DRAFT_SOURCE
    return `${DRAFT_SOURCE}:${draft.attemptId}:${draft.turn}:${draft.step}`
  }

  private effectiveThinkingExpanded(entryKey: string): boolean {
    return this.thinkingOverrides.get(entryKey) ?? this.thinkingExpanded
  }

  private effectiveToolsExpanded(entryKey: string): boolean {
    return this.toolOverrides.get(entryKey) ?? this.toolsExpanded
  }

  /** In `fold`, the running turn's visible current step stays title-only regardless of view settings. */
  private isForcedCollapsed(entryKey: string): boolean {
    if (this.stepsView !== 'fold' || this.state?.turnOpen !== true) return false
    if (this.isDraftKey(entryKey)) {
      const draft = this.draft
      return draft !== undefined && draft.turn === this.state.turnCount
    }
    const turn = this.state.turnIndexByKey.get(entryKey)
    return turn !== undefined && turn === this.state.turnCount
  }

  private bannerLines(width: number): readonly string[] {
    if (this.startupBanner === undefined) return []
    const cached = this.bannerCache
    if (cached !== undefined && cached.width === width) return cached.lines
    const lines = this.sanitizeLines(renderStartupBanner(this.startupBanner, width, this.i18n, this.theme))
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
    const divider =
      turn !== undefined && this.firstEntryTurn.has(entry.key)
        ? renderTurnDivider(turn, width, this.i18n, this.theme)
        : []
    const turnSummary = turn === undefined ? undefined : plan.summaries.get(turn)
    const summary = turn !== undefined && this.firstSummaryTurn.get(entry.key) === turn ? turnSummary : undefined
    const footerSummary = entry.kind === 'turn' && turnSummary?.expanded === true ? turnSummary : undefined

    if (entry.kind === 'tool' && plan.hiddenTools.has(entry.key)) {
      const summaryLines =
        summary === undefined
          ? []
          : renderStepSummary({
              count: summary.count,
              expanded: summary.expanded,
              hint: summary.latest,
              width,
              i18n: this.i18n,
              theme: this.theme,
            })
      return {
        source: entry,
        lines: this.sanitizeLines([...divider, ...summaryLines]),
        reused: false,
        ...(summaryLines.length === 0 ? {} : { stepSummaryOffset: divider.length }),
      }
    }
    const forcedCollapsed = this.isForcedCollapsed(entry.key)
    const thinkingExpanded = forcedCollapsed ? false : this.effectiveThinkingExpanded(entry.key)
    const toolsExpanded = forcedCollapsed ? false : this.effectiveToolsExpanded(entry.key)
    const showThinking = entry.kind !== 'assistant' || !plan.hiddenThinking.has(entry.key)
    const todoCollapsed = entry.kind === 'todo' && this.collapsedTodoKeys.has(entry.key)
    const systemPromptCollapsed = entry.kind === 'systemPrompt' && !this.expandedSystemPromptKeys.has(entry.key)
    const basePlanKey =
      entry.kind === 'user'
        ? 'user'
        : entry.kind === 'assistant'
          ? `assistant:${showThinking ? 1 : 0}:${plan.assistantContinuations.has(entry.key) ? 0 : 1}`
          : entry.kind === 'todo'
            ? `todo:${todoCollapsed ? 'fold' : 'open'}`
            : entry.kind === 'systemPrompt'
              ? `systemPrompt:${systemPromptCollapsed ? 'fold' : 'open'}`
              : entry.kind === 'turn'
                ? turnSummary === undefined
                  ? 'turn'
                  : `turn:${turnSummary.expanded ? 1 : 0}:${turnSummary.count}:${turnSummary.latest ? 1 : 0}`
                : entry.kind
    const planKey =
      summary === undefined
        ? basePlanKey
        : `${basePlanKey}|summary:${summary.count}:${summary.expanded ? 1 : 0}:${summary.latest ? 1 : 0}`
    const copyShown =
      (entry.kind === 'user' || entry.kind === 'assistant') &&
      entry.text.trim() !== '' &&
      (entry.kind === 'user' || !plan.assistantContinuations.has(entry.key)) &&
      this.shouldShowCopy(entry.key)
    const presentedHintShown = entry.kind === 'presented' && this.shouldShowPresentedHint(entry.key)
    const codeHintsKey = entry.kind === 'assistant' ? this.codeHintsKeyFor(entry.key) : ''
    const labelTime = entry.kind === 'assistant' ? this.assistantLabels(plan).times.get(entry.key) : undefined

    const cacheable = entry.kind !== 'tool' || entry.tool.status !== 'running'
    const cached = this.blockCache.get(entry)
    if (
      cached !== undefined &&
      cached.width === width &&
      cached.forced === forcedCollapsed &&
      cached.thinking === thinkingExpanded &&
      cached.tools === toolsExpanded &&
      cached.showThinking === showThinking &&
      cached.copyShown === copyShown &&
      cached.presentedHintShown === presentedHintShown &&
      cached.codeHintsKey === codeHintsKey &&
      cached.labelTime === labelTime &&
      cached.planKey === planKey
    ) {
      if (cacheable || cached.bucket === bucket) {
        return {
          source: entry,
          lines: cached.lines,
          reused: true,
          ...(cached.thinkingOffset === undefined ? {} : { thinkingOffset: cached.thinkingOffset }),
          ...(cached.textOffset === undefined ? {} : { textOffset: cached.textOffset }),
          ...(cached.stepSummaryOffset === undefined ? {} : { stepSummaryOffset: cached.stepSummaryOffset }),
          ...(cached.stepFooterOffset === undefined ? {} : { stepFooterOffset: cached.stepFooterOffset }),
          ...(cached.toolTitleOffset === undefined ? {} : { toolTitleOffset: cached.toolTitleOffset }),
          ...(cached.todoHeaderOffset === undefined ? {} : { todoHeaderOffset: cached.todoHeaderOffset }),
          ...(cached.systemPromptHeaderOffset === undefined
            ? {}
            : { systemPromptHeaderOffset: cached.systemPromptHeaderOffset }),
          ...(cached.presentedRows === undefined ? {} : { presentedRows: cached.presentedRows }),
          ...(cached.codeBlocks === undefined ? {} : { codeBlocks: cached.codeBlocks }),
          ...(cached.copyButton === undefined ? {} : { copyButton: cached.copyButton }),
          ...(cached.labelOffset === undefined ? {} : { labelOffset: cached.labelOffset }),
        }
      }
    }

    let lines: readonly string[] = []
    let thinkingOffset: number | undefined
    let textOffset: number | undefined
    let stepSummaryOffset: number | undefined
    let stepFooterOffset: number | undefined
    let toolTitleOffset: number | undefined
    let todoHeaderOffset: number | undefined
    let systemPromptHeaderOffset: number | undefined
    let presentedRows: readonly PresentedFileRow[] | undefined
    let codeBlocks: readonly AssistantCodeBlock[] | undefined
    let copyButton: CopyButtonBox | undefined
    let labelOffset: number | undefined
    if (entry.kind === 'user') {
      const summaryLines =
        summary === undefined
          ? []
          : renderStepSummary({
              count: summary.count,
              expanded: summary.expanded,
              hint: summary.latest,
              width,
              i18n: this.i18n,
              theme: this.theme,
            })
      const user = renderUserEntryDetailed(
        entry,
        width,
        this.theme,
        this.markdownCache,
        now,
        this.images,
        this.i18n,
        copyShown,
      )
      const userLines = user.lines
      if (user.copyButton !== undefined) {
        copyButton = { offset: divider.length, ...user.copyButton }
      }
      stepSummaryOffset = summaryLines.length === 0 ? undefined : divider.length + userLines.length + 1
      lines = [...divider, ...userLines, ...(summaryLines.length === 0 ? [] : ['', ...summaryLines])]
    } else if (entry.kind === 'assistant') {
      const detailed = renderAssistantBlockDetailed({
        key: entry.key,
        text: entry.text,
        thinking: entry.thinking,
        interrupted: entry.interrupted,
        width,
        i18n: this.i18n,
        theme: this.theme,
        thinkingExpanded,
        cache: this.markdownCache,
        showThinking,
        showThinkingToggleHint: !forcedCollapsed,
        showCodeHints: this.codeHintSelectionFor(entry.key),
      })
      const labelText = !plan.assistantContinuations.has(entry.key)
      const insertLabel = detailed.textOffset !== undefined && labelText
      const labelClock = labelTime === undefined ? '' : formatMessageTime(labelTime, now)
      const label = insertLabel ? renderAssistantLabel(this.i18n, this.theme, width, copyShown, labelClock) : undefined
      const labelLines = label === undefined ? [] : [label.line]
      const thinkingHeight = divider.length
      const textShift = divider.length + (insertLabel ? 2 : 0)
      thinkingOffset = detailed.thinkingOffset === undefined ? undefined : detailed.thinkingOffset + thinkingHeight
      textOffset = detailed.textOffset === undefined ? undefined : detailed.textOffset + textShift
      if (detailed.codeBlocks !== undefined) {
        const bodyStart = detailed.textOffset ?? 0
        codeBlocks = detailed.codeBlocks.map((block) => ({
          ...block,
          offset: block.offset >= bodyStart ? block.offset + textShift : block.offset + thinkingHeight,
        }))
      }
      if (insertLabel && detailed.textOffset !== undefined) {
        labelOffset = divider.length + detailed.textOffset
        if (label?.copyButton !== undefined) {
          copyButton = {
            offset: labelOffset,
            ...label.copyButton,
          }
        }
        lines = [
          ...divider,
          ...detailed.lines.slice(0, detailed.textOffset),
          ...labelLines,
          '',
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
        toolsExpanded,
        0,
        this.images,
        frame,
        !forcedCollapsed,
      )
      toolTitleOffset = toolLines.length > 0 ? divider.length : undefined
      lines = [...divider, ...toolLines]
    } else if (entry.kind === 'todo') {
      const todoLines = renderTodoBlock({
        todos: entry.todos,
        collapsed: todoCollapsed,
        width,
        i18n: this.i18n,
        theme: this.theme,
        ...(this.home === undefined ? {} : { home: this.home }),
      })
      todoHeaderOffset = todoLines.length > 0 ? divider.length : undefined
      lines = [...divider, ...todoLines]
    } else if (entry.kind === 'systemPrompt') {
      const updateLines = renderSystemPromptUpdateBlock({
        update: entry.update,
        collapsed: systemPromptCollapsed,
        width,
        i18n: this.i18n,
        theme: this.theme,
      })
      systemPromptHeaderOffset = updateLines.length > 0 ? divider.length : undefined
      lines = [...divider, ...updateLines]
    } else if (entry.kind === 'presented') {
      const presented = renderPresentedBlock({
        files: entry.files,
        width,
        i18n: this.i18n,
        theme: this.theme,
        showCopyHint: presentedHintShown,
        ...(this.home === undefined ? {} : { home: this.home }),
      })
      presentedRows =
        presented.fileRows.length === 0
          ? undefined
          : presented.fileRows.map((row) => ({ ...row, offset: row.offset + divider.length }))
      lines = [...divider, ...presented.lines]
    } else if (entry.kind === 'turn') {
      const footer = renderTurnEntry(entry, width, this.i18n, this.theme)
      if (footerSummary === undefined) {
        lines = [...divider, ...footer]
      } else {
        const bottom = renderStepSummary({
          count: footerSummary.count,
          expanded: true,
          hint: footerSummary.latest,
          width,
          i18n: this.i18n,
          theme: this.theme,
          position: 'bottom',
        })
        stepFooterOffset = divider.length
        lines = [...divider, ...bottom, '', ...footer]
      }
    } else if (entry.kind === 'notice') {
      lines = [...divider, ...renderNoticeEntry(entry, width, this.i18n, this.theme)]
    }
    if (summary !== undefined && entry.kind !== 'user') {
      const summaryLines = renderStepSummary({
        count: summary.count,
        expanded: summary.expanded,
        hint: summary.latest,
        width,
        i18n: this.i18n,
        theme: this.theme,
      })
      const insertAt = divider.length
      const content = lines.slice(insertAt)
      const delta = summaryLines.length + (content.length > 0 ? 1 : 0)
      lines = [...lines.slice(0, insertAt), ...summaryLines, ...(content.length > 0 ? [''] : []), ...content]
      stepSummaryOffset = insertAt
      const shift = (offset: number): number => (offset >= insertAt ? offset + delta : offset)
      if (thinkingOffset !== undefined) thinkingOffset = shift(thinkingOffset)
      if (textOffset !== undefined) textOffset = shift(textOffset)
      if (toolTitleOffset !== undefined) toolTitleOffset = shift(toolTitleOffset)
      if (todoHeaderOffset !== undefined) todoHeaderOffset = shift(todoHeaderOffset)
      if (systemPromptHeaderOffset !== undefined) systemPromptHeaderOffset = shift(systemPromptHeaderOffset)
      if (stepFooterOffset !== undefined) stepFooterOffset = shift(stepFooterOffset)
      if (labelOffset !== undefined) labelOffset = shift(labelOffset)
      if (copyButton !== undefined) copyButton = { ...copyButton, offset: shift(copyButton.offset) }
      if (presentedRows !== undefined) {
        presentedRows = presentedRows.map((row) => ({ ...row, offset: shift(row.offset) }))
      }
      if (codeBlocks !== undefined) {
        codeBlocks = codeBlocks.map((block) => ({ ...block, offset: shift(block.offset) }))
      }
    }
    // Never let a block emit cursor-moving bytes: a stray newline or escape
    // writes into the rows below, which the frame diff skips when unchanged.
    const safe = this.sanitizeLines(lines)
    this.blockCache.set(entry, {
      width,
      forced: forcedCollapsed,
      thinking: thinkingExpanded,
      tools: toolsExpanded,
      showThinking,
      copyShown,
      presentedHintShown,
      codeHintsKey,
      ...(labelTime === undefined ? {} : { labelTime }),
      planKey,
      bucket,
      lines: safe,
      ...(thinkingOffset === undefined ? {} : { thinkingOffset }),
      ...(textOffset === undefined ? {} : { textOffset }),
      ...(stepSummaryOffset === undefined ? {} : { stepSummaryOffset }),
      ...(stepFooterOffset === undefined ? {} : { stepFooterOffset }),
      ...(toolTitleOffset === undefined ? {} : { toolTitleOffset }),
      ...(todoHeaderOffset === undefined ? {} : { todoHeaderOffset }),
      ...(systemPromptHeaderOffset === undefined ? {} : { systemPromptHeaderOffset }),
      ...(presentedRows === undefined ? {} : { presentedRows }),
      ...(codeBlocks === undefined ? {} : { codeBlocks }),
      ...(copyButton === undefined ? {} : { copyButton }),
      ...(labelOffset === undefined ? {} : { labelOffset }),
    })
    return {
      source: entry,
      lines: safe,
      reused: false,
      ...(thinkingOffset === undefined ? {} : { thinkingOffset }),
      ...(textOffset === undefined ? {} : { textOffset }),
      ...(stepSummaryOffset === undefined ? {} : { stepSummaryOffset }),
      ...(stepFooterOffset === undefined ? {} : { stepFooterOffset }),
      ...(toolTitleOffset === undefined ? {} : { toolTitleOffset }),
      ...(todoHeaderOffset === undefined ? {} : { todoHeaderOffset }),
      ...(systemPromptHeaderOffset === undefined ? {} : { systemPromptHeaderOffset }),
      ...(presentedRows === undefined ? {} : { presentedRows }),
      ...(codeBlocks === undefined ? {} : { codeBlocks }),
      ...(copyButton === undefined ? {} : { copyButton }),
      ...(labelOffset === undefined ? {} : { labelOffset }),
    }
  }

  private draftThinkingRunning(): boolean {
    const draft = this.draft
    return draft !== undefined && draft.thinking.trim() !== '' && draft.text.trim() === ''
  }

  private renderDraft(width: number, bucket: number, frame: string): Omit<RenderedBlock, 'start'> {
    const draft = this.draft
    if (draft === undefined) return { source: DRAFT_SOURCE, lines: [] }
    const overrideKey = this.draftOverrideKey()
    const forcedCollapsed = this.isForcedCollapsed(overrideKey)
    const thinkingExpanded = forcedCollapsed ? false : this.effectiveThinkingExpanded(overrideKey)
    const copyShown = draft.text.trim() !== '' && this.shouldShowCopy(DRAFT_LABEL_ID)
    const codeHintsKey = this.codeHintsKeyFor(DRAFT_SOURCE)
    const cached = this.draftBlock
    if (
      cached !== undefined &&
      cached.width === width &&
      cached.forced === forcedCollapsed &&
      cached.thinking === thinkingExpanded &&
      cached.showThinking &&
      cached.copyShown === copyShown &&
      cached.presentedHintShown === false &&
      cached.codeHintsKey === codeHintsKey &&
      cached.planKey === 'draft' &&
      cached.bucket === bucket &&
      this.draftCacheKey === `${draft.text}\u0000${draft.thinking}`
    ) {
      return {
        source: DRAFT_SOURCE,
        lines: cached.lines,
        reused: true,
        ...(cached.thinkingOffset === undefined ? {} : { thinkingOffset: cached.thinkingOffset }),
        ...(cached.textOffset === undefined ? {} : { textOffset: cached.textOffset }),
        ...(cached.codeBlocks === undefined ? {} : { codeBlocks: cached.codeBlocks }),
        ...(cached.copyButton === undefined ? {} : { copyButton: cached.copyButton }),
        ...(cached.labelOffset === undefined ? {} : { labelOffset: cached.labelOffset }),
      }
    }
    const detailed = renderAssistantBlockDetailed({
      key: DRAFT_SOURCE,
      text: draft.text,
      thinking: draft.thinking,
      interrupted: false,
      width,
      i18n: this.i18n,
      theme: this.theme,
      thinkingExpanded,
      cache: this.markdownCache,
      showThinkingToggleHint: !forcedCollapsed,
      thinkingRunning: this.draftThinkingRunning(),
      thinkingFrame: frame,
      showCodeHints: this.codeHintSelectionFor(DRAFT_SOURCE),
    })
    this.draftCacheKey = `${draft.text}\u0000${draft.thinking}`
    const label =
      detailed.textOffset !== undefined ? renderAssistantLabel(this.i18n, this.theme, width, copyShown) : undefined
    const labelLines = label === undefined ? [] : [label.line]
    const safe = this.sanitizeLines(
      detailed.textOffset === undefined
        ? detailed.lines
        : [
            ...detailed.lines.slice(0, detailed.textOffset),
            ...labelLines,
            '',
            ...detailed.lines.slice(detailed.textOffset),
          ],
    )
    const thinkingOffset = detailed.thinkingOffset
    const textOffset =
      detailed.textOffset === undefined ? undefined : detailed.textOffset + (labelLines.length > 0 ? 2 : 0)
    const labelOffset = detailed.textOffset
    const codeShift = detailed.textOffset === undefined ? 0 : labelLines.length + 1
    const codeBlocks =
      detailed.codeBlocks === undefined
        ? undefined
        : detailed.codeBlocks.map((block) => ({ ...block, offset: block.offset + codeShift }))
    const copyButton: CopyButtonBox | undefined =
      label?.copyButton !== undefined && detailed.textOffset !== undefined
        ? { offset: detailed.textOffset, ...label.copyButton }
        : undefined
    this.draftBlock = {
      width,
      forced: forcedCollapsed,
      thinking: thinkingExpanded,
      showThinking: true,
      copyShown,
      presentedHintShown: false,
      codeHintsKey,
      planKey: 'draft',
      bucket,
      lines: safe,
      ...(thinkingOffset === undefined ? {} : { thinkingOffset }),
      ...(textOffset === undefined ? {} : { textOffset }),
      ...(codeBlocks === undefined ? {} : { codeBlocks }),
      ...(copyButton === undefined ? {} : { copyButton }),
      ...(labelOffset === undefined ? {} : { labelOffset }),
    }
    return {
      source: DRAFT_SOURCE,
      lines: safe,
      reused: false,
      ...(thinkingOffset === undefined ? {} : { thinkingOffset }),
      ...(textOffset === undefined ? {} : { textOffset }),
      ...(codeBlocks === undefined ? {} : { codeBlocks }),
      ...(copyButton === undefined ? {} : { copyButton }),
      ...(labelOffset === undefined ? {} : { labelOffset }),
    }
  }

  private draftMatches(): boolean {
    if (this.draftBlock === undefined) return false
    const overrideKey = this.draftOverrideKey()
    const forcedCollapsed = this.isForcedCollapsed(overrideKey)
    const effective = forcedCollapsed ? false : this.effectiveThinkingExpanded(overrideKey)
    const copyShown = (this.draft?.text.trim() ?? '') !== '' && this.shouldShowCopy(DRAFT_LABEL_ID)
    const codeHintsKey = this.codeHintsKeyFor(DRAFT_SOURCE)
    return (
      this.draftBlock.forced === forcedCollapsed &&
      this.draftBlock.thinking === effective &&
      this.draftBlock.copyShown === copyShown &&
      this.draftBlock.presentedHintShown === false &&
      this.draftBlock.codeHintsKey === codeHintsKey &&
      this.draftCacheKey === `${this.draft?.text ?? ''}\u0000${this.draft?.thinking ?? ''}`
    )
  }
}
