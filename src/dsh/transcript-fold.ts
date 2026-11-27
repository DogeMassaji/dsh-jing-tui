import type { ToolCallView } from '@deepseek-ai/dsh-tools'
import { contentText, parseToolArguments, reasoningText } from './messages.js'
import type {
  SessionEvent,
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

function updateTool(
  state: TranscriptState,
  index: number,
  patch: Partial<ToolCardData>,
): TranscriptEntry[] {
  const entries = [...state.entries]
  const entry = entries[index]
  if (entry.kind !== 'tool') return entries
  entries[index] = { ...entry, tool: { ...entry.tool, ...patch } }
  return entries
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

  const seenSeq = new Set(state.seenSeq)
  seenSeq.add(event.seq)
  let entries = [...state.entries]
  let toolIndex = state.toolIndex
  let turnStartedAt = state.turnStartedAt
  let lastTurnDurationMs = state.lastTurnDurationMs
  let title = state.title
  const type = event.type as string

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
      const nextToolIndex = new Map(toolIndex)
      nextToolIndex.set(event.data.callId, entries.length)
      toolIndex = nextToolIndex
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
        const existing = state.entries[index]
        const existingTool = existing.kind === 'tool' ? existing.tool : undefined
        const resultView =
          existingTool === undefined || resolvers.result === undefined
            ? undefined
            : resolvers.result(existingTool.name, existingTool.rawArguments, {
                content: event.data.message.content,
                isError,
                meta: event.data.meta,
              })
        entries = updateTool(state, index, {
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
      if (turnStartedAt !== undefined) lastTurnDurationMs = Math.max(0, event.time - turnStartedAt)
      turnStartedAt = undefined
      const cancelled =
        event.data.reason.kind === 'aborted' || event.data.reason.kind === 'interrupted'
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index]
        if (entry.kind === 'tool' && entry.tool.status === 'running') {
          entries[index] = {
            ...entry,
            tool: { ...entry.tool, status: cancelled ? 'cancelled' : 'failed', endedAt: event.time },
          }
        }
      }
      if (event.data.reason.kind === 'aborted') {
        entries.push(notice(event.seq, 'warn', 'notice.turnInterrupted'))
      } else if (event.data.reason.kind === 'error') {
        const reason = event.data.reason.error.message
        entries.push(notice(event.seq, 'error', 'notice.turnError', { reason }))
      }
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
      if (type.startsWith('compaction/') && type !== 'compaction/start') {
        entries.push(notice(event.seq, 'info', 'notice.compaction'))
      }
      break
    }
  }

  return {
    entries,
    seenSeq,
    lastSeq: Math.max(state.lastSeq, event.seq),
    toolIndex,
    ...(turnStartedAt === undefined ? {} : { turnStartedAt }),
    ...(lastTurnDurationMs === undefined ? {} : { lastTurnDurationMs }),
    ...(title === undefined ? {} : { title }),
  }
}
