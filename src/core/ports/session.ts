/** Session host/feed ports and shared structural bridge types. */
import type {
  AgentLike,
  AgentPresetsLike,
  AgentTeamsLike,
  AttachmentsLike,
  JobsLike,
  LlmLike,
  PermissionPresetsLike,
  SessionPersistenceLike,
  SessionProjectionCacheLike,
  SubagentModelSelectionSettingsLike,
  SubagentsLike,
  WorkspaceFilesLike,
  WorkspaceRegistryLike,
} from './services.js'
import type { DefaultsStorePort } from './preferences.js'
import type { BackgroundLoadOptions } from './background.js'
import type { BackgroundData } from '../session/background.js'
import type { ProviderGateway } from '../provider/plan.js'
import type { ApprovalHost, QuestionHost } from '../interaction/types.js'
import type { CommandGateway } from './command.js'
import type { SendWhileRunning } from '../preferences/settings.js'
import type { NoticeMessageKey } from '../transcript/types.js'
import type { StreamDraft } from '../transcript/stream-draft.js'
import type { StatusSnapshot } from '../transcript/status.js'
import type { TranscriptState } from '../transcript/types.js'
import type { ImageAttachmentRef, OutgoingImage } from '../attachment/types.js'
import type { JobHistoryRowLike, JobSummaryLike } from './background-types.js'
import type { ObservedSession, SessionRunState, SessionStatusSource } from '../session/status.js'
import type { SessionRow } from '../session/catalog.js'
import type { SubagentMode } from '../session/subagent-navigation.js'
import type { ModelAgentLike, ModelSelectionChoice } from '../provider/model-catalog.js'

export type { AgentLike, SessionLike } from './services.js'
export type { JobHistoryRowLike, JobSummaryLike }

/** Minimal structural face of a live session event used by adapters. */
export interface SessionEventLike {
  readonly type?: unknown
  readonly seq: number
  readonly time?: number
  readonly data?: unknown
  readonly [key: string]: unknown
}

/** Structured, one-shot degradation reported when preparing a session. */
export type SessionWarning =
  | { readonly kind: 'workspace-attach'; readonly reason: string }
  | {
      readonly kind: 'preset'
      readonly key: NoticeMessageKey
      readonly params?: Readonly<Record<string, string | number>>
    }
  | { readonly kind: 'permission'; readonly reason: string }

/** One prepared session binding before commit/rollback. */
export type LiveAgentLike = AgentLike &
  ModelAgentLike & {
    readonly status?: string
    readonly session?: { readonly header?: { readonly cwd?: string; readonly origin?: string } }
  }

/** One subagent child the shell asks the host to open. */
export interface SubagentOpenTarget {
  readonly sessionId: string
  readonly parentId?: string
  readonly mode?: string
  readonly path?: string
  readonly name?: string
  readonly label?: string
}

/** Metadata attached to one prepared subagent session. */
export interface SubagentSessionInfo {
  readonly sessionId: string
  readonly parentId?: string
  readonly mode: SubagentMode
  readonly path?: string
  readonly name?: string
  readonly label?: string
  /** True when the host found the child already live and borrowed its Agent. */
  readonly live: boolean
  /** True for one-shot / unknown children whose input is read-only. */
  readonly readOnly: boolean
}

/** Durable read-only history for a cold subagent opened without an Agent. */
export interface PreparedSessionSnapshot {
  readonly header: {
    readonly id: string
    readonly cwd?: string
    readonly createdAt: number
    readonly origin?: string
    readonly parentSession?: string
    readonly agentPreset?: string
  }
  readonly events: readonly SessionEventLike[]
}

export interface PreparedSession {
  readonly agent: LiveAgentLike
  readonly owned: boolean
  /** Working directory resolved for this entry; the UI binds it on commit. */
  readonly contextCwd?: string
  /** Workspace membership failed; the session is still usable. */
  readonly attachWarning?: string
  /** Structured warnings gathered while preparing this binding. */
  readonly warnings?: readonly SessionWarning[]
  /** True when the handle was claimed from the parked map. */
  readonly parked?: boolean
  /** Opaque handle owned by the host implementation. */
  readonly handle?: unknown
  /** Present when this binding is a subagent child rather than an ordinary session. */
  readonly subagent?: SubagentSessionInfo
  /** Present when a cold subagent is displayed from durable history only. */
  readonly snapshot?: PreparedSessionSnapshot
}

