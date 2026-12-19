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
import type { ApprovalHost } from '../dsh/approval-broker.js'
import { ApprovalBroker } from '../dsh/approval-broker.js'
import type { SubagentSummary } from '../dsh/background.js'
import { CommandGateway } from '../dsh/command-gateway.js'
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
import { applyModelSelection, currentSelection } from '../dsh/model-catalog.js'
import type { QuestionHost } from '../dsh/question-broker.js'
import { QuestionBroker } from '../dsh/question-broker.js'
import type { DshRuntime, PreparedSession } from '../dsh/runtime.js'
import type { JobLike } from '../dsh/services.js'
import type { PendingSubmission, SessionAdapter } from '../dsh/session-adapter.js'
import { orderByVisit, SessionBrowser, type SessionRow } from '../dsh/session-browser.js'
import { statusFromTranscript } from '../dsh/session-status.js'
import { forkSessionTitle, validateSessionTitle } from '../dsh/session-title.js'
import { skillCatalogForAgent } from '../dsh/skill-catalog.js'
import type { StatusSnapshot } from '../dsh/status-projector.js'
import type { StreamDraft } from '../dsh/stream-draft.js'
import { type LocalTranscriptEntry, mergeLocalEntries } from '../dsh/transcript-fold.js'
import type { TranscriptEntry, TranscriptState } from '../dsh/types.js'
import { dockWorkspaceName } from '../dsh/workspaces.js'
import type { I18n } from '../i18n/index.js'
import { resolveNewSessionContext } from '../shared/new-session-context.js'
import { createSystemScheduler, type ScheduledTimer, type Scheduler } from '../shared/scheduler.js'
import { DialogHost } from '../app/dialog-host.js'
import { type SessionPhase, SessionStateMachine, type SessionTransition } from '../app/session-state-machine.js'
import { NoticeService } from '../app/notice-service.js'
import { AttachmentStrip } from './attachment-strip.js'
import { BackgroundController } from './background-controller.js'
import { SlashCommandProvider, TuiAutocompleteProvider } from './autocomplete.js'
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
import { defaultCopyButtonMode } from './mouse-mode.js'
import { createPendingImagePreview } from './pending-image-preview.js'
import { CommandRouter } from './command-router.js'
import { PreferencesController } from './preferences-controller.js'
import { PromptService } from './prompt-service.js'
import { ProviderController } from './provider-controller.js'
import { ResumeModal } from './resume-modal.js'
import { sanitizeLine } from './sanitize.js'
import type { TreeRow, TreeTarget } from './session-tree.js'
import { SessionTreeModal } from './session-tree-modal.js'
import type { StartupBannerData } from './startup-banner.js'
import { StatusBar, type StatusBarData } from './status-bar.js'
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
  /** Clock/timer source; defaults to the system scheduler (with `clock` as its now). */
  scheduler?: Scheduler
  /** Provider model-discovery timeout; defaults to 15000 ms. */
  providerDiscoveryTimeoutMs?: number
  /** Release the terminal/screen; plugin overrides this with ownership guarding. */
  releaseTerminal?: () => void
}

/** A session opening hydrates out of view until it commits or rolls back. */
interface StagedOpen {
  adapter: SessionAdapter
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
  private readonly dialogs: DialogHost
  private readonly notices: NoticeService
  private readonly prompts: PromptService
  private readonly providerController: ProviderController
  readonly backgroundController: BackgroundController
  private readonly preferencesController: PreferencesController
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
  private readonly scheduler: Scheduler
  private readonly clock: () => number
  private currentCwd: string
  private gitBranch: string | undefined

  private adapter: SessionAdapter | undefined
  private staging: StagedOpen | undefined
  private approvalBroker: ApprovalBroker | undefined
  private questionBroker: QuestionBroker | undefined
  private commands: CommandRouter | undefined
  private transcriptState: TranscriptState | undefined
  private mergedState: TranscriptState | undefined
  private localEntries: LocalTranscriptEntry[] = []
  private pendingEntries = new Map<string, LocalTranscriptEntry>()
  private pendingSubmissions: PendingSubmission[] = []
  private draft: StreamDraft | undefined
  private statusSnapshot: StatusSnapshot | undefined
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
  private readonly removeSessionStatusListener: (() => void) | undefined
  private removeProviderListener: (() => void) | undefined
  private dockGroupsStopped = false
  private localSeq = 0
  private quitting = false
  private shutdownPromise: Promise<void> | undefined
  private exitReported = false
  /** Timestamp of the previous lone Escape; lets the next one form a double press. */
  private lastEscapeAt: number | undefined
  private readonly sessionFsm = new SessionStateMachine()
  private mounted = false
  private started = false
  private beginPromise: Promise<void> | undefined
  private startupHintTimer: ScheduledTimer | undefined
  private lastTitle: string | undefined
  private stepsView: StepsViewSetting = DEFAULT_SETTINGS.stepsView
  private sendWhileRunning: SendWhileRunning = DEFAULT_SETTINGS.sendWhileRunning

