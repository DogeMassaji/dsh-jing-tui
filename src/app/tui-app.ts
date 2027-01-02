import {
  type Component,
  isKeyRelease,
  matchesKey,
  type Terminal,
  type TuiAltScreen,
  type TuiInputListenerResult,
} from '@earendil-works/pi-tui'
import type { LastActivityIndexLike, SessionBrowserLike, SessionFeed, TuiSessionHost } from '../core/ports/session.js'
import type { ClipboardImage, ClipboardPasteSource, ImageCodec } from '../core/ports/platform.js'
import { type ImageLineCodec, sanitizeClipboardText, sanitizeLine } from '../core/text/sanitize.js'
import { extensionForImageMimeType, hasUnsafePathCharacters } from '../core/attachment/clipboard.js'
import type { SubagentSummary } from '../core/session/background.js'
import {
  DEFAULT_SETTINGS,
  RESUME_HISTORY_LIMIT,
  type SendWhileRunning,
  type StepsViewSetting,
} from '../core/preferences/settings.js'
import { buildDockGroups, type DockGroups } from '../core/session/dock.js'
import { FileCompletionProvider } from '../ui/file-completion.js'
import {
  ImageAttachmentsUnavailableError,
  ImageRejectedError,
  ImageUnsupportedError,
  MAX_PENDING_IMAGES,
  type PendingImage,
} from '../core/attachment/types.js'
import { SubagentReadOnlyError } from '../core/errors.js'
import { currentSelection } from '../core/provider/model-catalog.js'
import type { JobLike } from '../core/ports/services.js'
import { nextResumeSession, orderResumeRows, type SessionRow } from '../core/session/catalog.js'
import { validateSessionTitle } from '../core/session/title.js'
import { subagentIsLive } from '../core/session/subagent.js'
import { dockWorkspaceName } from '../core/session/workspaces.js'
import type { I18n } from '../i18n/index.js'
import type { ScheduledTimer, Scheduler } from '../core/ports/scheduler.js'
import { createFallbackScheduler, fallbackImageLineCodec } from '../ui/runtime-defaults.js'
import { DialogHost } from './dialog-host.js'
import type { SessionPhase } from './session-state-machine.js'
import { NoticeService } from './notice-service.js'
import { InteractionRouter } from './interaction-router.js'
import { SessionCoordinator } from './session-coordinator.js'
import { SessionPresentationStore } from './session-presentation-store.js'
import { AttachmentStrip } from '../ui/attachment-strip.js'
import { BackgroundController } from './background-controller.js'
import { BranchController } from './branch-controller.js'
import { SlashCommandProvider, TuiAutocompleteProvider } from '../ui/autocomplete.js'
import { type ClipboardTextWriter, createSystemClipboardTextWriter } from '../ui/clipboard-text.js'
import { EditorPane } from '../ui/editor-pane.js'
import { AttachmentImageCache, createImageBlockRenderer, type ImageBlockRenderer } from '../ui/image-render.js'
import { createLayout } from '../ui/layout.js'
import { defaultCopyButtonMode } from '../ui/mouse-mode.js'
import { createPendingImagePreview } from '../ui/pending-image-preview.js'
import { CommandRouter } from './command-router.js'
import { PreferencesController } from './preferences-controller.js'
import { PromptService } from './prompt-service.js'
import { ProviderController } from './provider-controller.js'
import { HelpModal } from '../ui/help-modal.js'
import { ResumeModal } from '../ui/resume-modal.js'
import { groupResumeRows, resumeSessionRows } from '../ui/resume-view.js'
import type { StartupBannerData } from '../ui/startup-banner.js'
import { StatusBar, type StatusBarData } from '../ui/status-bar.js'
import type { Theme } from '../ui/theme.js'
import { SPINNER_FRAME_MS } from '../ui/tool-card-view.js'
import type { LabelCopyPayload } from '../core/transcript/copy.js'
import type { NoticeMessageKey } from '../core/transcript/types.js'
import { renderJumpToLatestHint, layoutCenteredBadge, type JumpToLatestHint } from '../ui/transcript-scroll.js'
import { type CopyButtonMode, TranscriptView } from '../ui/transcript-view.js'
import { WorkingLabel, type ExitConfirmKey, type WorkingExitConfirm } from '../ui/working-label.js'
import { type AltScreenOverlayBadge, installAltScreenOverlayBadges } from '../ui/runtime/pi-tui-compat.js'

export interface AppOptions {
  tui: TuiAltScreen
  terminal: Terminal
  runtime: TuiSessionHost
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
  /** Where ctrl+v writes an image before inserting its path; injected by the composition root. */
  pasteDirectory?: string
  /** Platform image writer injected by the composition root. */
  writeClipboardImage?: (image: ClipboardImage, directory: string) => Promise<string>
  /** Test seam: resolve a pasted local file path as an image; null means non-image. */
  readClipboardImageFile?: (path: string) => Promise<ClipboardImage | null>
  /** Git branch lookup injected by the composition root. */
  readGitBranch?: (cwd: string) => string | undefined
  /** Marker codec bound to a per-process nonce; injected by the composition root. */
  imageLineCodec?: ImageLineCodec
  /** Lazy Photon transcoder port; injected by the composition root. */
  imageCodec?: ImageCodec
  /** Best-effort browser opener for authorization URLs; defaults to the system opener. */
  openUrl?: (url: string) => void | Promise<void>
  /** Home directory used to shorten workspace paths; injected from the plugin environment. */
  home?: string
  /** Clock/timer source; defaults to the system scheduler (with `clock` as its now). */
  scheduler?: Scheduler
  /** Provider model-discovery timeout; defaults to 15000 ms. */
  providerDiscoveryTimeoutMs?: number
  /** Release the terminal/screen; plugin overrides this with ownership guarding. */
  releaseTerminal?: () => void
}

const NO_CLIPBOARD: ClipboardPasteSource = { read: async () => null }

/** Window in which a second ctrl+c / ctrl+d confirms quitting. */
export const EXIT_CONFIRM_MS = 2_000

/**
 * The interactive terminal frontend. It owns the view state, the current
 * SessionAdapter, the interaction brokers and the pi-tui renderer.
 */
export class TuiApp {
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
  private readonly dialogs: DialogHost
  private readonly notices: NoticeService
  private readonly prompts: PromptService
  private readonly providerController: ProviderController
  private readonly backgroundController: BackgroundController
  private readonly preferencesController: PreferencesController
  private readonly removeInputListener: () => void
  private pasteGeneration = 0
  private pasteAbort: AbortController | undefined
  private pendingImages: PendingImage[] = []
  private imageCounter = 0
  private sessionBrowser: SessionBrowserLike | undefined
  private readonly lastActivity: LastActivityIndexLike
  /** Session ids in most-recently-used order; current first, persisted on success. */
  private readonly visitedSessionIds: string[] = []
  /** Bounded registry-title cache; status/dock refreshes never read the registry. */
  private readonly workspaceTitles = new Map<string, string | null>()
  private workspaceTitleGeneration = 0
  private readonly fileCompletion: FileCompletionProvider
  private readonly scheduler: Scheduler
  private readonly clock: () => number
  private gitBranch: string | undefined

  private readonly coordinator: SessionCoordinator
  private commands: CommandRouter | undefined
  private readonly presentation: SessionPresentationStore
  private statusTimer: ScheduledTimer | undefined
  private spinnerTimer: ScheduledTimer | undefined
  /** Latest dock second-row counts; undefined until the first session is bound. */
  private dockGroups: DockGroups | undefined
  /** Current session's last subagent catalog read; stale sessions are ignored. */
  private dockSubagents: readonly SubagentSummary[] | undefined
  private dockSubagentsSessionId: string | undefined
  private dockGroupsTimer: ScheduledTimer | undefined
  private dockGroupsAbort: AbortController | undefined
  /** Registry lifecycle subscription for the current session's jobs. */
  private removeJobEventListener: (() => void) | undefined
  /** Invalidates an in-flight subagent read when the session or refresh changes. */
  private dockGroupsGeneration = 0
  private readonly imageLineCodec: ImageLineCodec
  private readonly removeSessionStatusListener: (() => void) | undefined
  private removeProviderListener: (() => void) | undefined
  private dockGroupsStopped = false
  private viewResetCount = 0
  private quitting = false
  private shutdownPromise: Promise<void> | undefined
  private exitReported = false
  private attemptFailureReported = false
  private resumeHistoryFailureReported = false
  private readonly branchController: BranchController
  private mounted = false
  private started = false
  private beginPromise: Promise<void> | undefined
  private quickSwitchBusy = false
  private exitSessionBusy = false
  private startupHintTimer: ScheduledTimer | undefined
  private exitConfirm: WorkingExitConfirm | undefined
  private exitConfirmTimer: ScheduledTimer | undefined
  private readonly jumpHint: JumpToLatestHint
  private notice: string | undefined
  private noticeTimer: ScheduledTimer | undefined
  private removeOverlayBadges: (() => void) | undefined
  private readonly originalFlash: TuiAltScreen['flash']
  private stepsView: StepsViewSetting = DEFAULT_SETTINGS.stepsView
  private sendWhileRunning: SendWhileRunning = DEFAULT_SETTINGS.sendWhileRunning

