import { tmpdir } from 'node:os'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  type Component,
  isKeyRelease,
  matchesKey,
  type Terminal,
  type TuiAltScreen,
  type TuiInputListenerResult,
} from '@earendil-works/pi-tui'
import type { ApprovalHost, ApprovalPrompt } from '../dsh/approval-broker.js'
import { ApprovalBroker } from '../dsh/approval-broker.js'
import { type BackgroundTab, type JobSummary, loadBackgroundData, type SubagentSummary } from '../dsh/background.js'
import type { CommandChoice, CommandChoiceItem } from '../dsh/commands.js'
import { CommandController } from '../dsh/commands.js'
import {
  DEFAULT_SETTINGS,
  RESUME_HISTORY_LIMIT,
  type SendWhileRunning,
  type StepsViewSetting,
} from '../dsh/defaults.js'
import { buildDockGroups, type DockGroups } from '../dsh/dock-status.js'
import { FileCompletionProvider } from '../dsh/file-completion.js'
import { readGitBranch } from '../dsh/git-branch.js'
import {
  ImageAttachmentsUnavailableError,
  ImageRejectedError,
  ImageUnsupportedError,
  MAX_PENDING_IMAGES,
  type PendingImage,
} from '../dsh/image-attachments.js'
import { LastActivityIndex } from '../dsh/last-activity.js'
import type { ModelChoice, ModelSelectionChoice } from '../dsh/model-catalog.js'
import { applyModelSelection, currentSelection, ModelCatalog } from '../dsh/model-catalog.js'
import type { ProviderAdminHost, ProviderFlowView, ProviderRouteView, ProviderSnapshot } from '../dsh/provider-admin.js'
import { cancelAuthorizationSafely, redactSecretText } from '../dsh/provider-admin.js'
import {
  type AuthorizationPromptInput,
  type AuthorizationSelectPromptInput,
  type AuthorizationSurface,
  deepSeekClientMetadata,
  defaultOpenUrl,
  logoutDeepSeekAccount,
  logoutProviderFlow,
  ProviderAuthorizationAttempt,
  type SanitizedNotice,
} from '../dsh/provider-auth.js'
import {
  editMenuItems,
  type ProviderApplyResult,
  type ProviderEditAction,
  type ProviderEditApplyResult,
  ProviderEditWizard,
  ProviderWizard,
  type WizardPrompt,
  type WizardSubmitResult,
} from '../dsh/provider-wizard.js'
import type { QuestionHost, QuestionPrompt } from '../dsh/question-broker.js'
import { QuestionBroker } from '../dsh/question-broker.js'
import type { DshRuntime, PreparedSession } from '../dsh/runtime.js'
import type { JobLike, LlmReasoningEffortLike } from '../dsh/services.js'
import { type PendingSubmission, SessionAdapter } from '../dsh/session-adapter.js'
import { orderByVisit, SessionBrowser, type SessionRow } from '../dsh/session-browser.js'
import { statusFromTranscript } from '../dsh/session-status.js'
import { forkSessionTitle, validateSessionTitle } from '../dsh/session-title.js'
import { skillCatalogForAgent } from '../dsh/skill-catalog.js'
import type { StatusSnapshot } from '../dsh/status-projector.js'
import type { StreamDraft } from '../dsh/stream-draft.js'
import { emptyTranscriptState, type LocalTranscriptEntry, mergeLocalEntries } from '../dsh/transcript-fold.js'
import type { ApprovalOutcome, AskUserQuestionAnswer, TranscriptEntry, TranscriptState } from '../dsh/types.js'
import { dockWorkspaceName, type WorkspaceRow, type WorkspaceSessionRow, workspaceKey } from '../dsh/workspaces.js'
import type { I18n } from '../i18n/index.js'
import { resolveNewSessionContext } from '../shared/new-session-context.js'
import { ownPackageVersion } from '../version.js'
import { AttachmentStrip } from './attachment-strip.js'
import { SlashCommandProvider, TuiAutocompleteProvider } from './autocomplete.js'
import type { BackgroundJobActions, BackgroundSubagentActions, BackgroundWorkspaceActions } from './background-modal.js'
import { BackgroundModal } from './background-modal.js'
import { ChoiceModal } from './choice-modal.js'
import {
  type ClipboardPasteSource,
  createSystemClipboardPaste,
  extensionForImageMimeType,
  hasUnsafePathCharacters,
  writeClipboardImage,
} from './clipboard-image.js'
import { type ClipboardTextWriter, createSystemClipboardTextWriter } from './clipboard-text.js'
import { EditorPane } from './editor-pane.js'
import { AttachmentImageCache, createImageBlockRenderer, type ImageBlockRenderer } from './image-render.js'
import { createLayout } from './layout.js'
import { ApprovalModal, QuestionModal } from './modal.js'
import { ModelModal } from './model-modal.js'
import { defaultCopyButtonMode } from './mouse-mode.js'
import { MultiSelectModal } from './multi-select-modal.js'
import { createPendingImagePreview } from './pending-image-preview.js'
import { AuthorizationModal, PROVIDER_ADD_ID, ProviderModal, ProviderReviewModal } from './provider-modal.js'
import { ResumeModal } from './resume-modal.js'
import { sanitizeLine } from './sanitize.js'
import { SecretPromptModal } from './secret-prompt-modal.js'
import type { TreeRow, TreeTarget } from './session-tree.js'
import { SessionTreeModal } from './session-tree-modal.js'
import { SettingsModal } from './settings-modal.js'
import type { StartupBannerData } from './startup-banner.js'
import { StatusBar, type StatusBarData } from './status-bar.js'
import { TextPromptModal } from './text-prompt-modal.js'
import type { Theme } from './theme.js'
import { SPINNER_FRAME_MS } from './tool-card-view.js'
import type { LabelCopyPayload } from './transcript-interaction.js'
import { renderJumpToLatestHint } from './transcript-scroll.js'
import { type CopyButtonMode, TranscriptView } from './transcript-view.js'
import { WorkingLabel } from './working-label.js'

export interface AppOptions {
  tui: TuiAltScreen
  terminal: Terminal
  runtime: DshRuntime
  i18n: I18n
  theme: Theme
  onExit: (code: number) => void
  /** One-off startup banner; omitted in tests and headless compositions. */
  banner?: StartupBannerData
  clock?: () => number
  /** Test seam: events per hydration chunk before yielding a frame. */
  loadChunkSize?: number
  /** Test seam: hydration yield; defaults to a macrotask. */
  yieldToLoop?: () => Promise<void>
  /** How long `DSH started.` stays in the dock; defaults to 2000 ms. */
  startupHintMs?: number
  /** Test seam: clipboard backend; defaults to the system clipboard. */
  clipboard?: ClipboardPasteSource
  /** Test seam: plain-text clipboard writer; defaults to OSC 52 on the terminal. */
  clipboardText?: ClipboardTextWriter
  /** Test seam: `[copy]` visibility; defaults to hover except in tmux/zellij/screen. */
  copyButtonMode?: CopyButtonMode
  /** Test seam: hover-clear delay; defaults to 2000 ms. */
  copyHoverKeepMs?: number
  /** Where Ctrl+V writes an image before inserting its path; defaults to `os.tmpdir()`. */
  pasteDirectory?: string
  /** Best-effort browser opener for authorization URLs; defaults to the system opener. */
  openUrl?: (url: string) => void | Promise<void>
  /** Provider model-discovery timeout; defaults to 15000 ms. */
  providerDiscoveryTimeoutMs?: number
  /** Release the terminal/screen; plugin overrides this with ownership guarding. */
  releaseTerminal?: () => void
}

type DockModalKind = 'picker' | 'approval' | 'question'

/** Higher-priority prompts surface above pickers; one modal is visible at a time. */
const DOCK_MODAL_PRIORITY: Record<DockModalKind, number> = {
  picker: 0,
  question: 1,
  approval: 2,
}

interface ActiveDockModal {
  component: Component
  cancel: () => void
  kind: DockModalKind
  /** Broker token; lets a closing session cancel only its own prompts. */
  owner?: object
}

/** View state to restore when a staged session fails before commit. */
interface StagedViewSnapshot {
  transcriptState: TranscriptState | undefined
  draft: StreamDraft | undefined
  statusSnapshot: StatusSnapshot | undefined
  lastTitle: string | undefined
  currentCwd: string
  gitBranch: string | undefined
  localEntries: LocalTranscriptEntry[]
  pendingEntries: Map<string, LocalTranscriptEntry>
  pendingSubmissions: PendingSubmission[]
  scrollTop: number
  scrollFollowingEnd: boolean
}

/** A session opening is staged here until it commits or rolls back. */
interface StagedOpen {
  adapter: SessionAdapter
  /** True once the first staged frame replaced the previous session's view. */
  viewSwapped: boolean
  resumeCwd: string
  previous: StagedViewSnapshot
}

/**
 * The interactive terminal frontend. It owns the view state, the current
 * SessionAdapter, the interaction brokers and the pi-tui renderer.
 */
export class App {
  private readonly options: AppOptions
  private readonly tui: TuiAltScreen
  private readonly i18n: I18n
  private readonly theme: Theme
  private readonly transcriptView: TranscriptView
  private readonly statusBar: StatusBar
  private readonly workingLabel: WorkingLabel
  private readonly editor: EditorPane
  private readonly attachmentStrip: AttachmentStrip
  private readonly clipboard: ClipboardPasteSource
  private readonly clipboardText: ClipboardTextWriter
  private readonly pasteDirectory: string
  private readonly imageCache: AttachmentImageCache
  private readonly imageRenderer: ImageBlockRenderer
  private readonly root: ReturnType<typeof createLayout>
  private readonly removeInputListener: () => void
  private pasteGeneration = 0
  private pasteAbort: AbortController | undefined
  private pendingImages: PendingImage[] = []
  private imageCounter = 0
  private sessionBrowser: SessionBrowser | undefined
  private readonly lastActivity: LastActivityIndex
  /** Session ids in most-recently-used order; current first, persisted on success. */
  private readonly visitedSessionIds: string[] = []
  private readonly fileCompletion: FileCompletionProvider
  private modelCatalog: ModelCatalog | undefined
  private readonly clock: () => number
  private currentCwd: string
  private gitBranch: string | undefined

  private adapter: SessionAdapter | undefined
  private staging: StagedOpen | undefined
  private approvalBroker: ApprovalBroker | undefined
  private questionBroker: QuestionBroker | undefined
  private commands: CommandController | undefined
  private dockModals: ActiveDockModal[] = []
  private transcriptState: TranscriptState | undefined
  private mergedState: TranscriptState | undefined
  private localEntries: LocalTranscriptEntry[] = []
  private pendingEntries = new Map<string, LocalTranscriptEntry>()
  private pendingSubmissions: PendingSubmission[] = []
  private draft: StreamDraft | undefined
  private statusSnapshot: StatusSnapshot | undefined
  /** Adapter-default effort for the live model; display-only, never persisted. */
  private effectiveEffort: string | undefined
  private effectiveEffortKey: string | undefined
  private statusTimer: NodeJS.Timeout | undefined
  private spinnerTimer: NodeJS.Timeout | undefined
  /** Latest dock second-row counts; undefined until the first session is bound. */
  private dockGroups: DockGroups | undefined
  /** Current session's last subagent catalog read; stale sessions are ignored. */
  private dockSubagents: readonly SubagentSummary[] | undefined
  private dockSubagentsSessionId: string | undefined
  private dockGroupsTimer: NodeJS.Timeout | undefined
  private dockGroupsAbort: AbortController | undefined
  /** Registry lifecycle subscription for the current session's jobs. */
  private removeJobEventListener: (() => void) | undefined
  /** Invalidates an in-flight subagent read when the session or refresh changes. */
  private dockGroupsGeneration = 0
  private readonly removeSessionStatusListener: (() => void) | undefined
  private removeProviderListener: (() => void) | undefined
  /** Refreshes the open provider list after a host event. */
  private providerListReload: (() => void) | undefined
  private dockGroupsStopped = false
  private localSeq = 0
  private quitting = false
  private shutdownPromise: Promise<void> | undefined
  private exitReported = false
  private switching = false
  /** True while a fork request is creating its child session. */
  private branching = false
  /** Timestamp of the previous lone Escape; lets the next one form a double press. */
  private lastEscapeAt: number | undefined
  private mounted = false
  private started = false
  private beginPromise: Promise<void> | undefined
  private startupHintTimer: NodeJS.Timeout | undefined
  private lastTitle: string | undefined
  private stepsView: StepsViewSetting = DEFAULT_SETTINGS.stepsView
  private sendWhileRunning: SendWhileRunning = DEFAULT_SETTINGS.sendWhileRunning
  /** Process-local `F1` state; reopened bg modals inherit it. */
  private bgHintsVisible = true

  constructor(options: AppOptions) {
    this.options = options
    this.lastActivity = new LastActivityIndex({
      persistence: () => this.options.runtime.sessionPersistence,
    })
    this.tui = options.tui
    this.i18n = options.i18n
    this.theme = options.theme
    this.clock = options.clock ?? Date.now
    this.currentCwd = options.runtime.cwd
    this.clipboard = options.clipboard ?? createSystemClipboardPaste()
    this.clipboardText = options.clipboardText ?? createSystemClipboardTextWriter(options.terminal)
    this.pasteDirectory = options.pasteDirectory ?? tmpdir()

    this.imageCache = new AttachmentImageCache(
      () => this.options.runtime.attachments,
      () => {
        this.transcriptView.invalidate()
        if (this.mounted && !this.quitting) this.tui.requestRender()
      },
    )
    this.imageRenderer = createImageBlockRenderer(this.imageCache, this.theme)
    this.transcriptView = new TranscriptView(
      this.i18n,
      this.theme,
      this.clock,
      this.imageRenderer,
      (payload) => {
        void this.copyLabelPayload(payload)
      },
      {
        copyButtonMode: options.copyButtonMode ?? defaultCopyButtonMode(),
        ...(options.copyHoverKeepMs === undefined ? {} : { copyHoverKeepMs: options.copyHoverKeepMs }),
        onHoverChange: () => {
          if (this.mounted && !this.quitting) this.tui.requestRender()
        },
      },
    )
    const persistedSettings = this.options.runtime.defaults?.settings()
    this.stepsView = persistedSettings?.stepsView ?? DEFAULT_SETTINGS.stepsView
    this.sendWhileRunning = persistedSettings?.sendWhileRunning ?? DEFAULT_SETTINGS.sendWhileRunning
    this.transcriptView.setStepsView(this.stepsView)
    this.transcriptView.setThinkingExpanded(persistedSettings?.thinkingView === 'expand')
    this.transcriptView.setToolsExpanded(persistedSettings?.toolsView === 'expand')
    // The switch that recorded each entry already wrote the file; seed the
    // in-memory MRU order before the first picker opens.
    this.visitedSessionIds.push(...(this.options.runtime.defaults?.resumeHistory() ?? []))
    if (options.banner !== undefined) this.transcriptView.setBanner(options.banner)
    this.statusBar = new StatusBar(this.i18n, this.theme, {
      workspace: this.dockWorkspace(),
    })
    // The dock groups follow every session this process observes, not only the
    // one on screen, so the subscription lives in the App next to the status bar.
    this.removeSessionStatusListener = this.options.runtime.sessionStatus?.subscribe(() => {
      this.onSessionStatusChange()
    })
    this.removeProviderListener = this.options.runtime.providerAdmin?.subscribe?.((event) => {
      this.onProviderHostEvent(event)
    })
    this.workingLabel = new WorkingLabel(this.i18n, this.theme, this.clock)
    this.attachmentStrip = new AttachmentStrip(this.i18n, this.theme, {
      preview: createPendingImagePreview(this.theme, () => {
        this.attachmentStrip.invalidate()
        this.tui.requestRender()
      }),
      onRemove: (index) => this.removePendingImageAt(index),
      onExit: () => this.focusChat(),
      onChange: () => this.tui.requestRender(),
    })

    this.fileCompletion = new FileCompletionProvider({
      // Read through the runtime on every lookup: the service may finish its
      // async init after construction, and a snapshot would disable `@` for
      // the rest of the session.
      files: () => options.runtime.workspaceFiles,
      scope: { sessionId: '', workspaceRoot: this.currentCwd },
      i18n: this.i18n,
      now: this.clock,
      onDiagnostic: (level, key, params) => this.pushNotice(level, key, params),
    })
    this.editor = new EditorPane({
      tui: this.tui,
      i18n: this.i18n,
      theme: this.theme,
      commands: () => this.commands?.list() ?? [],
      autocomplete: new TuiAutocompleteProvider(
        new SlashCommandProvider(
          () => this.commands?.suggestions() ?? [],
          () => this.commands?.refreshSkills() ?? Promise.resolve(),
        ),
        this.fileCompletion,
      ),
      hasAttachments: () => this.pendingImages.length > 0,
      onSubmit: (text) => this.submit(text),
      onError: (error) => this.reportSubmitError(error),
    })

    this.root = createLayout({
      transcript: this.transcriptView,
      jumpToLatestHint: renderJumpToLatestHint(this.i18n, this.theme),
      onFollowChange: () => this.tui.requestRender(),
      clearTranscriptHover: () => {
        if (this.transcriptView.clearHover()) this.tui.requestRender()
      },
      working: this.workingLabel,
      attachments: this.attachmentStrip,
      editor: this.editor.component,
      statusBar: this.statusBar,
      theme: this.theme,
    })
    this.removeInputListener = this.tui.addInputListener((data) => this.handleGlobalInput(data))
  }