/** Choices applied when the host creates a session. */
export interface NewSessionOverrides {
  readonly presetId?: string
  readonly permission?: string
  readonly cwd?: string
}

/** One submitted message the host still holds in the live inbox. */
export interface PendingSubmission {
  readonly messageId: string
  readonly mode: SendWhileRunning
  readonly text: string
  readonly images: readonly ImageAttachmentRef[]
  readonly time: number
}

/** Commit options: park the previous owned handle instead of disposing it. */
export interface CommitOptions {
  park?: boolean
}

/** One-shot preset degradation the UI should tell the user about. */
export interface RuntimePresetWarning {
  readonly key: string
  readonly params?: Readonly<Record<string, string | number>>
}

/** One live/durable session observation cut used by query adapters. */
export interface SessionObservationLike {
  readonly header?: {
    readonly id: string
    readonly cwd?: string
    readonly createdAt: number
    readonly origin?: string
    readonly parentSession?: string
    readonly agentPreset?: string
  }
  readonly events?: readonly SessionEventLike[]
  readonly projections?: { readonly values?: Readonly<Record<string, unknown>> }
  [Symbol.dispose](): void
}

/** One corpus row header the browser/workspace adapters join on. */
export interface SessionRecordLike {
  readonly header: {
    readonly id: string
    readonly cwd?: string
    readonly createdAt: number
    readonly origin?: string
    readonly agentPreset?: string
  }
  readonly live?: boolean
}

/** Structural session corpus engine consumed by browser/workspace adapters. */
export interface SessionQueryEngineLike {
  observeSession(
    id: string,
    options?: { readonly projectionMode?: 'none' | 'all'; readonly signal?: AbortSignal },
  ): Promise<SessionObservationLike>
  listSessions(signal?: AbortSignal): Promise<readonly SessionRecordLike[]>
}

/** Live status store shape used by shell/dock wiring. */
export interface SessionStatusStoreLike extends SessionStatusSource {
  topLevelSessions(): readonly ObservedSession[]
  observe(sessionId: string, header?: { readonly origin?: string }): void
  activate(sessionId: string): void
  hasOtherRunningTopLevel(excludedIds?: Iterable<string>): boolean
  set(sessionId: string, state: SessionRunState | undefined): boolean
}

/**
 * Live output-rate fallback for background subagent work. The App only asks
 * for descendants of the bound session after that session's own stream is no
 * longer active.
 */
export interface BackgroundTokenRateSource {
  /** Estimated tok/s of running descendant sessions, or undefined when none has a rate. */
  descendantRate(rootSessionId: string, now: number): number | undefined
  /** Whether any descendant is still running, so the status timer must keep ticking. */
  hasRunningDescendant(rootSessionId: string): boolean
}

/** Persisted default-model service port. */
export interface AgentDefaultModelPort {
  currentSelection(): { provider?: string; model?: string; reasoningEffort?: string } | undefined
  saveSelection(selection: { provider: string; model: string; reasoningEffort?: string }): Promise<void>
}

/** Adapter-shaped callbacks passed when constructing a live session feed. */
export interface SessionAdapterOptionsLike {
  clock?: () => number
  loadChunkSize?: number
  yieldToLoop?: () => Promise<void>
  emitHydrationFrames?: boolean
  submissionMode?: () => SendWhileRunning
  onState: (state: TranscriptState) => void
  onDraft: (draft: StreamDraft | undefined) => void
  onStatus: (status: StatusSnapshot) => void
  onPending?: (pending: readonly PendingSubmission[]) => void
  onJobHistoryChange?: () => void
  /** Called when a `workspace-root/change` event updates the session's workspace root. */
  onWorkspaceRootChange?: (cwd: string) => void
  /** Called once a cold continuable subagent accepts a prompt and becomes live. */
  onSubagentContinued?: () => void
}

export interface SessionInteractionsLike {
  close(): void
}

