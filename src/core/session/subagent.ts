/** Shared liveness rule for subagent rows (dock and park decision). */
import type { SessionStatusSource } from './status.js'

/** The fields the liveness rule needs from one catalog row. */
export interface SubagentActivityLike {
  readonly id: string
  readonly activity?: 'running' | 'inactive'
}

export function subagentIsLive(
  row: SubagentActivityLike,
  status: Pick<SessionStatusSource, 'get'> | undefined,
): boolean {
  const known = status?.get(row.id)
  if (known === 'running') return true
  if (known !== undefined) return false
  return row.activity === 'running'
}