  private get activeDockModal(): ActiveDockModal | undefined {
    return this.dockModals[this.dockModals.length - 1]
  }

  /**
   * Mount the chrome and the initial session in one call (existing callers).
   *
   * Startup health checks use {@link mount} + {@link begin} instead so the
   * input stays closed while DSH services finish their async init.
   */
  async start(sessionId?: string): Promise<void> {
    await this.mount()
    await this.begin(sessionId)
  }

  /**
   * Enter the alternate screen and paint the chrome without opening input.
   *
   * The dock hint says `DSH starting…` until {@link begin} runs, so a long
   * service wait never looks like a frozen editor.
   */
  async mount(): Promise<void> {
    if (this.mounted) return
    this.mounted = true
    this.workingLabel.setTransient(this.i18n.t('status.dshStarting'), 'warning')
    // Enter the alternate screen first so a long session restore can paint the
    // chrome and the partial transcript while history is still folding.
    this.tui.setLayoutRoot(this.root)
    this.tui.start()
    this.editor.setDisabled(true)
    this.tui.setFocus(this.editor.editor)
    this.refreshStatus()
    this.tui.requestRender(true)
  }

  /**
   * Enter the initial surface: resume the requested session, or create a new
   * one immediately. There is no pre-session state.
   *
   * The caller is responsible for having waited for every hard DSH service;
   * this method never probes services itself.
   */
  async begin(sessionId?: string): Promise<void> {
    // A quit during the health check must not reopen a session afterwards.
    if (this.quitting || this.started) return
    this.beginPromise ??= this.runBegin(sessionId)
    try {
      await this.beginPromise
    } finally {
      this.beginPromise = undefined
    }
  }

  private async runBegin(sessionId?: string): Promise<void> {
    if (!this.mounted) await this.mount()
    if (this.quitting || this.started) return
    // Create the picker before the session opens so live title events and
    // `/rename` during the first turn still reach its in-memory title map.
    this.ensureSessionBrowser()
    try {
      await this.openSession(sessionId)
    } catch (error) {
      // `started` stays false so a caller can retry; a lingering "starting"
      // hint would otherwise contradict the enabled editor.
      this.clearStartupHint()
      this.refreshStatus()
      throw error
    } finally {
      if (!this.quitting) this.editor.setDisabled(false)
    }
    if (this.quitting) return
    this.started = true
    this.tui.setFocus(this.editor.editor)
    this.markStarted()
    this.tui.requestRender(true)
  }

  /** Remember one successful switch; the current session is the newest entry. */
  private recordVisit(sessionId: string): void {
    const index = this.visitedSessionIds.indexOf(sessionId)
    if (index >= 0) this.visitedSessionIds.splice(index, 1)
    this.visitedSessionIds.unshift(sessionId)
    if (this.visitedSessionIds.length > RESUME_HISTORY_LIMIT) {
      this.visitedSessionIds.length = RESUME_HISTORY_LIMIT
    }
    // Writing here is the crash-safe equivalent of a quit-time save; a broken
    // defaults file must never block the session that just opened.
    this.persistResumeHistory()
  }

  /** Best-effort history flush; a failure only logs once and never throws. */
  private persistResumeHistory(): void {
    const defaults = this.options.runtime.defaults
    if (defaults === undefined) return
    try {
      defaults.setResumeHistory(this.visitedSessionIds)
    } catch (error) {
      if (resumeHistoryFailureReported) return
      resumeHistoryFailureReported = true
      process.stderr.write(`dsh-jing-tui: resume history not saved: ${errorMessage(error)}\n`)
    }
  }

  /** Drop one cleared id from the durable order and its observed status. */
  private removeResumeHistory(id: string): void {
    if (id === this.adapter?.sessionId) return
    const index = this.visitedSessionIds.indexOf(id)
    if (index >= 0) {
      this.visitedSessionIds.splice(index, 1)
      this.persistResumeHistory()
    }
    this.options.runtime.sessionStatus?.set(id, undefined)
  }

  /** Clear all but the live session; a missing current id clears everything. */
  private clearResumeHistory(): void {
    const current = this.adapter?.sessionId
    const removed = this.visitedSessionIds.filter((id) => id !== current)
    const keepCurrent = current !== undefined && this.visitedSessionIds.includes(current)
    this.visitedSessionIds.length = 0
    if (keepCurrent && current !== undefined) this.visitedSessionIds.push(current)
    this.persistResumeHistory()
    const status = this.options.runtime.sessionStatus
    if (status !== undefined) {
      for (const id of removed) status.set(id, undefined)
    }
  }

  /** Build the picker once the query service is injectable; returns it. */
  private ensureSessionBrowser(): SessionBrowser | undefined {
    const query = this.options.runtime.sessionQuery
    if (query === undefined) return undefined
    this.sessionBrowser ??= new SessionBrowser({
      query,
      ...(this.options.runtime.sessionProjectionCache === undefined
        ? {}
        : { cache: this.options.runtime.sessionProjectionCache }),
      lastActivity: (ids) => this.lastActivity.resolve(ids),
      cwd: this.currentCwd,
    })
    this.sessionBrowser.setCwd(this.currentCwd)
    return this.sessionBrowser
  }

  /**
   * Registry title for one resume workspace heading. The picker renders
   * synchronously, so this uses the registry's zero-I/O listing and matches
   * the canonical path exactly; an absent or blank title lets the modal fall
   * back to the path tail.
   */
  private workspaceNameOf(cwd: string): string | undefined {
    const registry = this.options.runtime.workspaceRegistry
    if (registry === undefined) return undefined
    try {
      const entity = registry.list().find((candidate) => candidate.path === cwd)
      const title = entity?.title.trim()
      return title === undefined || title === '' ? undefined : title
    } catch {
      return undefined
    }
  }

  /** Dock workspace field: registry title, else the path tail, else `--`. */
  private dockWorkspace(): string {
    return dockWorkspaceName(this.currentCwd, this.workspaceNameOf(this.currentCwd))
  }

  /** Swap the starting hint for the two-second started notice. */
  private markStarted(): void {
    if (this.quitting) return
    this.workingLabel.setTransient(this.i18n.t('status.dshStarted'), 'success')
    this.refreshStatus()
    if (this.startupHintTimer !== undefined) clearTimeout(this.startupHintTimer)
    const timer = setTimeout(() => {
      this.startupHintTimer = undefined
      this.workingLabel.setTransient(undefined)
      this.refreshStatus()
    }, this.options.startupHintMs ?? 2000)
    timer.unref?.()
    this.startupHintTimer = timer
  }

  private clearStartupHint(): void {
    if (this.startupHintTimer !== undefined) {
      clearTimeout(this.startupHintTimer)
      this.startupHintTimer = undefined
    }
    this.workingLabel.setTransient(undefined)
  }

  /** Exit the TUI; concurrent calls await one shared shutdown and report exit once. */
  quit(code = 0): Promise<void> {
    return this.shutdown({ exit: true, code })
  }

  /** Stop without exiting the process; used by the Cordis disposer. */
  dispose(): Promise<void> {
    return this.shutdown({ exit: false, code: 0 })
  }

  private shutdown(options: { exit: boolean; code: number }): Promise<void> {
    this.shutdownPromise ??= this.runShutdown(options)
    return this.shutdownPromise
  }

  private async runShutdown(options: { exit: boolean; code: number }): Promise<void> {
    this.quitting = true
    this.stopSpinnerTimer()
    // Flush before any teardown that could throw, so the last visit order
    // survives even if a service shutdown fails below.
    try {
      this.persistResumeHistory()
    } catch {
      // Best effort; persistence failures were already reported once.
    }
    this.pasteGeneration += 1
    try {
      this.pasteAbort?.abort()
    } catch {
      // An aborted paste controller is best effort.
    }
    this.pasteAbort = undefined
    this.stopStatusTimer()
    this.stopDockGroups()
    this.clearStartupHint()
    try {
      this.cancelDockModals()
    } catch {
      // A broken modal cancel must not skip session/runtime cleanup.
    }
    try {
      this.editor.setDisabled(true)
    } catch {
      // The editor is torn down with the terminal.
    }
    try {
      await this.adapter?.shutdown()
    } catch {
      // Session teardown is isolated; runtime.dispose still releases handles.
    }
    for (const close of [
      () => this.approvalBroker?.close(),
      () => this.questionBroker?.close(),
      () => this.sessionBrowser?.dispose(),
    ]) {
      try {
        close()
      } catch {
        // Each broker/view cleanup is independent.
      }
    }
    try {
      await this.options.runtime.dispose()
    } catch {
      // Cleanup failures must still restore the terminal and report exit.
    }
    try {
      this.removeInputListener()
    } catch {
      // Listener removal is best effort during host teardown.
    }
    try {
      if (this.options.releaseTerminal !== undefined) this.options.releaseTerminal()
      else this.tui.stop({ preserveScreen: true })
    } catch {
      // Terminal restoration is best effort; exit must still be reported.
    }
    if (options.exit && !this.exitReported) {
      this.exitReported = true
      try {
        this.options.onExit(options.code)
      } catch {
        // The host exit hook must not produce an unhandled rejection.
      }
    }
  }

  private async openSession(sessionId?: string, options: { cwd?: string } = {}): Promise<void> {
    const cwd =
      options.cwd ??
      (sessionId === undefined
        ? resolveNewSessionContext({
            entry: 'startup',
            configCwd: this.options.runtime.cwd,
            startupCwd: this.options.runtime.cwd,
          })
        : undefined)
    const prepared = await this.options.runtime.prepare(sessionId, {
      ...(cwd === undefined ? {} : { cwd }),
    })
    await this.openPreparedSession(prepared)
  }

  /** Cwd the prepared session's UI should present while it opens. */
  private sessionCwdForResume(prepared: PreparedSession): string {
    return (
      prepared.contextCwd ??
      resolveNewSessionContext({
        entry: 'resume',
        ...(prepared.agent.session.header?.cwd === undefined ? {} : { sessionCwd: prepared.agent.session.header.cwd }),
        fallbackCwd: this.options.runtime.cwd,
      })
    )
  }

  /** Whether an adapter frame belongs to the session currently taking the view. */
  private acceptsState(adapter: SessionAdapter): boolean {
    const staging = this.staging
    if (staging !== undefined) return staging.adapter === adapter
    return this.adapter === undefined || this.adapter === adapter
  }

  /** Whether non-transcript updates may touch the view (after the staged swap). */
  private acceptsViewUpdate(adapter: SessionAdapter): boolean {
    const staging = this.staging
    if (staging !== undefined) return staging.adapter === adapter && staging.viewSwapped
    return this.adapter === undefined || this.adapter === adapter
  }

  /** Remember the current view before a candidate adapter starts hydrating. */
  private beginStaging(adapter: SessionAdapter, prepared: PreparedSession): void {
    const scroll = this.root.transcriptScrollState
    this.staging = {
      adapter,
      viewSwapped: false,
      resumeCwd: this.sessionCwdForResume(prepared),
      previous: {
        transcriptState: this.transcriptState,
        draft: this.draft,
        statusSnapshot: this.statusSnapshot,
        lastTitle: this.lastTitle,
        currentCwd: this.currentCwd,
        gitBranch: this.gitBranch,
        localEntries: [...this.localEntries],
        pendingEntries: new Map(this.pendingEntries),
        pendingSubmissions: [...this.pendingSubmissions],
        scrollTop: scroll.scrollTop,
        scrollFollowingEnd: scroll.followingEnd,
      },
    }
  }

  /** The adapter currently driving the visible transcript and status chrome. */
  private viewAdapter(): SessionAdapter | undefined {
    return this.staging?.viewSwapped === true ? this.staging.adapter : this.adapter
  }

  /** Bind the visible workspace/session identity to a committed or staged session. */
  private bindSessionLocation(sessionId: string, cwd: string): void {
    this.currentCwd = cwd
    this.gitBranch = readGitBranch(cwd)
    this.fileCompletion.setScope({ sessionId, workspaceRoot: cwd })
    this.sessionBrowser?.setCwd(cwd)
  }

  /**
   * Replace the previous session's view with the staged session's first frame.
   * Returns true only for the first call of a staged open.
   */
  private activateStagedView(): boolean {
    const staging = this.staging
    if (staging === undefined || staging.viewSwapped) return false
    staging.viewSwapped = true
    this.localEntries = []
    this.pendingEntries.clear()
    this.pendingSubmissions = []
    this.draft = undefined
    this.mergedState = undefined
    this.transcriptView.reset()
    this.bindSessionLocation(staging.adapter.sessionId, staging.resumeCwd)
    this.root.scrollTranscriptToEnd()
    return true
  }

  /** Restore the view captured before a failed staged open. */
  private restorePreviousView(): void {
    const staging = this.staging
    if (staging === undefined) return
    this.staging = undefined
    const previous = staging.previous
    this.localEntries = previous.localEntries
    this.currentCwd = previous.currentCwd
    this.gitBranch = previous.gitBranch
    this.fileCompletion.setScope({
      sessionId: this.adapter?.sessionId ?? '',
      workspaceRoot: this.currentCwd,
    })
    this.sessionBrowser?.setCwd(this.currentCwd)
    this.mergedState = undefined
    if (this.adapter !== undefined) {
      this.transcriptState = this.adapter.state
      this.draft = this.adapter.currentDraft
      this.statusSnapshot = this.adapter.currentStatus
      this.lastTitle = this.adapter.state.title ?? previous.lastTitle
      this.pendingEntries = new Map()
      this.pendingSubmissions = []
    } else {
      this.transcriptState = previous.transcriptState ?? emptyTranscriptState()
      this.draft = previous.draft
      this.statusSnapshot = previous.statusSnapshot
      this.lastTitle = previous.lastTitle
      this.pendingEntries = previous.pendingEntries
      this.pendingSubmissions = previous.pendingSubmissions
    }
    if (staging.viewSwapped) this.transcriptView.reset()
    if (this.adapter !== undefined) this.syncPending(this.adapter.pendingSubmissions)
    else this.refreshTranscript()
    if (staging.viewSwapped) {
      this.tui.renderNow()
      this.root.restoreTranscriptScroll({
        scrollTop: previous.scrollTop,
        followingEnd: previous.scrollFollowingEnd,
      })
    }
    this.refreshStatus()
  }