  /** Current session transition phase (stable when no transition is active). */
  get sessionPhase(): SessionPhase {
    return this.coordinator.phase
  }

  /** Whether a session transition is in flight. */
  get sessionBusy(): boolean {
    return this.coordinator.busy
  }

  /** Current committed session id, if any. */
  get currentSessionId(): string | undefined {
    return this.coordinator.currentSessionId
  }

  /** Current editor draft text (view seam for behavior tests). */
  get editorText(): string {
    return this.editor.text
  }

  /** Number of queued/interjected messages still pending in the live session. */
  get pendingSubmissionCount(): number {
    return this.presentation.pendingSubmissions.length
  }

  /** Narrow seam for the background workspace action dispatch (no controller reference). */
  backgroundWorkspaceActions(): ReturnType<BackgroundController['workspaceActions']> {
    return this.backgroundController.workspaceActions()
  }

  /** Number of committed view resets in this instance (single-frame final page guard). */
  get transcriptResetCount(): number {
    return this.viewResetCount
  }

  /** Current transcript render counters for deterministic performance assertions. */
  get transcriptRenderStats(): {
    readonly blocks: number
    readonly renderedBlocks: number
    readonly reusedBlocks: number
  } {
    return this.transcriptView.renderStats
  }

  get transcriptScrollTop(): number {
    return this.root.transcriptScrollTop
  }

  get transcriptFollowingEnd(): boolean {
    return this.root.isTranscriptFollowingEnd
  }

  scrollTranscriptBy(lines: number): number {
    return this.root.scrollTranscriptBy(lines)
  }

  scrollTranscriptTo(top: number): void {
    this.root.scrollTranscriptTo(top)
  }

