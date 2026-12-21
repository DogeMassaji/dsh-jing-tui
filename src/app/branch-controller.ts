import type { DialogHost } from './dialog-host.js'
import type { NoticeService } from './notice-service.js'
import { forkSessionTitle } from '../core/session/title.js'
import type { TranscriptState } from '../core/transcript/types.js'
import type { I18n } from '../i18n/index.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import type { TreeRow, TreeTarget } from '../ui/session-tree.js'
import { SessionTreeModal } from '../ui/session-tree-modal.js'
import type { Theme } from '../ui/theme.js'

export const DOUBLE_ESCAPE_MS = 400

export interface BranchForkInput {
  readonly boundary: number | null
  readonly title: string | undefined
}

export type BranchForkOutcome = 'committed' | 'cancelled' | 'busy'

export interface BranchControllerDeps {
  readonly dialogs: DialogHost
  readonly notices: NoticeService
  readonly i18n: I18n
  readonly theme: Theme
  readonly modalMaxRows: () => number
  readonly view: {
    readonly isStarted: () => boolean
    readonly isQuitting: () => boolean
    readonly isRunning: () => boolean
    readonly hasPendingSubmissions: () => boolean
    readonly hasPendingImages: () => boolean
    readonly editorHasText: () => boolean
    /** Raw committed state used for titles/first lines. */
    readonly transcriptState: () => TranscriptState | undefined
    /** View state (merged local entries) used by modals and branch text. */
    readonly viewState: () => TranscriptState | undefined
  }
  readonly session: {
    readonly busy: () => boolean
    /** Run the fork prepare/rename/open transaction under the session FSM. */
    readonly fork: (input: BranchForkInput) => Promise<BranchForkOutcome>
  }
  readonly editorSetText: (text: string) => void
  /** Restore focus to the still-open picker after a failed attempt. */
  readonly refocus: () => void
  readonly transcript: {
    readonly reveal: (target: TreeTarget) => boolean
    readonly renderNow: () => void
    readonly lineOf: (target: TreeTarget) => number | undefined
    readonly scrollToLine: (line: number) => void
    readonly requestRender: () => void
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Session tree and branch flows: `/tree`, `/fork`, double-esc branching and
 * the child-session transaction orchestration. The controller owns branch
 * protection, cut/refill/title derivation and the picker lifecycle; the shell
 * supplies narrow view/session callbacks.
 */
export class BranchController {
  private lastEscapeAt: number | undefined

  constructor(private readonly deps: BranchControllerDeps) {}

  /** Clear the pending lone-esc timestamp (any non-esc input or modal change). */
  clearEscape(): void {
    this.lastEscapeAt = undefined
  }

  /**
   * Handle esc in the focused editor. Returns `consume` when the second esc
   * opened the branch picker or warned that branching is busy.
   */
  handleEditorEscape(now: number): 'pass' | 'consume' {
    if (this.deps.view.editorHasText() || this.deps.view.hasPendingImages()) {
      this.lastEscapeAt = undefined
      return 'pass'
    }
    const previous = this.lastEscapeAt
    this.lastEscapeAt = now
    if (previous !== undefined && now - previous <= DOUBLE_ESCAPE_MS) {
      this.lastEscapeAt = undefined
      if (!this.canBranch()) {
        this.deps.notices.warn('notice.branch.busy')
        return 'consume'
      }
      this.showBranch()
      return 'consume'
    }
    return 'pass'
  }

  /** Whether a branch may be started right now (no modal, idle, nothing unsent). */
  canBranch(): boolean {
    return (
      this.deps.view.isStarted() &&
      !this.deps.view.isQuitting() &&
      !this.deps.session.busy() &&
      !this.deps.dialogs.hasOpen &&
      !this.deps.view.isRunning() &&
      !this.deps.view.hasPendingSubmissions() &&
      !this.deps.view.hasPendingImages()
    )
  }

  /** `/tree`: snapshot the current transcript as a collapsible tree. */
  showTree(): void {
    const state = this.deps.view.viewState()
    void this.deps.dialogs.open<undefined>({
      id: 'session-tree',
      priority: 'picker',
      createView: (handlers) =>
        new SessionTreeModal({
          state,
          i18n: this.deps.i18n,
          theme: this.deps.theme,
          maxRows: () => this.deps.modalMaxRows(),
          onJump: (target) => {
            handlers.resolve(undefined)
            this.jumpToTreeTarget(target)
          },
          onCancel: () => handlers.resolve(undefined),
        }),
      cancel: () => ({ ok: true, value: undefined }),
    })
  }

  /** Shared `/fork` and double-esc entry: one flat user + assistant picker. */
  showBranch(): void {
    if (!this.canBranch()) {
      this.deps.notices.warn('notice.branch.busy')
      return
    }
    const state = this.deps.view.viewState()
    void this.deps.dialogs.open<undefined>({
      id: 'session-branch',
      priority: 'picker',
      createView: (handlers) =>
        new SessionTreeModal({
          state,
          i18n: this.deps.i18n,
          theme: this.deps.theme,
          mode: 'branch',
          maxRows: () => this.deps.modalMaxRows(),
          onBranch: (row) => {
            void this.branchFromRow(row)
          },
          onCancel: () => handlers.resolve(undefined),
        }),
      cancel: () => ({ ok: true, value: undefined }),
    })
  }

  /**
   * Create the child at the row's cut and switch to it. Assistant rows are
   * included; user rows fork before the message and refill it without sending.
   * The picker stays open until the switch succeeds, so a failure loses nothing.
   */
  async branchFromRow(row: TreeRow): Promise<void> {
    if (this.deps.session.busy() || this.deps.view.isQuitting()) return
    if (this.deps.view.isRunning() || this.deps.view.hasPendingSubmissions()) {
      this.deps.notices.warn('notice.branch.busy')
      return
    }
    const seq = row.seq
    if (seq === undefined) return
    const boundary = row.kind === 'assistant' ? seq : seq - 1
    const refill = row.kind === 'user' ? this.branchText(row) : undefined
    const title = this.forkTitle()
    try {
      const outcome = await this.deps.session.fork({ boundary: boundary < 0 ? null : boundary, title })
      if (outcome === 'committed') {
        this.deps.dialogs.closeAll('session-switch')
        if (refill !== undefined) this.deps.editorSetText(refill)
      }
    } catch (error) {
      this.deps.notices.error('error.fork', { reason: errorMessage(error) })
    } finally {
      // A failed fork keeps its picker open: hand focus back to the modal
      // instead of the editor, or esc/enter would silently go to the prompt.
      this.deps.refocus()
    }
  }

  private forkTitle(): string | undefined {
    return forkSessionTitle(this.deps.view.transcriptState()?.title ?? this.firstUserLine())
  }

  /** Fallback branch name when the parent has no generated title yet. */
  private firstUserLine(): string | undefined {
    const entry = this.deps.view
      .transcriptState()
      ?.entries.find((candidate) => candidate.kind === 'user' && candidate.text.trim() !== '')
    if (entry === undefined || entry.kind !== 'user') return undefined
    return sanitizeLine(entry.text)
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '')
  }

  /** Full text of the selected user entry; the picker row only keeps its first line. */
  private branchText(row: TreeRow): string | undefined {
    const key = row.target?.entryKey
    if (key === undefined) return undefined
    const entry = this.deps.view.viewState()?.entries.find((candidate) => candidate.key === key)
    return entry?.kind === 'user' ? entry.text : undefined
  }

  private jumpToTreeTarget(target: TreeTarget): void {
    if (!this.deps.transcript.reveal(target)) {
      this.deps.notices.warn('modal.tree.gone')
      return
    }
    this.deps.transcript.renderNow()
    const line = this.deps.transcript.lineOf(target)
    if (line !== undefined) this.deps.transcript.scrollToLine(line)
    this.deps.transcript.requestRender()
  }
}