  /**
   * Bind an already-prepared session: build the adapter and brokers, commit,
   * then publish it to the UI. Plain switches and forks share this path so
   * rollback, access history and status refresh cannot drift apart.
   */
  private async openPreparedSession(prepared: PreparedSession): Promise<void> {
    if (this.quitting) {
      // A quit during creation must not leave an owned handle behind.
      await this.options.runtime.rollback(prepared)
      throw new Error('TUI is quitting')
    }
    let adapter: SessionAdapter | undefined
    let approvalBroker: ApprovalBroker | undefined
    let questionBroker: QuestionBroker | undefined
    let committed = false
    try {
      let created!: SessionAdapter
      created = new SessionAdapter({
        agent: prepared.agent,
        ...(this.options.runtime.tools === undefined ? {} : { tools: this.options.runtime.tools }),
        ...(this.options.runtime.sessionQuery === undefined ? {} : { sessionQuery: this.options.runtime.sessionQuery }),
        ...(this.options.runtime.tokenMeter === undefined ? {} : { tokenMeter: this.options.runtime.tokenMeter }),
        attachments: () => this.options.runtime.attachments,
        llm: () => this.options.runtime.llm,
        clock: this.clock,
        ...(this.options.runtime.defaultModel === undefined
          ? {}
          : { defaultModel: this.options.runtime.defaultModel() }),
        ...(this.options.loadChunkSize === undefined ? {} : { loadChunkSize: this.options.loadChunkSize }),
        ...(this.options.yieldToLoop === undefined ? {} : { yieldToLoop: this.options.yieldToLoop }),
        submissionMode: () => this.sendWhileRunning,
        onState: (state) => {
          if (!this.acceptsState(created)) return
          if (this.staging?.adapter === created && !this.staging.viewSwapped) {
            this.activateStagedView()
          }
          if (state.entries.some((entry) => entry.kind !== 'notice')) {
            this.options.runtime.markUsed(created.sessionId)
          }
          const previousTitle = this.lastTitle
          this.transcriptState = state
          this.mergedState = undefined
          this.lastTitle = state.title
          if (state.title !== undefined && state.title !== previousTitle) {
            this.sessionBrowser?.applyTitle(created.sessionId, state.title)
          }
          this.refreshTranscript()
        },
        onDraft: (draft) => {
          if (!this.acceptsViewUpdate(created)) return
          this.draft = draft
          this.refreshTranscript()
        },
        onStatus: (status) => {
          if (!this.acceptsViewUpdate(created)) return
          this.statusSnapshot = status
          this.refreshStatus()
        },
        onPending: (pending) => {
          if (!this.acceptsViewUpdate(created)) return
          this.syncPending(pending)
        },
        onJobHistoryChange: () => {
          // A tool result can confirm or reject a bash job's visibility; the
          // job events alone cannot tell foreground calls from background ones.
          if (!this.acceptsViewUpdate(created)) return
          this.recomputeDockGroups()
        },
      })
      adapter = created
      this.beginStaging(created, prepared)
      const approvalOwner = {}
      const questionOwner = {}
      approvalBroker = new ApprovalBroker(prepared.agent, this.approvalHost(approvalOwner))
      questionBroker = new QuestionBroker(prepared.agent, this.questionHost(questionOwner))
      created.setInteractions({
        close: () => {
          approvalBroker?.close()
          questionBroker?.close()
        },
      })
      await created.load()
      if (this.quitting) throw new Error('TUI is quitting')
      if (this.staging?.adapter === created && !this.staging.viewSwapped) this.activateStagedView()

      const previousAdapter = this.adapter
      // A session that still has work keeps running after the switch; one that
      // is idle is disposed exactly as before.
      // Identity, not id: tests and a same-session no-op hand back the very
      // same Agent object, while a freshly created session is always new.
      const parkPrevious =
        previousAdapter !== undefined &&
        previousAdapter.agent !== prepared.agent &&
        (await this.options.runtime.shouldParkCurrent())
      await this.options.runtime.commit(prepared, { park: parkPrevious })
      committed = true
      if (this.quitting) {
        // The commit won the race: release the freshly bound handle, then let
        // the quit path stop the UI without ever sending the first message.
        this.staging = undefined
        try {
          await created.shutdown()
        } catch {
          // Teardown is best effort; the handle release below still runs.
        }
        await this.options.runtime.closeCurrent().catch(() => {})
        throw new Error('TUI is quitting')
      }
      const previousApproval = this.approvalBroker
      const previousQuestion = this.questionBroker
      this.stopStatusTimer()
      this.staging = undefined
      this.adapter = created
      this.recordVisit(created.sessionId)
      const status = this.options.runtime.sessionStatus
      if (status !== undefined) {
        status.observe(created.sessionId, prepared.agent.session.header)
        if (status.get(created.sessionId) === undefined) {
          status.seed(created.sessionId, statusFromTranscript(created.state))
        }
      }
      this.restartDockGroups()
      this.approvalBroker = approvalBroker
      this.questionBroker = questionBroker
      // The new session is committed and live. Old-session teardown is best
      // effort: a failure here must not roll back the session the user sees.
      try {
        if (parkPrevious) previousAdapter?.detach()
        else await previousAdapter?.shutdown()
      } catch {
        // The old agent may already be disposed by runtime.commit.
      }
      previousApproval?.close()
      previousQuestion?.close()
      this.mergedState = undefined
      this.transcriptState = created.state
      this.draft = created.currentDraft
      this.statusSnapshot = created.currentStatus
      this.lastTitle = created.state.title ?? this.lastTitle
      this.bindSessionLocation(created.sessionId, this.sessionCwdForResume(prepared))
      if (prepared.attachWarning !== undefined) {
        this.pushNotice('warn', 'notice.workspace.attachFailed', { reason: prepared.attachWarning })
      }
      const pendingAttachWarning = await this.options.runtime.flushPendingAttachments()
      if (pendingAttachWarning !== undefined) {
        this.pushNotice('warn', 'notice.workspace.attachFailed', { reason: pendingAttachWarning })
      }
      const presetWarning = this.options.runtime.takePresetWarning()
      if (presetWarning !== undefined) this.pushNotice('warn', presetWarning.key, presetWarning.params)
      const permissionWarning = this.options.runtime.takePermissionWarning()
      if (permissionWarning !== undefined) {
        this.pushNotice('error', 'command.permission.failed', { reason: permissionWarning })
      }
      this.commands = this.buildCommands(prepared.agent)
      this.resolveEffectiveEffort()
      this.refreshStatus()
      this.syncPending(created.pendingSubmissions)
      this.guardServiceAvailability()
    } catch (error) {
      if (!committed) {
        // A failed return to a parked session must not cancel its background
        // turn: detach only. A brand-new session still goes through shutdown.
        if (prepared.parked === true) adapter?.detach()
        else await adapter?.shutdown()
        approvalBroker?.close()
        questionBroker?.close()
        await this.options.runtime.rollback(prepared)
        if (this.staging?.adapter === adapter) this.restorePreviousView()
        else this.refreshStatus()
      } else if (this.staging?.adapter === adapter) {
        this.staging = undefined
      }
      throw error
    }
  }

  /** Build the command surface for the live session. */
  private buildCommands(agent: Agent): CommandController {
    const runtime = this.options.runtime
    const defaults = runtime.defaults
    const skills = skillCatalogForAgent(agent, runtime.cwd)
    return new CommandController({
      agent,
      ...(runtime.commands === undefined ? {} : { commands: runtime.commands }),
      ...(runtime.agentPresets === undefined ? {} : { presets: runtime.agentPresets }),
      ...(runtime.permissionPresets === undefined ? {} : { permissions: runtime.permissionPresets }),
      ...(skills === undefined ? {} : { skills }),
      ...(defaults === undefined
        ? {}
        : {
            defaults: {
              preset: () => defaults.preset(),
              permission: () => defaults.permission(),
              setPreset: (id) => defaults.setPreset(id),
              setPermission: (id) => defaults.setPermission(id),
            },
          }),
      isBlankSession: () => runtime.isBlankSession(agent),
      i18n: this.i18n,
      host: {
        newSession: () => this.requestNewSession(),
        resumeSession: () => this.showResume(),
        chooseModel: () => this.showModel(),
        chooseProvider: () => this.showProvider(),
        login: () => this.showLogin(),
        logout: () => this.showLogout(),
        chooseEffort: () => this.showEffort(),
        background: async (tab) => this.showBackground(tab),
        settings: async () => this.showSettings(),
        tree: () => this.showTree(),
        fork: () => this.showBranch(),
        choose: (choice) => this.choose(choice),
        renameSession: (title) => this.renameSession(title),
        quit: () => {
          void this.quit(0)
        },
        notice: (level, messageKey, params) => this.pushNotice(level, messageKey, params),
        output: (text) => this.pushTextNotice(text),
      },
    })
  }

  private async switchSession(sessionId?: string, cwd?: string): Promise<void> {
    if (this.switching) return
    // A picker holds a command's awaited promise; switching sessions must
    // settle it instead of leaving an orphan modal over the new session.
    this.cancelDockModals()
    this.switching = true
    this.setPendingImages([])
    this.editor.setDisabled(true)
    try {
      await this.openSession(sessionId, {
        ...(cwd === undefined ? {} : { cwd }),
      })
    } catch (error) {
      this.pushNotice('error', 'error.resume', { reason: errorMessage(error) })
    } finally {
      this.switching = false
      this.editor.setDisabled(false)
      this.focusChat()
      // The committed session already requested a normal frame; a forced
      // repaint here would flash the whole screen on every switch.
      this.tui.requestRender()
    }
  }

  private requestSessionSwitch(row: SessionRow): Promise<void> {
    return this.switchSession(row.id)
  }

  private async requestNewSession(): Promise<void> {
    // /new inherits the live session's workspace, not the process cwd, so a
    // session resumed from another workspace stays in that workspace.
    const cwd = resolveNewSessionContext({
      entry: 'new',
      currentSessionCwd: this.currentCwd,
      fallbackCwd: this.options.runtime.cwd,
    })
    void this.switchSession(undefined, cwd)
  }

  private async submit(text: string): Promise<void> {
    if (this.quitting || this.switching || !this.started) throw new Error('TUI is busy')
    const images = [...this.pendingImages]
    if (text.startsWith('/')) {
      const handled = await this.commands?.execute(text, new AbortController().signal)
      if (handled === true) {
        // /permission, /preset and /model change what the status bar reports;
        // their domain events may settle after this turn, so refresh once here.
        this.refreshStatus()
        if (images.length > 0) this.pushNotice('info', 'notice.imageKept')
        return
      }
    }
    if (this.quitting) return
    const adapter = this.adapter
    if (adapter === undefined) throw new Error('No live session')
    await adapter.send(text, images)
    if (images.length > 0) {
      // Remove only the snapshot that was sent; an image pasted while admission
      // was in flight belongs to the next message.
      this.setPendingImages(this.pendingImages.filter((image) => !images.includes(image)))
    }
    this.refreshStatus()
    this.tui.requestRender()
  }

  private reportSubmitError(error: unknown): void {
    if (error instanceof ImageUnsupportedError) {
      this.pushNotice('error', 'error.imageUnsupported')
      return
    }
    if (error instanceof ImageAttachmentsUnavailableError) {
      this.pushNotice('error', 'error.imageUnavailable')
      return
    }
    if (error instanceof ImageRejectedError) {
      this.pushNotice('error', 'error.imageRejected', { reason: error.reason })
      return
    }
    this.pushNotice('error', 'error.submit', { reason: errorMessage(error) })
  }

  private setPendingImages(images: PendingImage[]): void {
    this.pendingImages = images
    this.attachmentStrip.setImages(images)
    // Removing the last image hides the focused strip; keep the keyboard on a
    // visible component instead of leaving focus on a zero-row attachment bar.
    if (images.length === 0 && this.attachmentStrip.focused && !this.switching && !this.quitting) {
      this.focusChat()
    }
    this.tui.requestRender()
  }

  private removePendingImageAt(index: number): void {
    if (index < 0 || index >= this.pendingImages.length) return
    const images = [...this.pendingImages]
    images.splice(index, 1)
    this.setPendingImages(images)
  }

  /**
   * Ctrl+V: clipboard files and text remain editor text; an image becomes a
   * pending attachment that is admitted with the next message. When the
   * profile has no attachment store, fall back to pi's temp-file path so the
   * model can still read the image with `read_image`.
   */
  private async pasteFromClipboard(): Promise<void> {
    if (!this.started || this.quitting || this.switching) return
    const generation = ++this.pasteGeneration
    this.pasteAbort?.abort()
    const controller = new AbortController()
    this.pasteAbort = controller
    try {
      const paste = await this.clipboard.read(controller.signal)
      if (generation !== this.pasteGeneration || this.quitting || this.switching) return
      if (paste === null) return
      if (this.activeDockModal !== undefined || !this.editor.editor.focused) return
      if (paste.kind === 'image' && this.options.runtime.attachments !== undefined) {
        if (this.pendingImages.length >= MAX_PENDING_IMAGES) {
          this.pushNotice('warn', 'error.imageLimit', { count: MAX_PENDING_IMAGES })
          return
        }
        const extension = extensionForImageMimeType(paste.image.mediaType) ?? 'png'
        this.imageCounter += 1
        this.setPendingImages([
          ...this.pendingImages,
          {
            data: paste.image.data,
            mediaType: paste.image.mediaType,
            name: `image-${this.imageCounter}.${extension}`,
          },
        ])
        return
      }
      let text: string
      if (paste.kind === 'files') {
        const paths = paste.paths.filter((path) => !hasUnsafePathCharacters(path))
        if (paths.length === 0) throw new Error('clipboard paths contain control characters')
        text = paths.join('\n')
      } else if (paste.kind === 'image') {
        text = await writeClipboardImage(paste.image, this.pasteDirectory)
      } else {
        text = paste.text
      }
      if (
        generation !== this.pasteGeneration ||
        this.quitting ||
        this.switching ||
        this.activeDockModal !== undefined ||
        !this.editor.editor.focused
      )
        return
      this.editor.insertText(text)
      this.tui.requestRender()
    } catch (error) {
      if (!controller.signal.aborted) {
        this.pushNotice('error', 'error.clipboard', { reason: errorMessage(error) })
      }
    } finally {
      if (this.pasteAbort === controller) this.pasteAbort = undefined
    }
  }

  /** Label copy: write pure text through the injectable seam and flash the result. */
  private async copyLabelPayload(payload: LabelCopyPayload): Promise<void> {
    if (payload.text.trim() === '') return
    let result: boolean | string
    try {
      result = await this.clipboardText.write(payload.text)
    } catch {
      result = false
    }
    if (!this.mounted || this.quitting) return
    this.tui.flash(this.i18n.t(result === true ? 'transcript.copy.copied' : 'transcript.copy.failed'))
  }

  private handleGlobalInput(data: string): TuiInputListenerResult | undefined {
    // Global listeners run before pi-tui filters Kitty key-release frames, so a
    // release would otherwise toggle shortcuts a second time.
    if (isKeyRelease(data)) return undefined
    if (!matchesKey(data, 'escape')) this.lastEscapeAt = undefined

    if (
      this.activeDockModal === undefined &&
      this.started &&
      !this.quitting &&
      !this.switching &&
      this.editor.editor.focused &&
      this.pendingImages.length > 0 &&
      matchesKey(data, 'shift+tab')
    ) {
      this.tui.setFocus(this.attachmentStrip)
      this.tui.requestRender()
      return { consume: true }
    }

    if (
      this.activeDockModal === undefined &&
      this.started &&
      this.editor.editor.focused &&
      (matchesKey(data, 'ctrl+v') || (process.platform === 'win32' && matchesKey(data, 'alt+v')))
    ) {
      void this.pasteFromClipboard()
      return { consume: true }
    }

    if (this.activeDockModal !== undefined) {
      if (matchesKey(data, 'ctrl+c')) {
        this.activeDockModal.cancel()
        return { consume: true }
      }
      return undefined
    }

    // Before the initial session is ready, the editor accepts and preserves
    // pre-input, but App-level commands/shortcuts must not run or clear it.
    if (!this.started) return undefined

    if (matchesKey(data, 'escape') && this.started && this.editor.editor.focused) {
      // The first Esc keeps its editor meaning. A second one within the window
      // starts a branch, but only when nothing unsent would be overwritten.
      if (this.editor.text !== '' || this.pendingImages.length > 0) {
        this.lastEscapeAt = undefined
        return undefined
      }
      const now = this.clock()
      const previous = this.lastEscapeAt
      this.lastEscapeAt = now
      if (previous !== undefined && now - previous <= DOUBLE_ESCAPE_MS) {
        this.lastEscapeAt = undefined
        if (!this.canBranch()) {
          this.pushNotice('warn', 'notice.branch.busy')
          return { consume: true }
        }
        this.showBranch()
        return { consume: true }
      }
      return undefined
    }

    if (matchesKey(data, 'ctrl+z')) {
      if (this.quitting || this.switching || this.pendingSubmissions.length === 0) return undefined
      this.undoPending()
      return { consume: true }
    }
    if (matchesKey(data, 'alt+h')) {
      const hidden = this.fileCompletion.toggleHidden()
      this.pushNotice('info', hidden ? 'completion.file.hiddenOn' : 'completion.file.hiddenOff')
      this.tui.requestRender()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+e')) {
      // Keep pi-tui's editor end-of-line when the prompt owns text.
      if (this.editor.text !== '') return undefined
      if (this.transcriptView.toggleLatestSteps()) {
        this.tui.requestRender()
        return { consume: true }
      }
      return undefined
    }
    if (matchesKey(data, 'ctrl+t')) {
      const expanded = !this.transcriptView.isThinkingExpanded
      this.transcriptView.setThinkingExpanded(expanded)
      this.persistViewSetting('thinkingView', expanded)
      this.tui.requestRender()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+o')) {
      const expanded = !this.transcriptView.isToolsExpanded
      this.transcriptView.setToolsExpanded(expanded)
      this.persistViewSetting('toolsView', expanded)
      this.tui.requestRender()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+c')) {
      // A switch/quit in flight owns the session; do not race it with another quit.
      if (this.quitting || this.switching) return { consume: true }
      if (this.isRunning()) {
        try {
          this.adapter?.cancel()
          this.refreshStatus()
        } catch (error) {
          this.pushNotice('error', 'error.interrupt', { reason: errorMessage(error) })
        }
        return { consume: true }
      }
      // Idle: clear a pending draft first, quit only when there is nothing to lose.
      if (this.editor.text !== '') {
        this.editor.clear()
        this.tui.requestRender()
        return { consume: true }
      }
      if (this.pendingImages.length > 0) {
        this.setPendingImages([])
        return { consume: true }
      }
      void this.quit(0)
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+d')) {
      // Leave the key to pi-tui's delete-char whenever the editor owns text or a
      // turn is running; only an idle, empty prompt turns it into an exit.
      if (
        this.isRunning() ||
        this.switching ||
        this.quitting ||
        this.editor.text !== '' ||
        this.pendingImages.length > 0
      )
        return undefined
      void this.quit(0)
      return { consume: true }
    }
    return undefined
  }

  private approvalHost(owner: object): ApprovalHost {
    return {
      approval: (prompt) => this.presentApproval(prompt, owner),
      close: () => this.closeOwnedDockModals(owner),
    }
  }

  private questionHost(owner: object): QuestionHost {
    return {
      question: (prompt) => this.presentQuestion(prompt, owner),
      close: () => this.closeOwnedDockModals(owner),
    }
  }

