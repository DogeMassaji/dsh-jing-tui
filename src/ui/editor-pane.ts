import {
  Editor,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type AutocompleteProvider,
  type EditorOptions,
  type EditorTheme,
  type SelectListLayoutOptions,
  type TUI,
} from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { CommandItem } from '../dsh/commands.js'
import { SlashCommandProvider } from './autocomplete.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

// pi-tui draws a reverse-video fake cursor even for an unfocused Editor; the
// markers below are its zero-width APC protocol (pinned with pi-tui 1.6.1).
const FAKE_CURSOR_START = '\x1b_pi:fc\x07'
const FAKE_CURSOR_END = '\x1b_pi:/fc\x07'

/**
 * pi-tui's SelectList hardcodes `→ ` for the selected row while every dock list
 * uses `❯ `. Swap the glyph in the autocomplete rows only, so both lists read
 * the same; rows that do not start with the pointer are untouched.
 */
export function swapAutocompletePointer(line: string): string {
  if (!stripTerminalSequences(line).startsWith('→')) return line
  return line.replace('→', '❯')
}

/**
 * Append a dim argument hint to the editor's first content row without changing
 * the row width: the hint borrows the trailing padding and keeps one column as
 * the gap after the cursor. Rows that are already full stay untouched.
 */
export function applyArgumentHint(lines: readonly string[], hint: string): readonly string[] {
  if (hint === '' || lines.length < 2) return lines
  const row = lines[1] ?? ''
  const trailing = row.length - row.trimEnd().length
  // One column of gap before the hint plus at least one column of hint.
  if (trailing < 2) return lines
  const fitted = truncateToWidth(hint, trailing - 1, '')
  const fittedWidth = visibleWidth(fitted)
  if (fittedWidth === 0) return lines
  const next = [...lines]
  next[1] = `${row.slice(0, row.length - trailing)} ${fitted}${' '.repeat(trailing - 1 - fittedWidth)}`
  return next
}

/**
 * pi-tui keeps the fake cursor visible when an Editor loses focus. When a
 * modal or another component owns the keyboard, a lingering cursor falsely
 * suggests the prompt is still active. Strip the fake-cursor markers while
 * unfocused; the text itself stays intact.
 *
 * The editor also has no placeholder API, so the pane draws the active
 * command's argument hint itself through `argumentHint`.
 */
class FocusAwareEditor extends Editor {
  argumentHint: (() => string | undefined) | undefined

  constructor(
    tui: TUI,
    theme: EditorTheme,
    options: EditorOptions,
    private readonly paintHint: (value: string) => string,
  ) {
    super(tui, theme, options)
  }

  override render(width: number): string[] {
    const hint = this.argumentHint?.()
    const rendered = super.render(width)
    const lines =
      hint === undefined ? rendered : [...applyArgumentHint(rendered, this.paintHint(sanitizeLine(hint)))]
    if (this.focused) return lines
    return lines.map((line) => line.replaceAll(FAKE_CURSOR_START, '').replaceAll(FAKE_CURSOR_END, ''))
  }
}

export interface EditorPaneOptions {
  tui: TUI
  i18n: I18n
  theme: Theme
  commands: () => readonly CommandItem[]
  autocomplete?: AutocompleteProvider
  onFocusChange?: (focused: boolean) => void
  /** Whether the composer has attachments, which makes an empty prompt submittable. */
  hasAttachments?: () => boolean
  onSubmit: (text: string) => Promise<void>
  onError?: (error: unknown) => void
}

/**
 * Thin editor wrapper: pi-tui owns multiline editing, IME, paste, history and
 * cursor placement. The pane only adds slash-command completion and submit
 * rollback when the command handler fails.
 */
export class EditorPane {
  readonly editor: Editor
  private submitting = false

