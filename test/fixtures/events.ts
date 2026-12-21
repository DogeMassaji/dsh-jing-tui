import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { PresentedFile, TodoItem } from '../../src/core/transcript/types.js'

let nextSeq = 1

export function resetFixtureSeq(): void {
  nextSeq = 1
}

export function event(
  type: string,
  data: unknown,
  options: { seq?: number; time?: number; surfaceOp?: unknown } = {},
): SessionEvent {
  const seq = options.seq ?? nextSeq++
  return {
    type,
    seq,
    time: options.time ?? 1_000 + seq,
    data,
    ...(options.surfaceOp === undefined ? {} : { surfaceOp: options.surfaceOp }),
  } as unknown as SessionEvent
}

export function userMessage(text: string, sourceKind = 'user'): SessionEvent {
  return event('user/message', {
    id: `user-${nextSeq}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: sourceKind },
  })
}

export function assistantMessage(
  text: string,
  thinking = '',
  options: { interrupted?: true; id?: string } = {},
): SessionEvent {
  const content: unknown[] = []
  if (thinking !== '') content.push({ type: 'reasoning', text: thinking })
  if (text !== '') content.push({ type: 'text', text })
  return event('assistant/message', {
    turn: 1,
    step: 1,
    message: {
      id: options.id ?? `assistant-${nextSeq}`,
      role: 'assistant',
      content,
      source: { kind: 'model' },
    },
    stream: [],
    ...(options.interrupted === true ? { interrupted: true } : {}),
  })
}

export function toolCall(callId: string, name: string, args: string): SessionEvent {
  return event('tool/call', { turn: 1, step: 1, callId, name, arguments: args })
}

export function toolResult(
  callId: string,
  text: string,
  options: {
    isError?: boolean
    code?: string
    reason?: string
    meta?: unknown
    images?: readonly unknown[]
  } = {},
): SessionEvent {
  return event('tool/result', {
    turn: 1,
    step: 1,
    message: {
      id: `tool-${nextSeq}`,
      role: 'tool',
      toolCallId: callId,
      content: [{ type: 'text', text }, ...(options.images ?? [])],
      source: { kind: 'tool' },
      isError: options.isError === true,
    },
    ...(options.code === undefined
      ? {}
      : {
          error: {
            name: 'ToolError',
            code: options.code,
            ...(options.reason === undefined ? {} : { reason: options.reason }),
          },
        }),
    ...(options.meta === undefined ? {} : { meta: options.meta }),
  })
}

export function todoWrite(todos: readonly TodoItem[], options: { time?: number } = {}): SessionEvent {
  return event('todo/write', { todos }, options)
}

export function presented(
  turn: number,
  callId: string,
  files: readonly PresentedFile[],
  options: { time?: number } = {},
): SessionEvent {
  return event('deliverables/presented', { turn, callId, files }, options)
}

export function turnStart(time = 1_000): SessionEvent {
  return event('turn/start', { turn: 1 }, { time })
}

export function turnEnd(
  kind: 'completed' | 'aborted' | 'interrupted' | 'error' = 'completed',
  time = 3_500,
): SessionEvent {
  const reason =
    kind === 'error'
      ? { kind, error: { message: 'boom', code: 'UNKNOWN' } }
      : kind === 'aborted'
        ? { kind, reason: { kind: 'user' } }
        : { kind }
  return event('turn/end', { turn: 1, reason }, { time })
}

export function compactionStart(compactionId = 'compaction-1'): SessionEvent {
  return event('compaction/start', { compactionId, turn: null })
}

export function compactionSummary(compactionId = 'compaction-1', shadowedTokenCount = 1_000): SessionEvent {
  return event('compaction/summary', {
    compactionId,
    summary: [{ type: 'text', text: 'condensed history' }],
    shadowedRange: { start: 1, end: 2 },
    shadowedSeqs: [1, 2],
    shadowedTokenCount,
  })
}

export function compactionEnd(compactionId = 'compaction-1', error?: string): SessionEvent {
  return event('compaction/end', {
    compactionId,
    turn: null,
    ...(error === undefined ? {} : { error }),
  })
}

export function compactionPrune(): SessionEvent {
  return event('compaction/prune', {
    shadowedRange: { start: 1, end: 2 },
    shadowedSeqs: [1, 2],
    shadowedTokenCount: 10,
  })
}

/** The `user/message` a compaction appends in place of the shadowed history. */
export function compactCheckpoint(text = 'condensed history', compactionId = 'compaction-1'): SessionEvent {
  return event('user/message', {
    id: `user-${nextSeq}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'compact-checkpoint', compactionId },
  })
}

export function ptcStart(
  parentCallId: string,
  subCallId: string,
  name: string,
  args: unknown,
  rootCallId = parentCallId,
): SessionEvent {
  return event('tool/ptc-dispatch-start', {
    rootCallId,
    parentCallId,
    subCallId,
    name,
    arguments: args,
  })
}

export function ptcDispatch(
  parentCallId: string,
  subCallId: string,
  name: string,
  args: unknown,
  text: string,
  options: { isError?: boolean; code?: string; reason?: string; meta?: unknown; rootCallId?: string } = {},
): SessionEvent {
  return event('tool/ptc-dispatch', {
    rootCallId: options.rootCallId ?? parentCallId,
    parentCallId,
    subCallId,
    name,
    arguments: args,
    isError: options.isError === true,
    content: [{ type: 'text', text }],
    ...(options.code === undefined
      ? {}
      : {
          error: {
            name: 'ToolError',
            code: options.code,
            ...(options.reason === undefined ? {} : { reason: options.reason }),
          },
        }),
    ...(options.meta === undefined ? {} : { meta: options.meta }),
  })
}