  private presentApproval(prompt: ApprovalPrompt, owner: object): Promise<ApprovalOutcome> {
    return new Promise<ApprovalOutcome>((resolve) => {
      let done = false
      let entry: ActiveDockModal | undefined
      const finish = (outcome: ApprovalOutcome): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(outcome)
      }
      const modal = new ApprovalModal(prompt, this.i18n, this.theme, finish)
      modal.setMaxRows(() => this.modalMaxRows())
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'approval', owner)
    })
  }

  private presentQuestion(prompt: QuestionPrompt, owner: object): Promise<AskUserQuestionAnswer> {
    return new Promise<AskUserQuestionAnswer>((resolve, reject) => {
      let done = false
      let entry: ActiveDockModal | undefined
      const finish = (answer: AskUserQuestionAnswer): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(answer)
      }
      const cancel = (): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        const error = new Error('ASK_ABORTED')
        error.name = 'AbortError'
        reject(error)
      }
      const modal = new QuestionModal(prompt.request, this.i18n, this.theme, finish, cancel)
      modal.setMaxRows(() => this.modalMaxRows())
      entry = this.openDockModal(modal, cancel, 'question', owner)
    })
  }

  /**
   * One dock, one visible modal. Pickers sit at the bottom, questions above
   * them and approvals on top; finishing the top entry reveals the next one.
   */
  private openDockModal(
    component: Component,
    cancel: () => void,
    kind: DockModalKind,
    owner?: object,
  ): ActiveDockModal {
    this.lastEscapeAt = undefined
    const entry: ActiveDockModal = { component, cancel, kind, ...(owner === undefined ? {} : { owner }) }
    const priority = DOCK_MODAL_PRIORITY[kind]
    // Bottom-to-top: lower kinds first, so the last entry is the visible one.
    const index = this.dockModals.findIndex((candidate) => DOCK_MODAL_PRIORITY[candidate.kind] > priority)
    if (index === -1) this.dockModals.push(entry)
    else this.dockModals.splice(index, 0, entry)
    this.renderDockModal()
    return entry
  }

  private finishDockModal(entry: ActiveDockModal): void {
    const index = this.dockModals.indexOf(entry)
    if (index === -1) return
    this.lastEscapeAt = undefined
    this.dockModals.splice(index, 1)
    this.renderDockModal()
  }

  private renderDockModal(): void {
    const top = this.activeDockModal
    if (top === undefined) {
      this.root.setModal(undefined)
      this.syncEditor()
      // While switching or quitting the editor must stay unfocused; the
      // switch/quit path restores focus once the session is settled.
      if (!this.quitting && !this.switching) this.focusChat()
    } else {
      this.root.setModal(top.component)
      this.syncEditor()
      this.tui.setFocus(top.component)
    }
    this.tui.requestRender(true)
  }

  private syncEditor(): void {
    this.editor.setDisabled(this.quitting || this.switching || this.activeDockModal !== undefined)
  }

  private closeOwnedDockModals(owner: object): void {
    for (const entry of [...this.dockModals].reverse()) {
      if (entry.owner === owner) entry.cancel()
    }
  }

  private cancelDockModals(): void {
    for (const entry of [...this.dockModals].reverse()) entry.cancel()
    // A modal that already settled must not keep the dock open.
    if (this.dockModals.length > 0) {
      this.dockModals = []
      this.renderDockModal()
    }
  }

  /**
   * Replace the view-only pending rows from the adapter projection. New rows
   * are pinned to the current fold point so later streamed output cannot push
   * them above the events that existed when they were submitted.
   */
  private syncPending(next: readonly PendingSubmission[]): void {
    const ids = new Set(next.map((pending) => String(pending.messageId)))
    for (const id of [...this.pendingEntries.keys()]) {
      if (!ids.has(id)) this.pendingEntries.delete(id)
    }
    for (const pending of next) {
      const id = String(pending.messageId)
      if (this.pendingEntries.has(id)) continue
      this.localSeq += 1
      const entry: TranscriptEntry = {
        kind: 'user',
        key: `pending:${id}`,
        seq: -this.localSeq,
        text: pending.text,
        time: pending.time,
        ...(pending.images.length === 0 ? {} : { images: pending.images }),
        pending: { mode: pending.mode },
      }
      this.pendingEntries.set(id, {
        entry,
        afterSeq: this.transcriptState?.lastSeq ?? 0,
      })
    }
    this.pendingSubmissions = [...next]
    this.mergedState = undefined
    this.refreshTranscript()
  }

  /** Ctrl+Z: remove the newest message DSH still holds in the inbox. */
  private undoPending(): void {
    const adapter = this.adapter
    const latest = this.pendingSubmissions.at(-1)
    if (adapter === undefined || latest === undefined) return
    try {
      if (!adapter.removePending(latest.messageId)) {
        this.pushNotice('warn', 'notice.interjection.gone')
      }
    } catch (error) {
      this.pushNotice('error', 'error.interjection.undo', { reason: errorMessage(error) })
    }
    this.tui.requestRender()
  }

  private refreshTranscript(): void {
    if (this.quitting) return
    const state = this.transcriptState
    if (state === undefined) return
    if (this.mergedState === undefined) {
      const locals = [...this.localEntries, ...this.pendingEntries.values()].sort((a, b) => a.afterSeq - b.afterSeq)
      const entries = mergeLocalEntries(state.entries, locals)
      if (locals.length > 0 && state.turnCount > 0) {
        const turnIndexByKey = new Map(state.turnIndexByKey)
        const turnAt = state.entries
          .map((entry) => ({ seq: entry.seq, turn: state.turnIndexByKey.get(entry.key) }))
          .filter((item): item is { seq: number; turn: number } => item.turn !== undefined)
          .sort((a, b) => a.seq - b.seq)
        for (const local of locals) {
          // A pending row is not part of the durable turn; assigning it would
          // make /tree group an unsent prompt under the previous turn.
          if (local.entry.key.startsWith('pending:')) continue
          if (turnIndexByKey.has(local.entry.key)) continue
          let turn: number | undefined
          for (const candidate of turnAt) {
            if (candidate.seq > local.afterSeq) break
            turn = candidate.turn
          }
          if (turn !== undefined) turnIndexByKey.set(local.entry.key, turn)
        }
        this.mergedState = { ...state, entries, turnIndexByKey }
      } else {
        this.mergedState = { ...state, entries }
      }
    }
    this.transcriptView.setState(this.mergedState, this.draft)
    this.syncSpinnerTimer()
    this.tui.requestRender()
  }

  private refreshStatus(): void {
    if (this.quitting) return
    const snapshot = this.statusSnapshot
    this.workingLabel.setIndicator(
      snapshot?.compacting === true
        ? 'compacting'
        : snapshot?.phase === 'running' || snapshot?.phase === 'cancelling'
          ? 'working'
          : snapshot?.interrupted === true
            ? 'interrupted'
            : 'idle',
    )
    this.syncSpinnerTimer()
    this.statusBar.setData(this.statusData())
    this.tui.requestRender()
    if (snapshot?.phase === 'running') this.startStatusTimer()
    else this.stopStatusTimer()
  }

  /** React to any observed session transition: counts now, subagents debounced. */
  private onSessionStatusChange(): void {
    if (this.quitting || this.dockGroupsStopped) return
    this.recomputeDockGroups()
    if (this.options.runtime.subagents !== undefined) this.scheduleDockGroupsRefresh()
  }

  /**
   * Rebuild the groups from the live store and the cached roster. The job
   * roster is a cheap synchronous snapshot, so it is re-read here; the
   * subagent catalog is only re-read by the debounced async path.
   */
  private recomputeDockGroups(): void {
    if (this.quitting) return
    const status = this.options.runtime.sessionStatus
    const adapter = this.adapter
    const subagents =
      adapter !== undefined && this.dockSubagentsSessionId === adapter.sessionId ? this.dockSubagents : undefined
    const jobService = this.options.runtime.jobs
    let jobs: readonly JobLike[] | undefined
    if (adapter !== undefined && jobService !== undefined) {
      try {
        // Foreground bash calls are registered and removed by DSH around the
        // tool call; only results that name the job id are real background jobs.
        jobs = jobService.list(adapter.sessionId).filter((job) => adapter.isJobVisible(job.id))
      } catch {
        // A broken job roster hides the group instead of showing a stale count.
        jobs = undefined
      }
    }
    this.dockGroups = buildDockGroups({
      ...(status === undefined ? {} : { sessions: status.topLevelSessions() }),
      ...(adapter === undefined ? {} : { currentSessionId: adapter.sessionId }),
      ...(subagents === undefined ? {} : { subagents }),
      ...(jobs === undefined ? {} : { jobs }),
      ...(status === undefined ? {} : { status }),
    })
    this.publishDockGroups()
  }

  private publishDockGroups(): void {
    if (this.quitting) return
    this.statusBar.setData(this.statusData())
    this.tui.requestRender()
  }

  /**
   * Coalesce a burst of status transitions into one subagent catalog read. The
   * generation is bumped on every schedule and on session switch, so a slow
   * response cannot overwrite a newer session's counts.
   */
  private scheduleDockGroupsRefresh(delayMs = DOCK_GROUPS_DEBOUNCE_MS): void {
    if (this.quitting || this.dockGroupsStopped) return
    const generation = ++this.dockGroupsGeneration
    if (this.dockGroupsTimer !== undefined) clearTimeout(this.dockGroupsTimer)
    const timer = setTimeout(() => {
      this.dockGroupsTimer = undefined
      void this.refreshDockSubagents(generation)
    }, delayMs)
    timer.unref?.()
    this.dockGroupsTimer = timer
  }

  private async refreshDockSubagents(generation: number): Promise<void> {
    if (this.quitting || this.dockGroupsStopped) return
    const adapter = this.adapter
    const service = this.options.runtime.subagents
    if (adapter === undefined || service === undefined) {
      this.dockSubagents = undefined
      this.dockSubagentsSessionId = adapter?.sessionId
      this.recomputeDockGroups()
      return
    }
    const sessionId = adapter.sessionId
    this.dockGroupsAbort?.abort()
    const abort = new AbortController()
    this.dockGroupsAbort = abort
    let rows: readonly SubagentSummary[] | undefined
    try {
      rows = await service.listDescendants(sessionId, abort.signal)
    } catch {
      // A failed catalog read hides the group instead of showing a stale count.
      rows = undefined
    }
    if (this.quitting || this.dockGroupsStopped || generation !== this.dockGroupsGeneration) return
    if (this.adapter?.sessionId !== sessionId) return
    this.dockGroupsAbort = undefined
    this.dockSubagents = rows
    this.dockSubagentsSessionId = sessionId
    this.recomputeDockGroups()
  }

  /**
   * Drop the previous session's roster and start a fresh catalog read.
   */
  private restartDockGroups(): void {
    if (this.quitting || this.dockGroupsStopped) return
    this.dockGroupsGeneration += 1
    if (this.dockGroupsTimer !== undefined) {
      clearTimeout(this.dockGroupsTimer)
      this.dockGroupsTimer = undefined
    }
    this.dockGroupsAbort?.abort()
    this.dockGroupsAbort = undefined
    this.dockSubagents = undefined
    this.dockSubagentsSessionId = undefined
    this.recomputeDockGroups()
    this.subscribeDockJobs()
    if (this.options.runtime.subagents !== undefined) this.scheduleDockGroupsRefresh(0)
  }

  /**
   * Keep the dock's live job count current. Job starts and settlements do not
   * necessarily move the turn status, so the status store alone would leave a
   * stale yellow dot. Only lifecycle events recompute; `output` and `progress`
   * chatter is ignored because the count does not depend on it. A missing
   * stream or a broken subscription degrades to the turn-driven path.
   */
  private subscribeDockJobs(): void {
    this.unsubscribeDockJobs()
    const adapter = this.adapter
    if (adapter === undefined) return
    try {
      const events = this.options.runtime.jobs?.events
      if (events === undefined) return
      this.removeJobEventListener = events.subscribe({ owner: adapter.sessionId }, (event) => {
        if (this.quitting || this.dockGroupsStopped) return
        if (
          event.type === 'registered' ||
          event.type === 'stopping' ||
          event.type === 'settled' ||
          event.type === 'removed'
        ) {
          this.recomputeDockGroups()
        }
      })
    } catch {
      this.removeJobEventListener = undefined
    }
  }

  private unsubscribeDockJobs(): void {
    const remove = this.removeJobEventListener
    this.removeJobEventListener = undefined
    if (remove === undefined) return
    try {
      remove()
    } catch {
      // A disposed service may already have dropped the listener.
    }
  }

  private stopDockGroups(): void {
    if (this.dockGroupsStopped) return
    this.dockGroupsStopped = true
    this.dockGroupsGeneration += 1
    this.unsubscribeDockJobs()
    if (this.dockGroupsTimer !== undefined) {
      clearTimeout(this.dockGroupsTimer)
      this.dockGroupsTimer = undefined
    }
    this.dockGroupsAbort?.abort()
    this.dockGroupsAbort = undefined
    this.removeSessionStatusListener?.()
    this.removeProviderListener?.()
    this.removeProviderListener = undefined
    this.providerListReload = undefined
  }

  private onProviderHostEvent(_event: 'credentials' | 'authorization' | 'settings' | 'llm'): void {
    this.modelCatalog?.invalidate()
    this.providerListReload?.()
    if (this.mounted && !this.quitting) {
      this.refreshStatus()
      this.tui.requestRender()
    }
  }

  /**
   * Assemble the dock status from the live session. Services are read here, not
   * in the renderer: the status bar stays a pure component. Missing values are
   * omitted so it can show its own placeholder instead of inventing one.
   */
  private statusData(): StatusBarData {
    const agent = this.viewAdapter()?.agent
    const selection = agent === undefined ? undefined : currentSelection(agent)
    // A session records an effort only when one was pinned. Otherwise the
    // adapter applies its own default, resolved for display but never saved.
    const defaults = attempt(() => this.options.runtime.agentDefaultModel?.currentSelection())
    const effort =
      selection?.reasoningEffort ??
      (this.staging?.viewSwapped === true ? undefined : this.effectiveEffort) ??
      defaults?.reasoningEffort
    const sessionName = this.transcriptState?.title
    // Optional services: a deployment without permission presets or a preset
    // registry still renders, with `--` in the affected field.
    const permission =
      agent === undefined ? undefined : attempt(() => this.options.runtime.permissionPresets?.current(agent.session))
    const preset =
      agent === undefined ? undefined : attempt(() => this.options.runtime.agentPresets?.composedPreset?.(agent.ctx))
    return {
      workspace: this.dockWorkspace(),
      ...(effort === undefined ? {} : { effort }),
      ...(sessionName === undefined ? {} : { sessionName }),
      ...(this.gitBranch === undefined ? {} : { gitBranch: this.gitBranch }),
      ...(permission === undefined ? {} : { permission }),
      ...(preset === undefined ? {} : { preset }),
      ...(this.dockGroups === undefined ? {} : { groups: this.dockGroups }),
      ...(this.statusSnapshot === undefined ? {} : { snapshot: this.statusSnapshot }),
    }
  }

  /** Start/stop the 80 ms repaint loop that advances spinners. */
  private syncSpinnerTimer(): void {
    if (this.quitting) {
      this.stopSpinnerTimer()
      return
    }
    const active = this.transcriptView.needsAnimationTick || this.workingLabel.needsAnimationTick
    if (active && this.spinnerTimer === undefined) {
      this.spinnerTimer = setInterval(() => {
        if (this.quitting) {
          this.stopSpinnerTimer()
          return
        }
        this.tui.requestRender()
      }, SPINNER_FRAME_MS)
      this.spinnerTimer.unref?.()
    } else if (!active && this.spinnerTimer !== undefined) {
      clearInterval(this.spinnerTimer)
      this.spinnerTimer = undefined
    }
  }

  private stopSpinnerTimer(): void {
    if (this.spinnerTimer !== undefined) {
      clearInterval(this.spinnerTimer)
      this.spinnerTimer = undefined
    }
  }

  private startStatusTimer(): void {
    if (this.statusTimer !== undefined) return
    this.statusTimer = setInterval(() => {
      const adapter = this.viewAdapter()
      if (adapter === undefined) return
      this.statusSnapshot = adapter.currentStatus
      this.statusBar.setData(this.statusData())
      this.tui.requestRender()
    }, 1_000)
    this.statusTimer.unref?.()
  }

  private stopStatusTimer(): void {
    if (this.statusTimer === undefined) return
    clearInterval(this.statusTimer)
    this.statusTimer = undefined
  }

  private isRunning(): boolean {
    const adapter = this.viewAdapter()
    const runtimeStatus = this.staging?.viewSwapped === true ? undefined : this.options.runtime.agent?.status
    return (
      this.statusSnapshot?.phase === 'running' ||
      this.statusSnapshot?.phase === 'cancelling' ||
      adapter?.currentStatus.phase === 'running' ||
      adapter?.currentStatus.phase === 'cancelling' ||
      runtimeStatus === 'running'
    )
  }

  /**
   * Resolve the adapter default effort for the live model and keep it for the
   * status bar. This is display state only: the global default stays unset
   * until the user picks a model+effort in `/model`.
   */
  private resolveEffectiveEffort(): void {
    const agent = this.adapter?.agent
    const selection = agent === undefined ? undefined : currentSelection(agent)
    if (selection?.reasoningEffort !== undefined) {
      this.effectiveEffort = undefined
      this.effectiveEffortKey = undefined
      return
    }
    const provider = selection?.provider
    const model = selection?.model
    const llm = this.options.runtime.llm
    if (provider === undefined || model === undefined || llm === undefined) {
      this.effectiveEffort = undefined
      this.effectiveEffortKey = undefined
      return
    }
    const key = `${provider}\u0000${model}`
    if (this.effectiveEffortKey === key) return
    this.effectiveEffortKey = key
    this.effectiveEffort = undefined
    void llm
      .resolveModelInfo(provider, model)
      .then((info) => {
        if (this.effectiveEffortKey !== key) return
        this.effectiveEffort = info.reasoning?.defaultEffort
        this.refreshStatus()
      })
      .catch(() => {
        if (this.effectiveEffortKey === key) this.effectiveEffort = undefined
      })
  }

  /** Complete default route, or undefined when the deployment names none. */
  private defaultModelSelection(): ModelSelectionChoice | undefined {
    const global = attempt(() => this.options.runtime.agentDefaultModel?.currentSelection())
    if (global?.provider === undefined || global.model === undefined) return undefined
    return {
      provider: global.provider,
      model: global.model,
      ...(global.reasoningEffort === undefined ? {} : { reasoningEffort: global.reasoningEffort }),
    }
  }

  private focusChat(): void {
    this.tui.setFocus(this.editor.editor)
    this.tui.requestRender()
  }

  /**
   * Render a command's picker in the dock. The command awaits the chosen id;
   * Esc, ctrl+c on the modal and session teardown all resolve undefined.
   */
  private choose(request: CommandChoice): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve) => {
      let done = false
      let entry: ActiveDockModal | undefined
      const finish = (id: string | undefined): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(id)
      }
      const modal = new ChoiceModal(
        this.i18n,
        this.theme,
        request.title,
        request.items.map((item) => ({
          id: item.id,
          label: item.label,
          ...(item.description === undefined ? {} : { description: item.description }),
          ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
          ...(item.active === undefined ? {} : { active: item.active }),
          ...(item.default === undefined ? {} : { default: item.default }),
        })),
        request.hint,
        (item) => finish(item.id),
        () => finish(undefined),
        {
          maxVisible: () => this.dockWindowSize(),
          maxRows: () => this.modalMaxRows(),
          ...(request.emptyText === undefined ? {} : { emptyText: request.emptyText }),
          ...(request.initialId === undefined ? {} : { initialId: request.initialId }),
          ...(request.searchable === undefined ? {} : { searchable: request.searchable }),
          ...(request.onDefault === undefined
            ? {}
            : {
                onDefault: (item) => {
                  const accepted = request.onDefault?.(item.id) ?? false
                  this.tui.requestRender(true)
                  return accepted
                },
              }),
        },
      )
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    })
  }

  private async showModel(): Promise<void> {
    await this.openModelPicker()
  }

  /**
   * Dock model picker. `provider` narrows the catalog to one provider (used by
   * `/provider`); `backOnCancel` turns Esc into `'back'` so the caller can
   * reopen the provider list instead of closing the whole flow.
   */
  private openModelPicker(
    options: { provider?: string; backOnCancel?: boolean } = {},
  ): Promise<'applied' | 'back' | 'cancelled'> {
    return new Promise((resolve) => {
      const llm = this.options.runtime.llm
      if (llm === undefined) {
        this.pushNotice('warn', 'error.modelCatalog')
        resolve('cancelled')
        return
      }
      // Built on first use for the same late-init reason as the session browser.
      this.modelCatalog ??= new ModelCatalog({ llm, now: this.clock })
      const catalog = this.modelCatalog
      const adapter = this.adapter
      if (adapter === undefined) {
        resolve('cancelled')
        return
      }
      let done = false
      let entry: ActiveDockModal | undefined
      const settle = (outcome: 'applied' | 'back' | 'cancelled'): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(outcome)
      }
      const finish = (choice: ModelChoice, selection: ModelSelectionChoice): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        try {
          applyModelSelection(adapter.agent, selection)
          adapter.modelChanged(choice.model, this.isRunning())
          this.resolveEffectiveEffort()
          this.refreshStatus()
          // Choosing model+effort is the explicit default-setting action; the
          // store stays empty until the user does this once.
          this.persistDefaultSelection(selection)
        } catch (error) {
          this.pushNotice('error', 'modal.model.applyFailed', { reason: errorMessage(error) })
        }
        resolve('applied')
      }
      const cancel = (): void => settle(options.backOnCancel === true ? 'back' : 'cancelled')
      const current = currentSelection(adapter.agent)
      // No default until the user has picked model+effort at least once.
      const global = this.defaultModelSelection()
      const defaultSelection = global?.reasoningEffort === undefined ? undefined : global
      const modal = new ModelModal({
        rows: [],
        ...(current === undefined ? {} : { current }),
        ...(defaultSelection === undefined ? {} : { defaultSelection }),
        i18n: this.i18n,
        theme: this.theme,
        available: true,
        maxVisible: () => this.dockWindowSize(),
        onApply: finish,
        onCancel: cancel,
        ...(options.backOnCancel === true ? { onEffortCancel: () => settle('back') } : {}),
      })
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
      void catalog
        .list()
        .then((rows) => {
          if (done || this.quitting) return
          const visible =
            options.provider === undefined ? rows : rows.filter((row) => row.provider === options.provider)
          modal.setRows(visible)
          this.tui.requestRender()
        })
        .catch((error: unknown) => {
          if (done || this.quitting) return
          modal.setError(this.i18n.t('error.modelCatalog'))
          this.pushNotice('warn', 'error.modelCatalog', { reason: errorMessage(error) })
          this.tui.requestRender()
        })
    })
  }

  /** `/provider`: provider management list when a host is wired, else legacy picker. */
  private async showProvider(): Promise<void> {
    const host = this.options.runtime.providerAdmin
    if (host === undefined) {
      await this.showProviderLegacy()
      return
    }
    while (!this.quitting && !this.switching) {
      const snapshot = await this.describeProviderHost(host)
      if (snapshot === undefined) return
      const selected = await this.pickProviderRoute(host, snapshot)
      if (selected === undefined) return
      if (selected === PROVIDER_ADD_ID) {
        await this.runAddProvider(host)
        continue
      }
      const route = snapshot.routes.find((candidate) => candidate.route === selected)
      if (route === undefined) {
        this.pushNotice('warn', 'provider.routeGone')
        continue
      }
      const action = await this.chooseProviderAction(host, snapshot, route)
      if (action === undefined) continue
      if (action === 'chooseModel') {
        const outcome = await this.openModelPicker({ provider: route.route, backOnCancel: true })
        if (outcome === 'applied') return
        continue
      }
      await this.runProviderAction(host, snapshot, route, action)
    }
  }

  private providerDescribeContext(): {
    currentRoute?: string
    defaultRoute?: string
  } {
    const agent = this.adapter?.agent
    const current = agent === undefined ? undefined : currentSelection(agent)
    const fallback = this.defaultModelSelection()
    return {
      ...(current?.provider === undefined ? {} : { currentRoute: current.provider }),
      ...(fallback?.provider === undefined ? {} : { defaultRoute: fallback.provider }),
    }
  }

  private async describeProviderHost(host: ProviderAdminHost): Promise<ProviderSnapshot | undefined> {
    try {
      return await host.describe(this.providerDescribeContext())
    } catch (error) {
      this.pushNotice('warn', 'error.providerSnapshot', {
        reason: redactSecretText(errorMessage(error)),
      })
      return undefined
    }
  }

  private pickProviderRoute(host: ProviderAdminHost, snapshot: ProviderSnapshot): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve) => {
      let done = false
      let entry: ActiveDockModal | undefined
      let generation = 0
      let reloadTimer: NodeJS.Timeout | undefined
      const reload = (): void => {
        if (done || reloadTimer !== undefined) return
        reloadTimer = setTimeout(() => {
          reloadTimer = undefined
          if (done) return
          const current = ++generation
          void host
            .describe(this.providerDescribeContext())
            .then((next) => {
              if (done || this.quitting || current !== generation) return
              modal.setSnapshot(next)
              this.tui.requestRender()
            })
            .catch(() => {})
        }, 0)
        reloadTimer.unref?.()
      }
      const finish = (id: string | undefined): void => {
        if (done) return
        done = true
        generation += 1
        if (reloadTimer !== undefined) {
          clearTimeout(reloadTimer)
          reloadTimer = undefined
        }
        if (this.providerListReload === reload) this.providerListReload = undefined
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(id)
      }
      const modal = new ProviderModal({
        i18n: this.i18n,
        theme: this.theme,
        snapshot,
        maxVisible: () => this.dockWindowSize(),
        maxRows: () => this.modalMaxRows(),
        onSelect: (id) => finish(id),
        onCancel: () => finish(undefined),
      })
      this.providerListReload = reload
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    })
  }

  private async chooseProviderAction(
    _host: ProviderAdminHost,
    snapshot: ProviderSnapshot,
    route: ProviderRouteView,
  ): Promise<string | undefined> {
    const items: CommandChoiceItem[] = []
    if (route.active && snapshot.capabilities.llm) {
      items.push({
        id: 'chooseModel',
        label: this.i18n.t('provider.action.chooseModel'),
        description: this.i18n.t('provider.action.chooseModelDescription'),
      })
    }
    const canManage = snapshot.writable && snapshot.capabilities.settings && snapshot.capabilities.credentials
    const edits = editMenuItems(route)
    if (edits.length > 0) {
      items.push({
        id: 'edit',
        label: this.i18n.t('provider.action.edit'),
        description: canManage
          ? this.i18n.t('provider.action.editDescription')
          : this.i18n.t('provider.action.readOnly'),
        ...(canManage ? {} : { disabled: true }),
      })
    }
    const flow = snapshot.flows.find((candidate) => candidate.route === route.route)
    if (flow !== undefined) {
      if (flow.inFlight) {
        items.push({
          id: 'cancelAuth',
          label: this.i18n.t('provider.action.cancelAuth'),
          description: this.i18n.t('provider.action.cancelAuthDescription'),
        })
      } else {
        items.push({
          id: 'login',
          label: this.i18n.t(flow.configured ? 'provider.action.loginAgain' : 'provider.action.login'),
          description: snapshot.capabilities.authorization
            ? this.i18n.t('provider.action.loginDescription')
            : this.i18n.t('provider.action.authorizationUnavailable'),
          ...(snapshot.capabilities.authorization ? {} : { disabled: true }),
        })
      }
      if (flow.configured) {
        items.push({
          id: 'logout',
          label: this.i18n.t('provider.action.logout'),
          description: snapshot.capabilities.credentials
            ? this.i18n.t('provider.action.logoutDescription')
            : this.i18n.t('provider.action.credentialsUnavailable'),
          ...(snapshot.capabilities.credentials ? {} : { disabled: true }),
        })
      }
    }
    if (snapshot.account !== undefined && route.account === true) {
      if (snapshot.account.status === 'credential-stored') {
        items.push({
          id: 'deepseekLogout',
          label: this.i18n.t('provider.action.deepseekLogout'),
          description: this.i18n.t('provider.action.deepseekLogoutDescription'),
        })
      } else {
        items.push({
          id: 'deepseekLogin',
          label: this.i18n.t('provider.action.deepseekLogin'),
          description: this.i18n.t('provider.action.deepseekLoginDescription'),
        })
      }
    }
    if (items.length === 0) {
      this.pushNotice('warn', 'provider.action.empty')
      return undefined
    }
    const initial = items.find((item) => item.disabled !== true)?.id
    return this.choose({
      title: this.i18n.t('provider.action.title', { route: this.safeExternalText(route.route) }),
      hint: this.i18n.t('provider.action.hint'),
      items,
      ...(initial === undefined ? {} : { initialId: initial }),
      searchable: false,
    })
  }

  private async runProviderAction(
    host: ProviderAdminHost,
    snapshot: ProviderSnapshot,
    route: ProviderRouteView,
    action: string,
  ): Promise<void> {
    switch (action) {
      case 'edit':
        await this.runEditProvider(host, route)
        return
      case 'cancelAuth': {
        const flow = snapshot.flows.find((candidate) => candidate.route === route.route)
        if (flow === undefined) return
        void cancelAuthorizationSafely(host, flow.key)
        this.modelCatalog?.invalidate()
        return
      }
      case 'login':
        await this.runProviderLogin(host, route)
        return
      case 'logout': {
        const flow = snapshot.flows.find((candidate) => candidate.route === route.route)
        if (flow === undefined) return
        await this.runProviderLogout(host, flow)
        return
      }
      case 'deepseekLogin':
        this.pushNotice('info', 'provider.login.deepseekGuide')
        return
      case 'deepseekLogout':
        await this.runDeepSeekLogout(host)
        return
    }
  }

  private async runAddProvider(host: ProviderAdminHost): Promise<void> {
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    const wizard = new ProviderWizard(snapshot)
    const state = await this.promptWizardSteps(wizard, host)
    if (state === 'start-auth') {
      await this.showLogin()
      return
    }
    if (state !== 'ready') return
    const result = await wizard.apply(host)
    this.reportWizardApply(result)
  }

  private reportWizardApply(
    result:
      | ProviderApplyResult
      | ProviderEditApplyResult
      | {
          readonly kind: 'noop'
          readonly warnings: readonly {
            readonly key: string
            readonly params?: Readonly<Record<string, string | number>>
          }[]
        },
    successKey = 'notice.provider.added',
    routeFallback?: string,
  ): void {
    if (result.kind === 'applied') {
      this.modelCatalog?.invalidate()
      this.refreshStatus()
      const route = ('route' in result ? result.route : undefined) ?? routeFallback
      this.pushNotice('info', successKey, { route: route ?? '--' })
      for (const warning of result.warnings) this.pushNotice('warn', warning.key, warning.params)
    } else if (result.kind === 'conflict') {
      this.pushNotice('warn', 'provider.error.conflict')
      for (const warning of result.warnings) this.pushNotice('warn', warning.key, warning.params)
    } else if (result.kind === 'noop') {
      for (const warning of result.warnings) this.pushNotice('warn', warning.key, warning.params)
    } else {
      this.pushNotice(result.kind === 'unavailable' ? 'warn' : 'error', result.error.key, result.error.params)
      for (const warning of result.warnings) this.pushNotice('warn', warning.key, warning.params)
    }
    this.tui.requestRender()
  }

  private safeExternalText(value: string): string {
    return sanitizeLine(redactSecretText(value))
  }

  private wizardText(key: string, params?: Readonly<Record<string, string | number>>): string {
    return this.safeExternalText(this.i18n.t(key, params))
  }

  private async promptWizardSteps(
    wizard: {
      prompt(host: ProviderAdminHost): Promise<WizardPrompt | undefined>
      submit(answer: string | readonly string[]): WizardSubmitResult
      discover(host: ProviderAdminHost, signal?: AbortSignal): Promise<WizardSubmitResult>
      cancel?(): void
      readonly canApply: boolean
    },
    host: ProviderAdminHost,
  ): Promise<'ready' | 'cancelled' | 'start-auth'> {
    const cancelled = (): 'cancelled' => {
      wizard.cancel?.()
      return 'cancelled'
    }
    while (true) {
      if (this.quitting || this.switching) return cancelled()
      const prompt = await wizard.prompt(host)
      if (prompt === undefined) return wizard.canApply ? 'ready' : cancelled()
      if (prompt.kind === 'start-auth') return 'start-auth'
      if (prompt.kind === 'review') {
        const confirmed = await this.confirmWizardReview(prompt)
        if (!confirmed) return cancelled()
        const result = wizard.submit('confirm')
        if (!result.ok) {
          this.pushNotice('warn', result.error.key, result.error.params)
          continue
        }
        return wizard.canApply ? 'ready' : cancelled()
      }
      if (prompt.kind === 'discover') {
        const controller = new AbortController()
        let entry: ActiveDockModal | undefined
        let finished = false
        const finish = (): void => {
          if (finished) return
          finished = true
          clearTimeout(timeout)
          if (entry !== undefined) this.finishDockModal(entry)
        }
        const timeout = setTimeout(() => controller.abort(), this.options.providerDiscoveryTimeoutMs ?? 15_000)
        timeout.unref?.()
        const cancelModal = new ChoiceModal(
          this.i18n,
          this.theme,
          this.wizardText(prompt.titleKey),
          [{ id: 'cancel', label: this.i18n.t('provider.wizard.discovery.cancel') }],
          prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
          () => controller.abort(),
          () => controller.abort(),
          { searchable: false, maxVisible: () => 1, maxRows: () => this.modalMaxRows() },
        )
        entry = this.openDockModal(cancelModal, () => controller.abort(), 'picker')
        const result = await wizard.discover(host, controller.signal)
        finish()
        if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
        continue
      }
      if (prompt.kind === 'choice') {
        const chosen = await this.choose({
          title: this.wizardText(prompt.titleKey),
          hint: prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
          items: prompt.items.map((item) => ({
            id: item.id,
            label: this.wizardText(item.labelKey, item.labelParams),
            ...(item.descriptionKey === undefined
              ? {}
              : { description: this.wizardText(item.descriptionKey, item.descriptionParams) }),
            ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
            ...(item.active === undefined ? {} : { active: item.active }),
          })),
          emptyText: this.i18n.t('provider.wizard.choice.empty'),
          ...(prompt.initialId === undefined ? {} : { initialId: prompt.initialId }),
          ...(prompt.searchable === undefined ? {} : { searchable: prompt.searchable }),
        })
        if (chosen === undefined) return cancelled()
        const result = wizard.submit(chosen)
        if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
        continue
      }
      if (prompt.kind === 'text') {
        const value = await this.askTextValue({
          title: this.wizardText(prompt.titleKey),
          hint: prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
          ...(prompt.initialValue === undefined ? {} : { value: prompt.initialValue }),
          ...(prompt.placeholderKey === undefined ? {} : { placeholder: this.wizardText(prompt.placeholderKey) }),
          ...(prompt.allowEmpty === true ? { allowEmpty: true } : {}),
        })
        if (value === undefined) return cancelled()
        const result = wizard.submit(value)
        if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
        continue
      }
      if (prompt.kind === 'secret') {
        const value = await this.askSecret({
          title: this.wizardText(prompt.titleKey),
          hint: prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
          ...(prompt.placeholderKey === undefined ? {} : { placeholder: this.wizardText(prompt.placeholderKey) }),
        })
        if (value === undefined) return cancelled()
        const result = wizard.submit(value)
        if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
        continue
      }
      if (prompt.kind === 'multiSelect') {
        const selected = await this.askMultiSelect({
          title: this.wizardText(prompt.titleKey),
          hint: prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
          items: prompt.items.map((item) => ({
            id: item.id,
            label: this.wizardText(item.labelKey, item.labelParams),
            ...(item.descriptionKey === undefined
              ? {}
              : { description: this.wizardText(item.descriptionKey, item.descriptionParams) }),
          })),
          selected: prompt.selected,
        })
        if (selected === undefined) return cancelled()
        const result = wizard.submit(selected)
        if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
      }
    }
  }

  private confirmWizardReview(prompt: Extract<WizardPrompt, { kind: 'review' }>): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let done = false
      let entry: ActiveDockModal | undefined
      const finish = (confirmed: boolean): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(confirmed)
      }
      const modal = new ProviderReviewModal({
        title: this.wizardText(prompt.titleKey),
        hint: this.i18n.t('provider.wizard.review.hint'),
        lines: prompt.lines.map((line) => ({
          label: this.wizardText(line.labelKey),
          value: line.valueKey !== undefined ? this.wizardText(line.valueKey, line.valueParams) : (line.value ?? ''),
          ...(line.muted === true ? { muted: true } : {}),
        })),
        warnings: prompt.warnings.map((warning) => this.wizardText(warning.key, warning.params)),
        i18n: this.i18n,
        theme: this.theme,
        maxRows: () => this.modalMaxRows(),
        onConfirm: () => finish(true),
        onCancel: () => finish(false),
      })
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    })
  }

  private askSecret(options: { title: string; hint: string; placeholder?: string }): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve) => {
      let entry: ActiveDockModal | undefined
      let done = false
      const finish = (value: string | undefined): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(value)
      }
      const modal = new SecretPromptModal({
        title: options.title,
        hint: options.hint,
        ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
        i18n: this.i18n,
        theme: this.theme,
        maxRows: () => this.modalMaxRows(),
        onSubmit: (value) => finish(value),
        onCancel: () => finish(undefined),
      })
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    })
  }

  private askMultiSelect(options: {
    title: string
    hint: string
    items: readonly { id: string; label: string; description?: string }[]
    selected?: readonly string[]
  }): Promise<readonly string[] | undefined> {
    return new Promise<readonly string[] | undefined>((resolve) => {
      let entry: ActiveDockModal | undefined
      let done = false
      const finish = (value: readonly string[] | undefined): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(value)
      }
      const modal = new MultiSelectModal({
        title: options.title,
        hint: options.hint,
        items: options.items,
        ...(options.selected === undefined ? {} : { selected: options.selected }),
        i18n: this.i18n,
        theme: this.theme,
        maxVisible: () => this.dockWindowSize(),
        maxRows: () => this.modalMaxRows(),
        onConfirm: (ids) => finish(ids),
        onCancel: () => finish(undefined),
      })
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    })
  }

  private async showLogin(): Promise<void> {
    const host = this.options.runtime.providerAdmin
    if (host === undefined) {
      this.pushNotice('warn', 'command.provider.unavailable')
      return
    }
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    await this.showLoginPicker(host, snapshot)
  }

  private async showLogout(): Promise<void> {
    const host = this.options.runtime.providerAdmin
    if (host === undefined) {
      this.pushNotice('warn', 'command.provider.unavailable')
      return
    }
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    const items: CommandChoiceItem[] = []
    for (const flow of snapshot.flows) {
      if (flow.account === true) continue
      if (!flow.configured && !flow.inFlight) continue
      items.push({
        id: `flow:${flow.key}`,
        label: this.safeExternalText(flow.label),
        description: [
          ...(flow.route === undefined ? [] : [this.safeExternalText(flow.route)]),
          this.i18n.t('provider.logout.description'),
        ].join(' · '),
      })
    }
    const accountFlow = snapshot.flows.find((flow) => flow.account === true)
    if (snapshot.account?.status === 'credential-stored' || accountFlow?.configured === true) {
      items.push({
        id: '__deepseek_account__',
        label: this.i18n.t('provider.login.deepseekItem'),
        description: this.i18n.t('provider.logout.description'),
      })
    }
    if (items.length === 0) {
      this.pushNotice('info', 'provider.logout.empty')
      return
    }
    const selected = await this.choose({
      title: this.i18n.t('provider.logout.title'),
      hint: this.i18n.t('provider.logout.hint'),
      items,
      searchable: false,
    })
    if (selected === undefined) return
    if (selected === '__deepseek_account__') {
      await this.runDeepSeekLogout(host)
      return
    }
    const key = selected.slice('flow:'.length)
    const flow = snapshot.flows.find((candidate) => candidate.key === key)
    if (flow === undefined) return
    await this.logoutFlow(host, flow)
  }

  private async showLoginPicker(host: ProviderAdminHost, snapshot: ProviderSnapshot): Promise<void> {
    const accountFlow = snapshot.flows.find((flow) => flow.account === true)
    const items: CommandChoiceItem[] = snapshot.flows
      .filter((flow) => flow.account !== true)
      .map((flow) => ({
        id: `flow:${flow.key}`,
        label: this.safeExternalText(flow.label),
        description: [
          ...(flow.route === undefined ? [] : [this.safeExternalText(flow.route)]),
          flow.inFlight
            ? this.i18n.t('provider.login.inFlight')
            : flow.configured
              ? this.i18n.t('provider.login.configured')
              : this.i18n.t('provider.login.notConfigured'),
        ].join(' · '),
      }))
    const deepseekSignedIn = snapshot.account?.status === 'credential-stored' || accountFlow?.configured === true
    if (snapshot.account !== undefined || accountFlow !== undefined) {
      items.push({
        id: '__deepseek_account__',
        label: this.i18n.t('provider.login.deepseekItem'),
        description: deepseekSignedIn
          ? this.i18n.t('provider.login.deepseekSignedIn')
          : this.i18n.t('provider.login.deepseekSignedOut'),
      })
    }
    if (items.length === 0) {
      this.pushNotice('info', 'provider.login.empty')
      return
    }
    const selected = await this.choose({
      title: this.i18n.t('provider.login.title'),
      hint: this.i18n.t('provider.login.hint'),
      items,
      searchable: false,
    })
    if (selected === undefined) return
    if (selected === '__deepseek_account__') {
      if (deepseekSignedIn) {
        this.pushNotice('info', 'provider.login.deepseekSignedInNotice')
      } else {
        this.pushNotice('info', 'provider.login.deepseekGuide')
      }
      return
    }
    const key = selected.slice('flow:'.length)
    const flow = snapshot.flows.find((candidate) => candidate.key === key)
    if (flow === undefined) return
    await this.loginFlow(host, snapshot, flow)
  }

  private async loginFlow(
    host: ProviderAdminHost,
    snapshot: ProviderSnapshot,
    flow: ProviderSnapshot['flows'][number],
  ): Promise<void> {
    if (flow.inFlight) {
      const selected = await this.choose({
        title: this.safeExternalText(flow.label),
        hint: this.i18n.t('provider.login.cancelOnlyHint'),
        searchable: false,
        initialId: 'cancel',
        items: [{ id: 'cancel', label: this.i18n.t('provider.login.cancelOnly') }],
      })
      if (selected !== 'cancel') return
      void cancelAuthorizationSafely(host, flow.key)
      this.pushNotice('info', 'notice.provider.authCancelRequested')
      return
    }
    if (!snapshot.capabilities.authorization) {
      this.pushNotice('warn', 'provider.action.authorizationUnavailable')
      return
    }
    const method = await this.choose({
      title: this.i18n.t('provider.login.methodTitle', { label: this.safeExternalText(flow.label) }),
      hint: this.i18n.t('provider.login.methodHint'),
      searchable: false,
      items: flow.methods.map((candidate) => ({
        id: candidate.id,
        label: this.safeExternalText(candidate.label),
      })),
    })
    if (method === undefined) return
    await this.runAuthorizationAttempt(host, flow, method)
  }

  private async logoutFlow(host: ProviderAdminHost, flow: ProviderSnapshot['flows'][number]): Promise<void> {
    const currentRoute = this.currentProviderRoute()
    const result = await logoutProviderFlow(host, flow, {
      ...(currentRoute === undefined ? {} : { currentRoute }),
    })
    if (result.kind === 'ok') {
      this.modelCatalog?.invalidate()
      this.refreshStatus()
      this.pushNotice('info', 'notice.provider.loggedOut', { label: this.safeExternalText(flow.label) })
      if (result.currentModelAffected) this.pushNotice('warn', 'notice.provider.loggedOutCurrent')
    } else {
      this.pushNotice(result.kind === 'unavailable' ? 'warn' : 'error', result.error.key, result.error.params)
    }
    this.tui.requestRender()
  }

  private currentProviderRoute(): string | undefined {
    const agent = this.adapter?.agent
    return agent === undefined ? undefined : currentSelection(agent)?.provider
  }

  private async runAuthorizationAttempt(
    host: ProviderAdminHost,
    flow: ProviderSnapshot['flows'][number],
    method: string,
  ): Promise<void> {
    let latestNotice: SanitizedNotice | undefined
    let attempt: ProviderAuthorizationAttempt | undefined
    const authModal = new AuthorizationModal({
      i18n: this.i18n,
      theme: this.theme,
      label: this.safeExternalText(flow.label),
      maxRows: () => this.modalMaxRows(),
      onOpenUrl: (url) => this.openProviderUrl(url),
      onCancel: () => attempt?.cancel(),
    })
    const hint = (baseKey: string): string => this.authPromptHint(baseKey, latestNotice)
    const surface: AuthorizationSurface = {
      notice: (notice) => {
        latestNotice = notice
        authModal.setNotice(notice)
        this.tui.requestRender()
      },
      promptText: (input) => this.askAuthText(input, hint('modal.provider.auth.promptTextHint')),
      promptSecret: (input) => this.askAuthSecret(input, hint('modal.provider.auth.promptSecretHint')),
      promptSelect: (input) => this.askAuthSelect(input, hint('modal.provider.auth.promptSelectHint')),
    }
    attempt = new ProviderAuthorizationAttempt(host, flow, method, surface)
    const entry = this.openDockModal(authModal, () => attempt?.cancel(), 'picker')
    const result = await attempt.run()
    this.finishDockModal(entry)
    this.reportAuthorizationResult(result, flow)
  }

  private reportAuthorizationResult(
    result: Awaited<ReturnType<ProviderAuthorizationAttempt['run']>>,
    flow: ProviderSnapshot['flows'][number],
  ): void {
    const label = this.safeExternalText(flow.label)
    if (result.kind === 'authorized') {
      this.modelCatalog?.invalidate()
      this.refreshStatus()
      this.pushNotice('info', 'notice.provider.authSuccess', { label })
    } else if (result.kind === 'authorized-needs-enable') {
      this.modelCatalog?.invalidate()
      this.refreshStatus()
      const reason =
        result.reasonKey !== undefined
          ? sanitizeLine(redactSecretText(this.i18n.t(result.reasonKey, result.reasonParams)))
          : sanitizeLine(redactSecretText(result.message))
      if (reason === '') {
        this.pushNotice('warn', 'provider.error.profileNotEnabled')
      } else {
        this.pushNotice('warn', 'provider.error.profileNotEnabledReason', { reason })
      }
    } else if (result.kind === 'cancelled') {
      this.pushNotice('info', 'notice.provider.authCancelled', { label })
    } else {
      this.pushNotice(result.kind === 'unavailable' ? 'warn' : 'error', result.error.key, result.error.params)
    }
    this.tui.requestRender()
  }

  private authPromptHint(baseKey: string, notice: SanitizedNotice | undefined): string {
    const parts: string[] = []
    if (notice !== undefined) {
      if (notice.message !== '') parts.push(notice.message)
      if (notice.url !== undefined) {
        parts.push(this.i18n.t('modal.provider.auth.url', { url: notice.url }))
      }
      if (notice.code !== undefined) {
        parts.push(this.i18n.t('modal.provider.auth.code', { code: notice.code }))
      }
    }
    parts.push(this.i18n.t(baseKey))
    return sanitizeLine(redactSecretText(parts.join(' · ')))
  }

  private askAuthText(input: AuthorizationPromptInput, hint: string): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve) => {
      if (input.signal.aborted) {
        resolve(undefined)
        return
      }
      let done = false
      let entry: ActiveDockModal | undefined
      const onAbort = (): void => finish(undefined)
      const finish = (value: string | undefined): void => {
        if (done) return
        done = true
        input.signal.removeEventListener('abort', onAbort)
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(value)
      }
      input.signal.addEventListener('abort', onAbort, { once: true })
      const modal = new TextPromptModal({
        title: this.safeExternalText(input.message),
        hint,
        ...(input.placeholder === undefined ? {} : { placeholder: this.safeExternalText(input.placeholder) }),
        i18n: this.i18n,
        theme: this.theme,
        maxRows: () => this.modalMaxRows(),
        onSubmit: (value) => finish(value),
        onCancel: () => finish(undefined),
      })
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    })
  }

  private askAuthSecret(input: AuthorizationPromptInput, hint: string): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve) => {
      if (input.signal.aborted) {
        resolve(undefined)
        return
      }
      let done = false
      let entry: ActiveDockModal | undefined
      const onAbort = (): void => finish(undefined)
      const finish = (value: string | undefined): void => {
        if (done) return
        done = true
        input.signal.removeEventListener('abort', onAbort)
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(value)
      }
      input.signal.addEventListener('abort', onAbort, { once: true })
      const modal = new SecretPromptModal({
        title: this.safeExternalText(input.message),
        hint,
        ...(input.placeholder === undefined ? {} : { placeholder: this.safeExternalText(input.placeholder) }),
        i18n: this.i18n,
        theme: this.theme,
        maxRows: () => this.modalMaxRows(),
        onSubmit: (value) => finish(value),
        onCancel: () => finish(undefined),
      })
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    })
  }

  private askAuthSelect(input: AuthorizationSelectPromptInput, hint: string): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve) => {
      if (input.signal.aborted) {
        resolve(undefined)
        return
      }
      let done = false
      let entry: ActiveDockModal | undefined
      const onAbort = (): void => finish(undefined)
      const finish = (value: string | undefined): void => {
        if (done) return
        done = true
        input.signal.removeEventListener('abort', onAbort)
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(value)
      }
      input.signal.addEventListener('abort', onAbort, { once: true })
      const modal = new ChoiceModal(
        this.i18n,
        this.theme,
        this.safeExternalText(input.message),
        input.options.map((option) => ({
          id: option.id,
          label: this.safeExternalText(option.label),
          ...(option.description === undefined ? {} : { description: this.safeExternalText(option.description) }),
        })),
        hint,
        (item) => finish(item.id),
        () => finish(undefined),
        {
          searchable: false,
          maxVisible: () => this.dockWindowSize(),
          maxRows: () => this.modalMaxRows(),
        },
      )
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    })
  }

  private openProviderUrl(url: string): void {
    const opener = this.options.openUrl ?? defaultOpenUrl
    try {
      const result = opener(url)
      if (result !== undefined && typeof (result as Promise<void>).then === 'function') {
        void Promise.resolve(result).catch(() => {})
      }
    } catch {
      // Opening a browser is best effort; the URL stays rendered in the modal.
    }
  }

  private async runEditProvider(host: ProviderAdminHost, route: ProviderRouteView): Promise<void> {
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    const current = snapshot.routes.find((candidate) => candidate.route === route.route)
    if (current === undefined) {
      this.pushNotice('warn', 'provider.routeGone')
      return
    }
    if (!snapshot.writable || !snapshot.capabilities.settings || !snapshot.capabilities.credentials) {
      this.pushNotice('warn', 'provider.action.readOnly')
      return
    }
    const menu = editMenuItems(current)
    if (menu.length === 0) {
      this.pushNotice('warn', 'provider.action.empty')
      return
    }
    const selected = await this.choose({
      title: this.i18n.t('provider.edit.menuTitle', { route: this.safeExternalText(current.route) }),
      hint: this.i18n.t('provider.edit.menuHint'),
      searchable: false,
      items: menu.map((item) => ({
        id: item.id,
        label: this.wizardText(item.labelKey),
        ...(item.descriptionKey === undefined ? {} : { description: this.wizardText(item.descriptionKey) }),
        ...(item.disabled === true ? { disabled: true } : {}),
      })),
    })
    if (selected === undefined) return
    const action = selected as ProviderEditAction
    const wizard = new ProviderEditWizard(current, snapshot, action)
    const state = await this.promptWizardSteps(wizard, host)
    if (state !== 'ready') return
    const result = await wizard.apply(host)
    const successKey =
      action === 'delete'
        ? current.baseConfigured
          ? 'notice.provider.reset'
          : 'notice.provider.removed'
        : 'notice.provider.updated'
    this.reportWizardApply(result, successKey, current.route)
  }

  private async runProviderLogin(host: ProviderAdminHost, route: ProviderRouteView): Promise<void> {
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    const flows = snapshot.flows.filter((flow) => flow.route === route.route)
    if (flows.length === 0) {
      await this.showLoginPicker(host, snapshot)
      return
    }
    let flow: ProviderFlowView | undefined = flows[0]
    if (flows.length > 1) {
      const chosen = await this.choose({
        title: this.i18n.t('provider.login.title'),
        hint: this.i18n.t('provider.login.hint'),
        searchable: false,
        items: flows.map((candidate) => ({
          id: candidate.key,
          label: this.safeExternalText(candidate.label),
          ...(candidate.methods.length === 0
            ? {}
            : { description: candidate.methods.map((method) => this.safeExternalText(method.label)).join(' · ') }),
        })),
      })
      if (chosen === undefined) return
      flow = flows.find((candidate) => candidate.key === chosen)
    }
    if (flow === undefined) return
    await this.loginFlow(host, snapshot, flow)
  }

  private async runProviderLogout(host: ProviderAdminHost, flow: ProviderSnapshot['flows'][number]): Promise<void> {
    await this.logoutFlow(host, flow)
  }

  private async runDeepSeekLogout(host: ProviderAdminHost): Promise<void> {
    const affected = this.currentProviderRoute() === 'deepseek-account'
    const metadata = deepSeekClientMetadata({
      version: ownPackageVersion() ?? '0.0.0',
      locale: 'en',
      now: new Date(this.clock()),
    })
    const result = await logoutDeepSeekAccount(host, metadata)
    if (result.kind === 'ok') {
      this.modelCatalog?.invalidate()
      this.refreshStatus()
      this.pushNotice('info', 'notice.provider.deepseekLoggedOut')
      if (affected) this.pushNotice('warn', 'notice.provider.loggedOutCurrent')
    } else {
      this.pushNotice(result.kind === 'unavailable' ? 'warn' : 'error', result.error.key, result.error.params)
    }
    this.tui.requestRender()
  }

  /** Legacy `/provider`: provider → models of the active provider → effort. */
  private async showProviderLegacy(): Promise<void> {
    const llm = this.options.runtime.llm
    if (llm === undefined) {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    let providers: ReturnType<typeof llm.listProviders>
    try {
      providers = llm.listProviders()
    } catch {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    if (providers.length === 0) {
      this.pushNotice('info', 'command.provider.empty')
      return
    }
    // Mark the route the session actually uses; only a persisted default gets
    // `(default)`, so the two markers never describe the same fallback.
    const adapter = this.adapter
    const current = adapter === undefined ? undefined : currentSelection(adapter.agent)
    const global = this.defaultModelSelection()
    const items = providers.map((provider) => ({
      id: provider.id,
      label: provider.name === provider.id ? provider.id : `${provider.id} — ${provider.name}`,
      ...(provider.id === current?.provider ? { active: true } : {}),
      ...(provider.id === global?.provider ? { default: true } : {}),
    }))
    // Esc on the model step returns here; Esc on the provider list ends the
    // whole flow, so the picker can be reopened without re-entering /provider.
    while (!this.quitting && !this.switching) {
      const provider = await this.choose({
        title: this.i18n.t('modal.provider.title'),
        hint: this.i18n.t('modal.provider.hint'),
        items,
      })
      if (provider === undefined) return
      const outcome = await this.openModelPicker({ provider, backOnCancel: true })
      if (outcome !== 'back') return
      this.tui.requestRender(true)
    }
  }

  /** `/effort`: change the current model's reasoning effort and persist it. */
  private async showEffort(): Promise<void> {
    const llm = this.options.runtime.llm
    if (llm === undefined) {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    const selection = this.currentModelSelection()
    if (selection === undefined) {
      this.pushNotice('warn', 'command.effort.noModel')
      return
    }
    let info: Awaited<ReturnType<typeof llm.resolveModelInfo>>
    try {
      info = await llm.resolveModelInfo(selection.provider, selection.model)
    } catch {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    const efforts = info.reasoning?.efforts ?? []
    if (efforts.length === 0) {
      this.pushNotice('info', 'modal.effort.empty')
      return
    }
    const current = selection.reasoningEffort ?? info.reasoning?.defaultEffort
    const selected = await this.choose({
      title: this.i18n.t('modal.effort.title'),
      hint: this.i18n.t('modal.effort.hint'),
      ...(current === undefined ? {} : { initialId: current }),
      items: efforts.map((effort) => ({
        id: effort.id,
        label: effort.name === effort.id ? effort.id : `${effort.id} — ${effort.name}`,
        ...(effort.description === undefined ? {} : { description: effort.description }),
        ...(effort.id === current ? { active: true } : {}),
      })),
    })
    if (selected === undefined) return
    const effort = efforts.find((candidate) => candidate.id === selected)
    if (effort === undefined) return
    this.applyEffort(selection, effort)
  }

  /** Apply an effort-only change in-session and persist it as the global setting. */
  private applyEffort(selection: ModelSelectionChoice, effort: LlmReasoningEffortLike): void {
    const next: ModelSelectionChoice = {
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: effort.id,
    }
    try {
      const adapter = this.adapter
      if (adapter === undefined) {
        this.pushNotice('warn', 'command.effort.noModel')
        return
      }
      applyModelSelection(adapter.agent, next)
      this.resolveEffectiveEffort()
      this.refreshStatus()
      this.tui.requestRender()
    } catch (error) {
      this.pushNotice('error', 'command.effort.failed', { reason: errorMessage(error) })
      return
    }
    this.persistDefaultSelection(next)
  }

  /** Persist a model route as the global default; failures surface as a notice. */
  private persistDefaultSelection(selection: ModelSelectionChoice): void {
    const defaults = this.options.runtime.agentDefaultModel
    if (defaults === undefined) return
    void defaults
      .saveSelection({
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort as never }),
      })
      .catch((error: unknown) => {
        this.pushNotice('warn', 'modal.model.saveFailed', { reason: errorMessage(error) })
      })
  }

  /** Route the effort picker: the live session's route, else the default. */
  private currentModelSelection(): ModelSelectionChoice | undefined {
    const agent = this.adapter?.agent
    if (agent !== undefined) return currentSelection(agent) ?? this.defaultModelSelection()
    return this.defaultModelSelection()
  }

  /** Ctrl+T / Ctrl+O also persist: the keyboard toggle and `/settings` share one store. */
  private persistViewSetting(key: 'thinkingView' | 'toolsView', expanded: boolean): void {
    const defaults = this.options.runtime.defaults
    if (defaults === undefined) return
    try {
      defaults.setSettings(
        key === 'thinkingView'
          ? { thinkingView: expanded ? 'expand' : 'fold' }
          : { toolsView: expanded ? 'expand' : 'fold' },
      )
    } catch (error) {
      this.pushNotice('warn', 'command.settings.failed', { reason: errorMessage(error) })
    }
  }

  /**
   * `/bg`, `/jobs`, `/team`, `/subagents`: one read-only modal, opened on the
   * requested tab. Each tab is loaded by the modal when it is opened or first
   * shown, and the live agent/session is captured at open time; a session
   * switch closes every dock modal, so a stale view never outlives its session.
   */
  private showBackground(tab: BackgroundTab): void {
    const runtime = this.options.runtime
    const adapter = this.adapter
    const subagentOutcomeCache = new Map<string, 'completed' | 'failed' | 'none'>()
    let entry: ActiveDockModal | undefined
    const modal = new BackgroundModal({
      tab,
      i18n: this.i18n,
      theme: this.theme,
      home: process.env.HOME,
      maxVisible: () => this.dockWindowSize(),
      maxRows: () => this.modalMaxRows(),
      load: async (next, signal) => {
        // A workspace service that arrives after the session was created must
        // still get the chance to account for it before the board is read.
        const pendingAttachWarning = await runtime.flushPendingAttachments()
        if (pendingAttachWarning !== undefined) {
          this.pushNotice('warn', 'notice.workspace.attachFailed', { reason: pendingAttachWarning })
        }
        return loadBackgroundData({
          tab: next,
          ...(signal === undefined ? {} : { signal }),
          ...(runtime.sessionQuery === undefined ? {} : { query: runtime.sessionQuery }),
          ...(runtime.sessionProjectionCache === undefined ? {} : { cache: runtime.sessionProjectionCache }),
          ...(runtime.jobs === undefined ? {} : { jobs: runtime.jobs }),
          ...(runtime.agentTeams === undefined ? {} : { agentTeams: runtime.agentTeams }),
          ...(runtime.subagents === undefined ? {} : { subagents: runtime.subagents }),
          ...(adapter === undefined
            ? {}
            : {
                agent: adapter.agent,
                sessionId: adapter.sessionId,
                // Read per load: the jobs tab must see whichever fold is
                // current when the user opens or refreshes it.
                jobHistory: () => ({
                  rows: adapter.jobHistoryRows,
                  hydrated: adapter.isHydrated,
                  isVisible: (id: string) => adapter.isJobVisible(id),
                }),
              }),
          ...(runtime.workspaceRegistry === undefined ? {} : { workspaceRegistry: runtime.workspaceRegistry }),
          currentCwd: this.currentCwd,
          subagentOutcomeCache,
          lastActivity: (ids) => this.lastActivity.resolve(ids),
          ...(adapter === undefined ? {} : { currentSessionId: adapter.sessionId }),
        })
      },
      now: this.clock,
      ...(this.options.runtime.sessionStatus === undefined ? {} : { status: this.options.runtime.sessionStatus }),
      hintsVisible: this.bgHintsVisible,
      onHintsVisibleChange: (visible) => {
        this.bgHintsVisible = visible
      },
      notify: (messageKey) => this.pushNotice('warn', messageKey),
      actions: this.backgroundActions(),
      ...(typeof runtime.jobs?.kill === 'function' ? { jobActions: this.backgroundJobActions() } : {}),
      ...(typeof runtime.subagents?.interrupt === 'function'
        ? { subagentActions: this.backgroundSubagentActions() }
        : {}),
      onChange: () => this.tui.requestRender(),
      onCancel: () => {
        if (entry !== undefined) this.finishDockModal(entry)
      },
    })
    entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
  }

  /** Workspace mutations live in the App: prompts, confirmations and notices. */
  private backgroundActions(): BackgroundWorkspaceActions {
    return {
      renameWorkspace: (row) => this.renameWorkspaceRow(row),
      createWorkspace: () => this.createWorkspacePrompt(),
      deleteWorkspace: (row) => this.deleteWorkspaceRow(row),
      newSession: (path) => {
        const cwd = resolveNewSessionContext({ entry: 'workspace', workspaceCwd: path })
        return this.switchSession(undefined, cwd)
      },
      openSession: (row) => this.switchSession(row.id),
      renameSession: (row) => this.renameBackgroundSession(row),
      archiveSession: (row) => this.archiveBackgroundSession(row),
      unarchiveSession: (row) => this.unarchiveBackgroundSession(row),
      togglePin: (row) => this.toggleBackgroundPin(row),
    }
  }

  /** Job stop actions live in the App: confirm, call and notice there. */
  private backgroundJobActions(): BackgroundJobActions {
    return {
      killJob: (row) => this.killBackgroundJob(row),
      killAllJobs: (rows) => this.killAllBackgroundJobs(rows),
    }
  }

  private async killBackgroundJob(row: JobSummary): Promise<boolean> {
    const service = this.options.runtime.jobs
    if (service === undefined || typeof service.kill !== 'function') {
      this.pushNotice('warn', 'command.bg.jobControlUnavailable')
      return false
    }
    const kill = service.kill.bind(service)
    try {
      // The caller scopes ownership checks; no custom reason is injected.
      await kill(row.id, this.adapter?.sessionId)
    } catch (error) {
      this.pushNotice('error', 'command.bg.killJobFailed', { reason: errorMessage(error) })
    }
    return true
  }

  private async killAllBackgroundJobs(rows: readonly JobSummary[]): Promise<boolean> {
    const service = this.options.runtime.jobs
    if (service === undefined || typeof service.kill !== 'function') {
      this.pushNotice('warn', 'command.bg.jobControlUnavailable')
      return false
    }
    if (!(await this.confirmBackground('command.bg.killAllJobsTitle', 'command.bg.killAllJobsHint'))) {
      return false
    }
    const kill = service.kill.bind(service)
    const caller = this.adapter?.sessionId
    let stopped = 0
    let failed = 0
    for (const row of rows) {
      try {
        await kill(row.id, caller)
        stopped += 1
      } catch {
        failed += 1
      }
    }
    this.pushNotice(failed > 0 ? 'warn' : 'info', 'notice.bg.killAllJobs', { stopped, total: rows.length, failed })
    return true
  }

  /** Subagent stop actions live in the App: confirm, call and notice there. */
  private backgroundSubagentActions(): BackgroundSubagentActions {
    return {
      killSubagent: (row) => this.killBackgroundSubagent(row),
      killAllSubagents: (rows) => this.killAllBackgroundSubagents(rows),
    }
  }

  private async killBackgroundSubagent(row: SubagentSummary): Promise<boolean> {
    const service = this.options.runtime.subagents
    if (service === undefined || typeof service.interrupt !== 'function') {
      this.pushNotice('warn', 'command.bg.subagentControlUnavailable')
      return false
    }
    const interrupt = service.interrupt.bind(service)
    try {
      // The host decides the authoritative activity/outcome on the next read.
      await interrupt(row.id, { kind: 'user' })
    } catch (error) {
      this.pushNotice('error', 'command.bg.interruptSubagentFailed', { reason: errorMessage(error) })
    }
    return true
  }

  private async killAllBackgroundSubagents(rows: readonly SubagentSummary[]): Promise<boolean> {
    const service = this.options.runtime.subagents
    if (service === undefined || typeof service.interrupt !== 'function') {
      this.pushNotice('warn', 'command.bg.subagentControlUnavailable')
      return false
    }
    if (!(await this.confirmBackground('command.bg.killAllSubagentsTitle', 'command.bg.killAllSubagentsHint'))) {
      return false
    }
    const interrupt = service.interrupt.bind(service)
    let stopped = 0
    let failed = 0
    for (const row of rows) {
      try {
        await interrupt(row.id, { kind: 'user' })
        stopped += 1
      } catch {
        failed += 1
      }
    }
    this.pushNotice(failed > 0 ? 'warn' : 'info', 'notice.bg.killAllSubagents', { stopped, total: rows.length, failed })
    return true
  }

  private async renameWorkspaceRow(row: WorkspaceRow): Promise<void> {
    const title = await this.askText({
      titleKey: 'modal.prompt.renameWorkspace.title',
      hintKey: 'modal.prompt.renameWorkspace.hint',
      value: row.title,
    })
    if (title === undefined) return
    const validation = validateSessionTitle(title)
    if (!validation.ok) {
      this.pushNotice('warn', validation.messageKey)
      return
    }
    const registry = this.options.runtime.workspaceRegistry
    if (registry === undefined) {
      this.pushNotice('warn', 'command.bg.serviceMissing')
      return
    }
    try {
      if (row.synthetic || row.id === undefined) {
        // `create` reuses a concurrent registration but never retitles it; make
        // sure the name the user just typed wins either way.
        const entity = await registry.create(row.path, validation.title)
        if (entity.title !== validation.title) await entity.setTitle(validation.title)
      } else {
        const entity = registry.list().find((candidate) => String(candidate.id) === row.id)
        if (entity === undefined) throw new Error(this.i18n.t('command.bg.workspaceGone'))
        await entity.setTitle(validation.title)
      }
      this.pushNotice('info', 'notice.workspace.renamed', { title: validation.title })
    } catch (error) {
      this.pushNotice('error', 'command.bg.failed', { reason: errorMessage(error) })
    }
  }

  private async createWorkspacePrompt(): Promise<string | undefined> {
    const path = await this.askText({
      titleKey: 'modal.prompt.newWorkspace.title',
      hintKey: 'modal.prompt.newWorkspace.hint',
      placeholder: this.i18n.t('command.bg.pathPlaceholder'),
    })
    if (path === undefined) return
    const registry = this.options.runtime.workspaceRegistry
    if (registry === undefined) {
      this.pushNotice('warn', 'command.bg.serviceMissing')
      return
    }
    try {
      const before = new Set(registry.list().map((entity) => String(entity.id)))
      const workspace = await registry.create(path)
      const created = !before.has(String(workspace.id))
      this.pushNotice(
        'info',
        created ? 'notice.workspace.created' : 'notice.workspace.exists',
        created ? { path: workspace.path } : { title: workspace.title },
      )
      return workspaceKey({ id: String(workspace.id), path: workspace.path })
    } catch (error) {
      this.pushNotice('error', 'command.bg.failed', { reason: errorMessage(error) })
      return undefined
    }
  }

  private async deleteWorkspaceRow(row: WorkspaceRow): Promise<void> {
    if (row.synthetic || row.id === undefined) return
    if (row.current) {
      this.pushNotice('warn', 'command.bg.currentWorkspace')
      return
    }
    const registry = this.options.runtime.workspaceRegistry
    if (registry === undefined) {
      this.pushNotice('warn', 'command.bg.serviceMissing')
      return
    }
    if (!(await this.confirmBackground('command.bg.deleteTitle', 'command.bg.deleteHint'))) return
    try {
      await registry.delete(row.id)
      this.pushNotice('info', 'notice.workspace.deleted', { title: row.title })
    } catch (error) {
      this.pushNotice('error', 'command.bg.failed', { reason: errorMessage(error) })
    }
  }

  private async renameBackgroundSession(row: WorkspaceSessionRow): Promise<void> {
    if (!row.current) {
      this.pushNotice('warn', 'command.bg.onlyCurrentSession')
      return
    }
    const title = await this.askText({
      titleKey: 'modal.prompt.renameSession.title',
      hintKey: 'modal.prompt.renameSession.hint',
      ...(row.title === undefined ? {} : { value: row.title }),
    })
    if (title === undefined) return
    await this.renameSession(title)
  }

  private async archiveBackgroundSession(row: WorkspaceSessionRow): Promise<void> {
    if (row.current) {
      this.pushNotice('warn', 'command.bg.currentSession')
      return
    }
    const registry = this.options.runtime.workspaceRegistry
    if (registry === undefined) {
      this.pushNotice('warn', 'command.bg.serviceMissing')
      return
    }
    if (!(await this.confirmBackground('command.bg.archiveTitle', 'command.bg.archiveHint'))) return
    try {
      await registry.archiveSession(row.id, { stopActivity: true })
      this.pushNotice('info', 'notice.session.archived', { title: this.sessionRowTitle(row) })
    } catch (error) {
      this.pushNotice('error', 'command.bg.failed', { reason: errorMessage(error) })
    }
  }

  private async unarchiveBackgroundSession(row: WorkspaceSessionRow): Promise<void> {
    const registry = this.options.runtime.workspaceRegistry
    if (registry === undefined) {
      this.pushNotice('warn', 'command.bg.serviceMissing')
      return
    }
    try {
      await registry.unarchiveSession(row.id)
      this.pushNotice('info', 'notice.session.unarchived', { title: this.sessionRowTitle(row) })
    } catch (error) {
      this.pushNotice('error', 'command.bg.failed', { reason: errorMessage(error) })
    }
  }

  private async toggleBackgroundPin(row: WorkspaceSessionRow): Promise<void> {
    const registry = this.options.runtime.workspaceRegistry
    if (registry === undefined) {
      this.pushNotice('warn', 'command.bg.serviceMissing')
      return
    }
    try {
      if (row.pinned) await registry.unpinSession(row.id)
      else await registry.pinSession(row.id)
      this.pushNotice('info', row.pinned ? 'notice.session.unpinned' : 'notice.session.pinned', {
        title: this.sessionRowTitle(row),
      })
    } catch (error) {
      this.pushNotice('error', 'command.bg.failed', { reason: errorMessage(error) })
    }
  }

  private sessionRowTitle(row: WorkspaceSessionRow): string {
    return row.title ?? row.id
  }

  /** One-line text prompt stacked above the dock; resolves undefined on Esc. */
  private askText(options: {
    titleKey: string
    hintKey?: string
    value?: string
    placeholder?: string
    allowEmpty?: boolean
  }): Promise<string | undefined> {
    return this.askTextValue({
      title: this.i18n.t(options.titleKey),
      hint: options.hintKey === undefined ? '' : this.i18n.t(options.hintKey),
      ...(options.value === undefined ? {} : { value: options.value }),
      ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
      ...(options.allowEmpty === true ? { allowEmpty: true } : {}),
    })
  }

  private askTextValue(options: {
    title: string
    hint: string
    value?: string
    placeholder?: string
    allowEmpty?: boolean
  }): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve) => {
      let entry: ActiveDockModal | undefined
      let done = false
      const finish = (value: string | undefined): void => {
        if (done) return
        done = true
        if (entry !== undefined) this.finishDockModal(entry)
        resolve(value)
      }
      const modal = new TextPromptModal({
        title: options.title,
        hint: options.hint,
        ...(options.value === undefined ? {} : { value: options.value }),
        ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
        ...(options.allowEmpty === true ? { allowEmpty: true } : {}),
        i18n: this.i18n,
        theme: this.theme,
        maxRows: () => this.modalMaxRows(),
        onSubmit: (value) => finish(value),
        onCancel: () => finish(undefined),
      })
      entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    })
  }

  /** Two-item confirmation; the cursor starts on Cancel for destructive verbs. */
  private async confirmBackground(titleKey: string, hintKey: string): Promise<boolean> {
    const selected = await this.choose({
      title: this.i18n.t(titleKey),
      hint: this.i18n.t(hintKey),
      items: [
        { id: 'cancel', label: this.i18n.t('modal.confirm.cancel') },
        { id: 'confirm', label: this.i18n.t('modal.confirm.ok') },
      ],
      initialId: 'cancel',
      searchable: false,
    })
    return selected === 'confirm'
  }

  /** `/tree`: snapshot the current transcript as a collapsible tree. */
  private showTree(): void {
    let entry: ActiveDockModal | undefined
    const modal = new SessionTreeModal({
      state: this.mergedState ?? this.transcriptState,
      i18n: this.i18n,
      theme: this.theme,
      maxRows: () => this.modalMaxRows(),
      onJump: (target) => {
        if (entry !== undefined) this.finishDockModal(entry)
        this.jumpToTreeTarget(target)
      },
      onCancel: () => {
        if (entry !== undefined) this.finishDockModal(entry)
      },
    })
    entry = this.openDockModal(modal, () => modal.cancel(), 'picker')
  }

  /** Whether a branch may be started right now (no modal, idle, nothing unsent). */
  private canBranch(): boolean {
    return (
      this.started &&
      !this.quitting &&
      !this.switching &&
      !this.branching &&
      this.activeDockModal === undefined &&
      !this.isRunning() &&
      this.pendingSubmissions.length === 0 &&
      this.pendingImages.length === 0
    )
  }

  /** Shared `/fork` and double-Esc entry: one flat user + assistant picker. */
  private showBranch(): void {
    if (!this.canBranch()) {
      this.pushNotice('warn', 'notice.branch.busy')
      return
    }
    let entry: ActiveDockModal | undefined
    const modal = new SessionTreeModal({
      state: this.mergedState ?? this.transcriptState,
      i18n: this.i18n,
      theme: this.theme,
      mode: 'branch',
      maxRows: () => this.modalMaxRows(),
      onBranch: (row) => {
        void this.branchFromRow(row)
      },
      onCancel: () => {
        if (entry !== undefined) this.finishDockModal(entry)
      },
    })
    entry = this.openDockModal(modal, () => modal.cancel(), 'picker')
  }

  /**
   * Create the child at the row's cut and switch to it. Assistant rows are
   * included; user rows fork before the message and refill it without sending.
   * The picker stays open until the switch succeeds, so a failure loses nothing.
   */
  private async branchFromRow(row: TreeRow): Promise<void> {
    if (this.branching || this.switching || this.quitting) return
    if (this.isRunning() || this.pendingSubmissions.length > 0) {
      this.pushNotice('warn', 'notice.branch.busy')
      return
    }
    const seq = row.seq
    if (seq === undefined) return
    const boundary = row.kind === 'assistant' ? seq : seq - 1
    const refill = row.kind === 'user' ? this.branchText(row) : undefined
    this.branching = true
    this.switching = true
    this.editor.setDisabled(true)
    try {
      const prepared = await this.options.runtime.prepareFork(boundary < 0 ? null : boundary)
      this.renameForkedSession(prepared.agent.session)
      await this.openPreparedSession(prepared)
      this.cancelDockModals()
      if (refill !== undefined) this.editor.setText(refill)
    } catch (error) {
      this.pushNotice('error', 'error.fork', { reason: errorMessage(error) })
    } finally {
      this.branching = false
      this.switching = false
      // A failed fork keeps its picker open: hand focus back to the modal
      // instead of the editor, or Esc/Enter would silently go to the prompt.
      this.renderDockModal()
    }
  }

  /**
   * Name the child `Fork: <parent title>` before it becomes visible. A missing
   * title service or a rejected title never blocks the branch itself.
   */
  private renameForkedSession(session: Agent['session']): void {
    const service = this.options.runtime.sessionTitle
    if (service === undefined || service.available?.() === false) return
    const title = forkSessionTitle(this.transcriptState?.title ?? this.firstUserLine())
    if (title === undefined) return
    try {
      service.rename(session, title)
    } catch {
      // Naming is a convenience; the child is still usable without it.
    }
  }

  /** Fallback branch name when the parent has no generated title yet. */
  private firstUserLine(): string | undefined {
    const entry = this.transcriptState?.entries.find(
      (candidate) => candidate.kind === 'user' && candidate.text.trim() !== '',
    )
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
    const entry = (this.mergedState ?? this.transcriptState)?.entries.find((candidate) => candidate.key === key)
    return entry?.kind === 'user' ? entry.text : undefined
  }

  /**
   * Close handled by the tree modal: reveal a folded target, re-render so the
   * expanded content's line offsets exist, then scroll to it.
   */
  private jumpToTreeTarget(target: TreeTarget): void {
    if (!this.transcriptView.reveal(target)) {
      this.pushNotice('warn', 'modal.tree.gone')
      return
    }
    this.tui.renderNow(true)
    const line = this.transcriptView.lineOf(target)
    if (line !== undefined) this.root.scrollTranscriptToLine(line)
    this.tui.requestRender()
  }

  /** `/settings`: persisted view settings, applied and saved on change. */
  private showSettings(): void {
    const defaults = this.options.runtime.defaults
    let entry: ActiveDockModal | undefined
    const done = (): void => {
      if (entry !== undefined) this.finishDockModal(entry)
    }
    const modal = new SettingsModal({
      values: {
        stepsView: this.stepsView,
        thinkingView: this.transcriptView.isThinkingExpanded ? 'expand' : 'fold',
        toolsView: this.transcriptView.isToolsExpanded ? 'expand' : 'fold',
        sendWhileRunning: this.sendWhileRunning,
      },
      i18n: this.i18n,
      theme: this.theme,
      maxRows: () => this.modalMaxRows(),
      onChange: (next) => {
        if (next.stepsView !== undefined) {
          this.stepsView = next.stepsView
          this.transcriptView.setStepsView(next.stepsView)
        }
        if (next.thinkingView !== undefined) {
          this.transcriptView.setThinkingExpanded(next.thinkingView === 'expand')
        }
        if (next.toolsView !== undefined) {
          this.transcriptView.setToolsExpanded(next.toolsView === 'expand')
        }
        if (next.sendWhileRunning !== undefined) {
          this.sendWhileRunning = next.sendWhileRunning
        }
        try {
          defaults?.setSettings(next)
        } catch (error) {
          this.pushNotice('warn', 'command.settings.failed', { reason: errorMessage(error) })
        }
        this.tui.requestRender(true)
      },
      onCancel: done,
    })
    entry = this.openDockModal(modal, () => modal.cancel(), 'picker')
  }

  private async renameSession(rawTitle: string): Promise<void> {
    const validation = validateSessionTitle(rawTitle)
    if (!validation.ok) {
      this.pushNotice('warn', validation.messageKey)
      return
    }
    const title = validation.title
    const service = this.options.runtime.sessionTitle
    if (service === undefined || service.available?.() === false) {
      this.pushNotice('warn', 'error.sessionTitle')
      return
    }
    const adapter = this.adapter
    if (adapter === undefined) {
      this.pushNotice('warn', 'error.sessionTitle')
      return
    }
    try {
      const snapshot = service.rename(adapter.session, title)
      const applied = snapshot?.title ?? title
      this.sessionBrowser?.applyTitle(adapter.sessionId, applied)
      this.refreshStatus()
      this.pushNotice('info', 'notice.rename', { title: applied })
    } catch (error) {
      this.pushNotice('error', 'command.rename.failed', { reason: errorMessage(error) })
    }
  }

  private async showResume(): Promise<void> {
    const browser = this.ensureSessionBrowser()
    if (browser === undefined) {
      this.pushNotice('warn', 'error.noSessionQuery')
      return
    }
    browser.setCwd(this.currentCwd)
    let done = false
    let entry: ActiveDockModal | undefined
    let unsubscribe = (): void => {}
    const finish = (selected: SessionRow | undefined): void => {
      if (done) return
      done = true
      unsubscribe()
      modal.dispose()
      if (entry !== undefined) this.finishDockModal(entry)
      if (selected !== undefined) void this.requestSessionSwitch(selected)
    }
    const resumeRows = (rows: readonly SessionRow[]): readonly SessionRow[] =>
      orderByVisit(rows, this.visitedSessionIds, this.adapter?.sessionId)
    const modal = new ResumeModal({
      rows: resumeRows(browser.currentRows),
      now: this.clock(),
      ...(this.adapter === undefined ? {} : { currentSessionId: this.adapter.sessionId }),
      i18n: this.i18n,
      theme: this.theme,
      home: process.env.HOME,
      workspaceNameOf: (cwd) => this.workspaceNameOf(cwd),
      ...(this.options.runtime.sessionStatus === undefined ? {} : { status: this.options.runtime.sessionStatus }),
      maxVisible: () => this.dockWindowSize(),
      onSelect: (row) => finish(row),
      onCancel: () => finish(undefined),
      onChange: () => this.tui.requestRender(),
      onRemove: (id) => this.removeResumeHistory(id),
      onClear: () => this.clearResumeHistory(),
    })
    unsubscribe = browser.subscribe((rows) => {
      if (done || this.quitting) return
      modal.setRows(resumeRows(rows))
      modal.setError(
        browser.hasError ? this.i18n.t('modal.resume.failed', { reason: browser.error ?? 'unknown' }) : undefined,
      )
      this.tui.requestRender()
    })
    entry = this.openDockModal(modal, () => modal.handleInput('\u001b'), 'picker')
    const wanted = [
      ...new Set([...(this.adapter === undefined ? [] : [this.adapter.sessionId]), ...this.visitedSessionIds]),
    ].slice(0, RESUME_HISTORY_LIMIT)
    await browser.load(wanted)
    // A successful corpus read is the existence check: drop ids the session
    // service no longer lists so ghosts cannot occupy the 20-entry budget.
    // A failed read keeps the history untouched.
    if (!done && !this.quitting && !browser.hasError) {
      const listed = new Set(browser.currentRows.map((row) => row.id))
      const current = this.adapter?.sessionId
      const kept = this.visitedSessionIds.filter((id) => id === current || listed.has(id))
      if (kept.length !== this.visitedSessionIds.length) {
        this.visitedSessionIds.length = 0
        this.visitedSessionIds.push(...kept)
        this.persistResumeHistory()
        modal.setRows(resumeRows(browser.currentRows))
      }
    }
  }

  /**
   * Modal height budget: half the terminal, so a transient picker never crowds
   * out the transcript. Re-evaluated on each render, so a resize reflows
   * instead of clipping.
   */
  private modalMaxRows(): number {
    // Floor of 10 keeps the picker chrome (rule, title, search, pager, hint)
    // plus one item inside the cap on very short terminals.
    return Math.max(10, Math.floor(Math.max(1, this.options.terminal.rows) / 2))
  }

  /**
   * Items a picker may render at once. Each item is one row; the rest of the
   * budget goes to the title, search, pager and hint rows. The resume picker
   * needs 8; the extra row is headroom for pickers with a richer header.
   */
  private dockWindowSize(): number {
    const chromeRows = 9
    return Math.max(1, Math.min(12, this.modalMaxRows() - chromeRows))
  }

  private pushNotice(
    level: 'info' | 'warn' | 'error',
    messageKey: string,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    this.localSeq += 1
    this.appendLocal({
      kind: 'notice',
      key: `app-notice:${this.localSeq}`,
      seq: -this.localSeq,
      level,
      messageKey,
      ...(params === undefined ? {} : { params }),
    })
  }

  private pushTextNotice(text: string): void {
    this.localSeq += 1
    this.appendLocal({
      kind: 'notice',
      key: `app-notice:${this.localSeq}`,
      seq: -this.localSeq,
      level: 'info',
      text,
    })
  }

  /**
   * Append a UI-owned row at its fold point. Command output can only be
   * rendered once the remote call resolves, well after the events it
   * describes; pinning it to the transcript's current `lastSeq` keeps it next
   * to those events instead of floating at the bottom of the session.
   */
  private appendLocal(entry: TranscriptEntry): void {
    this.localEntries.push({ entry, afterSeq: this.transcriptState?.lastSeq ?? 0 })
    this.mergedState = undefined
    this.refreshTranscript()
  }

  private guardServiceAvailability(): void {
    if (this.options.runtime.commands === undefined) this.pushNotice('warn', 'error.noCommands')
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const DOUBLE_ESCAPE_MS = 400

/** Coalesce a burst of session transitions into one subagent catalog read. */
const DOCK_GROUPS_DEBOUNCE_MS = 200

let attemptFailureReported = false
let resumeHistoryFailureReported = false

/**
 * Read an optional service; a broken or missing capability degrades to
 * undefined. The first real failure is reported once so a permanently missing
 * field can be diagnosed instead of silently showing `--` forever.
 */
function attempt<T>(read: () => T | undefined): T | undefined {
  try {
    return read()
  } catch (error) {
    if (!attemptFailureReported) {
      attemptFailureReported = true
      process.stderr.write(`dsh-jing-tui: status field unavailable: ${errorMessage(error)}\n`)
    }
    return undefined
  }
}
