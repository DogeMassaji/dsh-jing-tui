import type { Terminal } from '@earendil-works/pi-tui'

/**
 * Injectable plain-text clipboard seam used by label copy and by pi-tui's
 * selection copy. A successful write returns `true`; a failure returns a
 * reason string (or `false` for a generic failure) so callers can surface
 * feedback without throwing.
 */
export interface ClipboardTextWriter {
  write(text: string): Promise<boolean | string>
}

/** System clipboard writer using the terminal's OSC 52 clipboard sequence. */
export class SystemClipboardTextWriter implements ClipboardTextWriter {
  constructor(private readonly terminal: Pick<Terminal, 'write'>) {}

  async write(text: string): Promise<boolean | string> {
    if (text === '') return false
    try {
      const encoded = Buffer.from(text, 'utf8').toString('base64')
      this.terminal.write(`\u001b]52;c;${encoded}\u0007`)
      return true
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
}

export function createSystemClipboardTextWriter(
  terminal: Pick<Terminal, 'write'>,
): ClipboardTextWriter {
  return new SystemClipboardTextWriter(terminal)
}
