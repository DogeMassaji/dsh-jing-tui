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
  /** Try to bring the recorded window to the front. */
  raise(): void
  dispose(): void
}

export interface WindowFocusOptions {
  /** Defaults to `process.platform`; every non-Linux platform is a no-op. */
  readonly platform?: NodeJS.Platform
  readonly spawn?: SpawnLike
}

const CAPTURE_OPTIONS: SpawnOptionsLike = {
  stdio: ['ignore', 'pipe', 'ignore'],
  shell: false,
}
const ACTIVATE_OPTIONS: SpawnOptionsLike = {
  stdio: ['ignore', 'ignore', 'ignore'],
  shell: false,
}

/** Empty implementation for platforms and sessions without window tools. */
export class NullWindowFocus implements WindowFocus {
  remember(): void {}
  raise(): void {}
  dispose(): void {}
}

/**
 * xdotool / wmctrl window activation.
 *
 * The window id is captured on focus-in, while the terminal is known to be the
 * active window; at notification-click time the terminal is unfocused, so
 * asking for the active window then would raise the wrong one. Every command
 * failure is silent: raising the terminal is a convenience, never a promise.
 */
export class X11WindowFocus implements WindowFocus {
  private readonly spawn: SpawnLike
  private readonly children = new Set<SpawnedProcess>()
  private windowId: number | undefined
  private xdotoolMissing = false
  private wmctrlMissing = false
  private capturing = false
  private disposed = false

  constructor(spawn: SpawnLike = systemSpawn) {
    this.spawn = spawn
  }

  remember(): void {
    if (this.disposed || this.capturing || this.xdotoolMissing || this.windowId !== undefined) return
    this.capturing = true
    this.run('xdotool', ['getactivewindow'], (code, output) => {
      this.capturing = false
      if (this.disposed) return
      const id = code === 0 ? Number.parseInt(output.trim(), 10) : Number.NaN
      if (!Number.isSafeInteger(id) || id <= 0) {
        this.xdotoolMissing = true
        return
      }
      this.windowId = id
    })
  }

  raise(): void {
    if (this.disposed || this.windowId === undefined) return
    if (this.xdotoolMissing) {
      this.raiseWithWmctrl()
      return
    }
    this.run('xdotool', ['windowactivate', '--sync', String(this.windowId)], (code) => {
      if (this.disposed || code === 0) return
      // xdotool exists but the window manager rejected it; wmctrl may still work.
      this.raiseWithWmctrl()
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const child of [...this.children]) {
      try {
        child.kill()
      } catch {
        // A short-lived helper may already be gone.
      }
    }
    this.children.clear()
  }

  private raiseWithWmctrl(): void {
    if (this.disposed || this.wmctrlMissing || this.windowId === undefined) return
    const id = `0x${this.windowId.toString(16)}`
    this.run('wmctrl', ['-i', '-a', id], (code) => {
      if (code !== 0) this.wmctrlMissing = true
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
      output += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    })
    child.on('error', () => finish(null, true))
    child.on('close', (code) => finish(code, false))
  }

  private markMissing(command: string): void {
    if (command === 'xdotool') this.xdotoolMissing = true
    else if (command === 'wmctrl') this.wmctrlMissing = true
  }
}

/** Pick the adapter for this platform; unsupported platforms stay silent. */
export function createWindowFocus(options: WindowFocusOptions = {}): WindowFocus {
  const platform = options.platform ?? process.platform
  if (platform !== 'linux') return new NullWindowFocus()
  return new X11WindowFocus(options.spawn ?? systemSpawn)
}
