import type { ToolCallView } from '@deepseek-ai/dsh-tools'
import { contentText, parseToolArguments, reasoningText } from './messages.js'
import type {
  SessionEvent,
  TodoItem,
  ToolCardData,
  ToolResolvers,
  ToolStatus,
  TranscriptEntry,
  TranscriptState,
} from './types.js'

export function emptyTranscriptState(): TranscriptState {
  return {
    entries: [],
    seenSeq: new Set<number>(),
    lastSeq: 0,
    toolIndex: new Map<string, number>(),
  }
}

function notice(
  seq: number,
  level: 'info' | 'warn' | 'error',
  messageKey: string,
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
export function applySessionEvents(
  state: TranscriptState,
  events: readonly SessionEvent[],
  resolvers: ToolResolvers = {},
): TranscriptState {
  let pending = false
  for (const event of events) {
    if (!state.seenSeq.has(event.seq)) {
      pending = true
      break
    }
  }
  if (!pending) return state

  const draft: TranscriptState = {
    entries: [...state.entries],
    seenSeq: new Set(state.seenSeq),
    lastSeq: state.lastSeq,
    toolIndex: new Map(state.toolIndex),
    ...(state.turnStartedAt === undefined ? {} : { turnStartedAt: state.turnStartedAt }),
    ...(state.lastTurnDurationMs === undefined ? {} : { lastTurnDurationMs: state.lastTurnDurationMs }),
    ...(state.title === undefined ? {} : { title: state.title }),
    ...(state.todos === undefined ? {} : { todos: state.todos }),
    ...(state.todosUpdatedAt === undefined ? {} : { todosUpdatedAt: state.todosUpdatedAt }),
  }
  for (const event of events) foldOne(draft, event, resolvers)
  return draft
}

function foldOne(state: TranscriptState, event: SessionEvent, resolvers: ToolResolvers): void {
  if (state.seenSeq.has(event.seq)) return
  const seenSeq = state.seenSeq as Set<number>
  seenSeq.add(event.seq)
  const entries = state.entries as TranscriptEntry[]
  let turnStartedAt = state.turnStartedAt
  let lastTurnDurationMs = state.lastTurnDurationMs
  let title = state.title
  let todos = state.todos
  let todosUpdatedAt = state.todosUpdatedAt
  const type = event.type as string

  if (type === 'todo/write') {
    const data = (event as unknown as { data: { todos: readonly TodoItem[] } }).data
    todos = [...data.todos]
    todosUpdatedAt = event.time
  } else {
    switch (event.type) {
      case 'user/message': {
        if (event.data.source.kind !== 'user') break
        const text = contentText(event.data.content)
        if (text === '') break
        entries.push({
          kind: 'user',
          key: `user:${event.data.id}`,
          seq: event.seq,
          text,
        })
        break
      }

      case 'assistant/message': {
        const text = contentText(event.data.message.content)
        const thinking = reasoningText(event.data.message.content)
        if (text === '' && thinking === '') break
        entries.push({
          kind: 'assistant',
          key: `assistant:${event.data.message.id}`,
          seq: event.seq,
          text,
          thinking,
          interrupted: event.data.interrupted === true,
        })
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
        entries.push({ kind: 'tool', key: `tool:${event.data.callId}`, seq: event.seq, tool })
        break
      }

      case 'tool/result': {
        const callId = event.data.message.toolCallId
        const errorCode = event.data.error?.code
        const isError = event.data.message.isError === true || event.data.error !== undefined
        const status = failureStatus(errorCode, isError)
        const resultText = contentText(event.data.message.content)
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
          updateTool(entries, index, {
            status,
            endedAt: event.time,
            resultText,
            ...(errorText === undefined ? {} : { error: errorText }),
            ...(resultView === undefined ? {} : { resultView }),
          })
        } else {
          entries.push(notice(event.seq, isError ? 'error' : 'info', 'notice.orphanToolResult'))
        }
        break
      }

      case 'turn/start': {
        turnStartedAt = event.time
        break
      }

      case 'turn/end': {
        const durationMs =
          turnStartedAt === undefined ? undefined : Math.max(0, event.time - turnStartedAt)
        if (durationMs !== undefined) lastTurnDurationMs = durationMs
        turnStartedAt = undefined
        const cancelled =
          event.data.reason.kind === 'aborted' || event.data.reason.kind === 'interrupted'
        for (let index = 0; index < entries.length; index += 1) {
          const entry = entries[index]
          if (entry?.kind === 'tool' && entry.tool.status === 'running') {
            entries[index] = {
              ...entry,
              tool: { ...entry.tool, status: cancelled ? 'cancelled' : 'failed', endedAt: event.time },
            }
          }
        }
        const outcome =
          cancelled ? 'stopped' : event.data.reason.kind === 'error' ? 'failed' : 'completed'
        if (event.data.reason.kind === 'error') {
          const reason = event.data.reason.error.message
          entries.push(notice(event.seq, 'error', 'notice.turnError', { reason }))
        }
        entries.push({
          kind: 'turn',
          key: `turn:${event.seq}`,
          seq: event.seq,
          outcome,
          ...(outcome === 'completed' && durationMs !== undefined ? { durationMs } : {}),
        })
        break
      }

      case 'assistant/attempt': {
        entries.push(notice(event.seq, 'warn', 'notice.attempt'))
        break
      }

      case 'session/title': {
        title = event.data.title
        break
      }

      default: {
        // `compaction/end` closes exactly one compaction attempt: `start` is
        // only the lock, `summary`/`prune` are the payload. Reporting the end
        // once keeps one notice per compaction instead of one per log event.
        // A failed attempt carries `error`; its `/compact` result already
        // reports the failure, so the transcript adds no second voice.
        if (type === 'compaction/end') {
          const failed = (event.data as unknown as { error?: unknown }).error !== undefined
          if (!failed) entries.push(notice(event.seq, 'info', 'notice.compaction'))
        }
        break
      }
    }
  }

  state.lastSeq = Math.max(state.lastSeq, event.seq)
  state.turnStartedAt = turnStartedAt
  state.lastTurnDurationMs = lastTurnDurationMs
  state.title = title
  state.todos = todos
  state.todosUpdatedAt = todosUpdatedAt
}

/**
 * A UI-owned transcript row (command output, local failure) pinned to the fold
 * point it belongs to. `afterSeq` is the last durable event folded when the
 * row was pushed; merging by it keeps command output next to the events that
 * produced it instead of letting every later event stream past it.
 */
export interface LocalTranscriptEntry {
  entry: TranscriptEntry
  afterSeq: number
}

/**
 * Interleave UI-owned rows into the folded transcript without re-sorting the
 * durable entries, whose order the fold already guarantees.
 */
export function mergeLocalEntries(
  entries: readonly TranscriptEntry[],
  locals: readonly LocalTranscriptEntry[],
): TranscriptEntry[] {
  if (locals.length === 0) return [...entries]
  const merged: TranscriptEntry[] = []
  let cursor = 0
  for (const local of locals) {
    let entry = entries[cursor]
    while (entry !== undefined && entry.seq <= local.afterSeq) {
      merged.push(entry)
      cursor += 1
      entry = entries[cursor]
    }
    merged.push(local.entry)
  }
  for (let index = cursor; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry !== undefined) merged.push(entry)
  }
  return merged
}
