import {
  systemSpawn,
  type SpawnLike,
  type SpawnOptionsLike,
  type SpawnedProcess,
} from './process-run.js'

/** Best-effort activation of the terminal window that hosts this TUI. */
export interface WindowFocus {
  /** Record the active X11 window while the terminal still has focus. */
  remember(): void
  /** Try to bring the host terminal to the front. */
  raise(): void
  dispose(): void
}

export interface WindowFocusOptions {
  /** Defaults to `process.platform`; every non-Linux platform is a no-op. */
  readonly platform?: NodeJS.Platform
  readonly spawn?: SpawnLike
  /** Terminal identity; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>
}

const CAPTURE_OPTIONS: SpawnOptionsLike = {
  stdio: ['ignore', 'pipe', 'ignore'],
  shell: false,
}
const ACTIVATE_OPTIONS: SpawnOptionsLike = {
  stdio: ['ignore', 'ignore', 'ignore'],
  shell: false,
}
/** Helper stdout is a window id or nothing; cap a misbehaving binary. */
const MAX_OUTPUT = 4 * 1024
// GHOSTTY_SURFACE_ID is a stable numeric id; reject anything that is not one
// before it is embedded in the GVariant argument.
const GHOSTTY_SURFACE_ID = /^(?:0x[0-9a-fA-F]+|[0-9]+)$/u
const GHOSTTY_BUS = 'com.mitchellh.ghostty'
const GHOSTTY_PATH = '/com/mitchellh/ghostty'

/** Empty implementation for platforms and sessions without window tools. */
export class NullWindowFocus implements WindowFocus {
  remember(): void {}
  raise(): void {}
  dispose(): void {}
}

/**
 * Best-effort host-terminal activation.
 *
 * Ghostty exposes a `present-surface` GTK action and passes this surface's id
 * in `GHOSTTY_SURFACE_ID`; that is the only path that works on Wayland, where
 * xdotool/wmctrl cannot manage native windows. Everywhere else the X11 window
 * id is captured on focus-in, while the terminal is known to be active; at
 * notification-click time the terminal is unfocused, so asking then would
 * raise the wrong window. Every command failure is silent: raising the
 * terminal is a convenience, never a promise.
 */
export class LinuxWindowFocus implements WindowFocus {
  private readonly spawn: SpawnLike
  private readonly children = new Set<SpawnedProcess>()
  private readonly ghosttySurface: string | undefined
  private windowId: number | undefined
  private captureUnavailable = false
  private ghosttyUnavailable = false
  private wmctrlMissing = false
  private capturing = false
  private raising = false
  private disposed = false

  constructor(spawn: SpawnLike = systemSpawn, env: Readonly<Record<string, string | undefined>> = process.env) {
    this.spawn = spawn
    if (env['TERM_PROGRAM'] === 'ghostty') {
      const surface = env['GHOSTTY_SURFACE_ID']?.trim()
      if (surface !== undefined && GHOSTTY_SURFACE_ID.test(surface)) this.ghosttySurface = surface
    }
  }

  remember(): void {
    if (this.disposed || this.capturing || this.captureUnavailable || this.windowId !== undefined) return
    this.capturing = true
    this.run('xdotool', ['getactivewindow'], (code, output) => {
      this.capturing = false
      if (this.disposed) return
      const id = code === 0 ? Number.parseInt(output.trim(), 10) : Number.NaN
      if (!Number.isSafeInteger(id) || id <= 0) {
        this.captureUnavailable = true
        return
      }
      this.windowId = id
    })
  }

  raise(): void {
    if (this.disposed || this.raising) return
    this.raising = true
    const done = (): void => {
      this.raising = false
    }
    this.tryGhostty(done, () => this.tryX11(done))
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.raising = false
    for (const child of [...this.children]) {
      try {
        child.kill()
      } catch {
        // A short-lived helper may already be gone.
      }
    }
    this.children.clear()
  }

  /** Wayland-safe path: ask Ghostty's own GTK app to present this surface. */
  private tryGhostty(success: () => void, failure: () => void): void {
    if (this.disposed || this.ghosttyUnavailable || this.ghosttySurface === undefined) {
      failure()
      return
    }
    const args = [
      'call',
      '--session',
      '--dest',
      GHOSTTY_BUS,
      '--object-path',
      GHOSTTY_PATH,
      '--method',
      'org.gtk.Actions.Activate',
      'present-surface',
      `[<uint64 ${this.ghosttySurface}>]`,
      '{}',
    ]
    this.run('gdbus', args, (code) => {
      if (code === 0) {
        success()
        return
      }
      this.ghosttyUnavailable = true
      failure()
    })
  }

  private tryX11(done: () => void): void {
    if (this.disposed || this.windowId === undefined) {
      done()
      return
    }
    if (this.captureUnavailable) {
      this.raiseWithWmctrl(done)
      return
    }
    this.run('xdotool', ['windowactivate', '--sync', String(this.windowId)], (code) => {
      if (this.disposed || code === 0) {
        done()
        return
      }
      // xdotool exists but the window manager rejected it; wmctrl may still work.
      this.raiseWithWmctrl(done)
    })
  }

  private raiseWithWmctrl(done: () => void): void {
    if (this.disposed || this.wmctrlMissing || this.windowId === undefined) {
      done()
      return
    }
    const id = `0x${this.windowId.toString(16)}`
    this.run('wmctrl', ['-i', '-a', id], (code) => {
      if (code !== 0) this.wmctrlMissing = true
      done()
    })
  }

  private run(
    command: string,
    args: readonly string[],
    done: (code: number | null, output: string) => void,
  ): void {
    let child: SpawnedProcess
    const options =
      command === 'xdotool' && args[0] === 'getactivewindow' ? CAPTURE_OPTIONS : ACTIVATE_OPTIONS
    try {
      child = this.spawn(command, args, options)
    } catch {
      this.markMissing(command)
      done(null, '')
      return
    }

    this.children.add(child)
    let output = ''
    let settled = false
    const finish = (code: number | null, failed: boolean): void => {
      if (settled) return
      settled = true
      this.children.delete(child)
      if (failed) this.markMissing(command)
      done(code, output)
    }

    child.stdout?.on('data', (chunk) => {
      if (output.length >= MAX_OUTPUT) return
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      output += text.slice(0, MAX_OUTPUT - output.length)
    })
    child.on('error', () => finish(null, true))
    child.on('close', (code) => finish(code, false))
  }

  private markMissing(command: string): void {
    if (command === 'xdotool') this.captureUnavailable = true
    else if (command === 'wmctrl') this.wmctrlMissing = true
    else if (command === 'gdbus') this.ghosttyUnavailable = true
  }
}

/** Pick the adapter for this platform; unsupported platforms stay silent. */
export function createWindowFocus(options: WindowFocusOptions = {}): WindowFocus {
  const platform = options.platform ?? process.platform
  if (platform !== 'linux') return new NullWindowFocus()
  return new LinuxWindowFocus(options.spawn ?? systemSpawn, options.env ?? process.env)
}
