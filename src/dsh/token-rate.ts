/**
 * Live output-token rate for the active assistant stream.
 *
 * DSH stream frames expose per-chunk timestamps and text deltas, but not
 * per-chunk token counts; only the terminal `usage` chunk carries exact
 * provider accounting. This module keeps a short sliding window over the
 * accepted stream deltas and prices them with the same fixed density
 * heuristic as `@deepseek-ai/dsh-token-meter`, so the dock can show an
 * estimate that reacts while the model is still generating. The result is a
 * UI reference, never a billing or gating input.
 *
 * @module dsh/token-rate
 */
import type { StreamChunk } from '@deepseek-ai/dsh-llm'

/** Sliding window used to smooth the live token rate. */
export const TOKEN_RATE_WINDOW_MS = 2_000

/** Time buckets aggregate high-frequency deltas so the window stays bounded. */
export const TOKEN_RATE_BUCKET_MS = 100

/** Maximum buckets retained for one stream. */
export const TOKEN_RATE_MAX_SAMPLES = Math.ceil(TOKEN_RATE_WINDOW_MS / TOKEN_RATE_BUCKET_MS) + 1

/** DSH's fixed text-density estimate: four characters per token. */
const CHARS_PER_TOKEN = 4

export interface TokenRateSample {
  readonly time: number
  readonly tokens: number
}

export interface TokenRateState {
  readonly active: boolean
  readonly startedAt: number
  /** Mutable bounded buckets owned by this stream; always sorted by time. */
  readonly samples: TokenRateSample[]
}

/** Begin a fresh stream window. */
export function startTokenRate(now: number): TokenRateState {
  return { active: true, startedAt: now, samples: [] }
}

/**
 * Add one accepted delta and prune samples that left the sliding window.
 * Buckets are updated in place so a high-frequency stream does not copy the
 * window on every chunk.
 */
export function noteTokenRate(state: undefined, now: number, tokens: number): undefined
export function noteTokenRate(state: TokenRateState, now: number, tokens: number): TokenRateState
export function noteTokenRate(
  state: TokenRateState | undefined,
  now: number,
  tokens: number,
): TokenRateState | undefined
export function noteTokenRate(
  state: TokenRateState | undefined,
  now: number,
  tokens: number,
): TokenRateState | undefined {
  if (state === undefined || !state.active || !Number.isFinite(tokens) || tokens <= 0) return state
  const samples = state.samples
  pruneSamples(samples, now)
  const bucket = Math.floor(now / TOKEN_RATE_BUCKET_MS) * TOKEN_RATE_BUCKET_MS
  const last = samples[samples.length - 1]
  if (last !== undefined && last.time === bucket) {
    samples[samples.length - 1] = { time: bucket, tokens: last.tokens + tokens }
  } else {
    samples.push({ time: bucket, tokens })
  }
  if (samples.length > TOKEN_RATE_MAX_SAMPLES) {
    samples.splice(0, samples.length - TOKEN_RATE_MAX_SAMPLES)
  }
  return state
}

/** Close the stream window; the snapshot stops publishing a live rate. */
export function stopTokenRate(state: undefined, now: number): undefined
export function stopTokenRate(state: TokenRateState, now: number): TokenRateState
export function stopTokenRate(state: TokenRateState | undefined, now: number): TokenRateState | undefined
export function stopTokenRate(state: TokenRateState | undefined, now: number): TokenRateState | undefined {
  if (state === undefined || !state.active) return state
  pruneSamples(state.samples, now)
  return { ...state, active: false }
}

/**
 * Estimate tokens emitted per second over the active stream's recent window.
 * Returns `undefined` while no stream is active or before the first delta;
 * once output has been observed, a stalled stream decays to `0`.
 */
export function tokenRateAt(state: TokenRateState | undefined, now: number): number | undefined {
  if (state === undefined || !state.active || state.samples.length === 0) return undefined
  const cutoff = now - TOKEN_RATE_WINDOW_MS
  let tokens = 0
  for (const sample of state.samples) {
    if (sample.time >= cutoff) tokens += sample.tokens
  }
  if (tokens === 0) return 0
  const windowStart = Math.max(state.startedAt, cutoff)
  const elapsedMs = Math.max(1, now - windowStart)
  return tokens / (elapsedMs / 1_000)
}

/** Heuristic output tokens carried by one accepted stream chunk. */
export function streamChunkTokens(chunk: StreamChunk): number {
  switch (chunk.type) {
    case 'text-delta':
    case 'reasoning-delta':
      return chunk.text.length / CHARS_PER_TOKEN
    case 'tool-call-delta':
      return ((chunk.name?.length ?? 0) + chunk.argumentsDelta.length) / CHARS_PER_TOKEN
    default:
      return 0
  }
}

function pruneSamples(samples: TokenRateSample[], now: number): void {
  const cutoff = now - TOKEN_RATE_WINDOW_MS
  let write = 0
  for (const sample of samples) {
    if (sample.time >= cutoff) samples[write++] = sample
  }
  samples.length = write
}
