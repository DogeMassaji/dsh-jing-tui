import type { ProgramStatus, Terminal } from '@earendil-works/pi-tui'

/** Focus state observed from the terminal's DECSET 1004 reports. */
export interface FocusSource {
  readonly terminalFocused: boolean
  readonly focusKnown: boolean
}

export interface FocusTrackerOptions {
  /** Called on an unknown-or-unfocused to focused transition (not on repeats). */
  onFocusIn?: () => void
}

const FOCUS_IN = '\u001b[I'
const FOCUS_OUT = '\u001b[O'
const PASTE_START = '\u001b[200~'
const PASTE_END = '\u001b[201~'

/**
 * Observe terminal focus without modifying pi-tui.
 *
 * pi-tui consumes the DECSET 1004 reports it receives but does not expose the
 * result. Wrapping the Terminal outside pi-tui is the only injection point, and
 * forwarding the input verbatim keeps the upstream parser unchanged.
 *
 * The initial state is "focused but unknown": terminals and multiplexers that
 * never send a report must still behave as if the user is looking, while
 * policy code can tell that the state was never observed.
 */
export class TerminalFocusTracker implements Terminal, FocusSource {
  private readonly terminal: Terminal
  private readonly onFocusIn: (() => void) | undefined
  private focused = true
  private known = false

  constructor(terminal: Terminal, options: FocusTrackerOptions = {}) {
    this.terminal = terminal
    this.onFocusIn = options.onFocusIn
  }

  get terminalFocused(): boolean {
    return this.focused
  }

  get focusKnown(): boolean {
    return this.known
  }

  get columns(): number {
    return this.terminal.columns
  }

  get rows(): number {
    return this.terminal.rows
  }

  get kittyProtocolActive(): boolean {
    return this.terminal.kittyProtocolActive
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.terminal.start((data) => {
      // Observe first, then forward the exact same chunk: pi-tui must see
      // every byte, including the focus reports this wrapper records.
      this.observe(data)
      onInput(data)
    }, onResize)
  }

  stop(): void {
    this.terminal.stop()
  }

  restoreOnExit(before: string, after: string): void {
    // Optional on Terminal: a wrapper cannot require a member its delegate
    // may not have, so a terminal without exit restoration stays a no-op.
    this.terminal.restoreOnExit?.(before, after)
  }

  drainInput(maxMs?: number, idleMs?: number): Promise<void> {
    return this.terminal.drainInput(maxMs, idleMs)
  }

  write(data: string): void {
    this.terminal.write(data)
  }

  moveBy(lines: number): void {
    this.terminal.moveBy(lines)
  }

  hideCursor(): void {
    this.terminal.hideCursor()
  }

  showCursor(): void {
    this.terminal.showCursor()
  }

  clearLine(): void {
    this.terminal.clearLine()
  }

  clearFromCursor(): void {
    this.terminal.clearFromCursor()
  }

  clearScreen(): void {
    this.terminal.clearScreen()
  }

  setTitle(title: string): void {
    this.terminal.setTitle(title)
  }

  setProgress(active: boolean): void {
    this.terminal.setProgress(active)
  }

  setProgramStatus(status: ProgramStatus): void {
    this.terminal.setProgramStatus(status)
  }

  private observe(data: string): void {
    const report = lastFocusReport(data)
    if (report === undefined) return

    if (report === 'out') {
      this.focused = false
      this.known = true
      return
    }

    // Only a genuine transition warrants the callback. A repeated focus-in is
    // not new information, and firing again would make a window manager
    // round-trip on every report.
    const entered = !this.known || !this.focused
    this.focused = true
    this.known = true
    if (!entered) return
    try {
      this.onFocusIn?.()
    } catch {
      // Window tracking is best effort; it must never break input forwarding.
    }
  }
}

/**
 * Kind of the last focus report outside bracketed paste. pi-tui delivers a
 * paste as one chunk containing its markers, so a pasted literal `\x1b[O` must
 * not be mistaken for the terminal losing focus. An unterminated paste is
 * ignored from its start: the report is unobservable there.
 */
function lastFocusReport(data: string): 'in' | 'out' | undefined {
  const scanned = withoutBracketedPaste(data)
  const focusIn = scanned.lastIndexOf(FOCUS_IN)
  const focusOut = scanned.lastIndexOf(FOCUS_OUT)
  if (focusIn === -1 && focusOut === -1) return undefined
  return focusIn > focusOut ? 'in' : 'out'
}

function withoutBracketedPaste(data: string): string {
  let visible = ''
  let index = 0
  while (index < data.length) {
    const start = data.indexOf(PASTE_START, index)
    if (start === -1) {
      visible += data.slice(index)
      break
    }
    visible += data.slice(index, start)
    const end = data.indexOf(PASTE_END, start + PASTE_START.length)
    if (end === -1) break
    index = end + PASTE_END.length
  }
  return visible
}
