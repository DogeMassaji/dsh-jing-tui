/**
 * Structural interfaces for the optional DSH services the TUI soft-probes.
 *
 * The concrete packages (`dsh-workspace`, `dsh-api-workspace-files`) are
 * optional parts of a deployment and are not installed as dev dependencies
 * here. The TUI only relies on the small surface below, so a missing service
 * or a changed signature degrades to an empty list or a diagnostic instead of
 * a build or runtime failure.
 */

import type { ImageAttachmentRef, ImageMediaType } from '../attachment/types.js'

/** Opaque live-agent handle used by controller/adapters across the port boundary. */
export interface AgentLike {
  readonly id?: unknown
  readonly session?: unknown
  readonly ctx?: unknown
}
/** Opaque live-session handle used by controller/adapters across the port boundary. */
export type SessionLike = unknown

export interface SessionHeaderLike {
  readonly id: string
  readonly cwd?: string
  readonly createdAt: number
  readonly origin?: string
  readonly agentPreset?: string
}

export interface StoredImageAttachmentLike {
  readonly data: Uint8Array
  readonly ref: { readonly mediaType: string; readonly attachmentId?: string }
}

export interface FileAttachmentRefLike {
  readonly attachmentId: string
  readonly name: string
  readonly bytes: number
}

export type AttachmentAdmissionPartLike =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mediaType: ImageMediaType; readonly data: string; readonly name?: string }
  | { readonly type: 'file'; readonly attachment: FileAttachmentRefLike }
  | { readonly type: 'image'; readonly attachment: ImageAttachmentRef; readonly encodedBytes: number }

export type AdmittedPromptContentPartLike =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly attachment: ImageAttachmentRef }
  | {
      readonly type: 'file'
      readonly attachment: { readonly attachmentId: string; readonly name: string; readonly bytes: number }
    }

/** Metadata an agent preset publishes to the TUI. */
export interface AgentPresetSummary {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly order?: number
  /** Why the preset cannot compose a session; absent when it can. */
  readonly broken?: string
}

/** A preset directory that could not be loaded. */
export interface AgentPresetDiagnostic {
  readonly id: string
  readonly reason: string
}

/**
 * Agent preset capability exposed by the `preset-host` row.
 *
 * `available` reflects the settled state; call `ready()` first when the
 * caller can wait for the host registry to finish mounting.
 */
export interface AgentPresetsLike {
  readonly available: boolean
  readonly reason?: string
  ready?(): Promise<void>
  list(): Promise<readonly AgentPresetSummary[]>
  resolve(id?: string): Promise<AgentPresetSummary>
  select(agent: AgentLike, id: string): Promise<string>
  mount(agentCtx: unknown, id?: string): Promise<unknown>
  /** Default preset id, or undefined when the default cannot be resolved. */
  defaultId(): Promise<string | undefined>
  /** Preset id a live agent currently composes under, or undefined when it mounted none. */
  composedPreset?(agentCtx: unknown): string | undefined
  /**
   * Exact recorded preset for a live session from the registry's own projection
   * cell; null when none was recorded. Optional: older hosts/fakes omit it.
   */
  presetForSession?(session: SessionLike): string | null | undefined
  diagnostics(): Promise<readonly AgentPresetDiagnostic[]>
}

/** One skill summary the TUI may offer as a `/name` suggestion. */
export interface SkillSummaryLike {
  readonly name: string
  readonly description: string
  /** Resolved invocation policy; a user-invocable skill may be typed as `/name`. */
  readonly invocation?: { readonly userInvocable: boolean }
}

/**
 * Agent-scoped view over `ctx.skills`.
 *
 * The registry is layered: a preset's `skill-filesystem` registers in that
 * agent's scope, so the TUI must read through the live agent's context, not
 * the host context. Cwd and scope stay bound by the adapter.
 */
export interface SkillCatalogLike {
  list(): Promise<readonly SkillSummaryLike[]>
}

/** One selectable permission preset advertised by the host catalog. */
export interface PermissionOption {
  /** Stable value written back by {@link PermissionPresetsLike.set}. */
  readonly value: string
  /** Display label; falls back to the raw value when the host has none. */
  readonly name: string
  /** One user-facing sentence about the preset; omitted when unconfigured. */
  readonly description?: string
}

