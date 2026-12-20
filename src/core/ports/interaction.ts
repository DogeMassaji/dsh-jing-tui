/** Approval/question interaction ports; DSH brokers implement these structurally. */
import type {
  ApprovalHost,
  ApprovalOutcome,
  ApprovalPrompt,
  AskUserQuestionAnswer,
  QuestionHost,
  QuestionPrompt,
} from '../interaction/types.js'

export type { ApprovalHost, ApprovalOutcome, ApprovalPrompt, AskUserQuestionAnswer, QuestionHost, QuestionPrompt }
export type {
  AskUserQuestionAnswerItem,
  AskUserQuestionIntent,
  AskUserQuestionItem,
  AskUserQuestionOption,
  AskUserQuestionRequest,
  ApprovalRequestLike,
  InteractionDecision,
  InteractionKind,
} from '../interaction/types.js'
export { decideInteractionRoute } from '../interaction/types.js'

/** Unified interaction surface used by session hosts and routing policy. */
export interface InteractionGateway {
  approval(prompt: ApprovalPrompt): Promise<ApprovalOutcome>
  question(prompt: QuestionPrompt): Promise<AskUserQuestionAnswer>
  close?(): void
}
