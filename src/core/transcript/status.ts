import { stopTokenRate, tokenRateAt, type TokenRateState } from './token-rate.js'

/** Structural token-usage shape accepted from DSH adapters. */
export interface TokenUsageLike {
  readonly inputTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
}

export type StatusPhase = 'idle' | 'running' | 'cancelling'

export interface StatusState {
  phase: StatusPhase
  turnStartedAt?: number
  lastDurationMs?: number
  contextTokens?: number
  contextWindow?: number
  model?: string
  /** A model selection was recorded while a turn was active; it applies next request. */
  modelPending?: boolean
  /** Exact model the pending selection expects to see in the next request header. */
  pendingModel?: string
  /** A compaction is open (`compaction/start` seen, `compaction/end` not yet). */
  compacting?: boolean
  /**
   * The last turn ended without `completed`: aborted, error, blocked,
   * max-tokens, … Cleared by a new turn or by a finished compaction.
   */
  interrupted?: boolean
  /** Sliding-window state for the live output token rate of the active stream. */
  streamRate?: TokenRateState
}

export interface StatusSnapshot {
  phase: StatusPhase
  elapsedMs: number
  contextPercent?: number
  contextTokens?: number
  contextWindow?: number
  model?: string
  modelPending?: boolean
  compacting?: boolean
  interrupted?: boolean
  /** Estimated output tokens per second; sticks to the session's last positive value. */
  tokenRate?: number
}

/** Context occupancy reading supplied by the token-meter projection. */
export interface ContextPressure {
  pressureTokens?: number
  projectedTokens?: number
  contextWindow?: number
}

export function createStatusState(): StatusState {
  return { phase: 'idle' }
}

export function usageTokens(usage: TokenUsageLike): number {
  return (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
}

export function setContext(state: StatusState, pressure: ContextPressure | undefined): StatusState {
  if (pressure === undefined) return state
  const tokens = pressure.projectedTokens ?? pressure.pressureTokens
  return {
    ...state,
    ...(tokens === undefined ? {} : { contextTokens: tokens }),
    ...(pressure.contextWindow === undefined ? {} : { contextWindow: pressure.contextWindow }),
  }
}

export function setModel(state: StatusState, model: string | undefined): StatusState {
  return model === state.model ? state : { ...state, model }
}

/** Mark that a mid-turn model selection will apply from the next request. */
export function markModelPending(state: StatusState, model?: string): StatusState {
  return { ...state, modelPending: true, ...(model === undefined ? {} : { pendingModel: model }) }
}

/** Clear a pending marker without touching the current model. */
export function clearModelPending(state: StatusState): StatusState {
  if (state.modelPending !== true && state.pendingModel === undefined) return state
  return { ...state, modelPending: undefined, pendingModel: undefined }
}

export function markCancelling(state: StatusState): StatusState {
  return state.phase === 'running' ? { ...state, phase: 'cancelling' } : state
}

export function markRunning(state: StatusState): StatusState {
  return state.phase === 'idle' ? { ...state, phase: 'running' } : state
}

export function markIdle(state: StatusState, now: number): StatusState {
  const { streamRate, ...base } = state
  const settledRate = streamRate === undefined ? undefined : stopTokenRate(streamRate, now)
  return {
    ...base,
    ...(settledRate === undefined ? {} : { streamRate: settledRate }),
    phase: 'idle',
    ...(state.turnStartedAt === undefined ? {} : { lastDurationMs: Math.max(0, now - state.turnStartedAt) }),
    turnStartedAt: undefined,
  }
}

export function snapshotStatus(state: StatusState, now: number): StatusSnapshot {
  const contextPercent =
    state.contextTokens !== undefined && state.contextWindow !== undefined && state.contextWindow > 0
      ? Math.min(100, Math.max(0, Math.round((state.contextTokens / state.contextWindow) * 100)))
      : undefined
  const tokenRate = tokenRateAt(state.streamRate, now)
  return {
    phase: state.phase,
    elapsedMs: state.turnStartedAt === undefined ? (state.lastDurationMs ?? 0) : Math.max(0, now - state.turnStartedAt),
    ...(tokenRate === undefined ? {} : { tokenRate }),
    ...(contextPercent === undefined ? {} : { contextPercent }),
    ...(state.contextTokens === undefined ? {} : { contextTokens: state.contextTokens }),
    ...(state.contextWindow === undefined ? {} : { contextWindow: state.contextWindow }),
    ...(state.model === undefined ? {} : { model: state.model }),
    ...(state.modelPending === true ? { modelPending: true } : {}),
    ...(state.compacting === true ? { compacting: true } : {}),
    ...(state.interrupted === true ? { interrupted: true } : {}),
  }
}
