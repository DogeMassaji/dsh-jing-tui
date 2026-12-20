/**
 * Plain-text terminal sanitation shared by the layout/render boundary.
 *
 * Terminals advance a tab to the next 8-column stop, while pi-tui measures a
 * tab as three cells. A raw tab makes a row physically wider than the width
 * the renderer padded to. Newlines/carriage returns move the cursor out of the
 * addressed row; escape sequences other than SGR corrupt neighbouring rows.
 * SGR styling survives so ANSI-coloured tool output and the theme keep working.
 */
export const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f\u007f-\u009f]/g

/** CSI and OSC/APC sequences; only the SGR final byte (`m`) is safe to keep. */
export const ESCAPE_SEQUENCE =
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][\s\S]*?(?:\u0007|\u001b\\|$)|[P^_X][\s\S]*?(?:\u0007|\u001b\\|$)|[@-_])/g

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

/** External ESC/C1 control sequences, including 8-bit CSI/OSC/APC introducers. */
const EXTERNAL_ESCAPE_SEQUENCE =
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][\s\S]*?(?:\u0007|\u001b\\|$)|[P^_X][\s\S]*?(?:\u0007|\u001b\\|$)|[@-_])|\u009b[0-?]*[ -/]*[@-~]|[\u0090\u009d\u009e\u009f][\s\S]*?(?:\u0007|\u001b\\|$)/g

/**
 * Clean externally supplied multiline text (clipboard/paste) before it enters
 * the editor. Logical newlines survive; carriage returns normalize to `\n`,
 * tabs become the three cells pi-tui measures, and every escape/control byte
 * (CSI/OSC/APC/DCS, C0 and C1) is removed. SGR styling is stripped too: pasted
 * input is data, not terminal instructions.
 */
export function sanitizeClipboardText(value: string): string {
  return value
    .replace(EXTERNAL_ESCAPE_SEQUENCE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '   ')
    .replace(/\u001b/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
}

/**
 * Image rows are the one exception to the "no escape sequences" rule:
 * pi-tui's `Image` component emits a Kitty APC or iTerm2 OSC that the
 * alt-screen renderer must see verbatim. A per-instance private marker
 * distinguishes those trusted rows from ordinary tool text, which may contain
 * a forged image sequence.
 */
const KITTY_IMAGE_LINE = /^(?:\u001b_G[^\u001b\r\n]*\u001b\\)+$/
const ITERM_IMAGE_LINE = /^(?:\u001b\[\d+A)?\u001b\]1337;File=[^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)$/

/** Per-instance nonce binding between the trusted image renderer and row sanitizer. */
export interface ImageLineCodec {
  /** Mark one row produced by the trusted image renderer. */
  mark(line: string): string
  /** Whether a row carries this codec's private image marker. */
  isMarked(value: string): boolean
  /** Sanitize one rendered row while preserving a marked, structurally valid image row. */
  sanitizeRenderedLine(value: string): string
  /** Sanitize a rendered block: one row per line, no cursor-moving bytes. */
  sanitizeLines(lines: readonly string[]): string[]
}

/**
 * Bind one unpredictable nonce to the trusted image renderer and row
 * sanitizer. The nonce comes from the application composition root so tool
 * text cannot smuggle a forged image row past sanitation.
 */
/** Shared prefix of every trusted image-line marker; the private nonce follows it. */
export const IMAGE_LINE_PREFIX = '\u0000jing:image:'

export function createImageLineCodec(nonce: string): ImageLineCodec {
  if (nonce === '' || nonce.includes('\u0000')) throw new Error('invalid image line nonce')
  const marker = `${IMAGE_LINE_PREFIX}${nonce}\u0000`
  const sanitizeRenderedLine = (value: string): string => {
    if (value.startsWith(marker)) {
      const line = value.slice(marker.length)
      if (KITTY_IMAGE_LINE.test(line) || ITERM_IMAGE_LINE.test(line)) return line
      return sanitizeLine(line)
    }
    return sanitizeLine(value)
  }
  return {
    mark: (line) => `${marker}${line}`,
    isMarked: (value) => value.startsWith(marker),
    sanitizeRenderedLine,
    sanitizeLines: (lines) => lines.map(sanitizeRenderedLine),
  }
}
