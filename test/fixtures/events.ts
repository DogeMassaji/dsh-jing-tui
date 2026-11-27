import type { SessionEvent } from '../../src/dsh/types.js'

let nextSeq = 1

export function resetFixtureSeq(): void {
  nextSeq = 1
}

export function event(type: string, data: unknown, options: { seq?: number; time?: number } = {}): SessionEvent {
  const seq = options.seq ?? nextSeq++
  return {
    type,
    seq,
    time: options.time ?? 1_000 + seq,
    data,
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
  options: { isError?: boolean; code?: string; reason?: string; meta?: unknown } = {},
): SessionEvent {
  return event('tool/result', {
    turn: 1,
    step: 1,
    message: {
      id: `tool-${nextSeq}`,
      role: 'tool',
      toolCallId: callId,
      content: [{ type: 'text', text }],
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

export function turnStart(time = 1_000): SessionEvent {
  return event('turn/start', { turn: 1 }, { time })
}

export function turnEnd(kind: 'completed' | 'aborted' | 'error' = 'completed', time = 3_500): SessionEvent {
  const reason =
    kind === 'error'
      ? { kind, error: { message: 'boom', code: 'UNKNOWN' } }
      : kind === 'aborted'
        ? { kind, reason: { kind: 'user' } }
        : { kind }
  return event('turn/end', { turn: 1, reason }, { time })
}
