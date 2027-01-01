import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { contentImages, contentText, parseToolArguments, reasoningText } from '../../core/transcript/messages.js'
import type {
  ContentBlock,
  NoticeMessageKey,
  PresentedFile,
  SubCallSlot,
  SystemPromptEffectiveSection,
  SystemPromptFoldState,
  SystemPromptRetainedNode,
  SystemPromptSectionChange,
  SystemPromptSectionChangeKind,
  SystemPromptSectionRecords,
  SystemPromptUpdateMessage,
  TodoItem,
  ToolCallView,
  ToolCardData,
  ToolResolvers,
  ToolStatus,
  TranscriptEntry,
  TranscriptState,
} from '../../core/transcript/types.js'
import { MAX_SUB_CALL_DEPTH } from '../../core/transcript/types.js'

export function emptyTranscriptState(): TranscriptState {
  return {
    entries: [],
    seenSeq: new Set<number>(),
    lastSeq: 0,
    toolIndex: new Map<string, number>(),
    subCallIndex: new Map<string, SubCallSlot>(),
    turnCount: 0,
    turnOpen: false,
    turnIndexByKey: new Map<string, number>(),
    runningToolCount: 0,
  }
}

function notice(
  seq: number,
  level: 'info' | 'warn' | 'error',
  messageKey: NoticeMessageKey,
  params?: Readonly<Record<string, string | number>>,
): TranscriptEntry {
  return { kind: 'notice', key: `notice:${seq}`, seq, level, messageKey, ...(params === undefined ? {} : { params }) }
}

function failureStatus(code: string | undefined, isError: boolean | undefined): ToolStatus {
  if (code === 'SANDBOX_ESCALATION_REJECTED' || code === 'APPROVAL_REJECTED') return 'rejected'
  if (code === 'ABORTED' || code === 'SANDBOX_ESCALATION_CANCELLED') return 'cancelled'
  return isError === true ? 'failed' : 'ok'
}

function defaultCallView(name: string, rawArguments: string): ToolCallView {
  return {
    card: 'generic',
    title: name,
    rawInput: parseToolArguments(rawArguments),
  }
}

function updateTool(entries: TranscriptEntry[], index: number, patch: Partial<ToolCardData>): void {
  const entry = entries[index]
  if (entry === undefined || entry.kind !== 'tool') return
  entries[index] = { ...entry, tool: { ...entry.tool, ...patch } }
}

interface PtcDispatchStartData {
  rootCallId: string
  parentCallId: string
  subCallId: string
  name: string
  arguments: unknown
}

interface PtcDispatchData extends PtcDispatchStartData {
  isError: boolean
  content: readonly ContentBlock[]
  meta?: unknown
  error?: { name: string; code: string; reason?: string }
}

function stringifyArguments(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null'
  } catch {
    return 'null'
  }
}

function newToolCard(
  callId: string,
  name: string,
  argumentsValue: unknown,
  status: ToolStatus,
  time: number,
  resolvers: ToolResolvers,
): ToolCardData {
  const rawArguments = stringifyArguments(argumentsValue)
  return {
    callId,
    name,
    rawArguments,
    argumentsValue,
    status,
    startedAt: time,
    callView: resolvers.call?.(name, rawArguments) ?? defaultCallView(name, rawArguments),
  }
}

function toolAtPath(tool: ToolCardData, path: readonly number[]): ToolCardData | undefined {
  let current: ToolCardData | undefined = tool
  for (const index of path) {
    current = current?.subCalls?.[index]
    if (current === undefined) return undefined
  }
  return current
}

/** Rebuild only the `subCalls` arrays on the path to the patched card. */
function updateAtPath(tool: ToolCardData, path: readonly number[], patch: Partial<ToolCardData>): ToolCardData {
  if (path.length === 0) return { ...tool, ...patch }
  const [head, ...rest] = path
  const children = tool.subCalls ?? []
  const child = children[head]
  if (child === undefined) return tool
  const next = [...children]
  next[head] = updateAtPath(child, rest, patch)
  return { ...tool, subCalls: next }
}

/**
 * Append one child under `parent`. The sibling array is copied per append, so
 * one event costs O(path depth + sibling count); the PTC dispatch rate is
 * bounded by the tool executor, which keeps the quadratic total small.
 */
function appendSubCall(entries: TranscriptEntry[], parent: SubCallSlot, child: ToolCardData): number {
  const entry = entries[parent.root]
  if (entry?.kind !== 'tool') return -1
  const parentTool = toolAtPath(entry.tool, parent.path)
  if (parentTool === undefined) return -1
  const siblings = parentTool.subCalls ?? []
  entries[parent.root] = {
    ...entry,
    tool: updateAtPath(entry.tool, parent.path, { subCalls: [...siblings, child] }),
  }
  return siblings.length
}

function updateSubCall(entries: TranscriptEntry[], slot: SubCallSlot, patch: Partial<ToolCardData>): void {
  const entry = entries[slot.root]
  if (entry?.kind !== 'tool') return
  entries[slot.root] = { ...entry, tool: updateAtPath(entry.tool, slot.path, patch) }
}

