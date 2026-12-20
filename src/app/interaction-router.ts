import type {
  ApprovalOutcome,
  ApprovalPrompt,
  AskUserQuestionAnswer,
  QuestionPrompt,
} from '../core/interaction/types.js'
import { decideInteractionRoute, type InteractionDecision, type InteractionKind } from '../core/interaction/router.js'
import type { ApprovalHost, QuestionHost } from '../core/ports/interaction.js'
import type { DialogHost } from './dialog-host.js'
import type { PromptService } from './prompt-service.js'

/** One recorded interaction route for diagnostics and tests. */
export interface InteractionRecord {
  readonly sessionId: string
  readonly kind: 'approval' | 'question'
  readonly route: 'dialog' | 'fail-closed'
  readonly reason?: string
  readonly outcome?: ApprovalOutcome | 'aborted'
}

/** Hosts created for one prepared session; brokers are constructed by the coordinator. */
export interface InteractionHosts {
  readonly owner: object
  readonly approval: ApprovalHost
  readonly question: QuestionHost
}

/** Structural broker pair the coordinator registers with the router. */
export interface InteractionBrokerPair {
  readonly approval: { close(): void }
  readonly question: { close(): void }
}

export interface HostedInteractionSession {
  readonly owner: object
  readonly approval: { close(): void }
  readonly question: { close(): void }
}

export interface InteractionRouterOptions {
  readonly dialogs: DialogHost
  readonly prompts: Pick<PromptService, 'approval' | 'question'>
  /** Replaces the pure default routing policy in tests or future products. */
  readonly policy?: (kind: InteractionKind) => InteractionDecision
  /** Optional diagnostic sink invoked for every fail-closed decision. */
  readonly onRecord?: (record: InteractionRecord) => void
  /** Maximum retained diagnostic records; oldest are dropped first. Defaults to 256. */
  readonly maxRecords?: number
}

function abortError(): Error {
  const error = new Error('ASK_ABORTED')
  error.name = 'AbortError'
  return error
}

/**
 * Routes hosted-session approvals/questions by ownership and policy.
 *
 * The current session's requests open on the DialogHost with the question /
 * approval priority; background resident sessions fail closed immediately
 * (BUG-010) and record the decision instead of leaving the agent hanging.
 * Brokers are owned per hosted session, not by the UI's current binding, so a
 * switch only deactivates the old session while a parked session stays routed.
 */
export class InteractionRouter {
  private readonly dialogs: DialogHost
  private readonly prompts: Pick<PromptService, 'approval' | 'question'>
  private readonly policy: (kind: InteractionKind) => InteractionDecision
  private readonly onRecord: ((record: InteractionRecord) => void) | undefined
  private readonly maxRecords: number
  private readonly sessions = new Map<string, HostedInteractionSession>()
  private readonly recordsValue: InteractionRecord[] = []
  private currentSessionIdValue: string | undefined

  constructor(options: InteractionRouterOptions) {
    this.dialogs = options.dialogs
    this.prompts = options.prompts
    this.policy = options.policy ?? decideInteractionRoute
    this.onRecord = options.onRecord
    this.maxRecords = Math.max(0, Math.floor(options.maxRecords ?? DEFAULT_MAX_RECORDS))
  }

  get currentSessionId(): string | undefined {
    return this.currentSessionIdValue
  }

  get records(): readonly InteractionRecord[] {
    return [...this.recordsValue]
  }

  isCurrent(sessionId: string): boolean {
    return this.currentSessionIdValue === sessionId
  }

  /**
   * Build approval/question hosts scoped to one session owner. The session is
   * not current until {@link activate} runs after commit.
   */
  createHosts(sessionId: string): InteractionHosts {
    const owner = Object.freeze({ sessionId })
    return {
      owner,
      approval: {
        approval: (prompt) => this.routeApproval(sessionId, owner, prompt),
        close: () => {
          this.dialogs.closeOwner(owner, 'scope')
        },
      },
      question: {
        question: (prompt) => this.routeQuestion(sessionId, owner, prompt),
        close: () => {
          this.dialogs.closeOwner(owner, 'scope')
        },
      },
    }
  }

