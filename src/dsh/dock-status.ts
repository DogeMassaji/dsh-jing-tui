/**
 * Counts behind the dock's second-row status groups.
 *
 * This module is deliberately free of i18n, theme and width logic: the App
 * resolves DSH services, these functions turn their snapshots into plain
 * numbers, and the StatusBar renders the result. Every mapping is pure, so the
 * green / yellow / red rules are testable without a terminal or a live agent.
 *
 * @module dsh/dock-status
 */
import type { SubagentSummary } from './background.js'
import { isLiveJobStatus } from './job-history.js'
import type { SessionRunState, SessionStatusSource } from './session-status.js'
import type { JobLike } from './services.js'

/** The three dock groups, in render order. */
export type DockGroupKey = 'sessions' | 'subagents' | 'jobs'

/** One of the three colored buckets; `running` is the shared yellow cell. */
export type DockRunState = 'completed' | 'running' | 'failed'

/** One group's counts. `total` only sums the known buckets. */
export interface DockGroupCount {
  readonly completed: number
  readonly running: number
  readonly failed: number
  readonly total: number
}

/** Present groups only; an empty object means nothing to show. */
export type DockGroups = Partial<Record<DockGroupKey, DockGroupCount>>

/** One session this process has observed, with its last known turn state. */
export interface DockSessionObservation {
  readonly id: string
  readonly state: SessionRunState | undefined
}

/** Everything the App reads before building the dock groups. */
export interface DockGroupsInput {
  /** Top-level sessions observed by this process; `undefined` hides the group. */
  readonly sessions?: readonly DockSessionObservation[]
  /** Session on screen; it never counts itself. */
  readonly currentSessionId?: string
  /** Current session's subagent catalog; `undefined` means the service is absent. */
  readonly subagents?: readonly SubagentSummary[]
  /** Current session's background job roster; `undefined` means the service is absent. */
  readonly jobs?: readonly JobLike[]
  /** Live session status source, preferred over subagent activity. */
  readonly status?: Pick<SessionStatusSource, 'get'>
}

/** Count the three colored buckets; unknown states are ignored entirely. */
export function countDockStates(states: Iterable<DockRunState | undefined>): DockGroupCount {
  let completed = 0
  let running = 0
  let failed = 0
  for (const state of states) {
    if (state === 'completed') completed += 1
    else if (state === 'running') running += 1
    else if (state === 'failed') failed += 1
  }
  return { completed, running, failed, total: completed + running + failed }
}

/**
 * Top-level sessions other than the current one. Ids that already appear in the
 * current session's subagent catalog are excluded so a child can never be
 * counted twice, even if a historical log classified it as top-level.
 */
export function groupDockSessions(input: DockGroupsInput): DockGroupCount | undefined {
  const sessions = input.sessions
  if (sessions === undefined) return undefined
  const excluded = new Set<string>()
  if (input.currentSessionId !== undefined) excluded.add(input.currentSessionId)
  for (const row of input.subagents ?? []) {
    if (row.kind === 'child') excluded.add(row.id)
  }
  const count = countDockStates(
    sessions.filter((session) => !excluded.has(session.id)).map((session) => session.state),
  )
  return count.total > 0 ? count : undefined
}

/**
 * Children of the current session. The live status store wins over the catalog's
 * activity: a child that just finished must turn green / red even when the
 * roster snapshot still says `inactive`. Without a store result, only a running
 * activity is known; an inactive child with no last-turn result stays unknown
 * instead of being reported as completed or failed.
 */
export function groupDockSubagents(input: DockGroupsInput): DockGroupCount | undefined {
  const rows = input.subagents
  if (rows === undefined) return undefined
  const states: Array<DockRunState | undefined> = []
  for (const row of rows) {
    if (row.kind !== 'child') continue
    const known = input.status?.get(row.id)
    states.push(known ?? (row.activity === 'running' ? 'running' : undefined))
  }
  const count = countDockStates(states)
  return count.total > 0 ? count : undefined
}

/**
 * The current session's live background jobs. The dock is a workload view, so
 * only `running` / `stopping` count; completed, killed, failed and
 * interrupted rows belong to the `/bg` history and never light a dot.
 */
export function groupDockJobs(jobs: readonly JobLike[] | undefined): DockGroupCount | undefined {
  if (jobs === undefined) return undefined
  const count = countDockStates(
    jobs.map((job) => (isLiveJobStatus(job.status) ? 'running' : undefined)),
  )
  return count.total > 0 ? count : undefined
}

/** Build the partial group map; groups with a zero denominator never appear. */
export function buildDockGroups(input: DockGroupsInput): DockGroups {
  const groups: DockGroups = {}
  const sessions = groupDockSessions(input)
  if (sessions !== undefined) groups.sessions = sessions
  const subagents = groupDockSubagents(input)
  if (subagents !== undefined) groups.subagents = subagents
  const jobs = groupDockJobs(input.jobs)
  if (jobs !== undefined) groups.jobs = jobs
  return groups
}