function parentSlot(state: TranscriptState, parentCallId: string): SubCallSlot | undefined {
  const root = state.toolIndex.get(parentCallId)
  if (root !== undefined) return { root, path: [], depth: 1 }
  return state.subCallIndex.get(parentCallId)
}

function settledPatch(
  data: PtcDispatchData,
  existing: ToolCardData | undefined,
  time: number,
  resolvers: ToolResolvers,
): Partial<ToolCardData> {
  const isError = data.isError === true
  const code = data.error?.code
  const resultView = resolvers.result?.(
    existing?.name ?? data.name,
    existing?.rawArguments ?? stringifyArguments(data.arguments),
    { content: data.content, isError, meta: data.meta },
  )
  const errorText =
    data.error?.reason ?? (code === undefined ? undefined : `${data.error?.name ?? 'ToolError'} (${code})`)
  const images = contentImages(data.content)
  return {
    status: failureStatus(code, isError),
    endedAt: time,
    resultText: contentText(data.content),
    ...(images.length === 0 ? {} : { images }),
    ...(errorText === undefined ? {} : { error: errorText }),
    ...(code === undefined ? {} : { errorCode: code }),
    ...(resultView === undefined ? {} : { resultView }),
  }
}

function foldPtcStart(
  state: TranscriptState,
  entries: TranscriptEntry[],
  data: PtcDispatchStartData,
  time: number,
  resolvers: ToolResolvers,
): void {
  const parent = parentSlot(state, data.parentCallId)
  if (parent === undefined) return
  if (data.subCallId === data.parentCallId) return
  if (state.subCallIndex.has(data.subCallId)) return
  const depth = parent.depth + 1
  if (depth > MAX_SUB_CALL_DEPTH) return
  const child = newToolCard(data.subCallId, data.name, data.arguments, 'running', time, resolvers)
  const index = appendSubCall(entries, parent, child)
  if (index < 0) return
  ;(state.subCallIndex as Map<string, SubCallSlot>).set(data.subCallId, {
    root: parent.root,
    path: [...parent.path, index],
    depth,
  })
}

function foldPtcDispatch(
  state: TranscriptState,
  entries: TranscriptEntry[],
  data: PtcDispatchData,
  time: number,
  resolvers: ToolResolvers,
): void {
  const slot = state.subCallIndex.get(data.subCallId)
  if (slot !== undefined) {
    const entry = entries[slot.root]
    const existing = entry?.kind === 'tool' ? toolAtPath(entry.tool, slot.path) : undefined
    updateSubCall(entries, slot, settledPatch(data, existing, time, resolvers))
    return
  }
  // A settled dispatch without its start event still becomes a card, the way
  // the Web projector accepts a settle-first edge.
  const parent = parentSlot(state, data.parentCallId)
  if (parent === undefined) return
  if (data.subCallId === data.parentCallId) return
  const depth = parent.depth + 1
  if (depth > MAX_SUB_CALL_DEPTH) return
  const child = newToolCard(data.subCallId, data.name, data.arguments, 'ok', time, resolvers)
  const index = appendSubCall(entries, parent, {
    ...child,
    ...settledPatch(data, child, time, resolvers),
  })
  if (index < 0) return
  ;(state.subCallIndex as Map<string, SubCallSlot>).set(data.subCallId, {
    root: parent.root,
    path: [...parent.path, index],
    depth,
  })
}

/** Settle a running card and every running descendant when a turn closes. */
function settleRunningTool(tool: ToolCardData, time: number, cancelled: boolean): ToolCardData {
  const status = tool.status === 'running' ? (cancelled ? 'cancelled' : 'failed') : tool.status
  const subCalls = tool.subCalls?.map((child) => settleRunningTool(child, time, cancelled))
  const statusChanged = status !== tool.status
  const subCallsChanged = subCalls?.some((child, index) => child !== tool.subCalls?.[index]) ?? false
  if (!statusChanged && !subCallsChanged) return tool
  return {
    ...tool,
    status,
    ...(statusChanged ? { endedAt: time } : {}),
    ...(subCalls === undefined ? {} : { subCalls }),
  }
}

/**
 * Fold one durable session event into the UI transcript.
 *
 * The fold is idempotent by `seq`; replay and live delivery use the exact same
 * path. Unknown events are ignored rather than failing the transcript.
 */
export function applySessionEvent(
  state: TranscriptState,
  event: SessionEvent,
  resolvers: ToolResolvers = {},
): TranscriptState {
  if (state.seenSeq.has(event.seq)) return state
  return applySessionEvents(state, [event], resolvers)
}

/**
 * Fold a batch of events with one clone of the entry/tool/seq state. Hydration
 * uses this so a 10,000-event history is O(n) instead of copying the growing
 * transcript once per event.
 */
function affectsTranscript(type: string): boolean {
  switch (type) {
    case 'todo/write':
    case 'deliverables/presented':
    case 'system/message':
    case 'user/message':
    case 'assistant/message':
    case 'tool/call':
    case 'tool/result':
    case 'turn/start':
    case 'turn/end':
    case 'assistant/attempt':
    case 'llm/retry':
    case 'llm/retry-started':
    case 'session/title':
    case 'tool/ptc-dispatch-start':
    case 'tool/ptc-dispatch':
    case 'compaction/end':
      return true
    default:
      return false
  }
}

