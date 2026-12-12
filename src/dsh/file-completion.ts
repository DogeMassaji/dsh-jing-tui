import {
  fuzzyMatch,
  type AutocompleteItem,
  type AutocompleteSuggestions,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type {
  WorkspaceEntryType,
  WorkspaceFileScope,
  WorkspaceFilesLike,
} from './services.js'

export interface FileToken {
  /** Index of the `@` character. */
  start: number
  /** Text between `@` (or `@"`) and the cursor. */
  query: string
  /** True when the token uses pi-tui's quoted `@"path"` form. */
  quoted?: boolean
}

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
    messageKey: string,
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

  constructor(private readonly options: FileCompletionOptions) {}

  setScope(scope: WorkspaceFileScope): void {
    this.options.scope = scope
    this.cache.clear()
  }

  get includeHidden(): boolean {
    return this.hidden
  }

  toggleHidden(): boolean {
    this.hidden = !this.hidden
    this.cache.clear()
    return this.hidden
  }

  setHidden(value: boolean): void {
    if (this.hidden === value) return
    this.hidden = value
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
    const result = await this.complete(token.query, options.signal)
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
    const line = lines[cursorLine] ?? ''
    const token = findFileToken(line, cursorCol)
    const directory = item.value.endsWith('/')
    // Spaces require pi-tui's quoted form. A directory leaves the quote open so
    // typing can continue inside the same token; a file closes it and gets a
    // trailing space so prose can follow immediately.
    const needsQuotes = token?.quoted === true || /\s/u.test(item.value) || item.value.includes('"')
    const needsSpace = !directory && !/\s/u.test(line[cursorCol] ?? '')
    const suffix = needsSpace ? ' ' : ''
    const insertion = needsQuotes
      ? `@"${item.value}${directory ? '' : '"'}${suffix}`
      : `@${item.value}${suffix}`
    if (token === undefined) {
      const next = [...lines]
      next[cursorLine] = `${line.slice(0, cursorCol)}${insertion}${line.slice(cursorCol)}`
      return { lines: next, cursorLine, cursorCol: cursorCol + insertion.length }
    }
    const next = [...lines]
    next[cursorLine] = `${line.slice(0, token.start)}${insertion}${line.slice(cursorCol)}`
    return { lines: next, cursorLine, cursorCol: token.start + insertion.length }
  }

  shouldTriggerFileCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
  ): boolean {
    const line = lines[cursorLine]
    return line !== undefined && findFileToken(line, cursorCol) !== undefined
  }

  private async complete(query: string, signal: AbortSignal): Promise<FileCompletionResult | null> {
    if (signal.aborted) return null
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
    const now = this.options.now?.() ?? Date.now()
    const key = `${this.hidden ? '1' : '0'}:${query}`
    const cached = this.cache.get(key)
    if (cached !== undefined && now - cached.at < (this.options.ttlMs ?? 5_000)) {
      this.cache.delete(key)
      this.cache.set(key, cached)
      return cached.result
    }

    try {
      const result = await this.query(files, query, signal)
      if (signal.aborted) return null
      this.cache.set(key, { at: now, result })
      if (this.cache.size > 64) {
        const oldest = this.cache.keys().next().value
        if (oldest !== undefined) this.cache.delete(oldest)
      }
      this.diagnosed = false
      return result
    } catch (error) {
      if (signal.aborted) return null
      this.diagnose('warn', 'completion.file.failed', { reason: errorMessage(error) })
      return null
    }
  }

  private async query(
    files: WorkspaceFilesLike,
    query: string,
    signal: AbortSignal,
  ): Promise<FileCompletionResult | null> {
    let entries: Array<{ path: string; type: WorkspaceEntryType }>
    if (query === '' || query.endsWith('/')) {
      const dir = query.endsWith('/') ? query.slice(0, -1) : ''
      // The service rejects an empty list path; the workspace root itself is
      // the valid path for the top level. A composition without a root cannot
      // list anything, so it degrades to no completion instead of an error.
      const servicePath = dir === '' ? this.options.scope.workspaceRoot : dir
      if (servicePath === '') return null
      const listing = await files.list(this.options.scope, servicePath, signal)
      entries = listing.entries
        .filter((entry) => this.hidden || !entry.name.startsWith('.'))
        .map((entry) => ({
          path: dir === '' ? entry.name : `${dir}/${entry.name}`,
          type: entry.type,
        }))
    } else {
      const found = await files.search(
        this.options.scope,
        {
          query,
          excludedPaths: [],
          includeHidden: this.hidden,
          // `Alt+H` turns completion into "show everything": hidden entries and
          // entries normally excluded by ignore rules.
          respectGitignore: !this.hidden,
        },
        signal,
      )
      entries = found.matches.map((match) => ({ path: match.path, type: match.type }))
    }

    // The service already bounds one listing/search; keep every match so the
    // scrollable completion list can reach files beyond its visible rows.
    const ranked = entries
      .filter((entry) => entry.type === 'file' || entry.type === 'directory')
      .map((entry) => ({ ...entry, score: scoreEntry(entry.path, query) }))
      .sort((a, b) => a.score - b.score || a.path.localeCompare(b.path))

    const items: AutocompleteItem[] = ranked.map((entry) => {
      const directory = entry.type === 'directory'
      return {
        value: directory ? `${entry.path}/` : entry.path,
        label: directory ? `${entry.path}/` : entry.path,
        description: directory
          ? this.options.i18n.t('completion.file.directory')
          : this.options.i18n.t('completion.file.file'),
      }
    })
    return items.length === 0 ? null : { items, prefix: `@${query}` }
  }

  private diagnose(
    level: 'info' | 'warn' | 'error',
    messageKey: string,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    if (this.diagnosed) return
    this.diagnosed = true
    this.options.onDiagnostic?.(level, messageKey, params)
  }
}

const BOUNDARY = /(?:^|[\s，。！？、；：（）【】《》「」『』〈〉…—·,.;:!?()[\]{}<>`])[([{<`]*$/u

/**
 * Locate the `@` token under the cursor using pi-tui's token boundaries.
 * Only the last `@` is considered: if it is not at a legal boundary (for
 * example `mail@host`), this is not a completion token and we must not scan
 * back to an earlier `@` and splice a cross-token query.
 */
export function findFileToken(line: string, cursorCol: number): FileToken | undefined {
  const col = Math.max(0, Math.min(cursorCol, line.length))
  const at = line.lastIndexOf('@', col - 1)
  if (at < 0) return undefined
  const prefix = line.slice(0, at)
  if (!BOUNDARY.test(prefix)) return undefined
  const quoted = line[at + 1] === '"'
  const queryStart = at + (quoted ? 2 : 1)
  if (queryStart > col) return undefined
  return { start: at, query: line.slice(queryStart, col), ...(quoted ? { quoted: true } : {}) }
}

function scoreEntry(path: string, query: string): number {
  const lowerQuery = query.toLocaleLowerCase()
  const lowerPath = path.toLocaleLowerCase()
  if (lowerQuery === '') return path.split('/').length
  const base = lowerPath.slice(lowerPath.lastIndexOf('/') + 1)
  let score = 1000
  if (base.startsWith(lowerQuery)) score = 0
  else if (lowerPath.startsWith(lowerQuery)) score = 10
  else if (lowerPath.includes(lowerQuery)) score = 20
  else {
    const match = fuzzyMatch(lowerQuery, lowerPath)
    score = match.matches ? 100 + match.score : 10_000
  }
  return score + path.split('/').length
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
