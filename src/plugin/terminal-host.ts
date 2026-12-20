/**
 * Terminal/stderr ownership for the plugin activation.
 *
 * The real `ProcessTerminal`, `TuiAltScreen` and stderr log redirection live
 * only here: a per-activation token guards release so an old generation can
 * never stop a newer terminal or overwrite a newer stderr wrapper.
 */
import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ProcessTerminal, type Terminal, TuiAltScreen } from '@earendil-works/pi-tui'
import { defaultDshHome } from '../adapters/platform/paths.js'
import { redactSecretText } from '../core/security/redact.js'
import { type ClipboardTextWriter, createSystemClipboardTextWriter } from '../ui/clipboard-text.js'

const MAX_LOG_BYTES = 5 * 1024 * 1024

export function sanitizeLog(text: string): string {
  return redactSecretText(text)
}

/** Diagnostic log path under the active `$DSH_HOME`. */
export function stderrLogPath(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return join(defaultDshHome(env), 'logs', 'dsh-jing-tui.log')
}

export interface StderrLease {
  release(): void
}

export interface TerminalLease {
  release(): void
}

let activeStderr:
  | {
      readonly token: symbol
      readonly original: typeof process.stderr.write
      readonly wrapper: typeof process.stderr.write
    }
  | undefined
let activeTerminal: { readonly token: symbol; readonly stop: () => void } | undefined

/**
 * Install the host stderr log redirection under a per-activation lease.
 *
 * A newer activation takes over the original stream; an older generation's
 * release is a no-op because it no longer owns the installed wrapper, so it can
 * never overwrite the new owner's stderr.
 */
export function installStderrLog(logPath: string, token: symbol): StderrLease | undefined {
  try {
    mkdirSync(join(logPath, '..'), { recursive: true })
  } catch {
    return undefined
  }
  const current = process.stderr.write
  const original = activeStderr !== undefined && current === activeStderr.wrapper ? activeStderr.original : current
  const write = ((
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | (() => void),
    callback?: () => void,
  ): boolean => {
    try {
      const text = sanitizeLog(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      try {
        if (statSync(logPath).size > MAX_LOG_BYTES) renameSync(logPath, `${logPath}.1`)
      } catch {
        // Missing file or race: append will create it.
      }
      appendFileSync(logPath, text, { mode: 0o600 })
      chmodSync(logPath, 0o600)
    } catch {
      // Logging must never break the TUI.
    }
    if (typeof encoding === 'function') encoding()
    else callback?.()
    return true
  }) as typeof process.stderr.write
  process.stderr.write = write
  activeStderr = { token, original, wrapper: write }
  let released = false
  return {
    release() {
      if (released) return
      released = true
      if (activeStderr?.token !== token) return
      if (process.stderr.write === write) process.stderr.write = original
      activeStderr = undefined
    },
  }
}

/** Acquire terminal ownership; only the current lease owner may stop the TUI. */
export function acquireTerminalLease(token: symbol, stop: () => void): TerminalLease {
  // Replace an overlapping activation cleanly: restore the old screen before
  // installing the new lease so its TUI is never left unstopped.
  const previous = activeTerminal
  if (previous !== undefined && previous.token !== token) {
    try {
      previous.stop()
    } catch {
      // Terminal restoration is best effort.
    }
  }
  activeTerminal = { token, stop }
  let released = false
  return {
    release() {
      if (released) return
      released = true
      if (activeTerminal?.token !== token) return
      activeTerminal = undefined
      try {
        stop()
      } catch {
        // Terminal restoration is best effort.
      }
    },
  }
}

export interface TerminalSurfaceDeps {
  /** Test seam for the terminal implementation. */
  readonly createTerminal?: () => Terminal
  /** Test seam for the alternate-screen TUI. */
  readonly createTui?: (terminal: Terminal, clipboardText: ClipboardTextWriter) => TuiAltScreen
}

export interface TerminalSurface {
  readonly terminal: Terminal
  readonly tui: TuiAltScreen
  readonly clipboardText: ClipboardTextWriter
  /** Restore the terminal; ownership stays with the lifecycle lease. */
  readonly stop: () => void
}

/** Create the owned terminal, alternate-screen TUI and plain-text clipboard writer. */
export function createTerminalSurface(deps: TerminalSurfaceDeps = {}): TerminalSurface {
  const terminal = deps.createTerminal?.() ?? new ProcessTerminal()
  const clipboardText = createSystemClipboardTextWriter(terminal)
  const tui =
    deps.createTui?.(terminal, clipboardText) ??
    new TuiAltScreen(terminal, false, undefined, {
      copySelection: (text) => clipboardText.write(text),
    })
  return {
    terminal,
    tui,
    clipboardText,
    stop: () => tui.stop({ preserveScreen: true }),
  }
}