export function applySessionEvents(
  state: TranscriptState,
  events: readonly SessionEvent[],
  resolvers: ToolResolvers = {},
): TranscriptState {
  let pending = false
  let affects = false
  for (const event of events) {
    if (!state.seenSeq.has(event.seq)) {
      pending = true
      if (affectsTranscript(event.type as string)) affects = true
    }
  }
  if (!pending) return state
  if (!affects) {
    const seenSeq = new Set(state.seenSeq)
    let lastSeq = state.lastSeq
    for (const event of events) {
      if (seenSeq.has(event.seq)) continue
      seenSeq.add(event.seq)
      lastSeq = Math.max(lastSeq, event.seq)
    }
    return {
      entries: state.entries,
      seenSeq,
      lastSeq,
      toolIndex: state.toolIndex,
      subCallIndex: state.subCallIndex,
      turnCount: state.turnCount,
      turnOpen: state.turnOpen,
      turnIndexByKey: state.turnIndexByKey,
      runningToolCount: state.runningToolCount,
      ...(state.turnStartedAt === undefined ? {} : { turnStartedAt: state.turnStartedAt }),
      ...(state.lastTurnDurationMs === undefined ? {} : { lastTurnDurationMs: state.lastTurnDurationMs }),
      ...(state.title === undefined ? {} : { title: state.title }),
      ...(state.todosByTurn === undefined ? {} : { todosByTurn: state.todosByTurn }),
      ...(state.presentedByTurn === undefined ? {} : { presentedByTurn: state.presentedByTurn }),
      ...(state.systemPrompt === undefined ? {} : { systemPrompt: state.systemPrompt }),
    }
  }

  const draft: TranscriptState = {
    entries: [...state.entries],
    seenSeq: new Set(state.seenSeq),
    lastSeq: state.lastSeq,
    toolIndex: new Map(state.toolIndex),
    subCallIndex: new Map(state.subCallIndex),
    turnCount: state.turnCount,
    turnOpen: state.turnOpen,
    turnIndexByKey: new Map(state.turnIndexByKey),
    runningToolCount: state.runningToolCount,
    ...(state.turnStartedAt === undefined ? {} : { turnStartedAt: state.turnStartedAt }),
    ...(state.lastTurnDurationMs === undefined ? {} : { lastTurnDurationMs: state.lastTurnDurationMs }),
    ...(state.title === undefined ? {} : { title: state.title }),
    ...(state.todosByTurn === undefined ? {} : { todosByTurn: state.todosByTurn }),
    ...(state.presentedByTurn === undefined ? {} : { presentedByTurn: state.presentedByTurn }),
    ...(state.systemPrompt === undefined ? {} : { systemPrompt: state.systemPrompt }),
  }
  for (const event of events) foldOne(draft, event, resolvers)
  return draft
}

function rebuildIndexAfterRemoval(state: TranscriptState, entries: readonly TranscriptEntry[]): void {
  const toolIndex = state.toolIndex as Map<string, number>
  const subCallIndex = state.subCallIndex as Map<string, SubCallSlot>
  toolIndex.clear()
  subCallIndex.clear()
  const walk = (
    subCalls: readonly ToolCardData[] | undefined,
    root: number,
    parentPath: readonly number[],
    depth: number,
  ): void => {
    if (subCalls === undefined) return
    for (let index = 0; index < subCalls.length; index += 1) {
      const child = subCalls[index]
      if (child === undefined) continue
      const path = [...parentPath, index]
      subCallIndex.set(child.callId, { root, path, depth })
      walk(child.subCalls, root, path, depth + 1)
    }
  }
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry?.kind !== 'tool') continue
    toolIndex.set(entry.tool.callId, index)
    walk(entry.tool.subCalls, index, [], 2)
  }
}

/**
 * Drop attempt warnings superseded by a retry, success or final turn error so
 * a retried attempt never reads as a persistent failure.
 */
function removeAttemptNotices(
  state: TranscriptState,
  match: (turn: number | undefined, step: number | undefined) => boolean,
): void {
  const entries = state.entries as TranscriptEntry[]
  const removedKeys = new Set<string>()
  const kept: TranscriptEntry[] = []
  for (const entry of entries) {
    if (
      entry.kind === 'notice' &&
      entry.messageKey === 'notice.attempt' &&
      match(entry.attemptTurn, entry.attemptStep)
    ) {
      removedKeys.add(entry.key)
      continue
    }
    kept.push(entry)
  }
  if (removedKeys.size === 0) return
  entries.length = 0
  entries.push(...kept)
  const turnIndexByKey = state.turnIndexByKey as Map<string, number>
  for (const key of removedKeys) turnIndexByKey.delete(key)
  rebuildIndexAfterRemoval(state, entries)
}

