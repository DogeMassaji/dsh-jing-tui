/** Workspace/board service ports. */
export type {
  SessionHeaderLike,
  SessionPersistenceLike,
  SessionPersistenceSnapshotLike,
  SessionProjectionCacheLike,
  SessionProjectionsLike,
  WorkspaceDirectoryEntry,
  WorkspaceDirectoryListing,
  WorkspaceEntityLike,
  WorkspaceEntryType,
  WorkspaceFileScope,
  WorkspaceFileSearchMatch,
  WorkspaceFileSearchRequest,
  WorkspaceFileSearchResult,
  WorkspaceFilesLike,
  WorkspaceRegistryLike,
} from './services.js'
import type { SessionQueryEngineLike } from './session.js'

/** Workspace tab gateway shape used by controllers/adapters. */
export interface WorkspaceGateway {
  listSessions?(signal?: AbortSignal): Promise<readonly WorkspaceSessionRecordLike[]>
  resolveByPath?(path: string): Promise<unknown>
}

/** Structural corpus record the workspace board joins against. */
export interface WorkspaceSessionRecordLike {
  readonly header: {
    readonly id: unknown
    readonly cwd?: string
    readonly createdAt: number
    readonly origin?: string
  }
  readonly live?: boolean
}

export type WorkspaceQueryLike = SessionQueryEngineLike
