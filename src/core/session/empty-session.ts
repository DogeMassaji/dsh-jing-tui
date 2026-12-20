/** Shared emptiness predicate for session prune/reclaim and runtime used tracking. */

/** Events a brand-new session records without any user content. */
export const INERT_SESSION_EVENTS: ReadonlySet<string> = new Set([
  'permission/preset',
  'sandbox/mode',
  'approval/policy',
  'agent-preset/selected',
  'model/selection',
])

export type EmptySessionReason = 'has-messages' | 'has-turns' | 'named' | 'has-events'

/**
 * Whether a session with these event types is empty enough to delete.
 *
 * A named session is kept on purpose: `/rename` in the draft creates exactly
 * such a session, and the user asked for it. Anything outside the inert set
 * (messages, turns, tools, commands, goals, …) also blocks deletion, so a new
 * event type can never turn this into a data-loss tool by default.
 */
export function emptinessOf(eventTypes: readonly string[]): EmptySessionReason | undefined {
  if (eventTypes.some((type) => type === 'user/message' || type === 'assistant/message')) {
    return 'has-messages'
  }
  if (eventTypes.some((type) => type.startsWith('turn/'))) return 'has-turns'
  if (eventTypes.includes('session/title')) return 'named'
  if (eventTypes.some((type) => !INERT_SESSION_EVENTS.has(type))) return 'has-events'
  return undefined
}
