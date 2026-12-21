export type SessionPhase = 'stable' | 'preparing' | 'committing' | 'rollingBack'

export type SessionTransitionKind = 'startup' | 'switch' | 'new' | 'resume' | 'fork' | 'subagent'

/** Opaque token that owns one in-flight session transition. */
export interface SessionTransition {
  readonly id: number
  readonly kind: SessionTransitionKind
  readonly phase: SessionPhase
  /** True once shutdown/abort requested this transition; the owner must roll back. */
  readonly cancelled: boolean
}

interface MutableTransition {
  readonly id: number
  readonly kind: SessionTransitionKind
  phase: SessionPhase
  cancelled: boolean
}

/**
 * Independent session transition state machine.
 *
 * The plugin lifecycle owns process states; this machine owns only session
 * prepare/commit/rollback ownership. One transition runs at a time and carries
 * an idempotent cancellation mark that the transition owner checks before it
 * commits anything.
 */
export class SessionStateMachine {
  private nextId = 1
  private current: MutableTransition | undefined
  private currentToken: SessionTransition | undefined

  get phase(): SessionPhase {
    return this.current?.phase ?? 'stable'
  }

  get busy(): boolean {
    return this.current !== undefined
  }

  get active(): SessionTransition | undefined {
    return this.currentToken
  }

  /** Start a transition from `stable`; returns undefined when one is active. */
  begin(kind: SessionTransitionKind): SessionTransition | undefined {
    if (this.current !== undefined) return undefined
    const mutable: MutableTransition = {
      id: this.nextId++,
      kind,
      phase: 'preparing',
      cancelled: false,
    }
    const token: SessionTransition = {
      get id() {
        return mutable.id
      },
      get kind() {
        return mutable.kind
      },
      get phase() {
        return mutable.phase
      },
      get cancelled() {
        return mutable.cancelled
      },
    }
    this.current = mutable
    this.currentToken = token
    return token
  }

  /** preparing -> committing; refuses stale tokens and cancelled transitions. */
  toCommitting(token: SessionTransition): boolean {
    if (!this.matches(token)) return false
    const current = this.current
    if (current === undefined || current.phase !== 'preparing' || current.cancelled) return false
    current.phase = 'committing'
    return true
  }

  /** preparing/committing -> rollingBack. */
  toRollingBack(token: SessionTransition): boolean {
    if (!this.matches(token)) return false
    const current = this.current
    if (current === undefined || (current.phase !== 'preparing' && current.phase !== 'committing')) {
      return false
    }
    current.phase = 'rollingBack'
    return true
  }

  /** committing/rollingBack -> stable and clears the active token. */
  settle(token: SessionTransition): boolean {
    if (!this.matches(token)) return false
    const current = this.current
    if (current === undefined || (current.phase !== 'committing' && current.phase !== 'rollingBack')) {
      return false
    }
    this.current = undefined
    this.currentToken = undefined
    return true
  }

  /** Mark one transition (or the active one) cancelled; does not change phase. */
  cancel(token?: SessionTransition): boolean {
    if (this.current === undefined) return false
    if (token !== undefined && !this.matches(token)) return false
    this.current.cancelled = true
    return true
  }

  cancelActive(): boolean {
    return this.cancel()
  }

  private matches(token: SessionTransition): boolean {
    return this.currentToken !== undefined && this.currentToken === token
  }
}
