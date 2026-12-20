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

import type { AgentLike, AgentTeamsLike, JobsLike, SubagentsLike, TeamTaskLike } from './services.js'

/** Narrow read/control surface for the background modal controller. */
export interface BackgroundGateway {
  jobs?: JobsLike
  agentTeams?: AgentTeamsLike
  subagents?: SubagentsLike
  listTasks?(caller: AgentLike): readonly TeamTaskLike[]
}
