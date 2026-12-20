import type { Context } from '@deepseek-ai/cordis'
import { startPlugin } from './plugin/index.js'
import type { Config } from './plugin/config.js'

export const name = 'dsh-jing-tui'
export { Config } from './plugin/config.js'

/**
 * Cordis plugin entry. Startup waits for the core services inside the
 * lifecycle, after the terminal shell is already painted, with one budget
 * counted from this call.
 */
export function apply(ctx: Context, config?: Config): void {
  startPlugin(ctx, config)
}
