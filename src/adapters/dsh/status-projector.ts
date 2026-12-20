import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { setModel, usageTokens } from '../../core/transcript/status.js'
import { stopTokenRate } from '../../core/transcript/token-rate.js'
import type { StatusState } from '../../core/transcript/status.js'

export {
  clearModelPending,
  createStatusState,
  markCancelling,
  markIdle,
  markModelPending,
  markRunning,
  setContext,
  setModel,
  snapshotStatus,
  usageTokens,
} from '../../core/transcript/status.js'
export type { ContextPressure, StatusPhase, StatusSnapshot, StatusState } from '../../core/transcript/status.js'

export function applyStatusEvent(state: StatusState, event: SessionEvent): StatusState {
  switch (event.type) {
    case 'turn/start': {
      const { streamRate, ...base } = state
      const settledRate = streamRate === undefined ? undefined : stopTokenRate(streamRate, event.time)
      return {
        ...base,
        ...(settledRate === undefined ? {} : { streamRate: settledRate }),
        phase: 'running',
        turnStartedAt: event.time,
        modelPending: undefined,
        pendingModel: undefined,
        interrupted: undefined,
      }
    }

    case 'turn/end': {
      const { streamRate, ...base } = state
      const settledRate = streamRate === undefined ? undefined : stopTokenRate(streamRate, event.time)
      return {
        ...base,
        ...(settledRate === undefined ? {} : { streamRate: settledRate }),
        phase: 'idle',
        turnStartedAt: undefined,
        interrupted: event.data.reason.kind === 'completed' || event.data.reason.kind === 'forked' ? undefined : true,
        lastDurationMs:
          state.turnStartedAt === undefined ? state.lastDurationMs : Math.max(0, event.time - state.turnStartedAt),
      }
    }

    case 'assistant/message': {
      if (event.data.usage === undefined) return state
      const tokens = usageTokens(event.data.usage)
      return tokens === undefined ? state : { ...state, contextTokens: tokens, contextWindow: state.contextWindow }
    }

    case 'request/context': {
      const contextWindow = event.data.contextWindow
      if (contextWindow === undefined) {
        if (state.contextWindow === undefined) return state
        const { contextWindow: _removed, ...rest } = state
        return rest
      }
      if (contextWindow === state.contextWindow) return state
      if (!Number.isFinite(contextWindow) || contextWindow <= 0) return state
      return { ...state, contextWindow }
    }

    case 'request/header': {
      const model = event.data.header.config.model
      const pending = state.pendingModel !== undefined && state.pendingModel === model
      const next = setModel(state, model)
      return pending ? { ...next, modelPending: undefined, pendingModel: undefined } : next
    }

    default: {
      // Compaction events are declared by `dsh-compaction`, which this package
      // does not depend on; narrow the payload-free lifecycle events locally.
      const type = event.type as string
      if (type === 'compaction/start') return { ...state, compacting: true }
      // A compaction is also a settling boundary for the previous turn: manual
      // `/compact` runs outside any turn, so without this the row would keep
      // `Interrupted` forever once a turn ended abnormally. A failed attempt
      // closes the lock too, and settles the row the same way.
      if (type === 'compaction/end') {
        return { ...state, compacting: undefined, interrupted: undefined }
      }
      // `session/end-seed` is DSH's lifecycle boundary: an unmatched start
      // before it belongs to a previous process and is stale evidence, not a
      // live lock. Keep `interrupted`, which is about the last turn outcome.
      if (type === 'session/end-seed') {
        const { streamRate: _streamRate, ...base } = state
        return { ...base, compacting: undefined }
      }
      return state
    }
  }
}
