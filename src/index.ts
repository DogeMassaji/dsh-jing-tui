import type { Context } from '@deepseek-ai/cordis'

export const name = 'dsh-jing-tui'
export const inject = ['agents']

export interface Config {
  /** Attach to this live session, or resume it when it is not live. */
  sessionId?: string
  /** Working directory for a new session. Defaults to process.cwd(). */
  cwd?: string
}

export function apply(_ctx: Context, _config?: Config): void {
  // Wired in T13.
}
