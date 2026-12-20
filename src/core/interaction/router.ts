/** Pure interaction routing policy shared by session coordinators and tests. */
import type { ApprovalOutcome } from './types.js'

export type InteractionKind = 'current' | 'background'

export type InteractionDecision =
  | { readonly route: 'dialog' }
  | { readonly route: 'fail-closed'; readonly outcome: ApprovalOutcome; readonly reason: string }

/**
 * Pure interaction routing policy: the active/current session surfaces its
 * approvals/questions in the dialog stack; a resident background session
 * settles them immediately (BUG-010 fail-closed) instead of hanging the agent.
 */
export function decideInteractionRoute(kind: InteractionKind): InteractionDecision {
  if (kind === 'background') {
    return { route: 'fail-closed', outcome: 'unavailable', reason: 'background-session' }
  }
  return { route: 'dialog' }
}
