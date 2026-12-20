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
} from '../interaction/types.js'
export type { InteractionDecision, InteractionKind } from '../interaction/router.js'
export { decideInteractionRoute } from '../interaction/router.js'

/** Unified interaction surface used by session hosts and routing policy. */
export interface InteractionGateway {
  approval(prompt: ApprovalPrompt): Promise<ApprovalOutcome>
  question(prompt: QuestionPrompt): Promise<AskUserQuestionAnswer>
  close?(): void
}
