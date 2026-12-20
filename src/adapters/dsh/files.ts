/** Workspace file-search adapter boundary: DSH supplies the service, core owns the structural port. */
export type {
  WorkspaceDirectoryEntry,
  WorkspaceDirectoryListing,
  WorkspaceEntryType,
  WorkspaceFileScope,
  WorkspaceFileSearchMatch,
  WorkspaceFileSearchRequest,
  WorkspaceFileSearchResult,
  WorkspaceFilesLike,
} from '../../core/ports/services.js'
export type { WorkspaceFilesSource } from '../../core/ports/completion.js'
