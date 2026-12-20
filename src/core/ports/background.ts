/** Background tabs, jobs, teams and subagent service ports. */
export type {
  AgentTeamsLike,
  JobEventsLike,
  JobEventLike,
  JobLike,
  JobsLike,
  SubagentDescendantLike,
  SubagentsLike,
  TeamTaskLike,
} from './services.js'

import type {
  AgentLike,
  AgentTeamsLike,
  JobsLike,
  SessionProjectionCacheLike,
  SubagentsLike,
  TeamTaskLike,
  WorkspaceRegistryLike,
} from './services.js'
import type { SessionQueryEngineLike } from './session.js'
import type { BackgroundTab } from '../session/background.js'
import type { JobHistoryRow } from '../session/jobs.js'

/** Narrow read/control surface for the background modal controller. */
export interface BackgroundGateway {
  jobs?: JobsLike
  agentTeams?: AgentTeamsLike
  subagents?: SubagentsLike
  listTasks?(caller: AgentLike): readonly TeamTaskLike[]
}

/** Options for loading one background tab through the DSH adapter. */
export interface BackgroundLoadOptions {
  tab: BackgroundTab
  query?: SessionQueryEngineLike
  cache?: SessionProjectionCacheLike
  jobs?: JobsLike
  jobHistory?: () => {
    readonly rows: readonly JobHistoryRow[]
    readonly hydrated: boolean
    readonly isVisible?: (id: string) => boolean
  }
  agentTeams?: AgentTeamsLike
  subagents?: SubagentsLike
  agent?: AgentLike
  sessionId?: string
  workspaceRegistry?: WorkspaceRegistryLike
  currentSessionId?: string
  currentCwd?: string
  subagentOutcomeCache?: Map<string, 'completed' | 'failed' | 'none'>
  lastActivity?: (ids: readonly string[]) => Promise<ReadonlyMap<string, number>>
  signal?: AbortSignal
}
