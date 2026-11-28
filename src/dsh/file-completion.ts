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
  /** Text between `@` and the cursor. */
  query: string
}

export interface FileCompletionResult {
  items: AutocompleteItem[]
  /** The full token, used as the autocomplete prefix. */
  prefix: string
}

export interface FileCompletionOptions {
  files?: WorkspaceFilesLike
  scope: WorkspaceFileScope
  i18n: I18n
  maxResults?: number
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
    const insertion = `@${item.value}`
    if (token === undefined) {
      const next = [...lines]
      next[cursorLine] = `${line.slice(0, cursorCol)}${insertion}${line.slice(cursorCol)}`
      return { lines: next, cursorLine, cursorCol: cursorCol + insertion.length }
    }
    const next = [...lines]
    next[cursorLine] = `${line.slice(0, token.start)}${insertion}${line.slice(cursorCol)}`
    return { lines: next, cursorLine, cursorCol: token.start + insertion.length }
  }

  shouldTriggerFileCompletion(): boolean {
    return false
  }

  private async complete(query: string, signal: AbortSignal): Promise<FileCompletionResult | null> {
    const files = this.options.files
    if (files === undefined) {
      this.diagnose('warn', 'completion.file.unavailable')
      return null
    }
    const now = this.options.now?.() ?? Date.now()
    const key = `${this.hidden ? '1' : '0'}:${query}`
    const cached = this.cache.get(key)
    if (cached !== undefined && now - cached.at < (this.options.ttlMs ?? 5_000)) return cached.result

    try {
      const result = await this.query(files, query, signal)
      if (signal.aborted) return null
      this.cache.set(key, { at: now, result })
      if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value as string)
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
      const listing = await files.list(this.options.scope, dir, signal)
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
          respectGitignore: true,
        },
        signal,
      )
      entries = found.matches.map((match) => ({ path: match.path, type: match.type }))
    }

    const ranked = entries
      .filter((entry) => entry.type === 'file' || entry.type === 'directory')
      .map((entry) => ({ ...entry, score: scoreEntry(entry.path, query) }))
      .sort((a, b) => a.score - b.score || a.path.localeCompare(b.path))
      .slice(0, this.options.maxResults ?? 8)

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

/** Locate the `@` token under the cursor; `@` must start the line or follow whitespace. */
export function findFileToken(line: string, cursorCol: number): FileToken | undefined {
  const col = Math.max(0, Math.min(cursorCol, line.length))
  for (let index = col - 1; index >= 0; index -= 1) {
    const char = line[index]
    if (char !== '@') continue
    const previous = index === 0 ? ' ' : line[index - 1]
    if (!/\s/u.test(previous)) continue
    return { start: index, query: line.slice(index + 1, col) }
  }
  return undefined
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
