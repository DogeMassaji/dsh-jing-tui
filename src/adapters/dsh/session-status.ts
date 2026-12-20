import type { AgentStatus } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionRunState, SessionStatusSource, ObservedSession } from '../../core/session/status.js'
import { statusFromTurnEnd } from '../../core/session/status.js'

export type { SessionRunState, SessionStatusSource, ObservedSession } from '../../core/session/status.js'
export {
  aggregateStatus,
  statusFromReasonKind,
  statusFromTranscript,
  statusFromTurnEnd,
} from '../../core/session/status.js'

export interface SessionStatusStoreOptions {
  /** Maximum observed sessions kept in memory; defaults to 1024. */
  readonly maxSessions?: number
}

/** Default cap for remembered observed-session status/activity rows. */
export const DEFAULT_MAX_TRACKED_SESSIONS = 1024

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
  /** Newest event time per observed session; survives status transitions. */
  private readonly activity = new Map<string, number>()
  private readonly listeners = new Set<(sessionId: string) => void>()
  /** Sessions explicitly classified as subagent children; excluded from the dock. */
  private readonly subagentSessions = new Set<string>()
  private readonly maxSessions: number

  constructor(options: SessionStatusStoreOptions = {}) {
    this.maxSessions = Math.max(1, Math.floor(options.maxSessions ?? DEFAULT_MAX_TRACKED_SESSIONS))
  }

  /** Number of tracked status rows (diagnostic/test seam). */
  get trackedSessionCount(): number {
    return this.states.size
  }

  /** Number of retained activity timestamps (diagnostic/test seam). */
  get activityCount(): number {
    return this.activity.size
  }

  get(sessionId: string): SessionRunState | undefined {
    return this.states.get(sessionId)
  }

  lastActivityAt(sessionId: string): number | undefined {
    return this.activity.get(sessionId)
  }

  /**
   * Record how one observed session is classified. DSH marks subagent children
   * with `origin: 'subagent'`; every other session (including ordinary forks)
   * counts as top-level. Omitting the header keeps the top-level default.
   */
  observe(sessionId: string, header?: { readonly origin?: string }): void {
    if (header?.origin === 'subagent') {
      this.subagentSessions.add(sessionId)
      trimSet(this.subagentSessions, this.maxSessions)
    } else {
      this.subagentSessions.delete(sessionId)
    }
  }

  /**
   * Snapshot of the top-level sessions this process has observed with a known
   * outcome, in first-observation order. Sessions without a status are unknown
   * and are therefore omitted; so are subagent children.
   */
  topLevelSessions(): readonly ObservedSession[] {
    const sessions: ObservedSession[] = []
    for (const [id, state] of this.states) {
      if (state === undefined || this.subagentSessions.has(id)) continue
      sessions.push({ id, state })
    }
    return sessions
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
      this.trimSessions()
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
    // Any event is activity, including turn boundaries; keep the newest time
    // even if a delayed batch arrives after a later one.
    if (Number.isFinite(event.time)) {
      const previous = this.activity.get(sessionId)
      if (previous === undefined || event.time >= previous) {
        this.activity.set(sessionId, event.time)
        trimMap(this.activity, this.maxSessions)
      }
    }
    if (event.type === 'turn/start') {
      this.set(sessionId, 'running')
      return
    }
    if (event.type === 'turn/end') this.set(sessionId, statusFromTurnEnd(event.data.reason))
  }

  dispose(): void {
    this.states.clear()
    this.activity.clear()
    this.subagentSessions.clear()
    this.listeners.clear()
  }

  private trimSessions(): void {
    while (this.states.size > this.maxSessions) {
      const oldest = this.states.keys().next().value
      if (oldest === undefined) break
      this.states.delete(oldest)
      this.activity.delete(oldest)
      this.subagentSessions.delete(oldest)
    }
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

function trimMap<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function trimSet(set: Set<string>, max: number): void {
  while (set.size > max) {
    const oldest = set.values().next().value
    if (oldest === undefined) break
    set.delete(oldest)
  }
}