  constructor(options: AppOptions) {
    this.options = options
    this.lastActivity = this.options.runtime.createLastActivityIndex()
    this.tui = options.tui
    this.i18n = options.i18n
    this.theme = options.theme
    this.scheduler = options.scheduler ?? createFallbackScheduler(options.clock ?? Date.now)
    this.imageLineCodec = options.imageLineCodec ?? fallbackImageLineCodec
    this.clock = options.clock ?? (() => this.scheduler.now())
    this.dialogs = new DialogHost({ onChange: () => this.renderDialogs() })
    this.presentation = new SessionPresentationStore({
      markUsed: (sessionId) => this.options.runtime.markUsed(sessionId),
    })
    this.notices = new NoticeService({
      notice: (level, messageKey, params) => this.pushNotice(level, messageKey, params),
      output: (text) => this.pushTextNotice(text),
    })
    this.prompts = new PromptService({
      dialogs: this.dialogs,
      i18n: this.i18n,
      theme: this.theme,
      modalMaxRows: () => this.modalMaxRows(),
      dockWindowSize: () => this.dockWindowSize(),
      requestRender: (force) => this.tui.requestRender(force),
    })
    const interactions = new InteractionRouter({
      dialogs: this.dialogs,
      prompts: this.prompts,
    })
    this.coordinator = new SessionCoordinator({
      runtime: this.options.runtime,
      presentation: this.presentation,
      interactions,
      clock: this.clock,
      submissionMode: () => this.sendWhileRunning,
      isClosing: () => this.quitting,
      ...(options.loadChunkSize === undefined ? {} : { loadChunkSize: options.loadChunkSize }),
      ...(options.yieldToLoop === undefined ? {} : { yieldToLoop: options.yieldToLoop }),
      closeDialogs: (reason) => {
        this.dialogs.closeAll(reason)
      },
      notice: (level, messageKey, params) => this.pushNotice(level, messageKey, params),
      onBeforePublish: () => this.stopStatusTimer(),
      recordVisit: (sessionId) => this.recordVisit(sessionId),
      restartDockGroups: () => this.restartDockGroups(),
      onTitleChanged: (sessionId, title) => this.sessionBrowser?.applyTitle(sessionId, title),
      resetTranscriptView: () => {
        this.viewResetCount += 1
        this.imageCache.invalidate()
        this.transcriptView.reset()
      },
      bindSessionLocation: (sessionId, cwd) => this.bindSessionLocation(sessionId, cwd),
      scrollTranscriptToEnd: () => this.root.scrollTranscriptToEnd(),
      onSessionReady: (agent) => {
        this.commands = this.buildCommands(agent)
        this.providerController.resolveEffectiveEffort()
      },
      onStatusChanged: () => this.refreshStatus(),
      onTranscriptChanged: () => this.refreshTranscript(),
      onJobHistoryChange: () => this.recomputeDockGroups(),
      onServiceGuard: () => this.guardServiceAvailability(),
      onTransitionChange: () => this.syncEditor(),
      onSwitchStart: () => {
        this.setPendingImages([])
        this.syncEditor()
      },
      onSwitchError: (error) => {
        if (error instanceof Error && error.message === 'SUBAGENT_OPEN_UNAVAILABLE') {
          this.pushNotice('warn', 'notice.subagent.openUnavailable')
          return
        }
        if (error instanceof Error && error.message === 'SUBAGENT_ANCESTRY_UNRESOLVED') {
          this.pushNotice('warn', 'notice.subagent.ancestryUnavailable')
          return
        }
        this.pushNotice('error', 'error.resume', { reason: errorMessage(error) })
      },
      onSwitchSettled: () => {
        this.syncEditor()
        if (!this.quitting) this.focusChat()
        this.tui.requestRender()
      },
    })
    this.providerController = new ProviderController({
      dialogs: this.dialogs,
      prompts: this.prompts,
      notices: this.notices,
      i18n: this.i18n,
      theme: this.theme,
      scheduler: this.scheduler,
      modalMaxRows: () => this.modalMaxRows(),
      dockWindowSize: () => this.dockWindowSize(),
      requestRender: (force) => this.tui.requestRender(force),
      providerAdmin: () => this.options.runtime.providerAdmin,
      llm: () => this.options.runtime.llm,
      agentDefaultModel: () => this.options.runtime.agentDefaultModel,
      currentAgent: () => this.coordinator.currentAgent,
      isRunning: () => this.isRunning(),
      isQuitting: () => this.quitting,
      canRunFlow: () => !this.quitting && !this.coordinator.busy,
      applySessionModel: async (selection, model) => {
        const adapter = this.coordinator.current
        if (adapter === undefined) throw new Error('No live session')
        const persistDefault = await adapter.selectModel(selection)
        adapter.modelChanged(model, this.isRunning())
        return persistDefault
      },
      onStatusChanged: () => this.refreshStatus(),
      onHostChanged: () => {
        if (this.mounted && !this.quitting) {
          this.refreshStatus()
          this.tui.requestRender()
        }
      },
      ...(options.openUrl === undefined ? {} : { openUrl: options.openUrl }),
      ...(options.providerDiscoveryTimeoutMs === undefined
        ? {}
        : { discoveryTimeoutMs: options.providerDiscoveryTimeoutMs }),
    })
    this.clipboard = options.clipboard ?? NO_CLIPBOARD
    this.clipboardText = options.clipboardText ?? createSystemClipboardTextWriter(options.terminal)
    this.pasteDirectory = options.pasteDirectory ?? ''
    this.backgroundController = new BackgroundController({
      tab: 'workspace',
      autoStart: false,
      scheduler: this.scheduler,
      ...(options.runtime.sessionStatus === undefined ? {} : { status: options.runtime.sessionStatus }),
      dialogs: this.dialogs,
      prompts: this.prompts,
      notices: this.notices,
      i18n: this.i18n,
      theme: this.theme,
      ...(options.home === undefined ? {} : { home: options.home }),
      modalMaxRows: () => this.modalMaxRows(),
      dockWindowSize: () => this.dockWindowSize(),
      fullscreenMaxRows: () => Math.max(1, this.options.terminal.rows),
      now: this.clock,
      requestRender: (force) => this.tui.requestRender(force),
      sessionQuery: () => this.options.runtime.sessionQuery,
      sessionProjectionCache: () => this.options.runtime.sessionProjectionCache,
      jobsService: () => this.options.runtime.jobs,
      agentTeams: () => this.options.runtime.agentTeams,
      subagentsService: () => this.options.runtime.subagents,
      workspaceRegistry: () => this.options.runtime.workspaceRegistry,
      flushPendingAttachments: () => this.options.runtime.flushPendingAttachments(),
      loader: (options) => this.options.runtime.loadBackgroundData(options),
      currentAgent: () => this.coordinator.currentAgent,
      currentSessionId: () => this.coordinator.currentSessionId,
      currentCwd: () => this.coordinator.currentCwd,
      jobHistory: () => {
        const adapter = this.coordinator.current
        return adapter === undefined
          ? undefined
          : {
              rows: adapter.jobHistoryRows,
              hydrated: adapter.isHydrated,
              isVisible: (id: string) => adapter.isJobVisible(id),
            }
      },
      lastActivity: (ids) => this.lastActivity.resolve(ids),
      onWorkspaceRegistryChanged: () => {
        void this.refreshWorkspaceTitles().then(() => {
          if (this.mounted && !this.quitting) this.publishDockGroups()
        })
      },
      enterSubagent: (row, rows) => this.enterSubagent(row, rows),
      session: {
        switchSession: (sessionId, cwd) => this.switchSession(sessionId, cwd),
        renameSession: (title) => this.renameSession(title),
      },
    })

    this.imageCache = new AttachmentImageCache(
      () => this.options.runtime.attachments,
      () => {
        this.transcriptView.invalidate()
        if (this.mounted && !this.quitting) this.tui.requestRender()
      },
    )
    this.imageRenderer = createImageBlockRenderer(this.imageCache, this.theme, {
      imageLineCodec: this.imageLineCodec,
      ...(options.imageCodec === undefined ? {} : { imageCodec: options.imageCodec }),
    })
    const transcriptHome = options.home ?? process.env.HOME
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
        ...(transcriptHome === undefined ? {} : { home: transcriptHome }),
        onCopyPath: (path) => {
          void this.copyPath(path)
        },
        onCopyCode: (text) => {
          void this.copyCodeBlock(text)
        },
        onHoverChange: () => {
          if (this.mounted && !this.quitting) this.tui.requestRender()
        },
        onExpandChange: () => this.presentation.noteTemporaryExpansionChange(),
        scheduler: this.scheduler,
        imageLineCodec: this.imageLineCodec,
      },
    )
    const persistedSettings = this.options.runtime.defaults?.settings()
    this.stepsView = persistedSettings?.stepsView ?? DEFAULT_SETTINGS.stepsView
    this.sendWhileRunning = persistedSettings?.sendWhileRunning ?? DEFAULT_SETTINGS.sendWhileRunning
    this.transcriptView.setStepsView(this.stepsView)
    this.transcriptView.setThinkingExpanded(persistedSettings?.thinkingView === 'expand')
    this.transcriptView.setToolsExpanded(persistedSettings?.toolsView === 'expand')
    this.preferencesController = new PreferencesController({
      dialogs: this.dialogs,
      prompts: this.prompts,
      notices: this.notices,
      i18n: this.i18n,
      theme: this.theme,
      modalMaxRows: () => this.modalMaxRows(),
      requestRender: (force) => this.tui.requestRender(force),
      currentAgent: () => this.coordinator.currentAgent,
      presets: () => this.options.runtime.agentPresets,
      permissions: () => this.options.runtime.permissionPresets,
      defaults: () => this.options.runtime.defaults,
      isBlankSession: (agent) => this.options.runtime.isBlankSession(agent),
      remote: (line, signal) => this.commands?.runRemote(line, signal) ?? Promise.resolve(false),
      ...(this.options.runtime.subagentModelSelection === undefined
        ? {}
        : { subagentModelSelection: this.options.runtime.subagentModelSelection }),
      viewSettings: {
        read: () => ({
          stepsView: this.stepsView,
          thinkingView: this.transcriptView.isThinkingExpanded ? 'expand' : 'fold',
          toolsView: this.transcriptView.isToolsExpanded ? 'expand' : 'fold',
          sendWhileRunning: this.sendWhileRunning,
        }),
        apply: (next) => {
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
        },
      },
    })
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
      this.providerController.onHostEvent(event)
    })
    this.workingLabel = new WorkingLabel(this.i18n, this.theme, this.clock)
    this.attachmentStrip = new AttachmentStrip(this.i18n, this.theme, {
      preview: createPendingImagePreview(
        this.theme,
        () => {
          this.attachmentStrip.invalidate()
          this.tui.requestRender()
        },
        options.imageCodec === undefined ? {} : { imageCodec: options.imageCodec },
      ),
      onRemove: (index) => this.removePendingImageAt(index),
      onExit: () => this.focusChat(),
      onChange: () => this.tui.requestRender(),
    })

    this.fileCompletion = new FileCompletionProvider({
      // Read through the runtime on every lookup: the service may finish its
      // async init after construction, and a snapshot would disable `@` for
      // the rest of the session.
      files: () => options.runtime.workspaceFiles,
      scope: { sessionId: '', workspaceRoot: this.coordinator.currentCwd },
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

    this.jumpHint = renderJumpToLatestHint(this.i18n, this.theme)
    this.root = createLayout({
      transcript: this.transcriptView,
      clearTranscriptHover: () => {
        if (this.transcriptView.clearHover()) this.tui.requestRender()
      },
      working: this.workingLabel,
      attachments: this.attachmentStrip,
      editor: this.editor.component,
      statusBar: this.statusBar,
      theme: this.theme,
    })
    this.removeOverlayBadges = installAltScreenOverlayBadges(this.tui, (width, height) =>
      this.overlayBadges(width, height),
    )
    this.originalFlash = this.tui.flash.bind(this.tui)
    this.tui.flash = (message, durationMs) => this.showNotice(message, durationMs)
    this.branchController = new BranchController({
      dialogs: this.dialogs,
      notices: this.notices,
      i18n: this.i18n,
      theme: this.theme,
      modalMaxRows: () => this.modalMaxRows(),
      view: {
        isStarted: () => this.started,
        isQuitting: () => this.quitting,
        isRunning: () => this.isRunning(),
        hasPendingSubmissions: () => this.presentation.pendingSubmissions.length > 0,
        hasPendingImages: () => this.pendingImages.length > 0,
        editorHasText: () => this.editor.text !== '',
        transcriptState: () => this.presentation.baseState,
        viewState: () => this.presentation.state,
      },
      session: {
        busy: () => this.coordinator.busy,
        fork: (input) => this.coordinator.fork(input),
      },
      editorSetText: (text) => this.editor.setText(text),
      refocus: () => this.renderDialogs(),
      transcript: {
        reveal: (target) => this.transcriptView.reveal(target),
        renderNow: () => this.tui.renderNow(true),
        lineOf: (target) => this.transcriptView.lineOf(target),
        scrollToLine: (line) => this.root.scrollTranscriptToLine(line),
        requestRender: () => this.tui.requestRender(),
      },
    })
    this.removeInputListener = this.tui.addInputListener((data) => this.handleGlobalInput(data))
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
    this.workingLabel.setTransient(this.i18n.t('status.dshStarting'), 'warning')
    this.refreshStatus()
    // Create the picker before the session opens so live title events and
    // `/rename` during the first turn still reach its in-memory title map.
    this.ensureSessionBrowser()
    await this.refreshWorkspaceTitles()
    try {
      const started = await this.coordinator.startSession(sessionId)
      if (!started) return
    } catch (error) {
      // `started` stays false so a caller can retry; show why the attempt failed
      // instead of falling through to the idle shortcut row.
      this.clearStartupHint()
      this.workingLabel.setTransient(this.i18n.t('status.dshFailed'), 'warning')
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
      if (this.resumeHistoryFailureReported) return
      this.resumeHistoryFailureReported = true
      process.stderr.write(`dsh-jing-tui: resume history not saved: ${errorMessage(error)}\n`)
    }
  }

  /** Drop one cleared id from the durable order and its observed status. */
  private removeResumeHistory(id: string): void {
    if (id === this.coordinator.currentSessionId) return
    const index = this.visitedSessionIds.indexOf(id)
    if (index >= 0) {
      this.visitedSessionIds.splice(index, 1)
      this.persistResumeHistory()
    }
    this.options.runtime.sessionStatus?.set(id, undefined)
  }

  /** Clear all but the live session; a missing current id clears everything. */
  private clearResumeHistory(): void {
    const current = this.coordinator.currentSessionId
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
  private ensureSessionBrowser(): SessionBrowserLike | undefined {
    this.sessionBrowser ??= this.options.runtime.createSessionBrowser({
      lastActivity: (ids) => this.lastActivity.resolve(ids),
      cwd: this.coordinator.currentCwd,
    })
    this.sessionBrowser?.setCwd(this.coordinator.currentCwd)
    return this.sessionBrowser
  }

  /**
   * Load workspace titles into a bounded cache off the status/dock paint path.
   * The registry read is asynchronous from the caller's perspective and is only
   * performed on session boundaries and explicit workspace mutations.
   */
  private async refreshWorkspaceTitles(): Promise<void> {
    const registry = this.options.runtime.workspaceRegistry
    const generation = ++this.workspaceTitleGeneration
    if (registry === undefined) {
      this.workspaceTitles.clear()
      return
    }
    // Defer the registry read out of the synchronous status-bar render path.
    await Promise.resolve()
    if (this.quitting || generation !== this.workspaceTitleGeneration) return
    let entities: ReturnType<typeof registry.list>
    try {
      entities = registry.list()
    } catch {
      return
    }
    const next = new Map<string, string | null>()
    for (const entity of entities) {
      const title = entity.title.trim()
      next.delete(entity.path)
      next.set(entity.path, title === '' ? null : title)
      while (next.size > MAX_WORKSPACE_TITLE_CACHE) {
        const oldest = next.keys().next().value
        if (oldest === undefined) break
        next.delete(oldest)
      }
    }
    if (generation !== this.workspaceTitleGeneration) return
    this.workspaceTitles.clear()
    for (const [path, title] of next) this.workspaceTitles.set(path, title)
  }

  /**
   * Registry title for one resume workspace heading. The picker renders
   * synchronously, so this reads only the bounded cache; an absent or blank
   * entry lets the modal fall back to the path tail.
   */
  private workspaceNameOf(cwd: string): string | undefined {
    const title = this.workspaceTitles.get(cwd)
    return title === null ? undefined : title
  }

  /** Dock workspace field: registry title, else the path tail, else `--`. */
  private dockWorkspace(): string {
    return dockWorkspaceName(this.coordinator.currentCwd, this.workspaceNameOf(this.coordinator.currentCwd))
  }

  /** Swap the starting hint for the two-second started notice. */
  private markStarted(): void {
    if (this.quitting) return
    this.workingLabel.setTransient(this.i18n.t('status.dshStarted'), 'success')
    this.refreshStatus()
    if (this.startupHintTimer !== undefined) this.startupHintTimer.cancel()
    const timer = this.scheduler.setTimeout(() => {
      this.startupHintTimer = undefined
      this.workingLabel.setTransient(undefined)
      this.refreshStatus()
    }, this.options.startupHintMs ?? 2000)
    timer.unref?.()
    this.startupHintTimer = timer
  }

  private clearStartupHint(): void {
    if (this.startupHintTimer !== undefined) {
      this.startupHintTimer.cancel()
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
    this.coordinator.beginShutdown()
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
    this.clearExitConfirm(false)
    this.clearNotice(false)
    this.removeOverlayBadges?.()
    this.removeOverlayBadges = undefined
    this.tui.flash = this.originalFlash
    this.workspaceTitleGeneration += 1
    this.workspaceTitles.clear()
    try {
      this.imageCache.clear()
    } catch {
      // Image cache release is isolated from session/runtime teardown.
    }
    try {
      this.transcriptView.dispose()
    } catch {
      // Hover timer cleanup is isolated from session/runtime teardown.
    }
    try {
      this.dialogs.closeAll('shutdown')
    } catch {
      // A broken modal cancel must not skip session/runtime cleanup.
    }
    try {
      this.editor.setDisabled(true)
    } catch {
      // The editor is torn down with the terminal.
    }
    try {
      await this.coordinator.shutdown()
    } catch {
      // Session teardown is isolated; runtime.dispose still releases handles.
    }
    try {
      this.sessionBrowser?.dispose()
    } catch {
      // View cleanup is independent from session/runtime teardown.
    }
    this.presentation.dispose()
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

  /** Bind the visible workspace/session identity to the committed session. */
  private bindSessionLocation(sessionId: string, cwd: string): void {
    this.gitBranch = this.options.readGitBranch?.(cwd)
    this.fileCompletion.setScope({ sessionId, workspaceRoot: cwd })
    this.sessionBrowser?.setCwd(cwd)
    if (!this.workspaceTitles.has(cwd)) {
      void this.refreshWorkspaceTitles().then(() => {
        if (this.mounted && !this.quitting && this.coordinator.currentCwd === cwd) this.publishDockGroups()
      })
    }
  }

  /** Build the command surface for the live session. */
  private buildCommands(agent: NonNullable<SessionFeed['agent']>): CommandRouter {
    return new CommandRouter({
      i18n: this.i18n,
      notice: this.notices,
      gateway: this.options.runtime.createCommandGateway(agent),
      handlers: {
        new: () => this.coordinator.requestNewSession(),
        resume: () => this.showResume(),
        model: () => this.providerController.showModel(),
        effort: () => this.providerController.showEffort(),
        provider: () => this.providerController.showProvider(),
        login: () => this.providerController.showLogin(),
        logout: () => this.providerController.showLogout(),
        permission: ({ line, rawInput, signal }) =>
          this.preferencesController.executePermission(line, rawInput, signal),
        preset: ({ rawInput }) => this.preferencesController.executePreset(rawInput),
        settings: () => this.preferencesController.showSettings(),
        bg: () => {
          void this.backgroundController.show('workspace')
        },
        jobs: () => {
          void this.backgroundController.show('jobs')
        },
        team: () => {
          void this.backgroundController.show('team')
        },
        subagents: () => {
          void this.backgroundController.show('subagents')
        },
        parent: async () => {
          await this.coordinator.exitSubagent()
        },
        tree: () => this.branchController.showTree(),
        fork: () => this.branchController.showBranch(),
        rename: ({ rawInput }) => this.renameSession(rawInput),
        help: () => this.showHelp(),
        quit: () => {
          void this.quit(0)
        },
      },
    })
  }

  async switchSession(sessionId?: string, cwd?: string): Promise<void> {
    await this.refreshWorkspaceTitles()
    await this.coordinator.switchSession(sessionId, cwd)
  }

  private enterSubagent(row: SubagentSummary, rows: readonly SubagentSummary[]): Promise<void> {
    return this.coordinator.enterSubagent({ row, rows })
  }

  private requestSessionSwitch(row: SessionRow): Promise<void> {
    return this.coordinator.resumeSession(row.id)
  }

  private async submit(text: string): Promise<void> {
    if (this.quitting || this.coordinator.busy || this.exitSessionBusy || !this.started) throw new Error('TUI is busy')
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
    const adapter = this.coordinator.current
    if (adapter === undefined) throw new Error('No live session')
    if (this.coordinator.currentSubagentReadOnly) throw new SubagentReadOnlyError()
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
    if (error instanceof SubagentReadOnlyError) {
      this.pushNotice('warn', 'notice.subagent.readOnly')
      return
    }
    this.pushNotice('error', 'error.submit', { reason: errorMessage(error) })
  }

  private setPendingImages(images: PendingImage[]): void {
    this.pendingImages = images
    this.attachmentStrip.setImages(images)
    // Removing the last image hides the focused strip; keep the keyboard on a
    // visible component instead of leaving focus on a zero-row attachment bar.
    if (images.length === 0 && this.attachmentStrip.focused && !this.coordinator.busy && !this.quitting) {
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

  /** Append images up to the pending cap, warning once when the cap is reached. */
  private appendPendingImages(images: readonly ClipboardImage[]): void {
    if (images.length === 0) return
    const next = [...this.pendingImages]
    let limited = false
    for (const image of images) {
      if (next.length >= MAX_PENDING_IMAGES) {
        limited = true
        break
      }
      const extension = extensionForImageMimeType(image.mediaType) ?? 'png'
      this.imageCounter += 1
      next.push({
        data: image.data,
        mediaType: image.mediaType,
        name: `image-${this.imageCounter}.${extension}`,
      })
    }
    if (limited) this.pushNotice('warn', 'error.imageLimit', { count: MAX_PENDING_IMAGES })
    if (next.length !== this.pendingImages.length) this.setPendingImages(next)
  }

  /**
   * ctrl+v: clipboard files and text remain editor text; an image becomes a
   * pending attachment that is admitted with the next message. Image files
   * copied from a file manager never expose their original path: they become
   * pending attachments when the profile has an attachment store, otherwise
   * they are copied to an anonymized temp path. When the profile has no
   * attachment store, pasted images fall back to pi's temp-file path so the
   * model can still read the image with `read_image`.
   */
  private async pasteFromClipboard(): Promise<void> {
    if (!this.started || this.quitting || this.coordinator.busy) return
    const generation = ++this.pasteGeneration
    this.pasteAbort?.abort()
    const controller = new AbortController()
    this.pasteAbort = controller
    try {
      const paste = await this.clipboard.read(controller.signal)
      if (generation !== this.pasteGeneration || this.quitting || this.coordinator.busy) return
      if (paste === null) return
      if (this.dialogs.hasOpen || !this.editor.editor.focused) return
      if (paste.kind === 'image' && this.options.runtime.attachments !== undefined) {
        this.appendPendingImages([paste.image])
        return
      }
      if (paste.kind === 'files') {
        const paths = paste.paths.filter((path) => !hasUnsafePathCharacters(path))
        if (paths.length === 0) throw new Error('clipboard paths contain control characters')
        const readImageFile = this.options.readClipboardImageFile
        const hasAttachments = this.options.runtime.attachments !== undefined
        const remaining: string[] = []
        const pending: ClipboardImage[] = []
        for (const path of paths) {
          const image = readImageFile === undefined ? null : await readImageFile(path)
          if (generation !== this.pasteGeneration || this.quitting || this.coordinator.busy) return
          if (image === null) {
            remaining.push(path)
            continue
          }
          if (hasAttachments) {
            pending.push(image)
            continue
          }
          const writeImage = this.options.writeClipboardImage
          if (writeImage === undefined) throw new Error('clipboard image writer is unavailable')
          remaining.push(await writeImage(image, this.pasteDirectory))
          if (generation !== this.pasteGeneration || this.quitting || this.coordinator.busy) return
        }
        if (
          generation !== this.pasteGeneration ||
          this.quitting ||
          this.coordinator.busy ||
          this.dialogs.hasOpen ||
          !this.editor.editor.focused
        )
          return
        if (pending.length > 0) this.appendPendingImages(pending)
        if (remaining.length === 0) {
          this.tui.requestRender()
          return
        }
        this.editor.insertText(sanitizeClipboardText(remaining.join('\n')))
        this.tui.requestRender()
        return
      }
      let text: string
      if (paste.kind === 'image') {
        const writeImage = this.options.writeClipboardImage
        if (writeImage === undefined) throw new Error('clipboard image writer is unavailable')
        text = sanitizeClipboardText(await writeImage(paste.image, this.pasteDirectory))
      } else {
        text = sanitizeClipboardText(paste.text)
      }
      if (
        generation !== this.pasteGeneration ||
        this.quitting ||
        this.coordinator.busy ||
        this.dialogs.hasOpen ||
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
    await this.copyTextToClipboard(payload.text)
  }

  /** Presented file copy: the clicked row writes its full path without touching focus or sessions. */
  private async copyPath(path: string): Promise<void> {
    if (path.trim() === '') return
    await this.copyTextToClipboard(path)
  }

  /** Assistant code-block copy: write the already sanitized block text and flash the result. */
  private async copyCodeBlock(text: string): Promise<void> {
    if (text.trim() === '') return
    await this.copyTextToClipboard(text)
  }

  private async copyTextToClipboard(text: string): Promise<void> {
    let result: boolean | string
    try {
      result = await this.clipboardText.write(text)
    } catch {
      result = false
    }
    if (!this.mounted || this.quitting) return
    this.tui.flash(this.i18n.t(result === true ? 'transcript.copy.copied' : 'transcript.copy.failed'))
  }

  /**
   * Show a transient centered badge instead of pi-tui's top-right flash. The
   * copy path and pi-tui's drag-selection copy both go through `tui.flash`.
   */
  private showNotice(message: string, durationMs = 1_000): void {
    if (this.quitting) return
    this.clearNotice(false)
    const normalized = message === 'Copied!' ? this.i18n.t('transcript.copy.copied') : message
    this.notice = sanitizeLine(normalized)
    const timer = this.scheduler.setTimeout(
      () => {
        this.noticeTimer = undefined
        this.notice = undefined
        if (!this.quitting) this.tui.requestRender()
      },
      Math.max(0, durationMs),
    )
    timer.unref?.()
    this.noticeTimer = timer
    this.tui.requestRender()
  }

  private clearNotice(repaint = true): void {
    if (this.noticeTimer !== undefined) {
      this.noticeTimer.cancel()
      this.noticeTimer = undefined
    }
    const had = this.notice !== undefined
    this.notice = undefined
    if (had && repaint && !this.quitting) this.tui.requestRender()
  }

  /**
   * Paint the jump-to-latest badge at the transcript's bottom row and the copy
   * notice two rows above it when both are visible (one untouched row between).
   * Only each badge's own columns are composited; the rest of the row remains.
   */
  private overlayBadges(width: number, height: number): readonly AltScreenOverlayBadge[] {
    if (this.quitting || width <= 0 || height <= 0) return []
    const badges: AltScreenOverlayBadge[] = []
    const bottomRow = Math.min(height - 1, Math.max(0, this.root.transcriptViewportHeight - 1))
    const jumpVisible = !this.dialogs.hasOpen && !this.root.isFollowingEnd && this.jumpHint.text !== ''
    if (jumpVisible) {
      const placed = layoutCenteredBadge(this.jumpHint, width)
      if (placed !== undefined) badges.push({ row: bottomRow, col: placed.col, text: placed.text })
    }
    if (this.notice !== undefined) {
      const badge = {
        text: ` ${this.notice} `,
        paint: (value: string) => this.theme.userLabel(value),
      }
      const placed = layoutCenteredBadge(badge, width)
      if (placed !== undefined) {
        const row = jumpVisible ? Math.max(0, bottomRow - 2) : bottomRow
        badges.push({ row: Math.min(height - 1, row), col: placed.col, text: placed.text })
      }
    }
    return badges
  }

  private handleGlobalInput(data: string): TuiInputListenerResult | undefined {
    // Global listeners run before pi-tui filters Kitty key-release frames, so a
    // release would otherwise toggle shortcuts a second time.
    if (isKeyRelease(data)) return undefined
    if (this.exitConfirm !== undefined) {
      const key = this.exitKeyFor(data)
      const matching =
        key !== undefined &&
        key === this.exitConfirm.key &&
        !this.dialogs.hasOpen &&
        this.started &&
        !this.quitting &&
        !this.coordinator.busy
      if (!matching) this.clearExitConfirm()
    }
    if (!matchesKey(data, 'escape')) this.branchController.clearEscape()

    if (
      !this.dialogs.hasOpen &&
      this.started &&
      !this.quitting &&
      !this.coordinator.busy &&
      this.editor.editor.focused &&
      this.pendingImages.length > 0 &&
      matchesKey(data, 'shift+tab')
    ) {
      this.tui.setFocus(this.attachmentStrip)
      this.tui.requestRender()
      return { consume: true }
    }

    if (
      !this.dialogs.hasOpen &&
      this.started &&
      this.editor.editor.focused &&
      (matchesKey(data, 'ctrl+v') || (process.platform === 'win32' && matchesKey(data, 'alt+v')))
    ) {
      void this.pasteFromClipboard()
      return { consume: true }
    }

    if (this.dialogs.hasOpen) {
      if (matchesKey(data, 'ctrl+c')) {
        this.dialogs.cancelTop('ctrl-c')
        return { consume: true }
      }
      return undefined
    }

    // Before the initial session is ready, the editor accepts and preserves
    // pre-input, but App-level commands/shortcuts must not run or clear it.
    if (!this.started) return undefined

    if (this.canQuickSwitch() && (matchesKey(data, 'tab') || matchesKey(data, 'shift+tab'))) {
      const direction = matchesKey(data, 'shift+tab') ? -1 : 1
      void this.quickSwitchSession(direction)
      return { consume: true }
    }

    if (matchesKey(data, 'ctrl+q')) {
      if (this.quitting || this.coordinator.busy || this.quickSwitchBusy || this.exitSessionBusy) {
        return { consume: true }
      }
      if (this.coordinator.currentSubagent !== undefined) {
        void this.coordinator.exitSubagent()
        return { consume: true }
      }
      void this.exitCurrentSession()
      return { consume: true }
    }

    if (matchesKey(data, 'escape') && this.started && this.editor.editor.focused) {
      // Popup lists and approval/question dialogs own esc first; only when
      // nothing else consumes it does esc cancel pending input or interrupt
      // a running agent.
      if (this.editor.editor.isShowingAutocomplete()) {
        this.branchController.clearEscape()
        return undefined
      }
      if (!this.quitting && !this.coordinator.busy && this.presentation.pendingSubmissions.length > 0) {
        this.branchController.clearEscape()
        this.undoPending()
        return { consume: true }
      }
      if (!this.quitting && !this.coordinator.busy && this.isCurrentAgentBusy()) {
        this.branchController.clearEscape()
        this.interruptCurrentAgent()
        return { consume: true }
      }
      // The first esc keeps its editor meaning. A second one within the window
      // starts a branch, but only when nothing unsent would be overwritten.
      return this.branchController.handleEditorEscape(this.clock()) === 'consume' ? { consume: true } : undefined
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
    if (matchesKey(data, 'ctrl+l')) {
      if (this.editor.text !== '') return undefined
      if (this.transcriptView.toggleTodo()) {
        this.tui.requestRender()
        return { consume: true }
      }
      return undefined
    }
    if (matchesKey(data, 'ctrl+t')) {
      const expanded = !this.transcriptView.isThinkingExpanded
      this.preferencesController.setViewSetting('thinkingView', expanded)
      this.tui.requestRender()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+o')) {
      const expanded = !this.transcriptView.isToolsExpanded
      this.preferencesController.setViewSetting('toolsView', expanded)
      this.tui.requestRender()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+c')) {
      // A switch/quit in flight owns the session; do not race it with another quit.
      if (this.quitting || this.coordinator.busy) return { consume: true }
      // A second press after arming must still exit even if an async paste wrote input.
      if (this.exitConfirm?.key === 'ctrl+c') {
        this.handleExitKey('ctrl+c', false)
        return { consume: true }
      }
      // Idle or running: clear pending input first, never interrupt the agent.
      if (this.editor.text !== '') {
        this.editor.clear()
        this.tui.requestRender()
        return { consume: true }
      }
      if (this.pendingImages.length > 0) {
        this.setPendingImages([])
        return { consume: true }
      }
      this.handleExitKey('ctrl+c', false)
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+d')) {
      if (this.quitting || this.coordinator.busy) return undefined
      this.handleExitKey('ctrl+d', this.editor.text !== '' || this.pendingImages.length > 0)
      return { consume: true }
    }
    return undefined
  }

  private exitKeyFor(data: string): ExitConfirmKey | undefined {
    if (matchesKey(data, 'ctrl+c')) return 'ctrl+c'
    if (matchesKey(data, 'ctrl+d')) return 'ctrl+d'
    return undefined
  }

  /** First press arms a two-press confirmation; the matching second press exits. */
  private handleExitKey(key: ExitConfirmKey, input: boolean): void {
    if (this.exitConfirm?.key === key) {
      this.clearExitConfirm(false)
      void this.quit(0)
      return
    }
    const working = this.hasWorkingAgent()
    if (!input && !working) {
      this.clearExitConfirm(false)
      void this.quit(0)
      return
    }
    this.exitConfirmTimer?.cancel()
    this.exitConfirm = { key, input, working }
    this.workingLabel.setExitConfirm(this.exitConfirm)
    const timer = this.scheduler.setTimeout(() => {
      this.exitConfirmTimer = undefined
      this.exitConfirm = undefined
      this.workingLabel.setExitConfirm(undefined)
      if (!this.quitting) this.tui.requestRender()
    }, EXIT_CONFIRM_MS)
    timer.unref?.()
    this.exitConfirmTimer = timer
    this.tui.requestRender()
  }

  private clearExitConfirm(repaint = true): void {
    const had = this.exitConfirm !== undefined || this.exitConfirmTimer !== undefined
    this.exitConfirmTimer?.cancel()
    this.exitConfirmTimer = undefined
    this.exitConfirm = undefined
    if (!had) return
    this.workingLabel.setExitConfirm(undefined)
    if (repaint && !this.quitting) this.tui.requestRender()
  }

  /** Whether the current agent (or entered subagent) has active work to cancel. */
  private isCurrentAgentBusy(): boolean {
    return (
      this.isRunning() ||
      this.presentation.status?.compacting === true ||
      this.coordinator.current?.currentStatus.compacting === true
    )
  }

  private hasRunningSubagent(): boolean {
    if ((this.dockGroups?.subagents?.running ?? 0) > 0) return true
    const adapter = this.coordinator.current
    const rows = this.dockSubagentsSessionId === adapter?.sessionId ? this.dockSubagents : undefined
    if (rows === undefined) return false
    const status = this.options.runtime.sessionStatus
    return rows.some((row) => row.kind === 'child' && subagentIsLive(row, status))
  }

  private hasOtherWorkingAgent(): boolean {
    const status = this.options.runtime.sessionStatus
    if (status === undefined) return false
    const adapter = this.coordinator.current
    const rows = this.dockSubagentsSessionId === adapter?.sessionId ? this.dockSubagents : undefined
    const subagentIds = new Set((rows ?? []).filter((row) => row.kind === 'child').map((row) => row.id))
    return status.hasOtherRunningTopLevel(subagentIds)
  }

  /** Current or other-workspace agent work that makes quitting require confirmation. */
  private hasWorkingAgent(): boolean {
    return this.isCurrentAgentBusy() || this.hasRunningSubagent() || this.hasOtherWorkingAgent()
  }

  private interruptCurrentAgent(): void {
    try {
      this.coordinator.current?.cancel()
      this.refreshStatus()
    } catch (error) {
      this.pushNotice('error', 'error.interrupt', { reason: errorMessage(error) })
    }
  }

  private renderDialogs(): void {
    this.branchController.clearEscape()
    const top = this.dialogs.top
    if (top === undefined) {
      this.root.setModal(undefined)
      this.syncEditor()
      // While switching or quitting the editor must stay unfocused; the
      // switch/quit path restores focus once the session is settled.
      if (!this.quitting && !this.coordinator.busy) this.focusChat()
    } else {
      this.root.setModal(top.view as Component)
      this.syncEditor()
      this.tui.setFocus(top.view as Component)
    }
    this.tui.requestRender(true)
  }

  private syncEditor(): void {
    this.editor.setDisabled(this.quitting || this.coordinator.busy || this.dialogs.hasOpen)
  }

  /** esc: remove the newest message DSH still holds in the inbox. */
  private undoPending(): void {
    const adapter = this.coordinator.current
    const latest = this.presentation.pendingSubmissions.at(-1)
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

  /** Refresh the visible transcript projection; safe after teardown (no repaint). */
  refreshTranscript(): void {
    if (this.quitting) return
    const state = this.presentation.state
    if (state === undefined) return
    this.transcriptView.setState(state, this.presentation.draft)
    this.syncSpinnerTimer()
    this.tui.requestRender()
  }

  private refreshStatus(): void {
    if (this.quitting) return
    const snapshot = this.presentation.status
    const subagent = this.coordinator.currentSubagent
    this.workingLabel.setContext(
      subagent === undefined ? undefined : { path: subagent.path, readOnly: this.coordinator.currentSubagentReadOnly },
    )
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
    this.syncStatusTimer()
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
    const adapter = this.coordinator.current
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
    this.syncStatusTimer()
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
    if (this.dockGroupsTimer !== undefined) this.dockGroupsTimer.cancel()
    const timer = this.scheduler.setTimeout(() => {
      this.dockGroupsTimer = undefined
      void this.refreshDockSubagents(generation)
    }, delayMs)
    timer.unref?.()
    this.dockGroupsTimer = timer
  }

  private async refreshDockSubagents(generation: number): Promise<void> {
    if (this.quitting || this.dockGroupsStopped) return
    const adapter = this.coordinator.current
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
    if (this.coordinator.currentSessionId !== sessionId) return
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
      this.dockGroupsTimer.cancel()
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
    const adapter = this.coordinator.current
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
      this.dockGroupsTimer.cancel()
      this.dockGroupsTimer = undefined
    }
    this.dockGroupsAbort?.abort()
    this.dockGroupsAbort = undefined
    this.removeSessionStatusListener?.()
    this.removeProviderListener?.()
    this.removeProviderListener = undefined
    this.providerController.dispose()
    this.backgroundController.dispose()
  }

  /**
   * Assemble the dock status from the live session. Services are read here, not
   * in the renderer: the status bar stays a pure component. Missing values are
   * omitted so it can show its own placeholder instead of inventing one.
   */
  private statusData(): StatusBarData {
    const agent = this.coordinator.currentAgent
    const selection = agent === undefined ? undefined : currentSelection(agent)
    // A session records an effort only when one was pinned. Otherwise the
    // adapter applies its own default, resolved for display but never saved.
    const defaults = this.attempt(() => this.options.runtime.agentDefaultModel?.currentSelection())
    const effort = selection?.reasoningEffort ?? this.providerController.effectiveEffort ?? defaults?.reasoningEffort
    const sessionName = this.presentation.baseState?.title ?? this.coordinator.currentSubagent?.path
    // Optional services: a deployment without permission presets or a preset
    // registry still renders, with `--` in the affected field.
    const permission =
      agent === undefined
        ? undefined
        : this.attempt(() => this.options.runtime.permissionPresets?.current(agent.session))
    const preset =
      agent === undefined
        ? undefined
        : this.attempt(() => this.options.runtime.agentPresets?.composedPreset?.(agent.ctx))
    const ownStatus = this.presentation.status
    const backgroundRate = this.backgroundTokenRate()
    const snapshot =
      ownStatus === undefined
        ? undefined
        : backgroundRate === undefined
          ? ownStatus
          : { ...ownStatus, tokenRate: backgroundRate }
    return {
      workspace: this.dockWorkspace(),
      ...(effort === undefined ? {} : { effort }),
      ...(sessionName === undefined ? {} : { sessionName }),
      ...(this.gitBranch === undefined ? {} : { gitBranch: this.gitBranch }),
      ...(permission === undefined ? {} : { permission }),
      ...(preset === undefined ? {} : { preset }),
      ...(this.dockGroups === undefined ? {} : { groups: this.dockGroups }),
      ...(snapshot === undefined ? {} : { snapshot }),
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
      this.spinnerTimer = this.scheduler.setInterval(() => {
        if (this.quitting) {
          this.stopSpinnerTimer()
          return
        }
        this.tui.requestRender()
      }, SPINNER_FRAME_MS)
      this.spinnerTimer.unref?.()
    } else if (!active && this.spinnerTimer !== undefined) {
      this.spinnerTimer.cancel()
      this.spinnerTimer = undefined
    }
  }

  private stopSpinnerTimer(): void {
    if (this.spinnerTimer !== undefined) {
      this.spinnerTimer.cancel()
      this.spinnerTimer = undefined
    }
  }

  private startStatusTimer(): void {
    if (this.statusTimer !== undefined) return
    this.statusTimer = this.scheduler.setInterval(() => {
      const adapter = this.coordinator.current
      if (adapter === undefined) return
      this.presentation.setStatus(adapter.currentStatus)
      this.statusBar.setData(this.statusData())
      this.tui.requestRender()
    }, 1_000)
    this.statusTimer.unref?.()
  }

  private stopStatusTimer(): void {
    if (this.statusTimer === undefined) return
    this.statusTimer.cancel()
    this.statusTimer = undefined
  }

  /** Keep the elapsed/rate tick alive for the bound agent or its running descendants. */
  private syncStatusTimer(): void {
    if (this.quitting) {
      this.stopStatusTimer()
      return
    }
    const sessionId = this.coordinator.currentSessionId
    const background =
      sessionId !== undefined && this.options.runtime.backgroundTokenRates?.hasRunningDescendant(sessionId) === true
    if (this.isRunning() || background) this.startStatusTimer()
    else this.stopStatusTimer()
  }

  /**
   * Live rate of background subagent work while the bound session itself is
   * between streams (for example while waiting on a delegated task).
   */
  private backgroundTokenRate(): number | undefined {
    const sessionId = this.coordinator.currentSessionId
    const rates = this.options.runtime.backgroundTokenRates
    if (sessionId === undefined || rates === undefined) return undefined
    if (this.coordinator.current?.currentDraft.active === true) return undefined
    return rates.descendantRate(sessionId, this.clock())
  }

  isRunning(): boolean {
    return (
      this.presentation.status?.phase === 'running' ||
      this.presentation.status?.phase === 'cancelling' ||
      this.coordinator.current?.currentStatus.phase === 'running' ||
      this.coordinator.current?.currentStatus.phase === 'cancelling' ||
      this.options.runtime.agent?.status === 'running'
    )
  }

  private focusChat(): void {
    this.tui.setFocus(this.editor.editor)
    this.tui.requestRender()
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
    const adapter = this.coordinator.current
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

  /** Archived session ids hidden from `/resume`; degrade to empty when the registry is unavailable. */
  private archivedSessionIds(): ReadonlySet<string> {
    try {
      return new Set((this.options.runtime.workspaceRegistry?.archivedSessionIds ?? []).map(String))
    } catch {
      return new Set()
    }
  }

  /** Fixed-order projection shared by `/resume` and empty-editor quick switching. */
  private orderedResumeRows(rows: readonly SessionRow[]): readonly SessionRow[] {
    const current = this.coordinator.currentSessionId
    const archived = this.archivedSessionIds()
    return orderResumeRows(rows, this.visitedSessionIds, current, {
      workspaceTitleOf: (cwd) => this.workspaceNameOf(cwd),
    }).filter((row) => row.id === current || !archived.has(row.id))
  }

  /** Drop visited ids missing from a successful corpus read; returns whether history changed. */
  private pruneResumeHistory(rows: readonly SessionRow[]): boolean {
    const listed = new Set(rows.map((row) => row.id))
    const current = this.coordinator.currentSessionId
    const kept = this.visitedSessionIds.filter((id) => id === current || listed.has(id))
    if (kept.length === this.visitedSessionIds.length) return false
    this.visitedSessionIds.length = 0
    this.visitedSessionIds.push(...kept)
    this.persistResumeHistory()
    return true
  }

  /** Empty, idle, focused prompt with no dialog or pending attachment may quick-switch. */
  private canQuickSwitch(): boolean {
    return (
      this.started &&
      !this.quitting &&
      !this.coordinator.busy &&
      !this.exitSessionBusy &&
      !this.dialogs.hasOpen &&
      this.editor.editor.focused &&
      this.editor.text === '' &&
      this.pendingImages.length === 0
    )
  }

  /** Membership ids requested by both `/resume` and quick switching, capped at 20. */
  private resumeWantedSessionIds(currentSessionId = this.coordinator.currentSessionId): string[] {
    return [
      ...new Set([...(currentSessionId === undefined ? [] : [currentSessionId]), ...this.visitedSessionIds]),
    ].slice(0, RESUME_HISTORY_LIMIT)
  }

  /**
   * Whether the current session still has work that must keep it resident:
   * running/cancelling/compacting agent, an open turn, queued messages, or a
   * live background job/subagent. Mirrors the switch-away park decision.
   */
  private async currentSessionHasUnfinishedWork(): Promise<boolean> {
    if (this.isCurrentAgentBusy()) return true
    const adapter = this.coordinator.current
    if (adapter === undefined) return false
    if (adapter.state.turnStartedAt !== undefined || this.presentation.baseState?.turnStartedAt !== undefined) {
      return true
    }
    if (adapter.pendingSubmissions.length > 0 || this.presentation.pendingSubmissions.length > 0) return true
    if (this.hasRunningSubagent()) return true
    if ((this.dockGroups?.jobs?.running ?? 0) > 0) return true
    try {
      return await this.options.runtime.shouldParkCurrent()
    } catch {
      // An uncertain host answer must keep work resident rather than release it.
      return true
    }
  }

  /** Whether the current session is still the untouched initial blank session. */
  private currentSessionIsNew(): boolean {
    const agent = this.coordinator.currentAgent
    if (agent === undefined) return true
    const runtimeBlank = this.options.runtime.isBlankSession(agent)
    if (runtimeBlank !== undefined) return runtimeBlank
    const adapter = this.coordinator.current
    return adapter === undefined || !adapter.hasContent
  }

  /**
   * Pick the next visible earlier visit after the current id in history order,
   * or a fresh session when no visible visit remains. Undefined means the
   * resume corpus could not be read, so the exit is cancelled conservatively.
   */
  private async pickExitSessionTarget(
    fromId: string,
  ): Promise<{ readonly kind: 'session'; readonly id: string } | { readonly kind: 'new' } | undefined> {
    const browser = this.ensureSessionBrowser()
    if (browser === undefined) return undefined
    await this.refreshWorkspaceTitles()
    if (this.quitting) return undefined
    browser.setCwd(this.coordinator.currentCwd)
    const rows = await browser.load(this.resumeWantedSessionIds(fromId))
    if (this.quitting || browser.hasError) return undefined
    const visible = new Set(this.orderedResumeRows(rows).map((row) => row.id))
    const currentIndex = this.visitedSessionIds.indexOf(fromId)
    for (let index = Math.max(0, currentIndex + 1); index < this.visitedSessionIds.length; index += 1) {
      const id = this.visitedSessionIds[index]
      if (id === undefined || id === fromId || !visible.has(id)) continue
      return { kind: 'session', id }
    }
    return { kind: 'new' }
  }

  /**
   * ctrl+q at the root: exit the current idle, non-new session by switching
   * first, then dropping the old id from `/resume` history. Busy or blank
   * sessions are refused without touching sessions, history or status.
   */
  private async exitCurrentSession(): Promise<void> {
    if (this.exitSessionBusy || this.quitting || this.coordinator.busy) return
    const fromId = this.coordinator.currentSessionId
    if (fromId === undefined) return
    this.exitSessionBusy = true
    try {
      if (await this.currentSessionHasUnfinishedWork()) {
        this.pushNotice('warn', 'notice.exitSession.busy')
        return
      }
      if (this.quitting || this.coordinator.busy || this.coordinator.currentSessionId !== fromId) return
      if (this.currentSessionIsNew()) {
        this.pushNotice('warn', 'notice.exitSession.new')
        return
      }
      const target = await this.pickExitSessionTarget(fromId)
      if (target === undefined) return
      if (this.quitting || this.coordinator.busy || this.coordinator.currentSessionId !== fromId) return
      if (await this.currentSessionHasUnfinishedWork()) {
        this.pushNotice('warn', 'notice.exitSession.busy')
        return
      }
      if (this.quitting || this.coordinator.busy || this.coordinator.currentSessionId !== fromId) return
      if (this.currentSessionIsNew()) {
        this.pushNotice('warn', 'notice.exitSession.new')
        return
      }
      if (target.kind === 'session') await this.switchSession(target.id)
      else await this.switchSession(undefined, this.coordinator.currentCwd)
      if (!this.quitting && this.coordinator.currentSessionId !== fromId) {
        this.removeResumeHistory(fromId)
      }
    } finally {
      this.exitSessionBusy = false
    }
  }

  /** `tab` / `shift+tab` on an empty prompt: cycle the fixed `/resume` session order. */
  private async quickSwitchSession(direction: 1 | -1): Promise<void> {
    if (this.quickSwitchBusy || this.quitting) return
    const browser = this.ensureSessionBrowser()
    if (browser === undefined) return
    const fromSessionId = this.coordinator.currentSessionId
    if (fromSessionId === undefined) return
    this.quickSwitchBusy = true
    try {
      await this.refreshWorkspaceTitles()
      if (this.quitting) return
      browser.setCwd(this.coordinator.currentCwd)
      const rows = await browser.load(this.resumeWantedSessionIds(fromSessionId))
      if (this.quitting || browser.hasError) return
      // Re-check before using the rows: typing, a dialog or a switch cancels this cycle.
      // Quick switching never prunes visit history; `/resume` owns that after its load.
      if (!this.canQuickSwitch() || this.coordinator.currentSessionId !== fromSessionId) return
      const sessions = resumeSessionRows(groupResumeRows(this.orderedResumeRows(rows)))
      const target = nextResumeSession(sessions, fromSessionId, direction)
      if (target === undefined) return
      await this.coordinator.resumeSession(target.id)
    } catch {
      // Corpus or switch failures never block typing; switch errors already notify.
    } finally {
      this.quickSwitchBusy = false
    }
  }

  private async showResume(): Promise<void> {
    const browser = this.ensureSessionBrowser()
    if (browser === undefined) {
      this.pushNotice('warn', 'error.noSessionQuery')
      return
    }
    browser.setCwd(this.coordinator.currentCwd)
    await this.refreshWorkspaceTitles()
    let finished = false
    let unsubscribe = (): void => {}
    let modal: ResumeModal | undefined
    const resumeRows = (rows: readonly SessionRow[]): readonly SessionRow[] => this.orderedResumeRows(rows)
    const opened = this.dialogs.open<SessionRow | undefined>({
      id: 'resume',
      priority: 'picker',
      createView: (handlers) => {
        modal = new ResumeModal({
          rows: resumeRows(browser.currentRows),
          now: this.clock(),
          ...(this.coordinator.currentSessionId === undefined
            ? {}
            : { currentSessionId: this.coordinator.currentSessionId }),
          i18n: this.i18n,
          theme: this.theme,
          ...(this.options.home === undefined ? {} : { home: this.options.home }),
          workspaceNameOf: (cwd) => this.workspaceNameOf(cwd),
          ...(this.options.runtime.sessionStatus === undefined ? {} : { status: this.options.runtime.sessionStatus }),
          maxVisible: () => this.dockWindowSize(),
          onSelect: (row) => handlers.resolve(row),
          onCancel: () => handlers.resolve(undefined),
          onChange: () => this.tui.requestRender(),
          onRemove: (id) => this.removeResumeHistory(id),
          onClear: () => this.clearResumeHistory(),
        })
        return modal
      },
      cancel: () => ({ ok: true, value: undefined }),
      dispose: () => {
        finished = true
        unsubscribe()
        modal?.dispose()
      },
    })
    void opened.then((selected) => {
      if (selected !== undefined) void this.requestSessionSwitch(selected)
    })
    unsubscribe = browser.subscribe((rows) => {
      if (finished || this.quitting) return
      modal?.setRows(resumeRows(rows))
      modal?.setError(
        browser.hasError ? this.i18n.t('modal.resume.failed', { reason: browser.error ?? 'unknown' }) : undefined,
      )
      this.tui.requestRender()
    })
    await browser.load(this.resumeWantedSessionIds())
    // A successful corpus read is the existence check: drop ids the session
    // service no longer lists so ghosts cannot occupy the 20-entry budget.
    // A failed read keeps the history untouched.
    if (!finished && !this.quitting && !browser.hasError) {
      if (this.pruneResumeHistory(browser.currentRows)) modal?.setRows(resumeRows(browser.currentRows))
    }
  }

  /** `/help`: scrollable keyboard-shortcut reference in the dock. */
  private showHelp(): void {
    void this.dialogs.open<undefined>({
      id: 'help',
      priority: 'picker',
      createView: (handlers) =>
        new HelpModal({
          i18n: this.i18n,
          theme: this.theme,
          maxRows: () => this.modalMaxRows(),
          onCancel: () => handlers.resolve(undefined),
        }),
      cancel: () => ({ ok: true, value: undefined }),
    })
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
    messageKey: NoticeMessageKey,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    this.presentation.appendNotice(level, messageKey, params)
    this.refreshTranscript()
  }

  private pushTextNotice(text: string): void {
    this.presentation.appendTextNotice(text)
    this.refreshTranscript()
  }

  private guardServiceAvailability(): void {
    if (this.options.runtime.commands === undefined) this.pushNotice('warn', 'error.noCommands')
  }

  /**
   * Read an optional service; a broken or missing capability degrades to
   * undefined. The first real failure per App instance is reported once so a
   * permanently missing field can be diagnosed instead of silently showing
   * `--` forever, while a later activation still reports its own failure.
   */
  private attempt<T>(read: () => T | undefined): T | undefined {
    try {
      return read()
    } catch (error) {
      if (!this.attemptFailureReported) {
        this.attemptFailureReported = true
        process.stderr.write(`dsh-jing-tui: status field unavailable: ${errorMessage(error)}\n`)
      }
      return undefined
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Coalesce a burst of session transitions into one subagent catalog read. */
const DOCK_GROUPS_DEBOUNCE_MS = 200

/** Upper bound for the cached workspace-path -> registry-title map. */
const MAX_WORKSPACE_TITLE_CACHE = 256

export { TuiApp as App }
