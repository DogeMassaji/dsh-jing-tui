import assert from 'node:assert/strict'
import test from 'node:test'
import { isAttachmentError as dshIsAttachmentError } from '@deepseek-ai/dsh-attachment'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  buildForkSeed as dshBuildForkSeed,
  SessionLogOffset as dshLogOffset,
  SessionSeq as dshSeq,
} from '@deepseek-ai/dsh-session'
import { isAttachmentError } from '../src/adapters/dsh/attachment-error.js'
import { buildForkSeed, SessionLogOffset, SessionSeq } from '../src/adapters/dsh/fork-seed.js'

const CODES = [
  'TOO_MANY_IMAGES',
  'IMAGES_TOO_LARGE',
  'UNSUPPORTED_IMAGE_TYPE',
  'INVALID_IMAGE_BASE64',
  'INVALID_IMAGE',
  'IMAGE_TYPE_MISMATCH',
  'IMAGE_TOO_LARGE',
  'IMAGE_TOO_MANY_PIXELS',
  'IMAGE_DIMENSION_TOO_LARGE',
  'INVALID_FILE_BASE64',
  'INVALID_ATTACHMENT_REF',
  'ATTACHMENT_CORRUPT',
  'ATTACHMENT_WRITE_FAILED',
  'ATTACHMENT_NOT_FOUND',
  'ATTACHMENT_READ_FAILED',
  'ATTACHMENT_PROJECTION_UNSUPPORTED',
  'IMAGE_REQUEST_TOO_LARGE',
  'ATTACHMENT_FILES_UNSUPPORTED',
]

test('local isAttachmentError matches the host guard for known and unknown errors', () => {
  for (const code of CODES) {
    const error = Object.assign(new Error(code), { code })
    assert.equal(isAttachmentError(error), true, `local recognizes ${code}`)
    assert.equal(dshIsAttachmentError(error), true, `host recognizes ${code}`)
    for (const make of [() => ({ code }), () => new Error(code)]) {
      const value = make()
      assert.equal(isAttachmentError(value), false, `local rejects non-attachment ${code}`)
      assert.equal(dshIsAttachmentError(value), false, `host rejects non-attachment ${code}`)
      assert.equal(isAttachmentError(value), dshIsAttachmentError(value), code)
    }
  }
  for (const value of [null, undefined, 'ATTACHMENT_NOT_FOUND', new Error('x')]) {
    assert.equal(isAttachmentError(value), false)
    assert.equal(dshIsAttachmentError(value), false)
    assert.equal(isAttachmentError(value), dshIsAttachmentError(value))
  }
  const unknown = Object.assign(new Error('unknown'), { code: 'NOT_AN_ATTACHMENT_CODE' })
  assert.equal(isAttachmentError(unknown), false)
  assert.equal(dshIsAttachmentError(unknown), false)
})

test('local sequence validators match the host validators', () => {
  for (const value of [0, 1, 42, Number.MAX_SAFE_INTEGER]) {
    assert.equal(SessionSeq(value), dshSeq(value))
    assert.equal(SessionLogOffset(value), dshLogOffset(value))
  }
  for (const value of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, -0]) {
    assert.throws(
      () => SessionSeq(value),
      (error: Error) =>
        error.message ===
        (() => {
          try {
            dshSeq(value)
            return ''
          } catch (hostError) {
            return (hostError as Error).message
          }
        })(),
    )
    assert.throws(
      () => SessionLogOffset(value),
      (error: Error) =>
        error.message ===
        (() => {
          try {
            dshLogOffset(value)
            return ''
          } catch (hostError) {
            return (hostError as Error).message
          }
        })(),
    )
  }
})

function ev(
  type: string,
  seq: number,
  data: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): SessionEvent {
  return { type, seq, time: 1_000 + seq, data, ...extra } as unknown as SessionEvent
}

function assistantWithCall(callId: string, seq: number, turn = 1, step = 1): SessionEvent {
  return ev('assistant/message', seq, {
    turn,
    step,
    message: {
      id: `assistant-${seq}`,
      role: 'assistant',
      content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: '{}' }],
      source: { kind: 'model' },
    },
    stream: [],
  })
}

