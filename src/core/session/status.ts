/** Status DTOs and pure status derivation shared by pickers, dock and adapters. */

/** Status shown as the colored dot before a session or workspace row. */
export type SessionRunState = 'running' | 'completed' | 'failed'

/**
 * Read-only status view consumed by pickers. The dot is intentionally optional:
 * sessions this process never observed are not marked at all.
 */
export interface SessionStatusSource {
  get(sessionId: string): SessionRunState | undefined
  /** Newest observed event time for one session; absent on sources that only track dots. */
  lastActivityAt?(sessionId: string): number | undefined
  /** Observe every status transition; returns an unsubscribe function. */
  subscribe(listener: (sessionId: string) => void): () => void
}

/** One observed top-level session and its last known turn state. */
export interface ObservedSession {
  readonly id: string
  readonly state: SessionRunState
}

/**
 * Map a settled turn to its dot. Only `completed` is green; `forked` closes an
 * inherited turn and carries no outcome, so it clears the marker. Every other
 * reason — including plugin-extended kinds — is treated as abnormal.
 */
export function statusFromTurnEnd(reason: { readonly kind?: string }): SessionRunState | undefined {
  return statusFromReasonKind(reason.kind)
}

/**
 * One mapping shared by live events and already-derived turn outcomes.
 * `undefined` means no marker: `forked` closes an inherited turn and an absent
 * reason carries no outcome to display.
 */
export function statusFromReasonKind(
  kind: string | undefined,
  outcome?: 'completed' | 'stopped' | 'failed',
): SessionRunState | undefined {
  if (kind === 'completed') return 'completed'
  if (kind === 'forked') return undefined
  if (kind !== undefined) return 'failed'
  if (outcome === undefined) return undefined
  return outcome === 'completed' ? 'completed' : 'failed'
}

const STATUS_RANK: Readonly<Record<SessionRunState, number>> = {
  completed: 0,
  running: 1,
  failed: 2,
}

/** Worst child status for a workspace row: failed outranks running, running outranks completed. */
export function aggregateStatus(states: Iterable<SessionRunState | undefined>): SessionRunState | undefined {
  let worst: SessionRunState | undefined
  for (const state of states) {
    if (state === undefined) continue
    if (worst === undefined || STATUS_RANK[state] > STATUS_RANK[worst]) worst = state
  }
  return worst
}
