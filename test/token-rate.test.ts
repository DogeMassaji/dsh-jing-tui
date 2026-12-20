import assert from 'node:assert/strict'
import test from 'node:test'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import {
  endTokenRate,
  noteTokenRate,
  startTokenRate,
  streamChunkTokens,
  TOKEN_RATE_WINDOW_MS,
  tokenRateAt,
} from '../src/dsh/token-rate.js'

test('token rate is undefined until an active stream emits tokens', () => {
  assert.equal(tokenRateAt(undefined, 1_000), undefined)
  const started = startTokenRate(1_000)
  assert.equal(tokenRateAt(started, 1_500), undefined)
  const noted = noteTokenRate(started, 1_500, 100)
  assert.equal(tokenRateAt(noted, 2_500), 100, '100 estimated tokens over 1 second after the first delta')
})

test('token rate uses a sliding window and decays when output stalls', () => {
  let state = startTokenRate(0)
  state = noteTokenRate(state, 1_000, 50)
  state = noteTokenRate(state, 2_000, 50)
  assert.equal(tokenRateAt(state, 2_000), 100, '100 tokens over 1 second since the first delta')

  // At 3s both samples sit at the edge of the 2s window: 100 tokens over 2s.
  assert.equal(tokenRateAt(state, 3_000), 50)

  // Past both samples the stream is still active but emits nothing.
  assert.equal(tokenRateAt(state, 4_500), 0)
})

test('early samples divide by elapsed output time and respect the window cap', () => {
  const early = noteTokenRate(startTokenRate(1_000), 1_250, 50)
  assert.equal(tokenRateAt(early, 1_500), 200, '50 tokens over 0.25 seconds of output')
  assert.equal(tokenRateAt(early, 4_000), 0, 'the only sample has aged out after the 2s window')

  let capped = startTokenRate(1_000)
  capped = noteTokenRate(capped, 1_000, 50)
  capped = noteTokenRate(capped, 3_000, 50)
  assert.equal(tokenRateAt(capped, 3_500), 25, '50 tokens over the full 2 second window')
})

test('ending a stream removes the live rate and ignores later notes', () => {
  const started = noteTokenRate(startTokenRate(0), 1_000, 80)
  const ended = endTokenRate(started)
  assert.equal(tokenRateAt(ended, 1_000), undefined)
  assert.equal(noteTokenRate(ended, 2_000, 40), ended, 'a closed window ignores late deltas')
  assert.equal(noteTokenRate(undefined, 2_000, 40), undefined)
  assert.equal(noteTokenRate(started, 2_000, 0), started, 'zero-token deltas add no sample')
})

test('stream chunks estimate output tokens from text, reasoning and tool arguments', () => {
  const chunks: Array<[StreamChunk, number]> = [
    [{ type: 'text-delta', index: 0, text: '12345678' }, 2],
    [{ type: 'reasoning-delta', index: 0, text: 'abcd' }, 1],
    [
      { type: 'tool-call-delta', index: 1, id: 'call-1' as never, name: 'bash', argumentsDelta: '{"command":"x"}' },
      (4 + 15) / 4,
    ],
    [{ type: 'tool-call-delta', index: 1, id: 'call-1' as never, argumentsDelta: '1234' }, 1],
    [{ type: 'usage', usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } }, 0],
    [{ type: 'finish', reason: { kind: 'stop' } }, 0],
  ]
  for (const [chunk, expected] of chunks) assert.equal(streamChunkTokens(chunk), expected, chunk.type)
})

test('the window constant stays two seconds', () => {
  assert.equal(TOKEN_RATE_WINDOW_MS, 2_000)
})
