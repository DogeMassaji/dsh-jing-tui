/**
 * Bridge the live agent's `ctx.skills` into the TUI's `/` menu.
 *
 * The registry layers registrations by calling scope: a preset's
 * `skill-filesystem` provider lives in that agent's layer, so a host-context
 * lookup cannot see `~/.dsh/skills`. Reading through `agent.ctx` with
 * `scope: agent` mirrors what `dsh-tool-skill` does for the model catalog.
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SkillCatalogLike, SkillSummaryLike } from './services.js'

interface SkillServiceLike {
  list(options: { cwd: string; scope: Agent }): Promise<readonly SkillSummaryLike[]>
}

/**
 * Agent-scoped catalog, or undefined when the composition mounts no skill
 * registry. A missing or broken service degrades to no suggestions.
 */
export function skillCatalogForAgent(
  agent: Agent,
  fallbackCwd: string,
): SkillCatalogLike | undefined {
  const ctx = agent.ctx as unknown as { get?: (name: string) => unknown }
  const service = ctx.get?.('skills') as Partial<SkillServiceLike> | undefined
  if (service === undefined || typeof service.list !== 'function') return undefined
  const list = service.list.bind(service)
  const cwd = (agent.session as { header?: { cwd?: string } }).header?.cwd ?? fallbackCwd
  return {
    list: async () => {
      const rows = await list({ cwd, scope: agent })
      return rows.map((row) => ({
        name: row.name,
        description: row.description,
        ...(row.invocation === undefined ? {} : { invocation: row.invocation }),
      }))
    },
  }
}
