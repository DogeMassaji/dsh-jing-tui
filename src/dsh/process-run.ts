import { spawn } from 'node:child_process'
import type { SpawnOptions, StdioOptions } from 'node:child_process'

/** Only the part of a child's stdout the callers read. */
export interface ReadableLike {
  on(event: 'data', listener: (chunk: string | Buffer) => void): unknown
}

/**
 * Minimal child process surface. Keeping it small lets tests drive stdout,
 * failure and termination with a plain EventEmitter instead of a real process.
 */
export interface SpawnedProcess {
  readonly stdout?: ReadableLike | null
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  kill(signal?: NodeJS.Signals | number): boolean
}

export interface SpawnOptionsLike {
  readonly stdio: StdioOptions
  readonly shell?: false
}

/**
 * Spawn with an argv array. `shell` is typed as `false` so callers cannot opt
 * back into shell interpretation of notification text.
 */
export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsLike,
) => SpawnedProcess

/**
 * The real spawner. It stays behind {@link SpawnLike} so every consumer can be
 * tested without starting a process; arguments are never joined into a shell
 * command string.
 */
export const systemSpawn: SpawnLike = (command, args, options) => {
  const nativeOptions: SpawnOptions = { stdio: options.stdio, shell: false }
  return spawn(command, args, nativeOptions)
}
