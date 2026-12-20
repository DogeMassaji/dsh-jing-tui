/**
 * Pure park decision: whether switching away must keep a session resident.
 *
 * The runtime gathers snapshot facts (possibly failing ones) and delegates the
 * policy here. Any "cannot tell" fact keeps the session parked, because
 * disposing a session that still owns background work settles that work as
 * killed.
 */
import { isLiveJobStatus } from './jobs.js'
import type { JobLike, SubagentDescendantLike } from '../ports/services.js'
import type { SessionStatusSource } from './status.js'
import { subagentIsLive } from './subagent.js'

export type OpenTurnFact = 'open' | 'closed' | 'unknown' | 'error'

export type JobsFact =
  | { readonly kind: 'ok'; readonly sessionId: string; readonly jobs: readonly JobLike[] }
  | { readonly kind: 'error'; readonly sessionId: string; readonly message: string }
  | { readonly kind: 'missing' }

export type SubagentsFact =
  | {
      readonly kind: 'ok'
      readonly sessionId: string
      readonly rows: readonly SubagentDescendantLike[]
      readonly status?: Pick<SessionStatusSource, 'get'>
    }
  | { readonly kind: 'error'; readonly sessionId: string; readonly message: string }
  | { readonly kind: 'missing' }

export interface ParkFacts {
  readonly agentStatus: string
  readonly openTurn: OpenTurnFact
  readonly queuedNextTurn: number
  readonly queuedNextStep: number
  readonly jobs: JobsFact
  readonly subagents: SubagentsFact
}

export interface ParkDecision {
  readonly park: boolean
  readonly diagnostics: readonly string[]
}

/** Evaluate one switch-away snapshot; conservative whenever work is uncertain. */
export function decidePark(facts: ParkFacts): ParkDecision {
  if (facts.agentStatus === 'running') return { park: true, diagnostics: [] }
  if (facts.openTurn === 'open') return { park: true, diagnostics: [] }
  if (facts.openTurn === 'error') {
    return { park: true, diagnostics: ['could not read the turn boundary; keeping the session parked'] }
  }
  if (facts.queuedNextTurn > 0 || facts.queuedNextStep > 0) return { park: true, diagnostics: [] }

  const diagnostics: string[] = []
  if (facts.jobs.kind === 'error') {
    return {
      park: true,
      diagnostics: [
        `could not list jobs for session ${facts.jobs.sessionId}; keeping the session parked: ${facts.jobs.message}`,
      ],
    }
  }
  if (facts.jobs.kind === 'ok') {
    const jobs = facts.jobs
    const live = jobs.jobs.some((job) => job.owner === jobs.sessionId && isLiveJobStatus(job.status))
    if (live) return { park: true, diagnostics: [] }
  }

  if (facts.subagents.kind === 'error') {
    return {
      park: true,
      diagnostics: [`could not list subagents for session ${facts.subagents.sessionId}: ${facts.subagents.message}`],
    }
  }
  if (facts.subagents.kind === 'ok') {
    const subagents = facts.subagents
    const diagnostic = subagents.rows.find((row) => row.kind === 'diagnostic')
    if (diagnostic !== undefined) {
      diagnostics.push(
        `unreadable subagent branch ${diagnostic.id} for session ${subagents.sessionId}; keeping the session parked`,
      )
      return { park: true, diagnostics }
    }
    const live = subagents.rows.some((row) => row.kind === 'child' && subagentIsLive(row, subagents.status))
    if (live) return { park: true, diagnostics }
  }
  return { park: false, diagnostics }
}
