import type { Context } from '@deepseek-ai/cordis'
import { diagnoseMissingServices, SERVICE_WAIT_MS, startPlugin, type Config } from './plugin.js'

export const name = 'dsh-jing-tui'
export type { Config }

export function apply(ctx: Context, config?: Config): void {
  const ready = (): boolean => ctx.get('agents') !== undefined && ctx.get('agentLoop') !== undefined
  if (ready()) {
    startPlugin(ctx, config)
    return
  }

  let settled = false
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    if (!ready()) diagnoseMissingServices(ctx)
  }, SERVICE_WAIT_MS)
  timer.unref?.()

  ctx.effect(() => () => clearTimeout(timer), 'dsh-jing-tui.service-wait')
  ctx.inject(['agents', 'agentLoop'], (child) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    startPlugin(child, config)
  })
}