  /** Register the broker pair for a committed session (replaces a same-id pair). */
  registerSession(sessionId: string, hosts: InteractionHosts, brokers: InteractionBrokerPair): void {
    const existing = this.sessions.get(sessionId)
    if (existing !== undefined) this.closeSessionEntry(sessionId, existing, 'session-switch')
    this.sessions.set(sessionId, {
      owner: hosts.owner,
      approval: { close: () => brokers.approval.close() },
      question: { close: () => brokers.question.close() },
    })
  }

  /** Mark one session as the current interactive binding. */
  activate(sessionId: string | undefined): void {
    if (this.currentSessionIdValue === sessionId) return
    const previousId = this.currentSessionIdValue
    if (previousId !== undefined && previousId !== sessionId) {
      const previous = this.sessions.get(previousId)
      if (previous !== undefined) this.dialogs.closeOwner(previous.owner, 'session-switch')
    }
    this.currentSessionIdValue = sessionId
  }

  /** Close the open dialogs and release one session's brokers. */
  releaseSession(sessionId: string, reason: 'session-switch' | 'scope' | 'shutdown' = 'session-switch'): void {
    const entry = this.sessions.get(sessionId)
    if (entry === undefined) return
    this.closeSessionEntry(sessionId, entry, reason)
  }

  /** Close and remove every hosted session's brokers and dialogs. */
  closeAll(reason: 'session-switch' | 'scope' | 'shutdown' = 'shutdown'): void {
    for (const [sessionId, entry] of [...this.sessions]) {
      this.closeSessionEntry(sessionId, entry, reason)
    }
    this.currentSessionIdValue = undefined
    this.dialogs.closeAll(reason)
  }

  private closeSessionEntry(
    sessionId: string,
    entry: HostedInteractionSession,
    reason: 'session-switch' | 'scope' | 'shutdown',
  ): void {
    this.sessions.delete(sessionId)
    try {
      this.dialogs.closeOwner(entry.owner, reason)
    } catch {
      // Dialog settlement failures must not keep broker cleanup from running.
    }
    for (const broker of [entry.approval, entry.question]) {
      try {
        broker.close()
      } catch {
        // Each broker cleanup is isolated and idempotent.
      }
    }
  }

  private decide(sessionId: string): InteractionDecision {
    return this.policy(this.isCurrent(sessionId) ? 'current' : 'background')
  }

  private routeApproval(sessionId: string, owner: object, prompt: ApprovalPrompt): Promise<ApprovalOutcome> {
    const decision = this.decide(sessionId)
    if (decision.route === 'dialog') return this.prompts.approval(prompt, owner)
    this.record({
      sessionId,
      kind: 'approval',
      route: 'fail-closed',
      reason: decision.reason,
      outcome: decision.outcome,
    })
    return Promise.resolve(decision.outcome)
  }

  private routeQuestion(sessionId: string, owner: object, prompt: QuestionPrompt): Promise<AskUserQuestionAnswer> {
    const decision = this.decide(sessionId)
    if (decision.route === 'dialog') return this.prompts.question(prompt, owner)
    this.record({
      sessionId,
      kind: 'question',
      route: 'fail-closed',
      reason: decision.reason,
      outcome: 'aborted',
    })
    return Promise.reject(abortError())
  }

  private record(record: InteractionRecord): void {
    this.recordsValue.push(record)
    if (this.recordsValue.length > this.maxRecords) {
      this.recordsValue.splice(0, this.recordsValue.length - this.maxRecords)
    }
    try {
      this.onRecord?.(record)
    } catch {
      // Diagnostic recording must never break interaction settlement.
    }
  }
}

const DEFAULT_MAX_RECORDS = 256
