import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock, AssistantMessage, ToolResultMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { ToolCallView, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequest,
} from '@deepseek-ai/dsh-user-questions'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { SendWhileRunning } from './defaults.js'

// Load the event-map augmentations this adapter folds.
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-commands'

export type ToolStatus = 'running' | 'ok' | 'failed' | 'rejected' | 'cancelled'

/** Web's client projection cap: nested PTC calls stop at this depth. */
export const MAX_SUB_CALL_DEPTH = 256

/** How a settled turn is summarized in the transcript footer. */
export type TurnOutcome = 'completed' | 'stopped' | 'failed'

export type TodoStatus = 'pending' | 'in_progress' | 'completed'

export interface TodoItem {
  content: string
  status: TodoStatus
}

export interface ToolCardData {
  callId: string
  name: string
  rawArguments: string
  argumentsValue: unknown
  status: ToolStatus
  startedAt: number
  endedAt?: number
  callView?: ToolCallView
  resultView?: ToolResultView
  resultText?: string
  /** Durable image blocks returned by the tool (for example `read_image`). */
  images?: readonly ImageAttachmentRef[]
  error?: string
  /** Nested PTC dispatches, in submission order; absent until the first child. */
  subCalls?: ToolCardData[]
}

/** Where one PTC sub-call lives in the parent tool's `subCalls` tree. */
export interface SubCallSlot {
  /** Index of the root tool entry in `TranscriptState.entries`. */
  root: number
  /** Index chain into nested `subCalls` arrays. */
  path: readonly number[]
  /** Root cards are depth 1; each PTC level adds one. */
  depth: number
}

export type TranscriptEntry =
  | {
      kind: 'user'
      key: string
      seq: number
      text: string
      /** Local wall-clock milliseconds; durable event time, or submit time for pending rows. */
      time?: number
      images?: readonly ImageAttachmentRef[]
      /** View-only: rendered while DSH still holds this message in its inbox. */
      pending?: { mode: SendWhileRunning }
    }
  | {
      kind: 'assistant'
      key: string
      seq: number
      text: string
      thinking: string
      interrupted: boolean
    }
  | { kind: 'tool'; key: string; seq: number; tool: ToolCardData }
  | {
      kind: 'turn'
      key: string
      seq: number
      outcome: TurnOutcome
      /** Raw `turn/end` reason kind; keeps blocked/max-tokens/forked visible to status. */
      reasonKind?: TurnEndReason['kind']
      /** Present only for completed turns whose start event was folded. */
      durationMs?: number
      /** `turn/end` event time; all outcomes record it, completed renders it. */
      endedAt?: number
    }
  | {
      kind: 'notice'
      key: string
      seq: number
      level: 'info' | 'warn' | 'error'
      messageKey?: string
      text?: string
      params?: Readonly<Record<string, string | number>>
    }

export interface TranscriptState {
  entries: readonly TranscriptEntry[]
  seenSeq: ReadonlySet<number>
  lastSeq: number
  toolIndex: ReadonlyMap<string, number>
  /** PTC sub-calls by id; root calls stay in `toolIndex`. */
  subCallIndex: ReadonlyMap<string, SubCallSlot>
  /** 1-based count of turns opened by the fold; view-only, never persisted. */
  turnCount: number
  /** True between a user/turn-start and its turn/end, including user-first order. */
  turnOpen: boolean
  /** Entry key -> 1-based turn number; notices outside a turn are absent. */
  turnIndexByKey: ReadonlyMap<string, number>
  turnStartedAt?: number
  lastTurnDurationMs?: number
  title?: string
  /** Latest `todo/write` snapshot; last write wins. */
  todos?: readonly TodoItem[]
  /** Event time of the latest todo snapshot. */
  todosUpdatedAt?: number
}

export interface ToolResolvers {
  call?: (name: string, rawArguments: string) => ToolCallView | undefined
  result?: (
    name: string,
    rawArguments: string,
    result: { content: readonly ContentBlock[]; isError: boolean; meta?: unknown },
  ) => ToolResultView | undefined
}

export type { SessionEvent, AssistantMessage, ToolResultMessage }
export type {
  ApprovalOutcome,
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequest,
  SessionQueryEngine,
  ToolCallView,
  ToolResultView,
}
export type { FileDiff, ReadResultView, SearchResultView, WebResultView } from '@deepseek-ai/dsh-tools'