function parseTodoSnapshot(data: unknown): readonly TodoItem[] | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const todos = (data as { todos?: unknown }).todos
  if (!Array.isArray(todos)) return undefined
  const snapshot: TodoItem[] = []
  for (const candidate of todos) {
    if (typeof candidate !== 'object' || candidate === null) return undefined
    const item = candidate as { content?: unknown; status?: unknown }
    if (typeof item.content !== 'string' || item.content.trim().length === 0) return undefined
    if (item.status !== 'pending' && item.status !== 'in_progress' && item.status !== 'completed') return undefined
    snapshot.push({ content: item.content, status: item.status })
  }
  return snapshot
}

interface ParsedPresented {
  turn: number
  files: PresentedFile[]
}

function parsePresentedData(data: unknown): ParsedPresented | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const record = data as { turn?: unknown; callId?: unknown; files?: unknown }
  if (typeof record.turn !== 'number' || !Number.isSafeInteger(record.turn) || record.turn <= 0) return undefined
  if (typeof record.callId !== 'string' || record.callId === '') return undefined
  if (!Array.isArray(record.files)) return undefined
  const files: PresentedFile[] = []
  for (const candidate of record.files) {
    if (typeof candidate !== 'object' || candidate === null) continue
    const file = candidate as { path?: unknown; description?: unknown }
    if (typeof file.path !== 'string' || file.path.trim().length === 0) continue
    if (file.description !== undefined && typeof file.description !== 'string') continue
    files.push(
      file.description === undefined ? { path: file.path } : { path: file.path, description: file.description },
    )
  }
  return { turn: record.turn, files }
}

/** Merge per turn: keep first occurrence order, latest declaration wins. */
function mergePresentedFiles(existing: readonly PresentedFile[], incoming: readonly PresentedFile[]): PresentedFile[] {
  const byPath = new Map<string, PresentedFile>()
  for (const file of existing) byPath.set(file.path, file)
  for (const file of incoming) byPath.set(file.path, file)
  return [...byPath.values()]
}

/** Remove the current turn's todo row before re-appending it at the tail. */
function removeTodoEntry(entries: TranscriptEntry[], turnIndexByKey: Map<string, number>, turn: number): void {
  const key = `todo:${turn}`
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index]?.key !== key) continue
    entries.splice(index, 1)
    turnIndexByKey.delete(key)
  }
}

/** Keep only the running turn's todo row last with a non-decreasing seq. */
function moveTodoToTail(entries: TranscriptEntry[], turn: number): void {
  const key = `todo:${turn}`
  const last = entries[entries.length - 1]
  if (last === undefined || last.key === key) return
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry?.key !== key) continue
    entries.splice(index, 1)
    entries.push({ ...entry, seq: Math.max(entry.seq, last.seq) })
    return
  }
}

interface ParsedTextBlock {
  type: 'text'
  text: string
}

interface ParsedOtherBlock {
  type: string
}

type ParsedContentBlock = ParsedTextBlock | ParsedOtherBlock

type ParsedSystemSection =
  | {
      name: string
      state: 'active'
      order: number
      contentIndex: number
      noticeIndex: readonly number[]
    }
  | { name: string; state: 'retired'; noticeIndex: readonly number[] }

interface ParsedSystemMessage {
  blocks: readonly ParsedContentBlock[]
  reset: boolean
  sections?: readonly ParsedSystemSection[]
}

type ParsedSurfaceOp = 'append' | { startSeq: number; endSeq: number }

interface ParsedSystemEvent {
  message: ParsedSystemMessage
  op: ParsedSurfaceOp
}

interface ReadSystemSections {
  message: SystemPromptUpdateMessage
  records: SystemPromptSectionRecords
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isBlockIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseNoticeIndex(value: unknown): readonly number[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const indices: number[] = []
  const seen = new Set<number>()
  for (const item of value) {
    if (!isBlockIndex(item)) return undefined
    if (seen.has(item)) return undefined
    seen.add(item)
    indices.push(item)
  }
  return indices
}

function parseSystemSections(value: unknown): readonly ParsedSystemSection[] | undefined {
  if (!Array.isArray(value)) return undefined
  const sections: ParsedSystemSection[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.name !== 'string') return undefined
    if (item.name.trim() === '') return undefined
    const noticeIndex = parseNoticeIndex(item.noticeIndex)
    if (noticeIndex === undefined) return undefined
    if (item.state === 'retired') {
      sections.push({ name: item.name, state: 'retired', noticeIndex })
      continue
    }
    if (item.state !== 'active') return undefined
    if (!isBlockIndex(item.contentIndex)) return undefined
    if (typeof item.order !== 'number' || !Number.isFinite(item.order)) return undefined
    sections.push({
      name: item.name,
      state: 'active',
      order: item.order,
      contentIndex: item.contentIndex,
      noticeIndex,
    })
  }
  return sections
}

