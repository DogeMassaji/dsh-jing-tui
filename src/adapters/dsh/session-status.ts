import type { AgentStatus } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionRunState, SessionStatusSource, ObservedSession } from '../../core/session/status.js'
import { statusFromTurnEnd } from '../../core/session/status.js'

export type { SessionRunState, SessionStatusSource, ObservedSession } from '../../core/session/status.js'
export { aggregateStatus, statusFromReasonKind, statusFromTurnEnd } from '../../core/session/status.js'

export interface SessionStatusStoreOptions {
  /** Maximum observed sessions kept in memory; defaults to 1024. */
  readonly maxSessions?: number
}

/** Default cap for remembered observed-session status/activity rows. */
export const DEFAULT_MAX_TRACKED_SESSIONS = 1024

/**
 * In-memory status of the sessions this process has observed.
 *
 * Top-level sessions distinguish their raw turn state from the effective dot:
 * a non-current session that settles while in the background is unread until
 * the user switches to it; the current session's own settle is read. Subagent
 * sessions always expose their raw result. `agent/status` only answers whether
 * a driver is active; the outcome belongs to `turn/end`. An `idle` transition
 * therefore never overwrites the last recorded outcome — otherwise a failure
 * could be erased by the idle status that follows it.
 */
export class SessionStatusStore implements SessionStatusSource {
  private readonly states = new Map<string, SessionRunState>()
  /** Top-level sessions whose settled outcome has not been read yet. */
  private readonly unread = new Set<string>()
  /** Newest event time per observed session; survives status transitions. */
  private readonly activity = new Map<string, number>()
  private readonly listeners = new Set<(sessionId: string) => void>()
  /** Sessions explicitly classified as subagent children; excluded from the dock. */
  private readonly subagentSessions = new Set<string>()
  private activeSessionId: string | undefined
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

  /** Effective dot marker for one session. */
  get(sessionId: string): SessionRunState | undefined {
    const raw = this.states.get(sessionId)
    if (raw === undefined) return undefined
    if (this.subagentSessions.has(sessionId)) return raw
    if (raw === 'running') return 'running'
    if (this.activeSessionId === sessionId) return undefined
    return this.unread.has(sessionId) ? raw : undefined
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
    const wasSubagent = this.subagentSessions.has(sessionId)
    const isSubagent = header?.origin === 'subagent'
    if (wasSubagent === isSubagent) return
    if (isSubagent) {
      this.subagentSessions.add(sessionId)
      this.trimSubagentClassifications()
      this.unread.delete(sessionId)
    } else {
      this.subagentSessions.delete(sessionId)
      const raw = this.states.get(sessionId)
      if (raw !== undefined && raw !== 'running' && this.activeSessionId !== sessionId) {
        this.unread.add(sessionId)
      }
    }
    if (this.states.has(sessionId)) this.emit(sessionId)
  }

  /**
   * Mark the session whose content is now on screen. Reading clears its unread
   * outcome; leaving a session never retroactively creates an unread result.
   */
  activate(sessionId: string): void {
    const previous = this.activeSessionId
    if (previous === sessionId) {
      if (this.unread.delete(sessionId)) this.emit(sessionId)
      return
    }
    const previousEffective = previous === undefined ? undefined : this.get(previous)
    const previousRaw = previous === undefined ? undefined : this.states.get(previous)
    const nextEffective = this.get(sessionId)
    const nextRaw = this.states.get(sessionId)
    this.activeSessionId = sessionId
    const clearedUnread = this.unread.delete(sessionId)
    if (previous !== undefined && this.get(previous) !== previousEffective) {
      this.emit(previous)
    }
    // An active-session change also changes which running top-level session is
    // excluded from the other-running query, even when get() stays yellow.
    if (clearedUnread || this.get(sessionId) !== nextEffective || previousRaw === 'running' || nextRaw === 'running') {
      this.emit(sessionId)
    }
  }

  /**
   * Snapshot of the top-level sessions this process has observed with a
   * defined effective marker, in first-observation order. Unread outcomes and
   * running sessions appear; read or unknown sessions and subagent children do
   * not.
   */
  topLevelSessions(): readonly ObservedSession[] {
    const sessions: ObservedSession[] = []
    for (const id of this.states.keys()) {
      if (this.subagentSessions.has(id)) continue
      const state = this.get(id)
      if (state === undefined) continue
      sessions.push({ id, state })
    }
    return sessions
  }

  /**
   * Whether another top-level session is genuinely running, excluding the
   * active session and any optional ids. Unread completions/failures do not
   * count as running, and classified subagents never count.
   */
  hasOtherRunningTopLevel(excludedIds: Iterable<string> = []): boolean {
    const excluded = new Set(excludedIds)
    if (this.activeSessionId !== undefined) excluded.add(this.activeSessionId)
    for (const [id, state] of this.states) {
      if (state !== 'running') continue
      if (this.subagentSessions.has(id) || excluded.has(id)) continue
      return true
    }
    return false
  }

  subscribe(listener: (sessionId: string) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Set or clear one status; returns whether observers were notified. */
  set(sessionId: string, state: SessionRunState | undefined): boolean {
    const previousRaw = this.states.get(sessionId)
    let changed = false
    if (state === undefined) {
      if (previousRaw !== undefined) {
        this.states.delete(sessionId)
        changed = true
      }
      if (this.unread.delete(sessionId)) changed = true
    } else {
      if (previousRaw !== state) {
        this.states.set(sessionId, state)
        changed = true
      }
      if (state === 'running') {
        if (this.unread.delete(sessionId)) changed = true
      } else if (this.subagentSessions.has(sessionId) || this.activeSessionId === sessionId) {
        if (this.unread.delete(sessionId)) changed = true
      } else if (!this.unread.has(sessionId)) {
        this.unread.add(sessionId)
        changed = true
      }
      if (changed) this.trimSessions()
    }
    if (!changed) return false
    this.emit(sessionId)
    return true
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
    this.unread.clear()
    this.activity.clear()
    this.subagentSessions.clear()
    this.listeners.clear()
    this.activeSessionId = undefined
  }

  private trimSessions(): void {
    while (this.states.size > this.maxSessions) {
      // The current session is the one the user is looking at: never evict its
      // state or forget it as active, or its own settlement would be misread
      // as a background unread result.
      let evicted = false
      for (const id of this.states.keys()) {
        if (id === this.activeSessionId) continue
        this.states.delete(id)
        this.unread.delete(id)
        this.activity.delete(id)
        this.subagentSessions.delete(id)
        evicted = true
        break
      }
      if (!evicted) break
    }
  }

  /** Keep classification bounded without dropping tracked sessions' headers. */
  private trimSubagentClassifications(): void {
    if (this.subagentSessions.size <= this.maxSessions) return
    for (const id of this.subagentSessions) {
      if (this.subagentSessions.size <= this.maxSessions) break
      if (!this.states.has(id)) this.subagentSessions.delete(id)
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
