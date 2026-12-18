import type {
  SessionEvent,
  SessionLogOffset as SessionLogOffsetBrand,
  SessionSeq as SessionSeqBrand,
} from '@deepseek-ai/dsh-session'

/** Branded type matching the host's `SessionLogOffset`. */
export type SessionLogOffset = SessionLogOffsetBrand
/** Branded type matching the host's `SessionSeq`. */
export type SessionSeq = SessionSeqBrand

/** Validate a non-negative safe integer event sequence. */
export function SessionSeq(value: number): SessionSeq {
  if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
    throw new TypeError(`SessionSeq must be a non-negative safe integer, got ${String(value)}`)
  }
  return value as SessionSeq
}

/** Validate a non-negative safe integer log offset. */
export function SessionLogOffset(value: number): SessionLogOffset {
  if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
    throw new TypeError(`SessionLogOffset must be a non-negative safe integer, got ${String(value)}`)
  }
  return value as SessionLogOffset
}

const TOOL_NOT_STARTED = 'TOOL_NOT_STARTED'
const TOOL_OUTCOME_UNKNOWN = 'TOOL_OUTCOME_UNKNOWN'
const FORKED_CLOSER_TEXT = {
  started:
    'The history inherited by this branch records this tool call starting but does not include its result. The parent session may have completed it after the fork point. Decide whether to retry from the tool semantics: retry only if the operation is read-only or idempotent; if it may have side effects, first verify external state or ask the user. Do not retry blindly.',
  notStarted:
    'The history inherited by this branch has no record of this tool call starting. The parent session may have executed it after the fork point. Decide whether to retry from the tool semantics: retry only if the operation is read-only or idempotent; if it may have side effects, first verify external state or ask the user. Do not retry blindly.',
}

interface PendingCall {
  turn: number
  step: number
  callSeq?: number
}

interface ObservedEvent {
  readonly type?: unknown
  readonly seq: number
  readonly time: number
  readonly surfaceOp?: unknown
  readonly data?: Record<string, unknown>
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
  }
  return value
}

class ForkToolCallRecovery {
  private readonly pendingCalls = new Map<string, PendingCall>()
  private last: { seq: number; time: number } | undefined

  observe(raw: ObservedEvent): void {
    this.last = { seq: raw.seq, time: raw.time }
    const data = raw.data ?? {}
    switch (raw.type) {
      case 'turn/start':
      case 'turn/end':
      case 'step/end':
        this.pendingCalls.clear()
        break
      case 'assistant/message': {
        const message = data['message'] as { content?: readonly { type?: string; id?: string }[] } | undefined
        for (const block of message?.content ?? []) {
          if (block.type !== 'tool-call' || typeof block.id !== 'string') continue
          this.pendingCalls.set(block.id, { turn: Number(data['turn']), step: Number(data['step']) })
        }
        break
      }
      case 'tool/call': {
        const callId = typeof data['callId'] === 'string' ? data['callId'] : undefined
        const entry = callId === undefined ? undefined : this.pendingCalls.get(callId)
        if (entry !== undefined) entry.callSeq = raw.seq
        break
      }
      case 'tool/result': {
        if (raw.surfaceOp !== 'append') break
        const message = data['message'] as { source?: { callId?: unknown } } | undefined
        const callId = message?.source?.callId
        const entry = typeof callId === 'string' ? this.pendingCalls.get(callId) : undefined
        if (
          entry !== undefined
          && entry.turn === data['turn']
          && entry.step === data['step']
        ) {
          this.pendingCalls.delete(String(callId))
        }
        break
      }
      default:
        break
    }
  }

  results(): SessionEvent[] {
    if (this.last === undefined) return []
    let seq = this.last.seq + 1
    const time = this.last.time
    const results: SessionEvent[] = []
    for (const [callId, { turn, step, callSeq }] of this.pendingCalls) {
      const started = callSeq !== undefined
      const message = deepFreeze({
        id: `forked-tool-result-${callId}-${seq}`,
        role: 'tool',
        toolCallId: callId,
        isError: true,
        source: { kind: 'tool', callId },
        content: [
          {
            type: 'text',
            text: started ? FORKED_CLOSER_TEXT.started : FORKED_CLOSER_TEXT.notStarted,
          },
        ],
      })
      results.push({
        type: 'tool/result',
        seq: SessionSeq(seq++),
        time,
        data: {
          turn,
          step,
          message,
          error: started
            ? { name: 'ToolOutcomeUnknownError', code: TOOL_OUTCOME_UNKNOWN }
            : { name: 'ToolNotStartedError', code: TOOL_NOT_STARTED },
        },
        surfaceOp: 'append',
        ...(started ? { sourceEventSeqs: [callSeq] } : {}),
      } as unknown as SessionEvent)
    }
    return results
  }
}

/**
 * Copy an inclusive event prefix, mark the inherited cut, and close an open
 * tail with forked tool results, step and turn endings. Equivalent to the host
 * `buildForkSeed` for DSH 0.2.2-rc.5, without importing the host package.
 */
export function buildForkSeed(events: readonly SessionEvent[], boundary: SessionSeq): SessionEvent[] {
  const prefix = events.slice(0, boundary + 1)
  const cut = events[boundary] as unknown as ObservedEvent & SessionEvent
  prefix.push({
    type: 'session/end-seed',
    seq: SessionSeq(boundary + 1),
    time: cut.time,
    data: { inherited: true },
  } as unknown as SessionEvent)
  return prefix.concat(openTurnClosers(prefix))
}

function openTurnClosers(events: readonly SessionEvent[]): SessionEvent[] {
  let openTurn: number | null = null
  let openStep: number | null = null
  const recovery = new ForkToolCallRecovery()
  for (const raw of events) {
    const event = raw as unknown as ObservedEvent
    recovery.observe(event)
    const data = event.data ?? {}
    switch (event.type) {
      case 'turn/start':
        openTurn = Number(data['turn'])
        openStep = null
        break
      case 'turn/end':
        openTurn = null
        openStep = null
        break
      case 'step/start':
        openStep = Number(data['step'])
        break
      case 'step/end':
        openStep = null
        break
      default:
        break
    }
  }
  const last = events.at(-1) as unknown as ObservedEvent | undefined
  if (openTurn === null || last === undefined) return []
  const closers = recovery.results()
  let seq = last.seq + closers.length + 1
  const time = last.time
  if (openStep !== null) {
    closers.push({
      type: 'step/end',
      seq: SessionSeq(seq++),
      time,
      data: { turn: openTurn, step: openStep },
    } as unknown as SessionEvent)
  }
  closers.push({
    type: 'turn/end',
    seq: SessionSeq(seq++),
    time,
    data: { turn: openTurn, reason: { kind: 'forked' } },
  } as unknown as SessionEvent)
  return closers
}