function parseSystemEvent(event: SessionEvent): ParsedSystemEvent | undefined {
  const data = (event as unknown as { data?: unknown }).data
  if (!isRecord(data)) return undefined
  const message = data.message
  if (!isRecord(message) || message.role !== 'system') return undefined
  if (!Array.isArray(message.content)) return undefined
  const blocks: ParsedContentBlock[] = []
  for (const candidate of message.content) {
    if (!isRecord(candidate) || typeof candidate.type !== 'string') return undefined
    if (candidate.type === 'text') {
      if (typeof candidate.text !== 'string') return undefined
      blocks.push({ type: 'text', text: candidate.text })
    } else {
      blocks.push({ type: candidate.type })
    }
  }
  const source = message.source
  if (!isRecord(source) || source.kind !== 'system-prompt') return undefined
  let sections: readonly ParsedSystemSection[] | undefined
  if (source.sections !== undefined) {
    sections = parseSystemSections(source.sections)
    if (sections === undefined) return undefined
  }
  const rawOp = (event as unknown as { surfaceOp?: unknown }).surfaceOp
  let op: ParsedSurfaceOp
  if (rawOp === 'append') {
    op = 'append'
  } else if (isRecord(rawOp) && rawOp.op === 'replace' && isBlockIndex(rawOp.startSeq) && isBlockIndex(rawOp.endSeq)) {
    op = { startSeq: rawOp.startSeq, endSeq: rawOp.endSeq }
  } else {
    return undefined
  }
  return {
    message: {
      blocks,
      reset: source.reset === true,
      ...(sections === undefined ? {} : { sections }),
    },
    op,
  }
}

function systemBlockText(blocks: readonly ParsedContentBlock[], index: number): string {
  const block = blocks[index]
  return block !== undefined && 'text' in block ? block.text.trim() : ''
}

function extractSystemText(blocks: readonly ParsedContentBlock[]): string {
  return blocks
    .filter((block): block is ParsedTextBlock => block.type === 'text')
    .map((block) => block.text.trim())
    .filter((text) => text !== '')
    .join('\n\n')
}

function minimumBlockIndex(initial: number, indices: readonly number[]): number {
  let minimum = initial
  for (const index of indices) {
    if (index < minimum) minimum = index
  }
  return minimum
}

function readSystemSections(
  parsed: ParsedSystemMessage,
  baseline: readonly SystemPromptEffectiveSection[] | undefined,
): ReadSystemSections | undefined {
  if (parsed.sections === undefined) return undefined
  const before = new Map((baseline ?? []).map((section) => [section.name, section] as const))
  const attributed = new Set<number>()
  const active: SystemPromptEffectiveSection[] = []
  const retired: string[] = []
  const positioned: Array<{ at: number; change: SystemPromptSectionChange }> = []
  for (const section of parsed.sections) {
    const noticeIndex = section.noticeIndex
    for (const index of noticeIndex) attributed.add(index)
    const notices = noticeIndex.map((index) => systemBlockText(parsed.blocks, index)).filter((text) => text !== '')
    if (section.state === 'retired') {
      retired.push(section.name)
      positioned.push({
        at: minimumBlockIndex(Infinity, noticeIndex),
        change: { name: section.name, change: 'removed', text: '', notices },
      })
      continue
    }
    attributed.add(section.contentIndex)
    const text = systemBlockText(parsed.blocks, section.contentIndex)
    const previous = before.get(section.name)
    let change: SystemPromptSectionChangeKind
    if (previous === undefined) change = 'added'
    else if (previous.text !== text) change = text === '' ? 'cleared' : 'updated'
    else if (previous.order !== section.order) change = 'reordered'
    else change = 'unchanged'
    active.push({ name: section.name, order: section.order, text })
    positioned.push({
      at: minimumBlockIndex(section.contentIndex, noticeIndex),
      change: { name: section.name, change, text, notices },
    })
  }
  const reset = parsed.reset
  return {
    message: {
      reset,
      notices: parsed.blocks
        .map((_block, index) => (attributed.has(index) ? '' : systemBlockText(parsed.blocks, index)))
        .filter((text) => text !== ''),
      changes: positioned.sort((left, right) => left.at - right.at).map((item) => item.change),
    },
    records: { reset, active, retired },
  }
}

function effectiveSystemSections(
  nodes: readonly SystemPromptRetainedNode[],
): readonly SystemPromptEffectiveSection[] | undefined {
  let sections: Map<string, SystemPromptEffectiveSection> | undefined = new Map()
  for (const node of nodes) {
    if (node.records === undefined) {
      if (node.text !== '') sections = undefined
      continue
    }
    if (node.records.reset) sections = new Map()
    if (sections === undefined) continue
    for (const section of node.records.active) sections.set(section.name, section)
    for (const name of node.records.retired) sections.delete(name)
  }
  if (sections === undefined) return undefined
  return [...sections.values()].sort(
    (left, right) => left.order - right.order || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
  )
}