/** Process-level list of permission presets a client may offer. */
export interface PermissionCatalogLike {
  readonly options: readonly PermissionOption[]
}

/** The user-facing permission preset (sandbox mode + approval policy bundle). */
export interface PermissionPresetsLike {
  /**
   * Preset a session currently runs under: a configured name such as
   * `workspace-write` / `danger-full-access`, or the derived `custom` / `auto`.
   * Undefined while the service has not finished initializing.
   */
  current(session: SessionLike): string | undefined
  /**
   * Selectable presets in host contribution order. Optional so a composition
   * without the permission service keeps working; undefined means "fall back
   * to the remote `/permission` command".
   */
  catalog?(): PermissionCatalogLike | undefined
  /** Record a switch for one session; unknown names throw. */
  set?(session: SessionLike, name: string): void
}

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

/** One consistent block of projection values read from the persisted cache. */
export interface ProjectionSnapshotLike {
  /** Lowest log position every served value has folded through. */
  readonly asOfSeq: number
  /** Served values keyed by projection key; values may be stale, never wrong. */
  readonly values: Readonly<Record<string, unknown>>
}

/** Read face of the host `sessionProjections` registry used for occupancy. */
export interface SessionProjectionsLike {
  snapshot(session: SessionLike, keys?: readonly string[]): ProjectionSnapshotLike
}

/**
 * Persisted projection cache capability (`ctx.sessionProjectionCache`).
 *
 * The concrete package is composed by `dsh-base` but is not a dependency of
 * this package, so the TUI only relies on the two zero-I/O listing reads. The
 * service opens its storage domain asynchronously and can become injectable
 * after the plugin starts, so callers may hold a probe that re-reads it per
 * call. A missing service degrades to header-only rows instead of a failed
 * picker.
 */
export interface SessionProjectionCacheLike {
  /**
   * Whole values viewed from the stored rows bound to the header's lifecycle.
   * Called without a key selection: the picker only reads `title`, and asking
   * for every wire key keeps this interface assignable from the real service.
   */
  cachedSnapshot(header: SessionHeaderLike): ProjectionSnapshotLike | undefined
  /** Title-only hint from a predecessor checkpoint, for migrated logs. */
  cachedPredecessorTitle(header: SessionHeaderLike): ProjectionSnapshotLike | undefined
}

/** One Team task row; the service returns detached views. */
export interface TeamTaskLike {
  readonly id: string
  readonly subject: string
  readonly status: string
}

/**
 * One background job row; only the fields the jobs tab renders.
 *
 * `status` is the job lifecycle (`running` / `stopping` / `completed` /
 * `killed` / `failed`); `progress` and `detail` are optional producer notes.
 * `owner`, `startedAt` and `finishedAt` are optional so a bare test double can
 * provide only the rendered fields; the real registry always supplies them.
 */
export interface JobLike {
  readonly id: string
  readonly label: string
  readonly status: string
  readonly progress?: string
  readonly detail?: string
  /** Owning session; absent for an unowned job. */
  readonly owner?: string
  /** Epoch milliseconds when the job registered. */
  readonly startedAt?: number
  /** Epoch milliseconds when the job settled; absent while live. */
  readonly finishedAt?: number
}

/**
 * One registry lifecycle event. Only `type` matters to the TUI: dock counts are
 * a synchronous `list()` read, and output / progress chatter must not trigger
 * a recompute.
 */
export interface JobEventLike {
  readonly type: string
}

/**
 * Registry event stream (`ctx.jobs.events`), narrowed to the owner-filtered
 * subscribe the TUI uses. Optional because older compositions may not expose
 * the stream; the dock then falls back to turn-driven recomputes.
 */
export interface JobEventsLike {
  subscribe(filter: { readonly owner: string }, listener: (event: JobEventLike) => void): () => void
}

/**
 * Background job roster (`ctx.jobs`).
 *
 * `list(caller)` returns the caller session's jobs plus unowned ones, which
 * is exactly the set the jobs tab shows. Declared structurally because the
 * concrete registry belongs to the host composition.
 */
export interface JobsLike {
  list(caller?: string): readonly JobLike[]
  /**
   * Request a job to stop. DSH resolves `'requested'` or
   * `'already-finished'`; the TUI treats either return as a successful stop
   * request and reads the authoritative state from the next list refresh.
   * Optional so a host without the control surface can still show the roster.
   */
  kill?(id: string, caller?: string, reason?: string): unknown
  readonly events?: JobEventsLike
}

