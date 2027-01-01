import type { ImageAttachmentRef } from '../attachment/types.js'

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

/** One successfully presented deliverable recorded for a turn. */
export interface PresentedFile {
  path: string
  description?: string
}

export type TurnEndReasonKind = 'completed' | 'aborted' | 'blocked' | 'error' | 'max-tokens' | 'interrupted' | 'forked'

/* ------------------------------------------------------------------ */
/* Content blocks (structural DSH-compatible subset used by the TUI).  */
/* ------------------------------------------------------------------ */

export interface TextBlock {
  type: 'text'
  text: string
}

export interface ReasoningBlock {
  type: 'reasoning'
  text: string
}

export interface ImageBlock {
  type: 'image'
  attachment: ImageAttachmentRef
  offloaded?: true
}

export interface FileBlock {
  type: 'file'
  attachment: { attachmentId: string; name: string; bytes: number }
}

export interface ToolCallBlock {
  type: 'tool-call'
  id: string
  name: string
  arguments: string
}

export interface ToolAdditionBlock {
  type: 'tool-addition'
  toolName: string
}

export interface ToolRemovalBlock {
  type: 'tool-removal'
  toolName: string
}

export type ContentBlock =
  TextBlock | ReasoningBlock | ImageBlock | FileBlock | ToolCallBlock | ToolAdditionBlock | ToolRemovalBlock

/* ------------------------------------------------------------------ */
/* Provider-neutral tool presentation views (structural DTOs).         */
/* ------------------------------------------------------------------ */

export type ToolCallKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'fetch' | 'other'

export interface FileLocation {
  path: string
  line?: number
}

export interface FileDiff {
  path: string
  oldText: string | null
  newText: string
}

export interface GenericCallView {
  card: 'generic'
  title: string
  kind?: ToolCallKind
  rawInput?: unknown
  content?: ContentBlock[]
  locations?: FileLocation[]
}

export interface TerminalCallView {
  card: 'terminal'
  title: string
  description?: string
  cwd?: string
}

export interface DiffCallView {
  card: 'diff'
  title: string
  diffs: FileDiff[]
  locations?: FileLocation[]
}

export type ToolCallView = GenericCallView | TerminalCallView | DiffCallView

export interface ReadFileLine {
  number: number
  text: string
}

export interface GenericResultView {
  card: 'generic'
  title?: string
  content?: ContentBlock[]
}

export interface TerminalResultView {
  card: 'terminal'
  title?: string
  output?: string
  exitCode?: number
  signal?: string
}

export interface DiffResultView {
  card: 'diff'
  title?: string
  diffs: FileDiff[]
}

export interface SearchLineMatch {
  lineNumber: number
  line: string
}

export interface SearchFileMatches {
  path: string
  matches: SearchLineMatch[]
}

export interface SearchMatchesResultView {
  card: 'search'
  shape: 'matches'
  title?: string
  files: SearchFileMatches[]
  truncated: boolean
  total: number
}

export interface SearchPathsResultView {
  card: 'search'
  shape: 'paths'
  title?: string
  paths: string[]
  truncated: boolean
  total: number
}

export type SearchResultView = SearchMatchesResultView | SearchPathsResultView

export interface ReadResultView {
  card: 'read'
  title?: string
  path: string
  offset: number
  lines: ReadFileLine[]
  totalLines: number
  lang?: string
  content?: ContentBlock[]
}

export interface WebSource {
  url: string
  title?: string
  snippet?: string
  publishedAt?: string
}

export interface WebSearchResultView {
  card: 'web'
  kind: 'search'
  title?: string
  sources: WebSource[]
  answer?: string
  truncated: boolean
}

export interface WebFetchResultView {
  card: 'web'
  kind: 'fetch'
  title?: string
  url: string
  statusCode: number
  truncated: boolean
}

export type WebResultView = WebSearchResultView | WebFetchResultView

export type ToolResultView =
  GenericResultView | TerminalResultView | DiffResultView | SearchResultView | ReadResultView | WebResultView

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
  /** Structured DSH error code retained from `error.code` for presentation. */
  errorCode?: string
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

