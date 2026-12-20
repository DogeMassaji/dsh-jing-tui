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

/** DSH's fixed text-density estimate: four characters per token. */
const CHARS_PER_TOKEN = 4

/** Minimum denominator so a snapshot in the same tick as the first delta stays sane. */
const MIN_RATE_WINDOW_MS = 250

export interface TokenRateSample {
  readonly time: number
  readonly tokens: number
}

export interface TokenRateState {
  readonly active: boolean
  readonly startedAt: number
  /** Time of the first streamed delta; absent before output starts. */
  readonly firstTokenAt?: number
  readonly samples: readonly TokenRateSample[]
}

/** Begin a fresh stream window. */
export function startTokenRate(now: number): TokenRateState {
  return { active: true, startedAt: now, samples: [] }
}

/** Add one accepted delta and prune samples that left the sliding window. */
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
  const cutoff = now - TOKEN_RATE_WINDOW_MS
  const samples = state.samples.filter((sample) => sample.time >= cutoff)
  return {
    ...state,
    firstTokenAt: state.firstTokenAt ?? now,
    samples: [...samples, { time: now, tokens }],
  }
}

/** Close the stream window; the snapshot stops publishing a live rate. */
export function endTokenRate(state: undefined): undefined
export function endTokenRate(state: TokenRateState): TokenRateState
export function endTokenRate(state: TokenRateState | undefined): TokenRateState | undefined
export function endTokenRate(state: TokenRateState | undefined): TokenRateState | undefined {
  if (state === undefined || !state.active) return state
  return { ...state, active: false }
}

/**
 * Estimate tokens emitted per second over the active stream's recent window.
 * Returns `undefined` while no stream is active or before the first delta;
 * once output has been observed, a stalled stream decays to `0`.
 */
export function tokenRateAt(state: TokenRateState | undefined, now: number): number | undefined {
  if (state === undefined || !state.active) return undefined
  const firstTokenAt = state.firstTokenAt
  if (firstTokenAt === undefined) return undefined
  const cutoff = now - TOKEN_RATE_WINDOW_MS
  let tokens = 0
  for (const sample of state.samples) {
    if (sample.time >= cutoff) tokens += sample.tokens
  }
  if (tokens === 0) return 0
  const windowStart = Math.max(firstTokenAt, cutoff)
  const elapsedMs = Math.max(MIN_RATE_WINDOW_MS, now - windowStart)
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