const SCENARIOS: Record<string, SessionEvent[]> = {
  balanced: [
    ev('turn/start', 0, { turn: 1 }),
    ev('step/start', 1, { turn: 1, step: 1 }),
    ev('turn/end', 2, { turn: 1, reason: { kind: 'completed' } }),
  ],
  openTurnOnly: [
    ev('turn/start', 0, { turn: 1 }),
    ev('user/message', 1, { id: 'u1', role: 'user', content: [], source: { kind: 'user' } }),
  ],
  openTurnWithStep: [ev('turn/start', 0, { turn: 1 }), ev('step/start', 1, { turn: 1, step: 1 })],
  toolCallNotStarted: [
    ev('turn/start', 0, { turn: 1 }),
    ev('step/start', 1, { turn: 1, step: 1 }),
    assistantWithCall('call-a', 2),
  ],
  toolCallStarted: [
    ev('turn/start', 0, { turn: 1 }),
    ev('step/start', 1, { turn: 1, step: 1 }),
    assistantWithCall('call-b', 2),
    ev('tool/call', 3, { turn: 1, step: 1, callId: 'call-b', name: 'bash', arguments: '{}' }),
  ],
  toolCallCompleted: [
    ev('turn/start', 0, { turn: 1 }),
    ev('step/start', 1, { turn: 1, step: 1 }),
    assistantWithCall('call-c', 2),
    ev('tool/call', 3, { turn: 1, step: 1, callId: 'call-c', name: 'bash', arguments: '{}' }),
    ev(
      'tool/result',
      4,
      {
        turn: 1,
        step: 1,
        message: {
          id: 'result-c',
          role: 'tool',
          toolCallId: 'call-c',
          content: [{ type: 'text', text: 'ok' }],
          source: { kind: 'tool', callId: 'call-c' },
        },
      },
      { surfaceOp: 'append' },
    ),
  ],
  priorTurnClosedThenOpen: [
    ev('turn/start', 0, { turn: 1 }),
    ev('step/start', 1, { turn: 1, step: 1 }),
    assistantWithCall('call-d', 2),
    ev('tool/call', 3, { turn: 1, step: 1, callId: 'call-d', name: 'bash', arguments: '{}' }),
    ev(
      'tool/result',
      4,
      {
        turn: 1,
        step: 1,
        message: { id: 'r-d', role: 'tool', source: { kind: 'tool', callId: 'call-d' } },
      },
      { surfaceOp: 'append' },
    ),
    ev('turn/end', 5, { turn: 1, reason: { kind: 'completed' } }),
    ev('turn/start', 6, { turn: 2 }),
    ev('step/start', 7, { turn: 2, step: 1 }),
  ],
  toolCallResultReplace: [
    ev('turn/start', 0, { turn: 1 }),
    ev('step/start', 1, { turn: 1, step: 1 }),
    assistantWithCall('call-e', 2),
    ev('tool/call', 3, { turn: 1, step: 1, callId: 'call-e', name: 'bash', arguments: '{}' }),
    ev(
      'tool/result',
      4,
      {
        turn: 1,
        step: 1,
        message: { id: 'r-e', role: 'tool', source: { kind: 'tool', callId: 'call-e' } },
      },
      { surfaceOp: 'replace' },
    ),
  ],
}

test('local buildForkSeed matches the host implementation across boundary scenarios', () => {
  for (const [name, events] of Object.entries(SCENARIOS)) {
    for (let boundary = 0; boundary < events.length; boundary += 1) {
      const local = buildForkSeed(events, SessionSeq(boundary))
      const host = dshBuildForkSeed(events, dshSeq(boundary))
      assert.deepEqual(local, host, `${name} at boundary ${boundary}`)
      assert.equal(new Set(local.map((event) => event.seq)).size, local.length, `${name} seq unique`)
    }
  }
})

function errorMessage(run: () => unknown): string {
  try {
    run()
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

test('local buildForkSeed rejects empty and out-of-range boundaries like the host', () => {
  const events = SCENARIOS.balanced ?? []
  for (const [name, input, boundary] of [
    ['empty', [], 0],
    ['negative', events, -1],
    ['past end', events, events.length],
  ] as const) {
    const local = errorMessage(() => buildForkSeed(input, boundary as never))
    const host = errorMessage(() => dshBuildForkSeed(input, boundary as never))
    assert.notEqual(local, '', `${name} throws locally`)
    assert.equal(local, host, `${name} error message matches`)
  }
})