/**
 * Agent Teams task board (`ctx.agentTeams`), read-only for this TUI.
 *
 * The concrete package belongs to a host composition, so only the fields the
 * view renders are declared; a composition without it degrades to an empty tab.
 */
export interface AgentTeamsLike {
  listTasks(caller: AgentLike): readonly TeamTaskLike[]
}

/** One recursive subagent catalog row; `diagnostic` reports an unreadable branch. */
export interface SubagentDescendantLike {
  readonly kind: 'child' | 'diagnostic'
  readonly id: string
  readonly parentId?: string
  readonly depth?: number
  readonly mode?: string
  readonly label?: string
  readonly name?: string
  readonly path?: string
  readonly activity?: 'running' | 'inactive'
  readonly reason?: string
}

/**
 * Subagent roster (`ctx.subagents`): a durable catalog walk from a root session.
 *
 * Declared structurally for the same reason as {@link AgentTeamsLike}; a
 * composition without the service shows an empty tab instead of failing.
 */
/** One text or base64-image segment in a subagent follow-up prompt. */
export type SubagentPromptContentPartLike =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mediaType: string; readonly data: string; readonly name?: string }

export interface SubagentPromptInputLike {
  readonly requestId: string
  readonly childSessionId: string
  readonly delivery: 'queue' | 'steer'
  readonly content: readonly SubagentPromptContentPartLike[]
  /** Canonical local IANA time zone; omitted when the runtime cannot resolve one. */
  readonly clientTimeZone?: string
}

export interface SubagentPromptReceiptLike {
  readonly messageId?: string
}

