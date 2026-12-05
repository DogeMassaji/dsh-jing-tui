/**
 * Terminals advance a tab to the next 8-column stop, while pi-tui measures a
 * tab as three cells. A raw tab therefore makes a row physically wider than the
 * width the renderer padded to.
 *
 * A raw newline or carriage return is worse: it moves the cursor out of the row
 * the frame addressed, so the rest of the line lands on the following row. Rows
 * that did not change between frames — the dock below the transcript — are never
 * repainted, so that spill stays visible over them. Escape sequences other than
 * SGR (cursor movement, erase, alternate-screen switches) corrupt neighbouring
 * rows the same way.
 *
 * Plain-text renderers pass every row through this first. SGR styling survives
 * so ANSI-coloured tool output and the theme keep working.
 */
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f\u007f-\u009f]/g

/** CSI and OSC/APC sequences; only the SGR final byte (`m`) is safe to keep. */
const ESCAPE_SEQUENCE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][\s\S]*?(?:\u0007|\u001b\\|$)|[@-_])/g

export function stripUnsafeEscapes(value: string): string {
  return value
    .replace(ESCAPE_SEQUENCE, (sequence) => (sequence.endsWith('m') ? sequence : ''))
    .replace(/\u001b(?!\[[0-9;:]*m)/gu, '')
}

export function sanitizeLine(value: string): string {
  return stripUnsafeEscapes(value)
    .replace(/\r?\n/g, ' ')
    .replace(/\r/g, '')
    .replace(/\t/g, '   ')
    .replace(CONTROL_CHARACTERS, ' ')
}

/** Sanitize a rendered block: one row per line, no cursor-moving bytes. */
export function sanitizeLines(lines: readonly string[]): string[] {
  return lines.map(sanitizeLine)
}
