/**
 * Structural interfaces for the optional DSH services the TUI soft-probes.
 *
 * The concrete packages (`dsh-workspace`, `dsh-subagent`, `dsh-jobs`,
 * `dsh-api-workspace-files`) are optional parts of a deployment and are not
 * installed as dev dependencies here. The TUI only relies on the small
 * surface below, so a missing service or a changed signature degrades to an
 * empty panel instead of a build or runtime failure.
 */

/** Header-derived resolution context for one workspace file read. */
export interface WorkspaceFileScope {
  sessionId: string
  workspaceRoot: string
}

export type WorkspaceEntryType = 'file' | 'directory' | 'other'

export interface WorkspaceFileSearchRequest {
  query: string
  excludedPaths: readonly string[]
  includeHidden: boolean
  respectGitignore: boolean
}

export interface WorkspaceFileSearchMatch {
  path: string
  type: WorkspaceEntryType
}

export interface WorkspaceFileSearchResult {
  matches: readonly WorkspaceFileSearchMatch[]
  truncated: boolean
  incomplete: boolean
}

export interface WorkspaceDirectoryEntry {
  name: string
  type: WorkspaceEntryType
  size?: number
}

export interface WorkspaceDirectoryListing {
  path: string
  entries: readonly WorkspaceDirectoryEntry[]
  truncated: boolean
}

/** Read-only workspace file search / directory listing. */
export interface WorkspaceFilesLike {
  search(
    scope: WorkspaceFileScope,
    request: WorkspaceFileSearchRequest,
    signal: AbortSignal,
  ): Promise<WorkspaceFileSearchResult>
  list(scope: WorkspaceFileScope, path: string, signal: AbortSignal): Promise<WorkspaceDirectoryListing>
}

export type SubagentMode = 'one-shot' | 'continuable' | 'external' | 'unknown'

export interface SubagentDescendantLike {
  kind: 'child' | 'diagnostic'
  id: string
  activity: 'running' | 'inactive'
  mode: SubagentMode
  label?: string
  path?: string
  depth: number
  parentId: string
  createdAt?: number
}

/** Recursive catalog discovery for one subagent tree root. */
export interface SubagentsLike {
  listDescendants(rootSessionId: string, signal?: AbortSignal): Promise<readonly SubagentDescendantLike[]>
}

export type JobStatusLike = 'running' | 'stopping' | 'completed' | 'killed' | 'failed'

export interface JobViewLike {
  id: string
  kind: string
  label: string
  owner?: string
  status: JobStatusLike
  progress?: string
  detail?: string
  startedAt: number
  finishedAt?: number
}

/** Background job registry, scoped by the owning session id. */
export interface JobsLike {
  list(caller?: string): readonly JobViewLike[]
}

/** Log-backed session title service. */
export interface SessionTitleLike {
  rename(session: unknown, title: string): { title: string } | undefined
}

export interface LlmProviderLike {
  id: string
  name: string
}

export interface LlmModelLike {
  provider: string
  id: string
  name: string
  description?: string
}

export interface LlmReasoningEffortLike {
  id: string
  name: string
  description?: string
}

export interface LlmResolvedModelLike extends LlmModelLike {
  context?: { contextWindow: number }
  reasoning?: {
    efforts: readonly LlmReasoningEffortLike[]
    defaultEffort?: string
  }
}

/** LLM adapter registry: the only source of the model catalog. */
export interface LlmLike {
  listProviders(): readonly LlmProviderLike[]
  listModels(provider: string): Promise<readonly LlmModelLike[]>
  resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelLike>
}

/** Tri-state availability for one Dock sub-interface. */
export type ServiceAvailability = 'ready' | 'unavailable'

export interface DockAvailability {
  sessions: ServiceAvailability
  subagents: ServiceAvailability
  jobs: ServiceAvailability
  title: ServiceAvailability
}
