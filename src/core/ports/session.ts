/** Session host/feed ports and shared structural bridge types. */
import type { AgentLike } from './services.js'
import type { SendWhileRunning } from '../preferences/settings.js'
import type { StreamDraft } from '../transcript/stream-draft.js'
import type { StatusSnapshot } from '../transcript/status.js'
import type { TranscriptState } from '../transcript/types.js'
import type { ImageAttachmentRef } from '../attachment/types.js'
import type { JobHistoryRowLike, JobSummaryLike } from './background-types.js'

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
  | { readonly kind: 'preset'; readonly key: string; readonly params?: Readonly<Record<string, string | number>> }
  | { readonly kind: 'permission'; readonly reason: string }

/** One prepared session binding before commit/rollback. */
export interface PreparedSession {
  readonly agent: AgentLike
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

/** Structural session feed consumed by views/controllers. */
export interface SessionFeed {
  readonly sessionId: string
  readonly state: TranscriptState
  readonly currentDraft: StreamDraft
  readonly currentStatus: StatusSnapshot
  readonly jobHistoryRows: readonly JobHistoryRowLike[]
  readonly isHydrated: boolean
  readonly hasContent: boolean
  readonly pendingSubmissions: readonly PendingSubmission[]
  load(): Promise<void>
  send(text: string, images?: readonly unknown[]): Promise<void>
  cancel(): void
  modelChanged(model: string, pending: boolean): void
  detach(): void
  shutdown(): void
  removePending(messageId: string): boolean
}

/** Narrow host-owned session lifecycle port. */
export interface SessionHost {
  prepare(sessionId?: string, overrides?: Readonly<Record<string, unknown>>): Promise<PreparedSession>
  commit(prepared: PreparedSession, options?: CommitOptions): Promise<void>
  rollback(prepared: PreparedSession): Promise<void>
  releaseCurrent(options?: CommitOptions): Promise<void>
  dispose(): Promise<void>
  markUsed(sessionId: string): void
  defaultModel(): string | undefined
}

/** Structural session corpus engine consumed by browser/workspace adapters. */
export interface SessionQueryEngineLike {
  observeSession?(id: string, options?: Readonly<Record<string, unknown>>): Promise<unknown>
  listSessions?(signal?: AbortSignal): Promise<readonly unknown[]>
  readSession?(id: string): Promise<unknown>
  readTitleSnapshots?(): Promise<readonly unknown[]>
}

/** Structural session title service used by rename flows. */
export interface SessionTitleServiceLike {
  available?(): boolean
  rename(session: unknown, title: string): { title: string } | undefined
}