  constructor(private readonly options: EditorPaneOptions) {
    this.editor = new FocusAwareEditor(
      options.tui,
      options.theme.editor,
      { paddingX: 1, autocompleteMaxVisible: 8 },
      options.theme.muted,
    )
    const editor = this.editor as FocusAwareEditor
    editor.argumentHint = () => this.resolveArgumentHint()
    // The editor builds its completion list internally; wrap the factory so the
    // rendered rows can use the dock's pointer glyph.
    const internals = this.editor as unknown as {
      createAutocompleteList?: (
        prefix: string,
        items: readonly unknown[],
      ) => {
        render: (width: number) => string[]
        layout?: SelectListLayoutOptions
      }
      tryTriggerAutocomplete?: (explicitTab?: boolean) => void
    }
    const createList = internals.createAutocompleteList
    if (createList !== undefined) {
      internals.createAutocompleteList = (prefix, items) => {
        const list = createList.call(this.editor, prefix, items)
        const render = list.render.bind(list)
        list.render = (width: number) => render(width).map(swapAutocompletePointer)
        // pi-tui's default SelectList layout caps the primary column at 32
        // whenever the items carry a description. File names need the available
        // editor width, so relax the cap for `@` completions only.
        if (prefix.startsWith('@')) {
          list.layout = { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 1_000 }
        }
        return list
      }
    }
    // pi-tui focuses the Editor directly on a mouse click; mirror that focus so
    // the App's focus state never becomes stale.
    let focused = this.editor.focused
    Object.defineProperty(this.editor, 'focused', {
      configurable: true,
      enumerable: true,
      get: () => focused,
      set: (value: boolean) => {
        if (focused === value) return
        focused = value
        options.onFocusChange?.(value)
      },
    })
    const provider = options.autocomplete ?? new SlashCommandProvider(options.commands)
    const shouldTrigger = provider.shouldTriggerFileCompletion
    this.editor.setAutocompleteProvider({
      ...(provider.triggerCharacters === undefined
        ? {}
        : { triggerCharacters: provider.triggerCharacters }),
      getSuggestions: (lines, cursorLine, cursorCol, autocompleteOptions) =>
        provider.getSuggestions(lines, cursorLine, cursorCol, autocompleteOptions),
      applyCompletion: (lines, cursorLine, cursorCol, item, prefix) => {
        const result = provider.applyCompletion(lines, cursorLine, cursorCol, item, prefix)
        // pi-tui closes the menu after applying a completion. A directory
        // ends in `/`, so immediately ask for its children instead of making
        // the user type another character.
        if (item.value.endsWith('/')) {
          queueMicrotask(() => internals.tryTriggerAutocomplete?.())
        }
        return result
      },
      ...(shouldTrigger === undefined
        ? {}
        : {
            shouldTriggerFileCompletion: (lines: string[], cursorLine: number, cursorCol: number) =>
              shouldTrigger.call(provider, lines, cursorLine, cursorCol),
          }),
    })
    this.editor.onSubmit = (text) => {
      void this.submit(text).catch((error: unknown) => {
        this.options.onError?.(error)
      })
    }
  }

  get component(): Editor {
    return this.editor
  }

  /**
   * Hint for the command whose name is complete and whose argument is still
   * empty (`/rename `). Anything typed after the space clears it, so the hint
   * never competes with real input or with the completion list.
   */
  resolveArgumentHint(): string | undefined {
    const text = this.editor.getExpandedText()
    if (text.includes('\n')) return undefined
    const match = /^\/([a-zA-Z0-9_-]+)[ \t]+$/u.exec(text)
    const name = match?.[1]?.toLowerCase()
    if (name === undefined) return undefined
    return this.options.commands().find((item) => item.name === name)?.inputHint
  }

  get text(): string {
    return this.editor.getExpandedText()
  }

  /** Insert at the caret as one undoable edit (clipboard text or a pasted image path). */
  insertText(text: string): void {
    this.editor.insertTextAtCursor(text)
  }

  setText(text: string): void {
    this.editor.setText(text)
  }

  clear(): void {
    this.editor.setText('')
  }

  setDisabled(disabled: boolean): void {
    this.editor.disableSubmit = disabled
  }

  focus(disabled = false): void {
    this.setDisabled(disabled)
    this.options.tui.setFocus(this.editor)
  }

  async submit(text: string): Promise<void> {
    if (this.submitting) return
    const value = text.trim()
    if (value === '' && this.options.hasAttachments?.() !== true) return
    this.submitting = true
    try {
      await this.options.onSubmit(value)
      if (value !== '') this.editor.addToHistory(value)
      this.editor.setText('')
    } catch (error) {
      this.editor.setText(text)
      this.options.onError?.(error)
    } finally {
      this.submitting = false
    }
  }
}