export type SystemPromptSectionChangeKind = 'added' | 'updated' | 'cleared' | 'reordered' | 'removed' | 'unchanged'

/** One source section's reading inside a system prompt update. */
export interface SystemPromptSectionChange {
  name: string
  change: SystemPromptSectionChangeKind
  text: string
  notices: readonly string[]
}

/** Section-attributed reading of an in-session system prompt update. */
export interface SystemPromptUpdateMessage {
  reset: boolean
  notices: readonly string[]
  changes: readonly SystemPromptSectionChange[]
}

export interface SystemPromptUpdate {
  text: string
  message?: SystemPromptUpdateMessage
}

/** Effective instructions for one source, used to classify later updates. */
export interface SystemPromptEffectiveSection {
  name: string
  order: number
  text: string
}

export interface SystemPromptSectionRecords {
  reset: boolean
  active: readonly SystemPromptEffectiveSection[]
  retired: readonly string[]
}

/** One retained system prompt node in surface order. */
export interface SystemPromptRetainedNode {
  position: number
  seq: number
  text: string
  records?: SystemPromptSectionRecords
}

/** Fold-owned retained system prompt surface; never rendered directly. */
export interface SystemPromptFoldState {
  firstSeq: number
  uncertain: boolean
  nodes: readonly SystemPromptRetainedNode[]
  replacements: ReadonlyMap<number, number>
  sections?: readonly SystemPromptEffectiveSection[]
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
      pending?: { mode: 'interject' | 'queue' }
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
      /** Raw `turn/end` reason kind; kept visible to status. */
      reasonKind?: TurnEndReasonKind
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
      messageKey?: NoticeMessageKey
      text?: string
      params?: Readonly<Record<string, string | number>>
      /** Turn/step of a retried model attempt warning, used by `llm/retry` collapse. */
      attemptTurn?: number
      attemptStep?: number
    }
  | {
      /** Latest `todo/write` snapshot for one turn; turns that never wrote keep no entry. */
      kind: 'todo'
      key: string
      seq: number
      todos: readonly TodoItem[]
    }
  | {
      /** View-derived successful deliverables for one settled turn. */
      kind: 'presented'
      key: string
      seq: number
      files: readonly PresentedFile[]
    }
  | {
      /** In-session `system/message` update appended after an existing nonempty prompt. */
      kind: 'systemPrompt'
      key: string
      seq: number
      update: SystemPromptUpdate
    }

/** Message keys that can appear on a local notice row (app/adapters). */
import type { ProviderMessageKey } from '../provider/keys.js'

