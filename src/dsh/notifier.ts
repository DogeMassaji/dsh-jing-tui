import { sanitizeLine } from '../ui/sanitize.js'
import {
  systemSpawn,
  type SpawnLike,
  type SpawnOptionsLike,
  type SpawnedProcess,
} from './process-run.js'

export interface NotificationRequest {
  readonly sessionId: string
  readonly summary: string
  readonly body: string
}

export interface NotificationHandle {
  /** Resolves to the clicked action (`default` for a click), or undefined. */
  readonly result: Promise<string | undefined>
  /** Stop waiting for the notification and settle the result as undefined. */
  close(): void
}

export interface Notifier {
  notify(request: NotificationRequest): NotificationHandle
  dispose(): void
}

export interface NotifierOptions {
  readonly spawn?: SpawnLike
  readonly onDiagnostic?: (message: string) => void
}

export interface CreateNotifierOptions extends NotifierOptions {
  readonly platform?: NodeJS.Platform
  /** Terminal identity; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Raw terminal write used by the native OSC transport. */
  readonly write?: (data: string) => void
}

/**
 * Every CSI/OSC/APC sequence and lone ESC. Notifications strip all of them
 * before `sanitizeLine`, whose renderer-friendly rule keeps any sequence that
 * ends in `m` — including non-SGR CSI such as `\x1b[?25m`.
 */
const ESCAPE_SEQUENCE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][\s\S]*?(?:\u0007|\u001b\\|$)|_[\s\S]*?(?:\u001b\\|$)|[@-_])/gu
const NOTIFY_SEND = 'notify-send'
const APP_NAME = 'dsh-jing-tui'
const OPEN_ACTION = '--action=default=Open'
// A desktop notification only needs the action line; cap hostile or broken
// helper output so a chatty child cannot grow this process's memory.
const MAX_OUTPUT = 4 * 1024
// Ghostty caps one OSC payload at 2048 UTF-8 bytes. Reserve room for the
// introducer/terminator and split the rest between the title and body.
const OSC_TITLE_BUDGET = 512
const OSC_BODY_BUDGET = 1400
// stdin and stderr are unused; stdout carries the action selected by the user.
const SPAWN_OPTIONS: SpawnOptionsLike = {
  stdio: ['ignore', 'pipe', 'ignore'],
  shell: false,
}

/**
 * One line of plain text safe for a desktop notification.
 *
 * `sanitizeLine` keeps SGR styling for the TUI renderer, so notifications strip
 * every escape first (a forged `\x1b[?25m` must not leave `[?25m` visible text)
 * and then reuse `sanitizeLine` for newlines, tabs and control bytes. Trimming
 * last also removes whitespace that tab expansion left at the edges; an empty
 * input intentionally stays empty.
 */
export function notificationText(value: string): string {
  return sanitizeLine(value.replace(ESCAPE_SEQUENCE, '')).trim()
}

/**
 * Linux notifier backed by `notify-send`.
 *
 * `--wait` keeps the child alive until the notification is closed or clicked,
 * which is what makes the selected action observable. Every call is an argv
 * array with `shell: false`: summaries and bodies are data, never commands.
 * Runs of this process are limited to one diagnostic so a missing desktop
 * service cannot spam the TUI.
 */
export class NotifySendNotifier implements Notifier {
  private readonly spawn: SpawnLike
  private readonly onDiagnostic: ((message: string) => void) | undefined
  private readonly handles = new Set<NotificationHandle>()
  private disposed = false
  private diagnosed = false

  constructor(options: NotifierOptions = {}) {
    this.spawn = options.spawn ?? systemSpawn
    this.onDiagnostic = options.onDiagnostic
  }

