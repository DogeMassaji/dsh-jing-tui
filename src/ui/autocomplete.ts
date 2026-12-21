import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from '@earendil-works/pi-tui'
import type { CommandItem } from '../core/command/commands.js'
import type { FileCompletionProvider } from './file-completion.js'
import { findFileToken } from '../core/completion/completion.js'

export class SlashCommandProvider implements AutocompleteProvider {
  triggerCharacters = ['/']

  private readonly commands: () => readonly CommandItem[]
  private readonly prepare: (() => Promise<void>) | undefined

  constructor(commands: () => readonly CommandItem[], prepare?: () => Promise<void>) {
    this.commands = commands
    this.prepare = prepare
  }

  async getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    _options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null> {
    if (cursorLine !== 0 || lines.length !== 1) return null
    const line = lines[0] ?? ''
    if (!line.startsWith('/')) return null
    const prefix = line.slice(1, cursorCol)
    if (prefix.includes(' ') || prefix.includes('\t')) return null
    // Refresh before reading: skills live behind an async agent-scoped
    // catalog, and only a slash line pays for the lookup.
    await this.prepare?.()
    const items: AutocompleteItem[] = this.commands()
      .filter((command) => command.name.startsWith(prefix))
      .map((command) => ({
        value: command.name,
        label: `/${command.name}`,
        description: command.description,
      }))
    return items.length === 0 ? null : { items, prefix: `/${prefix}` }
  }

  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: AutocompleteItem,
    prefix: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number } {
    const line = lines[cursorLine] ?? ''
    const col = Math.max(0, Math.min(cursorCol, line.length))
    const start = Math.max(0, col - prefix.length)
    const afterCursor = line.slice(col)
    // Keep whatever follows the typed prefix. Separate it with one space when
    // it is not already whitespace; replace only the command-name prefix.
    const separator = afterCursor === '' || !/^\s/u.test(afterCursor) ? ' ' : ''
    const next = [...lines]
    next[cursorLine] = `${line.slice(0, start)}/${item.value}${separator}${afterCursor}`
    return { lines: next, cursorLine, cursorCol: start + item.value.length + 2 }
  }

  shouldTriggerFileCompletion(): boolean {
    return false
  }
}

/**
 * Routes the editor's single autocomplete provider between slash commands and
 * `@` path completion. A file token wins whenever one sits under the cursor.
 */
export class TuiAutocompleteProvider implements AutocompleteProvider {
  triggerCharacters = ['/', '@']

  constructor(
    private readonly commands: SlashCommandProvider,
    private readonly files: FileCompletionProvider,
  ) {}

  async getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null> {
    const line = lines[cursorLine] ?? ''
    if (findFileToken(line, cursorCol) !== undefined) {
      return this.files.getSuggestions(lines, cursorLine, cursorCol, options)
    }
    return this.commands.getSuggestions(lines, cursorLine, cursorCol, options)
  }

  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: AutocompleteItem,
    prefix: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number } {
    const line = lines[cursorLine] ?? ''
    if (findFileToken(line, cursorCol) !== undefined) {
      return this.files.applyCompletion(lines, cursorLine, cursorCol, item, prefix)
    }
    return this.commands.applyCompletion(lines, cursorLine, cursorCol, item, prefix)
  }

  shouldTriggerFileCompletion(lines: string[], cursorLine: number, cursorCol: number): boolean {
    return this.files.shouldTriggerFileCompletion(lines, cursorLine, cursorCol)
  }
}
