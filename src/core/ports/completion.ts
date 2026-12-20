/** Completion boundary DTOs independent of pi-tui and DSH. */
import type { WorkspaceFileScope, WorkspaceFilesLike } from './services.js'

export interface FileToken {
  /** Index of the `@` character. */
  start: number
  /** Text between `@` (or `@"`) and the cursor. */
  query: string
  /** True when the token uses pi-tui's quoted `@"path"` form. */
  quoted?: boolean
}

/** Minimal completion item shape; the pi-tui adapter maps it to AutocompleteItem. */
export interface CompletionItemLike {
  value: string
  label: string
  description?: string
}

export interface CompletionResult {
  items: CompletionItemLike[]
  /** The full token, used as the autocomplete prefix. */
  prefix: string
}

/**
 * A concrete file service, or a thunk that re-reads it per call.
 *
 * The service can finish async init after the UI is constructed, so callers
 * pass a live getter instead of a startup snapshot.
 */
export type WorkspaceFilesSource = WorkspaceFilesLike | (() => WorkspaceFilesLike | undefined)

export interface FileCompletionScope extends WorkspaceFileScope {}

/** Narrow completion provider port consumed by the editor autocomplete adapter. */
export interface CompletionProvider {
  setScope(scope: WorkspaceFileScope): void
  getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean },
  ): Promise<CompletionResult | null>
  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: CompletionItemLike,
    prefix?: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number }
  shouldTriggerFileCompletion(lines: string[], cursorLine: number, cursorCol: number): boolean
}
