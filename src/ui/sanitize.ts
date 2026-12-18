import { randomUUID } from 'node:crypto'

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
export const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f\u007f-\u009f]/g

/** CSI and OSC/APC sequences; only the SGR final byte (`m`) is safe to keep. */
export const ESCAPE_SEQUENCE =
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][\s\S]*?(?:\u0007|\u001b\\|$)|_[\s\S]*?(?:\u001b\\|$)|[@-_])/g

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

/**
 * Image rows are the one exception to the "no escape sequences" rule: pi-tui's
 * `Image` component emits a Kitty APC or iTerm2 OSC that the alt-screen
 * renderer must see verbatim. A private marker distinguishes those trusted
 * rows from ordinary tool text, which may contain a forged image sequence.
 */
// A per-process nonce: tool output can contain NUL bytes, but it cannot guess
// this value, so it cannot smuggle a forged image row past sanitize.
const IMAGE_LINE_MARKER = `\u0000jing:image:${randomUUID()}\u0000`
const KITTY_IMAGE_LINE = /^(?:\u001b_G[^\u001b\r\n]*\u001b\\)+$/
const ITERM_IMAGE_LINE = /^(?:\u001b\[\d+A)?\u001b\]1337;File=[^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)$/

/** Mark one row produced by the trusted image renderer. */
export function markImageLine(line: string): string {
  return `${IMAGE_LINE_MARKER}${line}`
}

/** Whether a row carries the private image marker. */
export function isMarkedImageLine(value: string): boolean {
  return value.startsWith(IMAGE_LINE_MARKER)
}

/**
 * Sanitize one rendered row while preserving a marked, structurally valid
 * image row. Everything else (including a forged marker) goes through the
 * plain-text path.
 */
export function sanitizeRenderedLine(value: string): string {
  if (value.startsWith(IMAGE_LINE_MARKER)) {
    const line = value.slice(IMAGE_LINE_MARKER.length)
    if (KITTY_IMAGE_LINE.test(line) || ITERM_IMAGE_LINE.test(line)) return line
    return sanitizeLine(line)
  }
  return sanitizeLine(value)
}

/** Sanitize a rendered block: one row per line, no cursor-moving bytes. */
export function sanitizeLines(lines: readonly string[]): string[] {
  return lines.map(sanitizeRenderedLine)
}
