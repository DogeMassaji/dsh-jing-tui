import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from '@earendil-works/pi-tui'
import type { CommandItem } from '../dsh/commands.js'
import { findFileToken, type FileCompletionProvider } from '../dsh/file-completion.js'

export class SlashCommandProvider implements AutocompleteProvider {
  triggerCharacters = ['/']

  private readonly commands: () => readonly CommandItem[]

  constructor(commands: () => readonly CommandItem[]) {
    this.commands = commands
  }

  getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    _options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null> {
    if (cursorLine !== 0 || lines.length !== 1) return Promise.resolve(null)
    const line = lines[0] ?? ''
    if (!line.startsWith('/')) return Promise.resolve(null)
    const prefix = line.slice(1, cursorCol)
    if (prefix.includes(' ') || prefix.includes('\t')) return Promise.resolve(null)
    const items: AutocompleteItem[] = this.commands()
      .filter((command) => command.name.startsWith(prefix))
      .map((command) => ({
        value: command.name,
        label: `/${command.name}`,
        description: command.description,
      }))
    return Promise.resolve(items.length === 0 ? null : { items, prefix: `/${prefix}` })
  }

  applyCompletion(
    lines: string[],
    cursorLine: number,
    _cursorCol: number,
    item: AutocompleteItem,
    _prefix: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number } {
    const next = [...lines]
    next[cursorLine] = `/${item.value} `
    return { lines: next, cursorLine, cursorCol: next[cursorLine]?.length ?? 0 }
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

  shouldTriggerFileCompletion(): boolean {
    return false
  }
}
