import type { AutocompleteItem, AutocompleteSuggestions } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { NoticeMessageKey } from '../core/transcript/types.js'
import type { WorkspaceEntryType, WorkspaceFileScope, WorkspaceFilesLike } from '../core/ports/services.js'
import { applyFileCompletion, findFileToken, rankFileEntries } from '../core/completion/completion.js'

export { findFileToken } from '../core/completion/completion.js'
export type { FileToken } from '../core/completion/completion.js'

export interface FileCompletionResult {
  items: AutocompleteItem[]
  /** The full token, used as the autocomplete prefix. */
  prefix: string
}

/**
 * A concrete file service, or a thunk that re-reads it per call.
 *
 * The DSH service can finish its own async init after the App is constructed,
 * so the TUI passes the live runtime getter instead of a startup snapshot.
 */
export type WorkspaceFilesSource = WorkspaceFilesLike | (() => WorkspaceFilesLike | undefined)

export interface FileCompletionOptions {
  files?: WorkspaceFilesSource
  scope: WorkspaceFileScope
  i18n: I18n
  ttlMs?: number
  now?: () => number
  onDiagnostic?: (
    level: 'info' | 'warn' | 'error',
    messageKey: NoticeMessageKey,
    params?: Readonly<Record<string, string | number>>,
  ) => void
}

interface CachedResult {
  at: number
  result: FileCompletionResult | null
}

/**
 * `@` path completion backed by the DSH workspace file service.
 *
 * Only paths are inserted; file contents are never read here. An empty query
 * lists the workspace root, a trailing `/` lists that directory, and every
 * other query goes through the service's workspace-wide search.
 */
export class FileCompletionProvider {
  triggerCharacters = ['@']
  private hidden = false
  private readonly cache = new Map<string, CachedResult>()
  private diagnosed = false
  /** Bumped whenever the scope or hidden filter changes, invalidating in-flight requests. */
  private scopeGeneration = 0

  constructor(private readonly options: FileCompletionOptions) {}

  setScope(scope: WorkspaceFileScope): void {
    this.options.scope = scope
    this.scopeGeneration += 1
    this.cache.clear()
  }

  get includeHidden(): boolean {
    return this.hidden
  }

  toggleHidden(): boolean {
    this.hidden = !this.hidden
    this.scopeGeneration += 1
    this.cache.clear()
    return this.hidden
  }

  setHidden(value: boolean): void {
    if (this.hidden === value) return
    this.hidden = value
    this.scopeGeneration += 1
    this.cache.clear()
  }

  async getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null> {
    if (options.signal.aborted) return null
    const line = lines[cursorLine]
    if (line === undefined) return null
    const token = findFileToken(line, cursorCol)
    if (token === undefined) return null
    const result = await this.complete(token.query, options.signal, this.scopeGeneration)
    if (result === null || result.items.length === 0) return null
    return { items: result.items, prefix: result.prefix }
  }

  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: AutocompleteItem,
    _prefix?: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number } {
    return applyFileCompletion(lines, cursorLine, cursorCol, item.value)
  }

  shouldTriggerFileCompletion(lines: string[], cursorLine: number, cursorCol: number): boolean {
    const line = lines[cursorLine]
    return line !== undefined && findFileToken(line, cursorCol) !== undefined
  }

  private async complete(query: string, signal: AbortSignal, generation: number): Promise<FileCompletionResult | null> {
    if (signal.aborted || generation !== this.scopeGeneration) return null
    // `@ ` is a legal prompt token, not a file query. Treat a whitespace-only
    // query as "no completion" instead of sending it to the search service,
    // which rejects a blank query.
    if (query !== '' && query.trim() === '') return null
    const source = this.options.files
    const files = typeof source === 'function' ? source() : source
    if (files === undefined) {
      this.diagnose('warn', 'completion.file.unavailable')
      return null
    }
    const scope = this.options.scope
    const hidden = this.hidden
    const now = this.options.now?.() ?? Date.now()
    const key = `${hidden ? '1' : '0'}:${query}`
    const cached = this.cache.get(key)
    if (cached !== undefined && now - cached.at < (this.options.ttlMs ?? 5_000)) {
      this.cache.delete(key)
      this.cache.set(key, cached)
      return cached.result
    }

    try {
      const result = await this.query(files, query, signal, scope, hidden)
      if (signal.aborted || generation !== this.scopeGeneration) return null
      this.cache.set(key, { at: now, result })
      if (this.cache.size > 64) {
        const oldest = this.cache.keys().next().value
        if (oldest !== undefined) this.cache.delete(oldest)
      }
      this.diagnosed = false
      return result
    } catch (error) {
      if (signal.aborted || generation !== this.scopeGeneration) return null
      this.diagnose('warn', 'completion.file.failed', { reason: errorMessage(error) })
      return null
    }
  }

  private async query(
    files: WorkspaceFilesLike,
    query: string,
    signal: AbortSignal,
    scope: WorkspaceFileScope,
    hidden: boolean,
  ): Promise<FileCompletionResult | null> {
    let entries: Array<{ path: string; type: WorkspaceEntryType }>
    if (query === '' || query.endsWith('/')) {
      const dir = query.endsWith('/') ? query.slice(0, -1) : ''
      // The service rejects an empty list path; the workspace root itself is
      // the valid path for the top level. A composition without a root cannot
      // list anything, so it degrades to no completion instead of an error.
      const servicePath = dir === '' ? scope.workspaceRoot : dir
      if (servicePath === '') return null
      const listing = await files.list(scope, servicePath, signal)
      entries = listing.entries
        .filter((entry) => hidden || !entry.name.startsWith('.'))
        .map((entry) => ({
          path: dir === '' ? entry.name : `${dir}/${entry.name}`,
          type: entry.type,
        }))
    } else {
      const found = await files.search(
        scope,
        {
          query,
          excludedPaths: [],
          includeHidden: hidden,
          // `Alt+H` turns completion into "show everything": hidden entries and
          // entries normally excluded by ignore rules.
          respectGitignore: !hidden,
        },
        signal,
      )
      entries = found.matches.map((match) => ({ path: match.path, type: match.type }))
    }

    // The service already bounds one listing/search; keep every match so the
    // scrollable completion list can reach files beyond its visible rows.
    const ranked = rankFileEntries(entries, query)
    const items: AutocompleteItem[] = ranked.map((entry) => ({
      value: entry.value,
      label: entry.value,
      description: entry.directory
        ? this.options.i18n.t('completion.file.directory')
        : this.options.i18n.t('completion.file.file'),
    }))
    return items.length === 0 ? null : { items, prefix: `@${query}` }
  }

  private diagnose(
    level: 'info' | 'warn' | 'error',
    messageKey: NoticeMessageKey,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    if (this.diagnosed) return
    this.diagnosed = true
    this.options.onDiagnostic?.(level, messageKey, params)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
