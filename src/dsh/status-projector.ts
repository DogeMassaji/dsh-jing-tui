import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from './types.js'

export type StatusPhase = 'idle' | 'running' | 'cancelling'

export interface StatusState {
  phase: StatusPhase
  turnStartedAt?: number
  lastDurationMs?: number
  contextTokens?: number
  contextWindow?: number
  model?: string
}

export interface StatusSnapshot {
  phase: StatusPhase
  elapsedMs: number
  contextPercent?: number
  contextTokens?: number
  contextWindow?: number
  model?: string
}

export function createStatusState(): StatusState {
  return { phase: 'idle' }
}

export function applyStatusEvent(state: StatusState, event: SessionEvent): StatusState {
  switch (event.type) {
    case 'turn/start':
      return { ...state, phase: 'running', turnStartedAt: event.time }

    case 'turn/end':
      return {
        ...state,
        phase: 'idle',
        turnStartedAt: undefined,
        lastDurationMs:
          state.turnStartedAt === undefined ? state.lastDurationMs : Math.max(0, event.time - state.turnStartedAt),
      }

    case 'assistant/message': {
      if (event.data.usage === undefined) return state
      const tokens = usageTokens(event.data.usage)
      return tokens === undefined
        ? state
        : { ...state, contextTokens: tokens, contextWindow: state.contextWindow }
    }

    default:
      return state
  }
}

export function usageTokens(usage: TokenUsage): number {
  return (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
}

export function setContext(
  state: StatusState,
  pressure: { pressureTokens?: number; contextWindow?: number } | undefined,
): StatusState {
  if (pressure === undefined) return state
  return {
    ...state,
    ...(pressure.pressureTokens === undefined ? {} : { contextTokens: pressure.pressureTokens }),
    ...(pressure.contextWindow === undefined ? {} : { contextWindow: pressure.contextWindow }),
  }
}

export function setModel(state: StatusState, model: string | undefined): StatusState {
  return model === state.model ? state : { ...state, model }
}

export function markCancelling(state: StatusState): StatusState {
  return state.phase === 'running' ? { ...state, phase: 'cancelling' } : state
}

export function markRunning(state: StatusState): StatusState {
  return state.phase === 'idle' ? { ...state, phase: 'running' } : state
}

export function markIdle(state: StatusState, now: number): StatusState {
  return {
    ...state,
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
  return {
    phase: state.phase,
    elapsedMs: state.turnStartedAt === undefined ? (state.lastDurationMs ?? 0) : Math.max(0, now - state.turnStartedAt),
    ...(contextPercent === undefined ? {} : { contextPercent }),
    ...(state.contextTokens === undefined ? {} : { contextTokens: state.contextTokens }),
    ...(state.contextWindow === undefined ? {} : { contextWindow: state.contextWindow }),
    ...(state.model === undefined ? {} : { model: state.model }),
  }
}