function foldSystemMessage(
  previous: SystemPromptFoldState | undefined,
  event: SessionEvent,
): { state: SystemPromptFoldState; entry?: TranscriptEntry } | undefined {
  const parsed = parseSystemEvent(event)
  if (parsed === undefined) return undefined
  const firstSeq = previous?.firstSeq ?? event.seq
  let nodes = previous?.nodes ?? []
  const previousReplacements = previous?.replacements ?? new Map<number, number>()
  const op = parsed.op
  const unknownEndpoint = (seq: number): boolean => seq < firstSeq && !previousReplacements.has(seq)
  const uncertain =
    previous?.uncertain === true || (op !== 'append' && (unknownEndpoint(op.startSeq) || unknownEndpoint(op.endSeq)))
  if (uncertain) {
    return {
      state: {
        firstSeq,
        uncertain: true,
        nodes: [],
        replacements: new Map(),
      },
    }
  }

  let replacements: ReadonlyMap<number, number> = previousReplacements
  let position: number = event.seq
  if (op !== 'append') {
    position = previousReplacements.get(op.startSeq) ?? op.startSeq
    const end = previousReplacements.get(op.endSeq) ?? op.endSeq
    nodes = nodes.filter((item) => item.position < position || item.position > end)
    const retained = new Map([...previousReplacements].filter(([, value]) => value < position || value > end))
    retained.set(event.seq, position)
    replacements = retained
  }

  const read = readSystemSections(parsed.message, previous?.sections)
  const update = op === 'append' && previous?.nodes.some((item) => item.text !== '') === true
  const text = extractSystemText(parsed.message.blocks)
  const node: SystemPromptRetainedNode = {
    position,
    seq: event.seq,
    text,
    ...(read === undefined ? {} : { records: read.records }),
  }
  const nextNodes = [...nodes, node].sort((left, right) => left.position - right.position)
  const sections = effectiveSystemSections(nextNodes)
  let entry: TranscriptEntry | undefined
  if (update) {
    const hasStructured =
      read !== undefined &&
      (read.records.active.length > 0 ||
        read.records.retired.length > 0 ||
        read.message.reset ||
        read.message.notices.length > 0)
    if (text !== '' || hasStructured) {
      entry = {
        kind: 'systemPrompt',
        key: `system-prompt:${event.seq}`,
        seq: event.seq,
        update: {
          text,
          ...(read === undefined ? {} : { message: read.message }),
        },
      }
    }
  }
  return {
    state: {
      firstSeq,
      uncertain: false,
      nodes: nextNodes,
      replacements,
      ...(sections === undefined ? {} : { sections }),
    },
    ...(entry === undefined ? {} : { entry }),
  }
}