export interface SubagentSelectModelRequestLike {
  readonly childSessionId: string
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

export interface SubagentSelectModelReceiptLike {
  readonly selected?: unknown
}

export interface SubagentsLike {
  listDescendants(rootSessionId: string, signal?: AbortSignal): Promise<readonly SubagentDescendantLike[]>
  /**
   * Deliver one human follow-up to a continuable local child through DSH's
   * subagent continuation route. Optional so older compositions still list
   * and view subagents; missing support degrades continuation to an error.
   */
  prompt?(request: SubagentPromptInputLike, signal?: AbortSignal): Promise<SubagentPromptReceiptLike>
  /**
   * Select the model/reasoning effort for one child without changing the DSH
   * global default. Optional so older compositions fail explicitly.
   */
  selectModelByUser?(
    request: SubagentSelectModelRequestLike,
    signal?: AbortSignal,
  ): Promise<SubagentSelectModelReceiptLike>
  /**
   * Interrupt the active turn/activation of one descendant session. DSH takes
   * a trusted user authority; the TUI always passes `{ kind: 'user' }` and
   * never removes the child session. Optional so a host without the control
   * surface can still show the catalog.
   */
  interrupt?(target: string, authority: { readonly kind: 'user' }): void
  /**
   * Stop every descendant activation under these roots and await cleanup.
   * Optional so a host without the control surface can still show the catalog.
   */
  drainDescendants?(parents: readonly AgentLike[]): Promise<void>
}

/** One durable DSH workspace; only the fields the TUI renders and mutates. */
export interface WorkspaceEntityLike {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly sessionIds: readonly string[]
  setTitle(title: string): Promise<void>
  /** Account a session created by this client in the workspace. */
  attachSession(sessionId: string): Promise<void>
  /** Remove a session from the workspace account without deleting its log. */
  detachSession(sessionId: string): Promise<void>
}

/**
 * Durable workspace registry (`ctx.workspaceRegistry`).
 *
 * The bundle mounts the concrete service but this package stays free of its
 * imports: the TUI needs list/create/delete plus the archive and pin sets, and
 * a composition that yields the row to another bundle can also omit it.
 */
export interface WorkspaceRegistryLike {
  list(): WorkspaceEntityLike[]
  create(path: string, title?: string): Promise<WorkspaceEntityLike>
  delete(id: string): Promise<boolean>
  resolveByPath(path: string): Promise<WorkspaceEntityLike | undefined>
  archiveSession(sessionId: string, options?: { readonly stopActivity?: boolean }): Promise<void>
  unarchiveSession(sessionId: string): Promise<void>
  readonly archivedSessionIds: readonly string[]
  pinSession(sessionId: string): Promise<void>
  unpinSession(sessionId: string): Promise<void>
  readonly pinnedSessionIds: readonly string[]
}

/** Log-backed session title service. */
export interface SessionTitleLike {
  /**
   * Whether the underlying host service is injectable right now. A lazy probe
   * reports `false` while the real service finishes its async init; the UI
   * uses it to keep the "titles unavailable" degradation instead of failing a
   * rename that could never reach the host.
   */
  available?(): boolean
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
  /** Provider-declared input modalities; absent means the route did not say. */
  inputModalities?: readonly string[]
  reasoning?: {
    efforts: readonly LlmReasoningEffortLike[]
    defaultEffort?: string
  }
}

/** Read and admission faces of the durable attachment store. */
export interface AttachmentsLike {
  readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<StoredImageAttachmentLike>
  admitPromptContent(content: readonly AttachmentAdmissionPartLike[]): Promise<readonly AdmittedPromptContentPartLike[]>
}

/** Authentication a route performs without a credential reference in its profile. */
export interface LlmNativeAuthLike {
  /** Environment variables the route's authentication reads, in lookup order. */
  readonly env: readonly string[]
  /** Whether a stored OAuth sign-in can authenticate the route. */
  readonly oauth: boolean
}

/** One route an adapter plugin can activate through configuration. */
export interface LlmConfigurableProviderLike {
  readonly provider: string
  readonly displayName: string
  /** User-settings namespace whose section configures this provider. */
  readonly settingsNs: string
  /** Path from that section root to this provider's profile; empty for a whole-section profile. */
  readonly settingsPath: readonly string[]
  /** True when the adapter knows this route only because configuration declared it. */
  readonly declared?: boolean
  readonly defaultBaseURL?: string
  readonly baseURLEnv?: readonly string[]
  readonly nativeAuth?: LlmNativeAuthLike
  /** Configuration diagnostic reported by the adapter. */
  readonly error?: string
}

/** Draft endpoint facts for one model discovery interrogation. */
export interface LlmModelDiscoveryRequestLike {
  readonly provider?: string
  readonly baseURL?: string
  readonly api?: string
  readonly apiKey?: string
}

/** One model an endpoint reports about itself. */
export interface LlmDiscoveredModelLike {
  readonly id: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly inputModalities?: readonly string[]
}

/** LLM adapter registry: the only source of the model catalog. */
export interface LlmLike {
  listProviders(): readonly LlmProviderLike[]
  listModels(provider: string): Promise<readonly LlmModelLike[]>
  resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelLike>
  /** Configurable provider directory; absent on older or read-only compositions. */
  listConfigurableProviders?(): readonly LlmConfigurableProviderLike[]
  /** Draft endpoint model interrogation; absent disables discovery in the UI. */
  discoverModels?(
    settingsNs: string,
    request: LlmModelDiscoveryRequestLike,
    signal?: AbortSignal,
  ): Promise<readonly LlmDiscoveredModelLike[]>
}

/** One path-addressed edit to a settings namespace's user section. */
export type SettingsPathOpLike =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly string[] }

/** One settings namespace view, redacted when requested. */
export interface SettingsNamespaceLike {
  readonly ns: string
  readonly value: unknown
  readonly base?: unknown
  readonly user?: unknown
  readonly revision: number
}

/** Structural face of the DSH settings form service. */
export interface SettingsLike {
  readonly writable: boolean
  describe(options?: { readonly redactSecrets?: boolean }): readonly SettingsNamespaceLike[]
  mutate(ns: string, ops: readonly SettingsPathOpLike[], expectedRevision?: number): Promise<void>
}

/** User-facing switch over the host subagent model-selection settings row. */
export interface SubagentModelSelectionSettingsLike {
  /** Current switch state, or undefined when the host setting is unavailable or read-only. */
  read(): { readonly enabled: boolean } | undefined
  /**
   * Persist the switch. Enabling fills `allowedModels` from the live catalog
   * when no non-empty route list is configured; disabling keeps saved routes.
   */
  setEnabled(enabled: boolean): Promise<void>
}