  notify(request: NotificationRequest): NotificationHandle {
    if (this.disposed) return settledHandle()

    const args = [
      '--app-name',
      APP_NAME,
      OPEN_ACTION,
      '--wait',
      // GNOME expires a normal notification after a few seconds and
      // notify-send then exits, so a later click reaches no listener. Keep the
      // client alive until the user clicks or dismisses it.
      '--expire-time=0',
      // End option parsing: a model-generated title starting with `-` must stay
      // a positional summary instead of becoming a notify-send flag.
      '--',
      notificationText(request.summary),
      notificationText(request.body),
    ]

    let resolveResult: (action: string | undefined) => void = () => {}
    const result = new Promise<string | undefined>((resolve) => {
      resolveResult = resolve
    })

    let child: SpawnedProcess | undefined
    let settled = false
    let output = ''

    const finish = (action: string | undefined): void => {
      if (settled) return
      settled = true
      this.handles.delete(handle)
      resolveResult(action)
    }

    const fail = (message: string): void => {
      if (settled) return
      this.diagnose(message)
      finish(undefined)
    }
    const handle: NotificationHandle = {
      result,
      close: () => {
        if (settled) return
        try {
          child?.kill()
        } catch {
          // The process may already be gone; closing still completes.
        }
        finish(undefined)
      },
    }
    this.handles.add(handle)

    try {
      child = this.spawn(NOTIFY_SEND, args, SPAWN_OPTIONS)
    } catch (error) {
      fail(`notify-send failed to start: ${errorMessage(error)}`)
      return handle
    }

    child.stdout?.on('data', (chunk) => {
      if (settled) return
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (output.length >= MAX_OUTPUT) return
      output += text.slice(0, MAX_OUTPUT - output.length)
    })

    // A spawn failure emits `error` and often `close` too; the settled guard
    // keeps the result and the diagnostic single-shot.
    child.on('error', (error) => {
      fail(`notify-send failed: ${errorMessage(error)}`)
    })

    child.on('close', (code) => {
      if (settled) return
      if (code !== 0) {
        fail(`notify-send exited with code ${code ?? 'null'}`)
        return
      }
      finish(firstNonEmptyLine(output))
    })

    return handle
  }

  dispose(): void {
    this.disposed = true
    for (const handle of [...this.handles]) handle.close()
    this.handles.clear()
  }

  private diagnose(message: string): void {
    if (this.diagnosed || this.disposed) return
    this.diagnosed = true
    try {
      this.onDiagnostic?.(message)
    } catch {
      // Diagnostics are advisory; a broken sink must not affect notifications.
    }
  }
}

/** No-op notifier for platforms without a supported backend. */
export class NullNotifier implements Notifier {
  notify(_request: NotificationRequest): NotificationHandle {
    return settledHandle()
  }

  dispose(): void {}
}

export interface TerminalNotifierOptions {
  readonly write: (data: string) => void
}

/**
 * Native terminal notification (OSC 777), used on Ghostty.
 *
 * Ghostty owns this notification and therefore its click focuses the terminal
 * (and the originating surface) with a real activation token; a background
 * `notify-send` process cannot request that focus on Wayland. The tradeoff is
 * that OSC 777 has no action callback, so the app cannot switch sessions from
 * the click; the terminal comes forward with the current session on screen.
 *
 * Fire-and-forget: the returned handle settles immediately and the controller
 * does not keep it in its active map.
 */
export class TerminalNotifier implements Notifier {
  private readonly write: (data: string) => void

  constructor(options: TerminalNotifierOptions) {
    this.write = options.write
  }

  notify(request: NotificationRequest): NotificationHandle {
    const title = truncateOsc(
      notificationText(request.summary).replaceAll(';', ' '),
      OSC_TITLE_BUDGET,
    )
    const body = truncateOsc(notificationText(request.body), OSC_BODY_BUDGET)
    try {
      this.write(`\u001b]777;notify;${title};${body}\u0007`)
    } catch {
      // A terminal write failure must never break the turn.
    }
    return settledHandle()
  }

  dispose(): void {}
}

/**
 * Pick the platform adapter. Ghostty gets its native OSC 777 notification so
 * the click can focus the terminal on Wayland. Other Linux desktops use
 * `notify-send`; unsupported platforms degrade to the null notifier.
 */
export function createNotifier(options: CreateNotifierOptions = {}): Notifier {
  const platform = options.platform ?? process.platform
  if (platform !== 'linux') return new NullNotifier()
  const env = options.env ?? process.env
  if (env['TERM_PROGRAM'] === 'ghostty' && options.write !== undefined) {
    return new TerminalNotifier({ write: options.write })
  }
  return new NotifySendNotifier(options)
}

function settledHandle(): NotificationHandle {
  return { result: Promise.resolve(undefined), close: () => {} }
}

/** The first line with non-whitespace text; `notify-send` prints the action there. */
function firstNonEmptyLine(value: string): string | undefined {
  for (const line of value.split(/\r?\n/u)) {
    const text = line.trim()
    if (text !== '') return text
  }
  return undefined
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Clip a notification field on code-point boundaries to a UTF-8 byte budget. */
function truncateOsc(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value) <= maxBytes) return value
  const suffix = '…'
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix))
  let out = ''
  let bytes = 0
  for (const character of value) {
    const size = Buffer.byteLength(character)
    if (bytes + size > budget) break
    out += character
    bytes += size
  }
  return `${out}${suffix}`
}
