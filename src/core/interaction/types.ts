/** Pure interaction DTOs shared by the TUI, app controllers and adapters. */

export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export interface ApprovalPrompt {
  toolName: string
  reason?: string
  callId?: string
  signal?: AbortSignal
}

export interface QuestionPrompt {
  request: AskUserQuestionRequest
  signal?: AbortSignal
}

/** One selectable answer offered to the user. */
export interface AskUserQuestionOption {
  label: string
  description?: string
}

export type AskUserQuestionIntent =
  | {
      kind: 'plan-review'
      approve: string
      callId?: string
    }
  | {
      kind: 'approval'
      approve: string
      reject: string
      always?: string
      subject?: { name: string; icon?: string }
      display?: {
        question: { en: string; [locale: string]: string }
        detail?: { en: string; [locale: string]: string }
        approve?: { en: string; [locale: string]: string }
      }
    }

/** One question in a user-questions request. */
export interface AskUserQuestionItem {
  id: string
  question: string
  detail?: string
  header?: string
  options?: AskUserQuestionOption[]
  multiSelect?: boolean
  intent?: AskUserQuestionIntent
}

/** Answer to one question. */
export interface AskUserQuestionAnswerItem {
  id: string
  selected: string[]
  custom?: string
}

/** The human's answer. */
export interface AskUserQuestionAnswer {
  answers: AskUserQuestionAnswerItem[]
}

/** Client-safe payload declared for the user-question answerer waterfall. */
export interface AskUserQuestionRequest {
  questions: AskUserQuestionItem[]
  signal?: AbortSignal
  wait?: {
    callId: string
    timed?: boolean
  }
}

/** Client-safe payload declared for the approval answerer waterfall. */
export interface ApprovalRequestLike {
  readonly toolName: string
  readonly callId?: string
  readonly reason?: string
  readonly displayReason?: { readonly en: string; readonly [locale: string]: string }
  readonly signal?: AbortSignal
}

export interface ApprovalHost {
  approval(prompt: ApprovalPrompt): Promise<ApprovalOutcome>
  close?(): void
}

export interface QuestionHost {
  question(prompt: QuestionPrompt): Promise<AskUserQuestionAnswer>
  close?(): void
}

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
