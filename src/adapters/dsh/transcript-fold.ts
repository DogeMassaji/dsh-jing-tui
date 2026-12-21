import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { contentImages, contentText, parseToolArguments, reasoningText } from '../../core/transcript/messages.js'
import type {
  ContentBlock,
  NoticeMessageKey,
  PresentedFile,
  SubCallSlot,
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
    case 'user/message':
    case 'assistant/message':
    case 'tool/call':
    case 'tool/result':
    case 'turn/start':
    case 'turn/end':
    case 'assistant/attempt':
    case 'llm/retry':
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
      ...(state.todos === undefined ? {} : { todos: state.todos }),
      ...(state.todosUpdatedAt === undefined ? {} : { todosUpdatedAt: state.todosUpdatedAt }),
      ...(state.presentedByTurn === undefined ? {} : { presentedByTurn: state.presentedByTurn }),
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
    ...(state.todos === undefined ? {} : { todos: state.todos }),
    ...(state.todosUpdatedAt === undefined ? {} : { todosUpdatedAt: state.todosUpdatedAt }),
    ...(state.presentedByTurn === undefined ? {} : { presentedByTurn: state.presentedByTurn }),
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
  return todos as TodoItem[]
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

/**
 * Remove the current turn's derived todo row. During a running turn it is the
 * last entry; after turn/end it sits in the closing tail block before the footer.
 */
function removeLatestTodo(entries: TranscriptEntry[], turnIndexByKey: Map<string, number>, turnOpen: boolean): void {
  const removeAt = (index: number): void => {
    const [removed] = entries.splice(index, 1)
    if (removed !== undefined) turnIndexByKey.delete(removed.key)
  }
  const last = entries[entries.length - 1]
  if (last?.kind === 'todo') {
    removeAt(entries.length - 1)
    return
  }
  if (turnOpen) return
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry === undefined) continue
    if (entry.kind === 'turn') {
      for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        const candidate = entries[cursor]
        if (candidate === undefined) break
        if (candidate.kind === 'todo') {
          removeAt(cursor)
          return
        }
        if (candidate.kind === 'presented') continue
        if (candidate.kind === 'notice' && candidate.messageKey === 'notice.turnError') continue
        return
      }
      return
    }
  }
}

/** Keep the running turn's todo row last with a non-decreasing seq. */
function moveTodoToTail(entries: TranscriptEntry[]): void {
  const last = entries[entries.length - 1]
  if (last === undefined || last.kind === 'todo') return
  for (let index = entries.length - 2; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry?.kind !== 'todo') continue
    entries.splice(index, 1)
    entries.push({ ...entry, seq: last.seq })
    return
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
  let todos = state.todos
  let todosUpdatedAt = state.todosUpdatedAt
  let presentedByTurn = state.presentedByTurn
  const ensureTurn = (): number => {
    if (!turnOpen) {
      if (todos !== undefined && todos.length > 0) removeLatestTodo(entries, turnIndexByKey, false)
      todos = undefined
      todosUpdatedAt = undefined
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
      if (snapshot.length === 0) {
        if (todos !== undefined && todos.length > 0) removeLatestTodo(entries, turnIndexByKey, turnOpen)
        todos = []
        todosUpdatedAt = event.time
      } else {
        ensureTurn()
        if (todos !== undefined && todos.length > 0) removeLatestTodo(entries, turnIndexByKey, turnOpen)
        todos = [...snapshot]
        todosUpdatedAt = event.time
        const entry: TranscriptEntry = {
          kind: 'todo',
          key: `todo:${turnCount}`,
          seq: event.seq,
          todos,
        }
        entries.push(entry)
        markTurn(entry.key)
      }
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
        if (todos !== undefined && todos.length > 0) removeLatestTodo(entries, turnIndexByKey, turnOpen)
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
        if (todos !== undefined && todos.length > 0) {
          const todoEntry: TranscriptEntry = {
            kind: 'todo',
            key: `todo:${turn}`,
            seq: event.seq,
            todos,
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

      default: {
        // PTC dispatch events are declared by `dsh-tool-executor-ptc`, which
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

  if (turnOpen && type !== 'turn/end' && type !== 'todo/write' && todos !== undefined && todos.length > 0) {
    moveTodoToTail(entries)
  }

  state.lastSeq = Math.max(state.lastSeq, event.seq)
  state.turnStartedAt = turnStartedAt
  state.lastTurnDurationMs = lastTurnDurationMs
  state.turnCount = turnCount
  state.turnOpen = turnOpen
  state.turnIndexByKey = turnIndexByKey
  state.runningToolCount = runningToolCount
  state.title = title
  state.todos = todos
  state.todosUpdatedAt = todosUpdatedAt
  if (presentedByTurn === undefined) delete state.presentedByTurn
  else state.presentedByTurn = presentedByTurn
}
