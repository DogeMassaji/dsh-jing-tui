/**
 * Live token-rate view of background subagent streams.
 *
 * The status bar shows the bound session's own stream rate while it is
 * streaming. A parent session waiting on a subagent has no stream of its own,
 * so this tracker follows every agent's assistant stream and gives the App a
 * fallback rate for running descendants instead of the parent's stale last
 * value.
 *
 * @module dsh/background-token-rate
 */
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { BackgroundTokenRateSource } from '../../core/ports/session.js'
import {
  noteTokenRate,
  startTokenRate,
  stopTokenRate,
  streamChunkTokens,
  tokenRateAt,
  type TokenRateState,
} from '../../core/transcript/token-rate.js'

/** Minimal live-agent shape needed to identify one session in the tree. */
export interface TokenRateAgentLike {
  readonly id: string
  readonly session?: {
    readonly id?: string
    readonly header?: {
      readonly parentSession?: string
      readonly origin?: string
      readonly cwd?: string
      readonly agentPreset?: string
    }
  }
}

interface TrackedSession {
  readonly sessionId: string
  running: boolean
  streamRate?: TokenRateState
  /** Clock time of the newest stream frame, used to prefer recent background work. */
  lastFrameAt: number
}

const DEFAULT_MAX_TRACKED_SESSIONS = 1024

function sessionIdOf(agent: TokenRateAgentLike): string {
  const id = agent.session?.id ?? agent.id
  return String(id)
}

function parentSessionOf(agent: TokenRateAgentLike): string | undefined {
  const parent = agent.session?.header?.parentSession
  return parent === undefined ? undefined : String(parent)
}

/** Tracks live assistant-stream rates for every observed agent session. */
export class BackgroundTokenRateTracker implements BackgroundTokenRateSource {
  private readonly sessions = new Map<string, TrackedSession>()
  /** Session parent links retained even after a child goes idle. */
  private readonly parents = new Map<string, string>()
  private readonly clock: () => number
  private readonly maxSessions: number

  constructor(options: { readonly clock?: () => number; readonly maxSessions?: number } = {}) {
    this.clock = options.clock ?? Date.now
    this.maxSessions = Math.max(1, Math.floor(options.maxSessions ?? DEFAULT_MAX_TRACKED_SESSIONS))
  }

  /** Record parentage for an agent even before it produces a stream. */
  observeAgent(agent: TokenRateAgentLike): void {
    this.rememberParent(agent)
  }

  /** Register running/idle transitions; idle clears the session's stream state. */
  observeStatus(agent: TokenRateAgentLike, status: string): void {
    const sessionId = sessionIdOf(agent)
    this.rememberParent(agent)
    if (status !== 'running') {
      this.sessions.delete(sessionId)
      return
    }
    const entry = this.sessions.get(sessionId)
    if (entry !== undefined) {
      entry.running = true
      return
    }
    this.sessions.set(sessionId, { sessionId, running: true, lastFrameAt: this.clock() })
    this.trimSessions()
  }

  /** Advance one session's sliding-window token-rate state from a stream frame. */
  observeStream(agent: TokenRateAgentLike, frame: AssistantStreamFrame): void {
    const sessionId = sessionIdOf(agent)
    this.rememberParent(agent)
    const now = this.clock()
    let entry = this.sessions.get(sessionId)
    if (entry === undefined) {
      entry = { sessionId, running: true, lastFrameAt: now }
      this.sessions.set(sessionId, entry)
      this.trimSessions()
    }
    entry.running = true
    entry.lastFrameAt = now
    if (frame.type === 'start') {
      entry.streamRate = startTokenRate(now, entry.streamRate?.lastRate)
      return
    }
    if (frame.type === 'chunk') {
      const tokens = streamChunkTokens(frame.chunk)
      if (tokens > 0 && entry.streamRate !== undefined) {
        entry.streamRate = noteTokenRate(entry.streamRate, now, tokens)
      }
      return
    }
    if (frame.type === 'end' && entry.streamRate !== undefined) {
      entry.streamRate = stopTokenRate(entry.streamRate, now)
    }
  }

  /** Drop one disposed session's live rate while keeping its parent link for descendants. */
  observeDisposed(agent: TokenRateAgentLike): void {
    this.sessions.delete(sessionIdOf(agent))
  }

  /**
   * Estimated tok/s for running descendants of `rootSessionId`. Active
   * streams sum their live rates; between streams the most recently active
   * running descendant keeps its last positive rate.
   */
  descendantRate(rootSessionId: string, now: number): number | undefined {
    let hasActive = false
    let activeTotal = 0
    let latestRate: number | undefined
    let latestFrameAt = Number.NEGATIVE_INFINITY
    for (const entry of this.sessions.values()) {
      if (!entry.running || !this.isDescendant(entry.sessionId, rootSessionId)) continue
      const state = entry.streamRate
      if (state === undefined) continue
      const rate = tokenRateAt(state, now)
      if (rate === undefined) continue
      if (state.active) {
        hasActive = true
        if (rate > 0) activeTotal += rate
      }
      if (entry.lastFrameAt >= latestFrameAt) {
        latestFrameAt = entry.lastFrameAt
        latestRate = rate
      }
    }
    if (hasActive && activeTotal > 0) return activeTotal
    return latestRate
  }

  /** Whether any descendant of the root is still running (streaming or in tools). */
  hasRunningDescendant(rootSessionId: string): boolean {
    for (const entry of this.sessions.values()) {
      if (entry.running && this.isDescendant(entry.sessionId, rootSessionId)) return true
    }
    return false
  }

  private isDescendant(sessionId: string, rootSessionId: string): boolean {
    if (sessionId === rootSessionId) return false
    const seen = new Set<string>()
    let cursor = this.parents.get(sessionId)
    while (cursor !== undefined) {
      if (cursor === rootSessionId) return true
      if (seen.has(cursor)) return false
      seen.add(cursor)
      cursor = this.parents.get(cursor)
    }
    return false
  }

  private rememberParent(agent: TokenRateAgentLike): void {
    const sessionId = sessionIdOf(agent)
    const parent = parentSessionOf(agent)
    if (parent === undefined) return
    this.parents.set(sessionId, parent)
    while (this.parents.size > this.maxSessions) {
      const oldest = this.parents.keys().next().value
      if (oldest === undefined) break
      this.parents.delete(oldest)
    }
  }

  private trimSessions(): void {
    while (this.sessions.size > this.maxSessions) {
      const oldest = this.sessions.keys().next().value
      if (oldest === undefined) break
      this.sessions.delete(oldest)
    }
  }
}