/** Structural session feed consumed by views/controllers. */
export interface SessionFeed {
  readonly sessionId: string
  readonly agent: LiveAgentLike
  readonly session: unknown
  /** Latest workspace root reported by the session log, when known. */
  readonly workspaceRoot?: string
  readonly state: TranscriptState
  readonly currentDraft: StreamDraft
  readonly currentStatus: StatusSnapshot
  readonly jobHistoryRows: readonly JobHistoryRowLike[]
  readonly isHydrated: boolean
  readonly hasContent: boolean
  readonly pendingSubmissions: readonly PendingSubmission[]
  load(): Promise<void>
  send(text: string, images?: readonly OutgoingImage[]): Promise<void>
  /**
   * Apply a model/effort selection to the bound session. Returns true when the
   * caller should persist it as the DSH global default model.
   */
  selectModel(selection: ModelSelectionChoice): Promise<boolean>
  cancel(): void
  modelChanged(model: string, pending: boolean): void
  detach(): void
  shutdown(): void
  removePending(messageId: string): boolean
  isJobVisible(id: string): boolean
  setInteractions(interactions: SessionInteractionsLike): void
}

export interface InteractionBrokerLike {
  close(): void
}

export interface SessionBrowserLike {
  readonly currentRows: readonly SessionRow[]
  readonly hasError: boolean
  readonly error: string | undefined
  subscribe(listener: (rows: readonly SessionRow[]) => void): () => void
  setCwd(cwd: string): void
  load(onlySessionIds?: readonly string[]): Promise<readonly SessionRow[]>
  applyTitle(sessionId: string, title: string): void
  dispose(): void
}

export interface LastActivityIndexLike {
  resolve(ids: readonly string[]): Promise<ReadonlyMap<string, number>>
  clear(): void
}

/** Narrow host-owned session lifecycle port. */
export interface SessionHost {
  prepare(sessionId?: string, overrides?: NewSessionOverrides): Promise<PreparedSession>
  /** Open a subagent child without taking ownership of it; optional for older hosts. */
  prepareSubagent?(target: SubagentOpenTarget): Promise<PreparedSession>
  prepareFork(boundary: number | null): Promise<PreparedSession>
  commit(prepared: PreparedSession, options?: CommitOptions): Promise<void>
  rollback(prepared: PreparedSession): Promise<void>
  releaseCurrent(options?: CommitOptions): Promise<void>
  closeCurrent(): Promise<void>
  dispose(): Promise<void>
  markUsed(sessionId: string): void
  defaultModel(): string | undefined
  isBlankSession(agent: AgentLike): boolean | undefined
  shouldPark(agent: AgentLike): Promise<boolean>
  shouldParkCurrent(): Promise<boolean>
  flushPendingAttachments(): Promise<string | undefined>
  createSessionAdapter(prepared: PreparedSession, options: SessionAdapterOptionsLike): SessionFeed
  createApprovalBroker(agent: AgentLike, host: ApprovalHost): InteractionBrokerLike
  createQuestionBroker(agent: AgentLike, host: QuestionHost): InteractionBrokerLike
  createCommandGateway(agent: AgentLike): CommandGateway
  createSessionBrowser(options: {
    readonly cwd: string
    readonly lastActivity?: (ids: readonly string[]) => Promise<ReadonlyMap<string, number>>
  }): SessionBrowserLike | undefined
  createLastActivityIndex(): LastActivityIndexLike
  loadBackgroundData(options: BackgroundLoadOptions): Promise<BackgroundData>
}

/** Service surface the interactive shell consumes from the composition root. */
export interface TuiSessionHost extends SessionHost {
  readonly cwd: string
  readonly agent?: LiveAgentLike
  readonly sessionQuery?: SessionQueryEngineLike
  readonly sessionPersistence?: SessionPersistenceLike
  readonly sessionProjectionCache?: SessionProjectionCacheLike
  readonly sessionTitle?: SessionTitleServiceLike
  readonly sessionStatus?: SessionStatusStoreLike
  readonly backgroundTokenRates?: BackgroundTokenRateSource
  readonly defaults?: DefaultsStorePort
  readonly providerAdmin?: ProviderGateway
  readonly subagentModelSelection?: SubagentModelSelectionSettingsLike
  readonly workspaceRegistry?: WorkspaceRegistryLike
  readonly workspaceFiles?: WorkspaceFilesLike
  readonly commands?: unknown
  readonly agentPresets?: AgentPresetsLike
  readonly permissionPresets?: PermissionPresetsLike
  readonly agentDefaultModel?: AgentDefaultModelPort
  readonly llm?: LlmLike
  readonly attachments?: AttachmentsLike
  readonly jobs?: JobsLike
  readonly agentTeams?: AgentTeamsLike
  readonly subagents?: SubagentsLike
}

/** Structural session title service used by rename flows. */
export interface SessionTitleServiceLike {
  available?(): boolean
  rename(session: unknown, title: string): { title: string } | undefined
}
