import type { Context } from '@deepseek-ai/cordis'
import { type Config, startPlugin } from './plugin/index.js'

export const name = 'dsh-jing-tui'
export type { Config }

/**
 * Cordis plugin entry. Startup waits for the core services inside the
 * lifecycle, after the terminal shell is already painted, with one budget
 * counted from this call.
 */
export function apply(ctx: Context, config?: Config): void {
  startPlugin(ctx, config)
}
