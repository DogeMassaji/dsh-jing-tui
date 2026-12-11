import type { AgentStatus } from '@deepseek-ai/dsh-agent'
import type { TurnEndReason } from '@deepseek-ai/dsh-session'
import type { SessionEvent, TranscriptState } from './types.js'

/** Status shown as the colored dot before a session or workspace row. */
export type SessionRunState = 'running' | 'completed' | 'failed'

/**
 * Read-only status view consumed by the pickers. The dot is intentionally
 * optional: sessions this process never observed are not marked at all.
 */
export interface SessionStatusSource {
  get(sessionId: string): SessionRunState | undefined
  /** Observe every status transition; returns an unsubscribe function. */
  subscribe(listener: (sessionId: string) => void): () => void
}

/**
 * In-memory status of the sessions this process has observed.
 *
 * `agent/status` only answers whether a driver is active; the outcome belongs
 * to `turn/end`. An `idle` transition therefore never overwrites the last
 * recorded outcome — otherwise a failure could be erased by the idle status
 * that follows it.
 */
export class SessionStatusStore implements SessionStatusSource {
  private readonly states = new Map<string, SessionRunState>()
  private readonly listeners = new Set<(sessionId: string) => void>()

  get(sessionId: string): SessionRunState | undefined {
    return this.states.get(sessionId)
  }

  subscribe(listener: (sessionId: string) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Set or clear one status; returns whether observers were notified. */
  set(sessionId: string, state: SessionRunState | undefined): boolean {
    const previous = this.states.get(sessionId)
    if (state === undefined) {
      if (previous === undefined) return false
      this.states.delete(sessionId)
    } else {
      if (previous === state) return false
      this.states.set(sessionId, state)
    }
    this.emit(sessionId)
    return true
  }

  /** Seed a status the caller already derived (for example from a transcript). */
  seed(sessionId: string, state: SessionRunState | undefined): void {
    this.set(sessionId, state)
  }

  applyAgentStatus(sessionId: string, status: AgentStatus): void {
    if (status === 'running') this.set(sessionId, 'running')
  }

  applySessionEvent(sessionId: string, event: SessionEvent): void {
    if (event.type === 'turn/start') {
      this.set(sessionId, 'running')
      return
    }
    if (event.type === 'turn/end') this.set(sessionId, statusFromTurnEnd(event.data.reason))
  }

  dispose(): void {
    this.states.clear()
    this.listeners.clear()
  }

  private emit(sessionId: string): void {
    for (const listener of this.listeners) {
      try {
        listener(sessionId)
      } catch {
        // One broken view must not stop the others.
      }
    }
  }
}

/**
 * Map a settled turn to its dot. Only `completed` is green; `forked` closes an
 * inherited turn and carries no outcome, so it clears the marker. Every other
 * reason — including plugin-extended kinds — is treated as abnormal.
 */
export function statusFromTurnEnd(reason: TurnEndReason): SessionRunState | undefined {
  return statusFromReasonKind(reason.kind)
}

/**
 * One mapping shared by live events and transcript seeding. `undefined` means
 * no marker: `forked` closes an inherited turn, and a missing kind can only
 * happen for an entry folded before the raw reason was retained.
 */
export function statusFromReasonKind(
  kind: TurnEndReason['kind'] | undefined,
  outcome?: 'completed' | 'stopped' | 'failed',
): SessionRunState | undefined {
  if (kind === 'completed') return 'completed'
  if (kind === 'forked') return undefined
  if (kind !== undefined) return 'failed'
  if (outcome === undefined) return undefined
  return outcome === 'completed' ? 'completed' : 'failed'
}

/**
 * Derive the status of the session currently on screen from the transcript
 * already loaded for it. This avoids a log read at startup while still giving
 * a resumed session its last known outcome.
 */
export function statusFromTranscript(
  state: Pick<TranscriptState, 'turnOpen' | 'entries'>,
): SessionRunState | undefined {
  if (state.turnOpen) return 'running'
  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const entry = state.entries[index]
    if (entry?.kind !== 'turn') continue
    return statusFromReasonKind(entry.reasonKind, entry.outcome)
  }
  return undefined
}

const STATUS_RANK: Readonly<Record<SessionRunState, number>> = {
  completed: 0,
  running: 1,
  failed: 2,
}

/**
 * Worst child status for a workspace row: failed outranks running, running
 * outranks completed. Unmarked children are ignored.
 */
export function aggregateStatus(
  states: Iterable<SessionRunState | undefined>,
): SessionRunState | undefined {
  let worst: SessionRunState | undefined
  for (const state of states) {
    if (state === undefined) continue
    if (worst === undefined || STATUS_RANK[state] > STATUS_RANK[worst]) worst = state
  }
  return worst
}
