import assert from 'node:assert/strict'
import test from 'node:test'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import {
  noteTokenRate,
  startTokenRate,
  stopTokenRate,
  streamChunkTokens,
  TOKEN_RATE_BUCKET_MS,
  TOKEN_RATE_MAX_SAMPLES,
  TOKEN_RATE_WINDOW_MS,
  tokenRateAt,
} from '../src/core/transcript/token-rate.js'

test('token rate is undefined until an active stream emits tokens', () => {
  assert.equal(tokenRateAt(undefined, 1_000), undefined)
  const started = startTokenRate(1_000)
  assert.equal(tokenRateAt(started, 1_500), undefined)
  const noted = noteTokenRate(started, 1_500, 100)
  assert.equal(tokenRateAt(noted, 2_000), 100, '100 tokens over 1s from stream start')
  assert.equal(tokenRateAt(noted, 5_000), 100, 'a pause keeps the last positive rate instead of zeroing')
})

test('token rate uses a sliding window and keeps the last positive value when output stalls', () => {
  let state = startTokenRate(0)
  state = noteTokenRate(state, 1_000, 50)
  state = noteTokenRate(state, 2_000, 50)
  assert.equal(tokenRateAt(state, 2_000), 50, '100 tokens over 2 seconds')

  // At 3.5s the first sample has left the window: 50 tokens over 2s.
  assert.equal(tokenRateAt(state, 3_500), 25)

  // Past both samples the stream is still active; keep the last positive rate.
  assert.equal(tokenRateAt(state, 5_000), 25)
})

test('early samples divide by time since stream start and respect the window cap', () => {
  const early = noteTokenRate(startTokenRate(0), 1_000, 100)
  assert.equal(tokenRateAt(early, 1_000), 100, '100 tokens over 1s from stream start')
  const afterLatency = noteTokenRate(startTokenRate(0), 1_500, 150)
  assert.equal(tokenRateAt(afterLatency, 1_500), 100, 'latency before the first delta counts in the window')

  let capped = startTokenRate(1_000)
  capped = noteTokenRate(capped, 1_000, 50)
  capped = noteTokenRate(capped, 3_000, 50)
  assert.equal(tokenRateAt(capped, 3_500), 25, '50 tokens over the full 2 second window')
})

test('ending a stream keeps the last rate and a new stream carries it until new output', () => {
  const started = noteTokenRate(startTokenRate(0), 1_000, 80)
  const ended = stopTokenRate(started, 1_000)
  assert.equal(tokenRateAt(ended, 1_000), 80)
  assert.equal(tokenRateAt(ended, 9_999), 80, 'a settled rate stays visible')
  assert.equal(noteTokenRate(ended, 2_000, 40), ended, 'a closed window ignores late deltas')
  assert.equal(noteTokenRate(undefined, 2_000, 40), undefined)
  assert.equal(noteTokenRate(started, 2_000, 0), started, 'zero-token deltas add no sample')

  const next = startTokenRate(2_000, ended.lastRate)
  assert.equal(tokenRateAt(next, 2_500), 80, 'the previous rate is visible before new output')
  const updated = noteTokenRate(next, 2_500, 50)
  assert.equal(tokenRateAt(updated, 3_000), 50, 'new output replaces the carried rate')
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

test('the window stays bounded under high-frequency deltas', () => {
  assert.equal(TOKEN_RATE_WINDOW_MS, 2_000)
  assert.equal(TOKEN_RATE_BUCKET_MS, 100)
  assert.equal(TOKEN_RATE_MAX_SAMPLES, 21)
  let state = startTokenRate(0)
  for (let index = 0; index < 1_000; index += 1) {
    state = noteTokenRate(state, index * 5, 1)
  }
  assert.ok(state.samples.length <= TOKEN_RATE_MAX_SAMPLES)
  assert.equal(tokenRateAt(state, 5_000), 200, '20 buckets of 20 tokens over the 2s window')
})
