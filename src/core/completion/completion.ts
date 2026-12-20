/** Pure `@` file completion rules: token boundary, ranking and insertion. */

export type FileEntryType = 'file' | 'directory' | 'other'

export interface FileToken {
  /** Index of the `@` character. */
  start: number
  /** Text between `@` (or `@"`) and the cursor. */
  query: string
  /** True when the token uses pi-tui's quoted `@"path"` form. */
  quoted?: boolean
}

export interface FileCompletionEntry {
  readonly path: string
  readonly type: FileEntryType
}

export interface RankedFileEntry extends FileCompletionEntry {
  readonly directory: boolean
  readonly value: string
  readonly score: number
}

export interface FileCompletionInsertion {
  readonly lines: string[]
  readonly cursorLine: number
  readonly cursorCol: number
}

const BOUNDARY = /(?:^|[\s，。！？、；：（）【】《》「」『』〈〉…—·,.;:!?()[\]{}<>`])[([{<`]*$/u

/**
 * Locate the `@` token under the cursor using pi-tui's token boundaries.
 * Only the last `@` is considered: if it is not at a legal boundary (for
 * example `mail@host`), this is not a completion token.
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

/** One pure fuzzy subsequence score; lower is better. */
export function fuzzyScore(query: string, text: string): { matches: boolean; score: number } {
  if (query.length === 0) return { matches: true, score: 0 }
  if (query.length > text.length) return { matches: false, score: 0 }
  let score = 0
  let last = -1
  for (let index = 0; index < query.length; index += 1) {
    const char = query.charAt(index)
    const found = text.indexOf(char, last + 1)
    if (found < 0) return { matches: false, score: 0 }
    if (last >= 0 && found === last + 1) score -= 5
    else if (last >= 0) score += (found - last - 1) * 2
    if (found === 0 || /[\s\-_./:]/u.test(text.charAt(found - 1))) score -= 10
    score += found * 0.1
    last = found
  }
  if (query === text) score -= 100
  return { matches: true, score }
}

/** Score one path for a file completion query; lower sorts first. */
export function scoreFileEntry(path: string, query: string): number {
  const lowerQuery = query.toLocaleLowerCase()
  const lowerPath = path.toLocaleLowerCase()
  if (lowerQuery === '') return path.split('/').length
  const base = lowerPath.slice(lowerPath.lastIndexOf('/') + 1)
  let score = 1000
  if (base.startsWith(lowerQuery)) score = 0
  else if (lowerPath.startsWith(lowerQuery)) score = 10
  else if (lowerPath.includes(lowerQuery)) score = 20
  else {
    const match = fuzzyScore(lowerQuery, lowerPath)
    score = match.matches ? 100 + match.score : 10_000
  }
  return score + path.split('/').length
}

/** Filter and sort workspace entries by query; only files and directories remain. */
export function rankFileEntries(entries: readonly FileCompletionEntry[], query: string): RankedFileEntry[] {
  return entries
    .filter((entry) => entry.type === 'file' || entry.type === 'directory')
    .map((entry) => {
      const directory = entry.type === 'directory'
      return {
        path: entry.path,
        type: entry.type,
        directory,
        value: directory ? `${entry.path}/` : entry.path,
        score: scoreFileEntry(entry.path, query),
      }
    })
    .sort((a, b) => a.score - b.score || a.path.localeCompare(b.path))
}

/** Apply one completion item to the line at the cursor. */
export function applyFileCompletion(
  lines: readonly string[],
  cursorLine: number,
  cursorCol: number,
  value: string,
): FileCompletionInsertion {
  const line = lines[cursorLine] ?? ''
  const token = findFileToken(line, cursorCol)
  const directory = value.endsWith('/')
  // Spaces require pi-tui's quoted form. A directory leaves the quote open so
  // typing can continue inside the same token; a file closes it and gets a
  // trailing space so prose can follow immediately.
  const needsQuotes = token?.quoted === true || /\s/u.test(value) || value.includes('"')
  const needsSpace = !directory && !/\s/u.test(line[cursorCol] ?? '')
  const suffix = needsSpace ? ' ' : ''
  const insertion = needsQuotes ? `@"${value}${directory ? '' : '"'}${suffix}` : `@${value}${suffix}`
  const start = token?.start ?? cursorCol
  const next = [...lines]
  next[cursorLine] = `${line.slice(0, start)}${insertion}${line.slice(cursorCol)}`
  return { lines: next, cursorLine, cursorCol: start + insertion.length }
}