  /** Current session transition phase (stable when no transition is active). */
  get sessionPhase(): SessionPhase {
    return this.sessionFsm.phase
  }

  /** Whether a session transition is in flight. */
  get sessionBusy(): boolean {
    return this.sessionFsm.busy
  }

  constructor(options: AppOptions) {
    this.options = options
    this.lastActivity = new LastActivityIndex({
      persistence: () => this.options.runtime.sessionPersistence,
    })
    this.tui = options.tui
    this.i18n = options.i18n
    this.theme = options.theme
    this.scheduler = options.scheduler ?? createSystemScheduler(options.clock ?? Date.now)
    this.clock = options.clock ?? (() => this.scheduler.now())
    this.dialogs = new DialogHost({ onChange: () => this.renderDialogs() })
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
      currentAgent: () => this.adapter?.agent,
      isRunning: () => this.isRunning(),
      isQuitting: () => this.quitting,
      canRunFlow: () => !this.quitting && !this.sessionFsm.busy,
      applySessionModel: (selection, model) => {
        const adapter = this.adapter
        if (adapter === undefined) throw new Error('No live session')
        applyModelSelection(adapter.agent, selection)
        adapter.modelChanged(model, this.isRunning())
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
    this.currentCwd = options.runtime.cwd
    this.clipboard = options.clipboard ?? createSystemClipboardPaste()
    this.clipboardText = options.clipboardText ?? createSystemClipboardTextWriter(options.terminal)
    this.pasteDirectory = options.pasteDirectory ?? tmpdir()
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
      ...(process.env.HOME === undefined ? {} : { home: process.env.HOME }),
      modalMaxRows: () => this.modalMaxRows(),
      dockWindowSize: () => this.dockWindowSize(),
      now: this.clock,
      requestRender: (force) => this.tui.requestRender(force),
      sessionQuery: () => this.options.runtime.sessionQuery,
      sessionProjectionCache: () => this.options.runtime.sessionProjectionCache,
      jobsService: () => this.options.runtime.jobs,
      agentTeams: () => this.options.runtime.agentTeams,
      subagentsService: () => this.options.runtime.subagents,
      workspaceRegistry: () => this.options.runtime.workspaceRegistry,
      flushPendingAttachments: () => this.options.runtime.flushPendingAttachments(),
      currentAgent: () => this.adapter?.agent,
      currentSessionId: () => this.adapter?.sessionId,
      currentCwd: () => this.currentCwd,
      jobHistory: () => {
        const adapter = this.adapter
        return adapter === undefined
          ? undefined
          : {
              rows: adapter.jobHistoryRows,
              hydrated: adapter.isHydrated,
              isVisible: (id: string) => adapter.isJobVisible(id),
            }
      },
      lastActivity: (ids) => this.lastActivity.resolve(ids),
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
        scheduler: this.scheduler,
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
      currentAgent: () => this.adapter?.agent,
      presets: () => this.options.runtime.agentPresets,
      permissions: () => this.options.runtime.permissionPresets,
      defaults: () => this.options.runtime.defaults,
      isBlankSession: (agent) => this.options.runtime.isBlankSession(agent),
      remote: (line, signal) => this.commands?.runRemote(line, signal) ?? Promise.resolve(false),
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
    const token = this.sessionFsm.begin('startup')
    if (token === undefined) return
    try {
      await this.openSession(sessionId, {}, token)
      this.finishTransition(token, true)
    } catch (error) {
      this.finishTransition(token, false)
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
    this.sessionFsm.cancelActive()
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

  private transitionCancelled(token: SessionTransition): boolean {
    return token.cancelled || this.quitting
  }

  private finishTransition(token: SessionTransition, succeeded: boolean): void {
    if (!succeeded && (token.phase === 'preparing' || token.phase === 'committing')) {
      this.sessionFsm.toRollingBack(token)
    }
    if (token.phase === 'preparing') {
      this.sessionFsm.toRollingBack(token)
    }
    if (token.phase === 'committing' || token.phase === 'rollingBack') {
      this.sessionFsm.settle(token)
    }
    this.syncEditor()
  }

  private async openSession(
    sessionId: string | undefined,
    options: { cwd?: string },
    token: SessionTransition,
  ): Promise<void> {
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
    if (this.transitionCancelled(token)) {
      await this.options.runtime.rollback(prepared)
      throw new Error('TUI is quitting')
    }
    await this.openPreparedSession(prepared, token)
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

  /** Whether callbacks may update the visible view (never the staged candidate). */
  private acceptsAdapterUpdate(adapter: SessionAdapter): boolean {
    if (this.staging?.adapter === adapter) return false
    return this.adapter === undefined || this.adapter === adapter
  }

  /** Remember a candidate adapter while its history hydrates out of view. */
  private beginStaging(adapter: SessionAdapter): void {
    this.staging = { adapter }
  }

  /** Bind the visible workspace/session identity to the committed session. */
  private bindSessionLocation(sessionId: string, cwd: string): void {
    this.currentCwd = cwd
    this.gitBranch = readGitBranch(cwd)
    this.fileCompletion.setScope({ sessionId, workspaceRoot: cwd })
    this.sessionBrowser?.setCwd(cwd)
  }

  /**
   * Bind an already-prepared session: build the adapter and brokers, commit,
   * then publish it to the UI. Plain switches and forks share this path so
   * rollback, access history and status refresh cannot drift apart.
   */
  private async openPreparedSession(prepared: PreparedSession, token: SessionTransition): Promise<void> {
    if (this.transitionCancelled(token)) {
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
      created = this.options.runtime.createSessionAdapter(prepared, {
        clock: this.clock,
        ...(this.options.loadChunkSize === undefined ? {} : { loadChunkSize: this.options.loadChunkSize }),
        ...(this.options.yieldToLoop === undefined ? {} : { yieldToLoop: this.options.yieldToLoop }),
        // Long histories hydrate out of view; the TUI paints only the final
        // page on commit instead of scrolling through intermediate pages.
        emitHydrationFrames: false,
        submissionMode: () => this.sendWhileRunning,
        onState: (state) => {
          if (!this.acceptsAdapterUpdate(created)) return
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
          if (!this.acceptsAdapterUpdate(created)) return
          this.draft = draft
          this.refreshTranscript()
        },
        onStatus: (status) => {
          if (!this.acceptsAdapterUpdate(created)) return
          this.statusSnapshot = status
          this.refreshStatus()
        },
        onPending: (pending) => {
          if (!this.acceptsAdapterUpdate(created)) return
          this.syncPending(pending)
        },
        onJobHistoryChange: () => {
          // A tool result can confirm or reject a bash job's visibility; the
          // job events alone cannot tell foreground calls from background ones.
          if (!this.acceptsAdapterUpdate(created)) return
          this.recomputeDockGroups()
        },
      })
      adapter = created
      this.beginStaging(created)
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
      if (this.transitionCancelled(token)) throw new Error('TUI is quitting')

      const previousAdapter = this.adapter
      // A session that still has work keeps running after the switch; one that
      // is idle is disposed exactly as before.
      // Identity, not id: tests and a same-session no-op hand back the very
      // same Agent object, while a freshly created session is always new.
      const parkPrevious =
        previousAdapter !== undefined &&
        previousAdapter.agent !== prepared.agent &&
        (await this.options.runtime.shouldParkCurrent())
      if (this.transitionCancelled(token)) throw new Error('TUI is quitting')
      if (!this.sessionFsm.toCommitting(token)) throw new Error('TUI is quitting')
      await this.options.runtime.commit(prepared, { park: parkPrevious })
      committed = true
      if (this.transitionCancelled(token)) {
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
      this.localEntries = []
      this.pendingEntries.clear()
      this.pendingSubmissions = []
      this.mergedState = undefined
      this.transcriptView.reset()
      this.transcriptState = created.state
      this.draft = created.currentDraft
      this.statusSnapshot = created.currentStatus
      this.lastTitle = created.state.title ?? this.lastTitle
      this.bindSessionLocation(created.sessionId, this.sessionCwdForResume(prepared))
      this.root.scrollTranscriptToEnd()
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
      this.providerController.resolveEffectiveEffort()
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
        if (this.staging?.adapter === adapter) this.staging = undefined
        this.refreshStatus()
      } else if (this.staging?.adapter === adapter) {
        this.staging = undefined
      }
      throw error
    }
  }

  /** Build the command surface for the live session. */
  private buildCommands(agent: Agent): CommandRouter {
    const runtime = this.options.runtime
    const skills = skillCatalogForAgent(agent, runtime.cwd)
    const gateway = new CommandGateway({
      agent,
      ...(runtime.commands === undefined ? {} : { commands: runtime.commands }),
      ...(skills === undefined ? {} : { skills }),
    })
    return new CommandRouter({
      i18n: this.i18n,
      notice: this.notices,
      gateway,
      handlers: {
        new: () => this.requestNewSession(),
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
        tree: () => this.showTree(),
        fork: () => this.showBranch(),
        rename: ({ rawInput }) => this.renameSession(rawInput),
        quit: () => {
          void this.quit(0)
        },
      },
    })
  }

  async switchSession(sessionId?: string, cwd?: string): Promise<void> {
    const token = this.sessionFsm.begin(sessionId === undefined ? 'new' : 'switch')
    if (token === undefined) return
    // A picker holds a command's awaited promise; switching sessions must
    // settle it instead of leaving an orphan modal over the new session.
    this.dialogs.closeAll('session-switch')
    this.setPendingImages([])
    this.syncEditor()
    try {
      await this.openSession(sessionId, { ...(cwd === undefined ? {} : { cwd }) }, token)
      this.finishTransition(token, true)
    } catch (error) {
      this.finishTransition(token, false)
      this.pushNotice('error', 'error.resume', { reason: errorMessage(error) })
    } finally {
      this.syncEditor()
      if (!this.quitting) this.focusChat()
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
    if (this.quitting || this.sessionFsm.busy || !this.started) throw new Error('TUI is busy')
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
    if (images.length === 0 && this.attachmentStrip.focused && !this.sessionFsm.busy && !this.quitting) {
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
    if (!this.started || this.quitting || this.sessionFsm.busy) return
    const generation = ++this.pasteGeneration
    this.pasteAbort?.abort()
    const controller = new AbortController()
    this.pasteAbort = controller
    try {
      const paste = await this.clipboard.read(controller.signal)
      if (generation !== this.pasteGeneration || this.quitting || this.sessionFsm.busy) return
      if (paste === null) return
      if (this.dialogs.hasOpen || !this.editor.editor.focused) return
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
        this.sessionFsm.busy ||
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
      !this.dialogs.hasOpen &&
      this.started &&
      !this.quitting &&
      !this.sessionFsm.busy &&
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
      if (this.quitting || this.sessionFsm.busy || this.pendingSubmissions.length === 0) return undefined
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
      if (this.quitting || this.sessionFsm.busy) return { consume: true }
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
        this.sessionFsm.busy ||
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
      approval: (prompt) => this.prompts.approval(prompt, owner),
      close: () => this.dialogs.closeOwner(owner, 'scope'),
    }
  }

  private questionHost(owner: object): QuestionHost {
    return {
      question: (prompt) => this.prompts.question(prompt, owner),
      close: () => this.dialogs.closeOwner(owner, 'scope'),
    }
  }

  private renderDialogs(): void {
    this.lastEscapeAt = undefined
    const top = this.dialogs.top
    if (top === undefined) {
      this.root.setModal(undefined)
      this.syncEditor()
      // While switching or quitting the editor must stay unfocused; the
      // switch/quit path restores focus once the session is settled.
      if (!this.quitting && !this.sessionFsm.busy) this.focusChat()
    } else {
      this.root.setModal(top.view as Component)
      this.syncEditor()
      this.tui.setFocus(top.view as Component)
    }
    this.tui.requestRender(true)
  }

  private syncEditor(): void {
    this.editor.setDisabled(this.quitting || this.sessionFsm.busy || this.dialogs.hasOpen)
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
    const agent = this.adapter?.agent
    const selection = agent === undefined ? undefined : currentSelection(agent)
    // A session records an effort only when one was pinned. Otherwise the
    // adapter applies its own default, resolved for display but never saved.
    const defaults = attempt(() => this.options.runtime.agentDefaultModel?.currentSelection())
    const effort = selection?.reasoningEffort ?? this.providerController.effectiveEffort ?? defaults?.reasoningEffort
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
      if (this.adapter === undefined) return
      this.statusSnapshot = this.adapter.currentStatus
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

  private isRunning(): boolean {
    return (
      this.statusSnapshot?.phase === 'running' ||
      this.statusSnapshot?.phase === 'cancelling' ||
      this.adapter?.currentStatus.phase === 'running' ||
      this.adapter?.currentStatus.phase === 'cancelling' ||
      this.options.runtime.agent?.status === 'running'
    )
  }

  private focusChat(): void {
    this.tui.setFocus(this.editor.editor)
    this.tui.requestRender()
  }

  /** `/tree`: snapshot the current transcript as a collapsible tree. */
  private showTree(): void {
    const state = this.mergedState ?? this.transcriptState
    void this.dialogs.open<undefined>({
      id: 'session-tree',
      priority: 'picker',
      createView: (handlers) =>
        new SessionTreeModal({
          state,
          i18n: this.i18n,
          theme: this.theme,
          maxRows: () => this.modalMaxRows(),
          onJump: (target) => {
            handlers.resolve(undefined)
            this.jumpToTreeTarget(target)
          },
          onCancel: () => handlers.resolve(undefined),
        }),
      cancel: () => ({ ok: true, value: undefined }),
    })
  }

  /** Whether a branch may be started right now (no modal, idle, nothing unsent). */
  private canBranch(): boolean {
    return (
      this.started &&
      !this.quitting &&
      !this.sessionFsm.busy &&
      !this.dialogs.hasOpen &&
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
    const state = this.mergedState ?? this.transcriptState
    void this.dialogs.open<undefined>({
      id: 'session-branch',
      priority: 'picker',
      createView: (handlers) =>
        new SessionTreeModal({
          state,
          i18n: this.i18n,
          theme: this.theme,
          mode: 'branch',
          maxRows: () => this.modalMaxRows(),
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
  private async branchFromRow(row: TreeRow): Promise<void> {
    if (this.sessionFsm.busy || this.quitting) return
    if (this.isRunning() || this.pendingSubmissions.length > 0) {
      this.pushNotice('warn', 'notice.branch.busy')
      return
    }
    const seq = row.seq
    if (seq === undefined) return
    const boundary = row.kind === 'assistant' ? seq : seq - 1
    const refill = row.kind === 'user' ? this.branchText(row) : undefined
    const token = this.sessionFsm.begin('fork')
    if (token === undefined) return
    this.syncEditor()
    try {
      const prepared = await this.options.runtime.prepareFork(boundary < 0 ? null : boundary)
      if (this.transitionCancelled(token)) {
        await this.options.runtime.rollback(prepared)
        throw new Error('TUI is quitting')
      }
      this.renameForkedSession(prepared.agent.session)
      await this.openPreparedSession(prepared, token)
      this.dialogs.closeAll('session-switch')
      if (refill !== undefined) this.editor.setText(refill)
      this.finishTransition(token, true)
    } catch (error) {
      this.finishTransition(token, false)
      this.pushNotice('error', 'error.fork', { reason: errorMessage(error) })
    } finally {
      this.syncEditor()
      // A failed fork keeps its picker open: hand focus back to the modal
      // instead of the editor, or Esc/Enter would silently go to the prompt.
      this.renderDialogs()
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
    let finished = false
    let unsubscribe = (): void => {}
    let modal: ResumeModal | undefined
    const resumeRows = (rows: readonly SessionRow[]): readonly SessionRow[] =>
      orderByVisit(rows, this.visitedSessionIds, this.adapter?.sessionId)
    const opened = this.dialogs.open<SessionRow | undefined>({
      id: 'resume',
      priority: 'picker',
      createView: (handlers) => {
        modal = new ResumeModal({
          rows: resumeRows(browser.currentRows),
          now: this.clock(),
          ...(this.adapter === undefined ? {} : { currentSessionId: this.adapter.sessionId }),
          i18n: this.i18n,
          theme: this.theme,
          home: process.env.HOME,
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
    const wanted = [
      ...new Set([...(this.adapter === undefined ? [] : [this.adapter.sessionId]), ...this.visitedSessionIds]),
    ].slice(0, RESUME_HISTORY_LIMIT)
    await browser.load(wanted)
    // A successful corpus read is the existence check: drop ids the session
    // service no longer lists so ghosts cannot occupy the 20-entry budget.
    // A failed read keeps the history untouched.
    if (!finished && !this.quitting && !browser.hasError) {
      const listed = new Set(browser.currentRows.map((row) => row.id))
      const current = this.adapter?.sessionId
      const kept = this.visitedSessionIds.filter((id) => id === current || listed.has(id))
      if (kept.length !== this.visitedSessionIds.length) {
        this.visitedSessionIds.length = 0
        this.visitedSessionIds.push(...kept)
        this.persistResumeHistory()
        modal?.setRows(resumeRows(browser.currentRows))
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
