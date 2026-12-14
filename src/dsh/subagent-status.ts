/**
 * Shared liveness rule for subagent rows.
 *
 * The dock and the park decision must agree on which children still count as
 * live. A running turn is authoritative; when the process has not observed a
 * status yet (a just-created child), the catalog's `activity` is the fallback.
 * A settled turn stays settled even if the child Session is still resident, so
 * `completed` / `failed` never count as live.
 *
 * @module dsh/subagent-status
 */
import type { SubagentDescendantLike } from './services.js'
import type { SessionStatusSource } from './session-status.js'

/** The fields the liveness rule needs from one catalog row. */
export type SubagentActivityLike = Pick<SubagentDescendantLike, 'id' | 'activity'>

/**
 * Whether one child still has work the parent should stay resident for.
 *
 * @param row - catalog row; only its id and activity are read.
 * @param status - live turn status source; undefined when the store is absent.
 */
export function subagentIsLive(
  row: SubagentActivityLike,
  status: Pick<SessionStatusSource, 'get'> | undefined,
): boolean {
  const known = status?.get(row.id)
  if (known === 'running') return true
  if (known !== undefined) return false
  return row.activity === 'running'
}