function foldOne(state: TranscriptState, event: SessionEvent, resolvers: ToolResolvers): void {
  if (state.seenSeq.has(event.seq)) return
  const seenSeq = state.seenSeq as Set<number>
  seenSeq.add(event.seq)
  const entries = state.entries as TranscriptEntry[]
  let turnStartedAt = state.turnStartedAt
  let lastTurnDurationMs = state.lastTurnDurationMs
  let turnCount = state.turnCount
  let turnOpen = state.turnOpen
  let runningToolCount = state.runningToolCount
  // `applySessionEvents` already cloned the map for this batch; fold directly.
  const turnIndexByKey = state.turnIndexByKey as Map<string, number>
  let title = state.title
  let todosByTurn = state.todosByTurn
  let presentedByTurn = state.presentedByTurn
  let systemPrompt = state.systemPrompt
  const ensureTurn = (): number => {
    if (!turnOpen) {
      turnCount += 1
      turnOpen = true
    }
    return turnCount
  }
  const markTurn = (key: string): void => {
    if (turnOpen) turnIndexByKey.set(key, turnCount)
  }
  const type = event.type as string

  if (type === 'todo/write') {
    const snapshot = parseTodoSnapshot((event as unknown as { data?: unknown }).data)
    if (snapshot !== undefined) {
      const turn = ensureTurn()
      const nextMap = new Map(todosByTurn)
      nextMap.set(turn, snapshot)
      todosByTurn = nextMap
      removeTodoEntry(entries, turnIndexByKey, turn)
      const entry: TranscriptEntry = {
        kind: 'todo',
        key: `todo:${turn}`,
        seq: event.seq,
        todos: snapshot,
      }
      entries.push(entry)
      markTurn(entry.key)
    }
  } else if (type === 'deliverables/presented') {
    const parsed = parsePresentedData((event as unknown as { data?: unknown }).data)
    if (parsed !== undefined && parsed.files.length > 0) {
      const previous = presentedByTurn?.get(parsed.turn) ?? []
      const merged = mergePresentedFiles(previous, parsed.files)
      const nextMap = new Map(presentedByTurn)
      nextMap.set(parsed.turn, merged)
      presentedByTurn = nextMap

      const presentedKey = `presented:${parsed.turn}`
      const existingIndex = entries.findIndex((entry) => entry.key === presentedKey)
      if (existingIndex >= 0) {
        const existing = entries[existingIndex]
        if (existing?.kind === 'presented') entries[existingIndex] = { ...existing, files: merged }
      } else {
        let footerIndex = -1
        for (let index = entries.length - 1; index >= 0; index -= 1) {
          const entry = entries[index]
          if (entry?.kind === 'turn' && turnIndexByKey.get(entry.key) === parsed.turn) {
            footerIndex = index
            break
          }
        }
        if (footerIndex >= 0) {
          let insertAt = footerIndex
          while (insertAt > 0) {
            const previousEntry = entries[insertAt - 1]
            if (previousEntry === undefined) break
            if (
              previousEntry.key === `todo:${parsed.turn}` ||
              (previousEntry.kind === 'notice' && turnIndexByKey.get(previousEntry.key) === parsed.turn)
            ) {
              insertAt -= 1
              continue
            }
            break
          }
          const footer = entries[footerIndex]
          const presentedEntry: TranscriptEntry = {
            kind: 'presented',
            key: presentedKey,
            seq: footer?.seq ?? event.seq,
            files: merged,
          }
          entries.splice(insertAt, 0, presentedEntry)
          turnIndexByKey.set(presentedEntry.key, parsed.turn)
        }
      }
    }
  } else {
    switch (event.type) {
      case 'user/message': {
        if (event.data.source.kind !== 'user') break
        const text = contentText(event.data.content)
        const images = contentImages(event.data.content)
        if (text === '' && images.length === 0) break
        ensureTurn()
        const entry: TranscriptEntry = {
          kind: 'user',
          key: `user:${event.data.id}`,
          seq: event.seq,
          text,
          time: event.time,
          ...(images.length === 0 ? {} : { images }),
        }
        entries.push(entry)
        markTurn(entry.key)
        break
      }

      case 'assistant/message': {
        const text = contentText(event.data.message.content)
        const thinking = reasoningText(event.data.message.content)
        if (text === '' && thinking === '') break
        removeAttemptNotices(state, (turn, step) => turn === event.data.turn && step === event.data.step)
        ensureTurn()
        const entry: TranscriptEntry = {
          kind: 'assistant',
          key: `assistant:${event.data.message.id}`,
          seq: event.seq,
          text,
          thinking,
          interrupted: event.data.interrupted === true,
        }
        entries.push(entry)
        markTurn(entry.key)
        break
      }

      case 'tool/call': {
        const callView =
          resolvers.call?.(event.data.name, event.data.arguments) ??
          defaultCallView(event.data.name, event.data.arguments)
        const tool: ToolCardData = {
          callId: event.data.callId,
          name: event.data.name,
          rawArguments: event.data.arguments,
          argumentsValue: parseToolArguments(event.data.arguments),
          status: 'running',
          startedAt: event.time,
          callView,
        }
        const toolIndex = state.toolIndex as Map<string, number>
        toolIndex.set(event.data.callId, entries.length)
        ensureTurn()
        const entry: TranscriptEntry = { kind: 'tool', key: `tool:${event.data.callId}`, seq: event.seq, tool }
        entries.push(entry)
        markTurn(entry.key)
        runningToolCount += 1
        break
      }

      case 'tool/result': {
        const callId = event.data.message.toolCallId
        const errorCode = event.data.error?.code
        const isError = event.data.message.isError === true || event.data.error !== undefined
        const status = failureStatus(errorCode, isError)
        const resultText = contentText(event.data.message.content)
        const images = contentImages(event.data.message.content)
        const errorText =
          event.data.error?.reason ??
          (errorCode === undefined ? undefined : `${event.data.error?.name ?? 'ToolError'} (${errorCode})`)
        const index = state.toolIndex.get(callId)
        if (index !== undefined) {
          const existing = entries[index]
          const existingTool = existing?.kind === 'tool' ? existing.tool : undefined
          const resultView =
            existingTool === undefined || resolvers.result === undefined
              ? undefined
              : resolvers.result(existingTool.name, existingTool.rawArguments, {
                  content: event.data.message.content,
                  isError,
                  meta: event.data.meta,
                })
          if (existingTool?.status === 'running' && status !== 'running') runningToolCount -= 1
          updateTool(entries, index, {
            status,
            endedAt: event.time,
            resultText,
            ...(images.length === 0 ? {} : { images }),
            ...(errorText === undefined ? {} : { error: errorText }),
            ...(errorCode === undefined ? {} : { errorCode }),
            ...(resultView === undefined ? {} : { resultView }),
          })
        } else {
          const entry = notice(event.seq, isError ? 'error' : 'info', 'notice.orphanToolResult')
          entries.push(entry)
          if (turnOpen) markTurn(entry.key)
        }
        break
      }

      case 'turn/start': {
        ensureTurn()
        turnStartedAt = event.time
        break
      }

      case 'turn/end': {
        ensureTurn()
        const durationMs = turnStartedAt === undefined ? undefined : Math.max(0, event.time - turnStartedAt)
        if (durationMs !== undefined) lastTurnDurationMs = durationMs
        turnStartedAt = undefined
        const cancelled = event.data.reason.kind === 'aborted' || event.data.reason.kind === 'interrupted'
        for (let index = 0; index < entries.length; index += 1) {
          const entry = entries[index]
          if (entry?.kind === 'tool') {
            const tool = settleRunningTool(entry.tool, event.time, cancelled)
            if (tool !== entry.tool) {
              if (entry.tool.status === 'running') runningToolCount -= 1
              entries[index] = { ...entry, tool }
            }
          }
        }
        const outcome = cancelled ? 'stopped' : event.data.reason.kind === 'error' ? 'failed' : 'completed'
        if (event.data.reason.kind === 'error') {
          removeAttemptNotices(state, (turn) => turn === undefined || turn === turnCount)
        }
        const turn = turnCount
        removeTodoEntry(entries, turnIndexByKey, turn)
        const presentedFiles = presentedByTurn?.get(turn)
        if (presentedFiles !== undefined && presentedFiles.length > 0) {
          const presentedEntry: TranscriptEntry = {
            kind: 'presented',
            key: `presented:${turn}`,
            seq: event.seq,
            files: presentedFiles,
          }
          entries.push(presentedEntry)
          markTurn(presentedEntry.key)
        }
        const turnTodos = todosByTurn?.get(turn)
        if (turnTodos !== undefined) {
          const todoEntry: TranscriptEntry = {
            kind: 'todo',
            key: `todo:${turn}`,
            seq: event.seq,
            todos: turnTodos,
          }
          entries.push(todoEntry)
          markTurn(todoEntry.key)
        }
        if (event.data.reason.kind === 'error') {
          const reason = event.data.reason.error.message
          const errorNotice = notice(event.seq, 'error', 'notice.turnError', { reason })
          entries.push(errorNotice)
          markTurn(errorNotice.key)
        }
        const footer: TranscriptEntry = {
          kind: 'turn',
          key: `turn:${event.seq}`,
          seq: event.seq,
          outcome,
          reasonKind: event.data.reason.kind,
          endedAt: event.time,
          ...(outcome === 'completed' && durationMs !== undefined ? { durationMs } : {}),
        }
        entries.push(footer)
        markTurn(footer.key)
        turnOpen = false
        break
      }

      case 'assistant/attempt': {
        const data = (event as unknown as { data?: { turn?: unknown; step?: unknown } }).data
        const entry: TranscriptEntry = {
          ...notice(event.seq, 'warn', 'notice.attempt'),
          ...(typeof data?.turn === 'number' ? { attemptTurn: data.turn } : {}),
          ...(typeof data?.step === 'number' ? { attemptStep: data.step } : {}),
        }
        entries.push(entry)
        if (turnOpen) markTurn(entry.key)
        break
      }

      case 'session/title': {
        title = event.data.title
        break
      }

      case 'system/message': {
        const folded = foldSystemMessage(systemPrompt, event)
        if (folded !== undefined) {
          systemPrompt = folded.state
          if (folded.entry !== undefined) {
            ensureTurn()
            entries.push(folded.entry)
            markTurn(folded.entry.key)
          }
        }
        break
      }

      default: {
        // PTC dispatch events are declared by `dsh-tool-registry-ptc`, which
        // this package does not depend on; narrow the payload locally instead
        // of adding the package only for two event shapes.
        if (type === 'tool/ptc-dispatch-start') {
          foldPtcStart(state, entries, (event as unknown as { data: PtcDispatchStartData }).data, event.time, resolvers)
        } else if (type === 'tool/ptc-dispatch') {
          foldPtcDispatch(state, entries, (event as unknown as { data: PtcDispatchData }).data, event.time, resolvers)
        } else if (type === 'llm/retry') {
          const data = (event as unknown as { data?: { turn?: unknown; step?: unknown } }).data
          if (typeof data?.turn === 'number' && typeof data?.step === 'number') {
            removeAttemptNotices(state, (turn, step) => turn === data.turn && step === data.step)
          }
        } else if (type === 'llm/retry-started') {
          const data = (event as unknown as { data?: { retry?: unknown } }).data
          if (typeof data?.retry === 'number' && Number.isSafeInteger(data.retry) && data.retry > 0) {
            const entry = notice(event.seq, 'info', 'notice.retryStarted', { retry: data.retry })
            entries.push(entry)
            if (turnOpen) markTurn(entry.key)
          }
        } else if (type === 'compaction/end') {
          // `compaction/end` closes exactly one compaction attempt: `start` is
          // only the lock, `summary`/`prune` are the payload. Reporting the end
          // once keeps one notice per compaction instead of one per log event.
          // A failed attempt carries `error`; its `/compact` result already
          // reports the failure, so the transcript adds no second voice.
          const failed = (event.data as unknown as { error?: unknown }).error !== undefined
          if (!failed) {
            const entry = notice(event.seq, 'info', 'notice.compaction')
            entries.push(entry)
            if (turnOpen) markTurn(entry.key)
          }
        }
        break
      }
    }
  }

  if (turnOpen && type !== 'turn/end' && type !== 'todo/write' && todosByTurn?.has(turnCount) === true) {
    moveTodoToTail(entries, turnCount)
  }

  state.lastSeq = Math.max(state.lastSeq, event.seq)
  state.turnStartedAt = turnStartedAt
  state.lastTurnDurationMs = lastTurnDurationMs
  state.turnCount = turnCount
  state.turnOpen = turnOpen
  state.turnIndexByKey = turnIndexByKey
  state.runningToolCount = runningToolCount
  state.title = title
  if (todosByTurn === undefined) delete state.todosByTurn
  else state.todosByTurn = todosByTurn
  if (presentedByTurn === undefined) delete state.presentedByTurn
  else state.presentedByTurn = presentedByTurn
  if (systemPrompt === undefined) delete state.systemPrompt
  else state.systemPrompt = systemPrompt
}