/** Presence and source facts for one credential reference; never the value. */
export interface CredentialInfoLike {
  readonly configured: boolean
  readonly source?: string
  readonly writable?: boolean
  readonly masked?: string
}

/** Presence and kind facts for one stored credential record; never the value. */
export interface CredentialRecordInfoLike {
  readonly configured: boolean
  readonly kind?: string
  readonly writable?: boolean
}

/** Resolved credential value, used only for short-lived rollback copies. */
export interface ResolvedCredentialLike {
  readonly value: string
  readonly source?: string
}

/** Structural face of the DSH credential seam. */
export interface CredentialsLike {
  describe(ref: string): Promise<CredentialInfoLike>
  set(ref: string, value: string): Promise<void>
  unset(ref: string): Promise<void>
  resolve(ref: string): Promise<ResolvedCredentialLike | undefined>
  describeRecord(key: string): Promise<CredentialRecordInfoLike>
  deleteRecord(key: string): Promise<void>
}

export interface AuthorizationMethodLike {
  readonly id: string
  readonly label: string
}

export interface AuthorizationFlowLike {
  readonly key: string
  readonly label: string
  readonly methods: readonly AuthorizationMethodLike[]
  readonly inFlight: boolean
}

export interface AuthorizationNoticeLike {
  readonly message: string
  readonly url?: string
  readonly code?: string
}

export type AuthorizationPromptLike =
  | {
      readonly kind: 'text'
      readonly message: string
      readonly placeholder?: string
      readonly signal?: AbortSignal
    }
  | {
      readonly kind: 'secret'
      readonly message: string
      readonly placeholder?: string
      readonly signal?: AbortSignal
    }
  | {
      readonly kind: 'select'
      readonly message: string
      readonly options: readonly {
        readonly id: string
        readonly label: string
        readonly description?: string
      }[]
      readonly signal?: AbortSignal
    }

export interface AuthorizationInteractionLike {
  notify(notice: AuthorizationNoticeLike): void
  prompt(prompt: AuthorizationPromptLike): Promise<string>
}

export interface AuthorizationRequestLike {
  readonly key: string
  readonly method?: string
  readonly interaction: AuthorizationInteractionLike
  readonly signal?: AbortSignal
}

export interface AuthorizationOutcomeLike {
  readonly status: 'authorized' | 'cancelled'
}

/** Structural face of the DSH authorization flow registry. */
export interface AuthorizationLike {
  list(): readonly AuthorizationFlowLike[]
  begin(request: AuthorizationRequestLike): Promise<AuthorizationOutcomeLike>
  cancel?(key: string): void
}

/** Safe account state from `ctx.deepseekAccount`. */
export interface DeepSeekAccountStateLike {
  readonly status: 'signed-out' | 'credential-stored'
}

/** Client metadata sent with account operations; no user identity. */
export interface DeepSeekClientMetadataLike {
  readonly version: string
  readonly locale: string
  readonly timezoneOffsetSeconds: number
}

/** Structural face of the optional DSH DeepSeek account service. */
export interface DeepSeekAccountLike {
  getState(): Promise<DeepSeekAccountStateLike>
  signOut(clientMetadata: DeepSeekClientMetadataLike): Promise<unknown>
}

/**
 * One lightweight stored-session observation from `ctx.sessionPersistence`.
 * Only the metadata the TUI reads is typed here; the service is optional.
 */
export interface SessionPersistenceSnapshotLike {
  readonly header: {
    readonly id: unknown
    readonly version?: unknown
    readonly createdAt?: unknown
    readonly cwd?: unknown
    readonly parentSession?: unknown
    readonly isSeeded?: unknown
    readonly origin?: unknown
    readonly delegationDepth?: unknown
    readonly agentPreset?: unknown
  }
  /** Opaque change token; a change invalidates the cached mtime. */
  readonly revision: unknown
  /** Backend-resolved per-session artifact; absent for pending sessions. */
  readonly location?: { readonly path: string }
  /** Logical event count when the backend can provide it cheaply. */
  readonly eventCount?: number
}

/** Read-only face of the durable session-persistence service. */
export interface SessionPersistenceLike {
  list?(): Promise<readonly SessionPersistenceSnapshotLike[]>
  stat?(id: unknown): Promise<SessionPersistenceSnapshotLike | undefined>
}