export type NoticeMessageKey =
  | ProviderMessageKey
  | 'command.rename.empty'
  | 'command.rename.control'
  | 'command.rename.tooLong'
  | 'command.bg.cannotEnterSubagent'
  | 'command.bg.currentSession'
  | 'command.bg.currentWorkspace'
  | 'command.bg.subagentNavigationUnavailable'
  | 'command.bg.failed'
  | 'command.bg.interruptSubagentFailed'
  | 'command.bg.jobControlUnavailable'
  | 'command.bg.killAllJobsTitle'
  | 'command.bg.killAllJobsHint'
  | 'command.bg.killAllSubagentsTitle'
  | 'command.bg.killAllSubagentsHint'
  | 'command.bg.killJobFailed'
  | 'command.bg.onlyCurrentSession'
  | 'command.bg.onlyLiveJob'
  | 'command.bg.onlyRunningSubagent'
  | 'command.bg.serviceMissing'
  | 'command.bg.noLiveJobs'
  | 'command.bg.noRunningSubagents'
  | 'command.bg.subagentControlUnavailable'
  | 'command.parent.noParent'
  | 'command.effort.failed'
  | 'command.effort.noModel'
  | 'command.failed'
  | 'command.permission.autoNotDefault'
  | 'command.permission.defaultFailed'
  | 'command.permission.defaultSet'
  | 'command.permission.empty'
  | 'command.permission.failed'
  | 'command.permission.selected'
  | 'command.permission.unknown'
  | 'command.preset.defaultFailed'
  | 'command.preset.defaultSet'
  | 'command.preset.empty'
  | 'command.preset.failed'
  | 'command.preset.locked'
  | 'command.preset.selected'
  | 'command.preset.unavailable'
  | 'command.preset.unavailableReason'
  | 'command.preset.unknown'
  | 'command.provider.empty'
  | 'command.provider.unavailable'
  | 'command.rename.failed'
  | 'command.settings.failed'
  | 'command.settings.unavailable'
  | 'command.unknown'
  | 'completion.file.failed'
  | 'completion.file.hiddenOff'
  | 'completion.file.hiddenOn'
  | 'completion.file.unavailable'
  | 'error.agent'
  | 'error.clipboard'
  | 'error.fork'
  | 'error.imageLimit'
  | 'error.imageRejected'
  | 'error.imageUnavailable'
  | 'error.imageUnsupported'
  | 'error.interjection.undo'
  | 'error.interrupt'
  | 'error.modelCatalog'
  | 'error.noCommands'
  | 'error.noSessionQuery'
  | 'error.providerSnapshot'
  | 'error.resume'
  | 'error.session'
  | 'error.sessionTitle'
  | 'error.submit'
  | 'modal.effort.empty'
  | 'modal.model.applyFailed'
  | 'modal.model.saveFailed'
  | 'modal.tree.gone'
  | 'notice.attempt'
  | 'notice.badEvent'
  | 'notice.bg.killAllJobs'
  | 'notice.bg.killAllSubagents'
  | 'notice.branch.busy'
  | 'notice.compaction'
  | 'notice.exitSession.busy'
  | 'notice.exitSession.new'
  | 'notice.imageKept'
  | 'notice.interjection.gone'
  | 'notice.orphanToolResult'
  | 'notice.preset.unavailable'
  | 'notice.preset.fallback'
  | 'notice.provider.added'
  | 'notice.provider.updated'
  | 'notice.provider.removed'
  | 'notice.provider.reset'
  | 'notice.provider.authCancelled'
  | 'notice.provider.authCancelRequested'
  | 'notice.provider.authSuccess'
  | 'notice.provider.deepseekLoggedOut'
  | 'notice.provider.loggedOut'
  | 'notice.provider.loggedOutCurrent'
  | 'notice.rename'
  | 'notice.session.archived'
  | 'notice.session.pinned'
  | 'notice.session.unarchived'
  | 'notice.session.unpinned'
  | 'notice.subagent.readOnly'
  | 'notice.subagent.attachmentsUnsupported'
  | 'notice.subagent.openUnavailable'
  | 'notice.subagent.ancestryUnavailable'
  | 'notice.turnError'
  | 'notice.workspace.attachFailed'
  | 'notice.workspace.created'
  | 'notice.workspace.exists'
  | 'notice.workspace.deleted'
  | 'notice.workspace.renamed'
  | 'provider.action.authorizationUnavailable'
  | 'provider.action.empty'
  | 'provider.action.readOnly'
  | 'provider.error.conflict'
  | 'provider.error.profileNotEnabled'
  | 'provider.error.profileNotEnabledReason'
  | 'provider.login.deepseekGuide'
  | 'provider.login.deepseekSignedInNotice'
  | 'provider.login.empty'
  | 'provider.logout.empty'
  | 'provider.routeGone'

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
  /** Number of top-level tool cards still running; drives the animation tick without scanning entries. */
  runningToolCount: number
  turnStartedAt?: number
  lastTurnDurationMs?: number
  title?: string
  /** Successful `todo/write` snapshots per turn; an empty list still counts as a call. */
  todosByTurn?: ReadonlyMap<number, readonly TodoItem[]>
  /** Successful `deliverables/presented` files aggregated by turn. */
  presentedByTurn?: ReadonlyMap<number, readonly PresentedFile[]>
  /** Retained system prompt surface used to classify later `system/message` updates. */
  systemPrompt?: SystemPromptFoldState
}

export interface ToolResolvers {
  call?: (name: string, rawArguments: string) => ToolCallView | undefined
  result?: (
    name: string,
    rawArguments: string,
    result: { content: readonly ContentBlock[]; isError: boolean; meta?: unknown },
  ) => ToolResultView | undefined
}
