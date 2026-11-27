import type { Context } from '@deepseek-ai/cordis'
import { startPlugin, type Config } from './plugin.js'

export const name = 'dsh-jing-tui'
export const inject = ['agents', 'agentLoop']
export type { Config }

export function apply(ctx: Context, config?: Config): void {
  startPlugin(ctx, config)
}
