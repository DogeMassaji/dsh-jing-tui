import { Editor, type AutocompleteProvider, type TUI } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import type { CommandItem } from '../dsh/commands.js'
import { SlashCommandProvider } from './autocomplete.js'
import type { Theme } from './theme.js'

// pi-tui draws a reverse-video fake cursor even for an unfocused Editor; the
// markers below are its zero-width APC protocol (pinned with pi-tui 1.6.1).
const FAKE_CURSOR_START = '\x1b_pi:fc\x07'
const FAKE_CURSOR_END = '\x1b_pi:/fc\x07'

/**
 * pi-tui keeps the fake cursor visible when an Editor loses focus. In this
 * app the only reason the editor loses focus is that the Dock owns the
 * keyboard, so a lingering cursor falsely suggests the prompt is still active.
 * Strip the fake-cursor markers while unfocused; the text itself stays intact.
 */
class FocusAwareEditor extends Editor {
  override render(width: number): string[] {
    const lines = super.render(width)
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
    this.editor = new FocusAwareEditor(options.tui, options.theme.editor, { paddingX: 1, autocompleteMaxVisible: 8 })
    // pi-tui focuses the Editor directly on a mouse click; mirror that focus so
    // the App's Dock state and hint bar never become stale.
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
    this.editor.setAutocompleteProvider(
      options.autocomplete ?? new SlashCommandProvider(options.commands),
    )
    this.editor.onSubmit = (text) => {
      void this.submit(text).catch((error: unknown) => {
        this.options.onError?.(error)
      })
    }
  }

  get component(): Editor {
    return this.editor
  }

  get text(): string {
    return this.editor.getExpandedText()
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
    if (value === '') return
    this.submitting = true
    try {
      await this.options.onSubmit(value)
      this.editor.addToHistory(value)
      this.editor.setText('')
    } catch (error) {
      this.editor.setText(text)
      this.options.onError?.(error)
    } finally {
      this.submitting = false
    }
  }
}
