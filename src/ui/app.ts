import {
  isKeyRelease,
  matchesKey,
  type OverlayHandle,
  type Terminal,
  type TuiInputListenerResult,
  TuiAltScreen,
} from '@earendil-works/pi-tui'
import type { ApprovalOutcome, AskUserQuestionAnswer } from '../dsh/types.js'
import type { ApprovalPrompt, ApprovalHost } from '../dsh/approval-broker.js'
import { ApprovalBroker } from '../dsh/approval-broker.js'
import type { QuestionHost, QuestionPrompt } from '../dsh/question-broker.js'
import { QuestionBroker } from '../dsh/question-broker.js'
import { CommandController } from '../dsh/commands.js'
import { DshRuntime } from '../dsh/runtime.js'
import { SessionAdapter } from '../dsh/session-adapter.js'
import type { StreamDraft } from '../dsh/stream-draft.js'
import type { StatusSnapshot } from '../dsh/status-projector.js'
import type { TranscriptEntry, TranscriptState } from '../dsh/types.js'
import { DockController } from '../dsh/dock-controller.js'
import { FileCompletionProvider } from '../dsh/file-completion.js'
import { ModelCatalog, applyModelSelection, currentSelection } from '../dsh/model-catalog.js'
import type { ModelChoice, ModelSelectionChoice } from '../dsh/model-catalog.js'
import { workspaceLabel, type SessionRow } from '../dsh/session-browser.js'
import { validateSessionTitle } from '../dsh/session-title.js'
import type { I18n } from '../i18n/index.js'
import { SlashCommandProvider, TuiAutocompleteProvider } from './autocomplete.js'
import { EditorPane } from './editor-pane.js'
import { HintBar } from './hint-bar.js'
import { createDockLayout, type DockLayout } from './layout.js'
import { ApprovalModal, QuestionModal } from './modal.js'
import { ConfirmModal } from './confirm-modal.js'
import { DockView, DockOverlay } from './dock-view.js'
import type { DockPreferences, PreferencesStore } from './dock-preferences.js'
import { FilePreferencesStore } from './dock-preferences.js'
import { ModelModal } from './model-modal.js'
import { ResumeModal } from './resume-modal.js'
import { StatusBar } from './status-bar.js'
import type { Theme } from './theme.js'
import { TranscriptView } from './transcript-view.js'

export interface AppOptions {
  tui: TuiAltScreen
  terminal: Terminal
  runtime: DshRuntime
  i18n: I18n
  theme: Theme
  onExit: (code: number) => void
  clock?: () => number
  preferences?: PreferencesStore
  /** Test seam: events per hydration chunk before yielding a frame. */
  loadChunkSize?: number
  /** Test seam: hydration yield; defaults to a macrotask. */
  yieldToLoop?: () => Promise<void>
}

interface ActiveOverlay {
  handle: OverlayHandle
  cancel: () => void
}

interface DockOverlayState {
  wrapper: DockOverlay
  handle: OverlayHandle
}

/**
 * The interactive terminal frontend. It owns the view state, the current
 * SessionAdapter, the interaction brokers, the Dock and the pi-tui renderer.
 */
export class App {
  private readonly options: AppOptions
  private readonly tui: TuiAltScreen
  private readonly i18n: I18n
  private readonly theme: Theme
  private readonly transcriptView: TranscriptView
  private readonly hintBar: HintBar
  private readonly statusBar: StatusBar
  private readonly editor: EditorPane
  private readonly layout: DockLayout
  private readonly root: ReturnType<typeof createDockLayout>['root']
  private readonly removeInputListener: () => void
  private readonly preferencesStore: PreferencesStore
  private preferences: DockPreferences
  private readonly dockController: DockController
  private readonly dockView: DockView
  private readonly fileCompletion: FileCompletionProvider
  private readonly modelCatalog: ModelCatalog
  private readonly clock: () => number
  private currentCwd: string

  private adapter: SessionAdapter | undefined
  private approvalBroker: ApprovalBroker | undefined
  private questionBroker: QuestionBroker | undefined
  private commands: CommandController | undefined
  private activeOverlay: ActiveOverlay | undefined
  private dockOverlay: DockOverlayState | undefined
  private overlayOpen = false
  private transcriptState: TranscriptState | undefined
  private mergedState: TranscriptState | undefined
  private localEntries: TranscriptEntry[] = []
  private draft: StreamDraft | undefined
  private statusSnapshot: StatusSnapshot | undefined
  private statusTimer: NodeJS.Timeout | undefined
  private dockTimer: NodeJS.Timeout | undefined
  private dockRefreshTimer: NodeJS.Timeout | undefined
  private localSeq = 0
  private quitting = false
  private switching = false
  private started = false
  private focusReturn: 'editor' | 'dock' = 'editor'
  private lastTitle: string | undefined
  private originalOnResize: (() => void) | undefined
  private resizeMode: 'terminal' | 'stdout' | undefined
  private lastColumns: number
  private readonly stdoutResize = (): void => this.handleResize()

  constructor(options: AppOptions) {
    this.options = options
    this.tui = options.tui
    this.i18n = options.i18n
    this.theme = options.theme
    this.clock = options.clock ?? Date.now
    this.currentCwd = options.runtime.cwd
    this.lastColumns = options.terminal.columns
    this.preferencesStore = options.preferences ?? new FilePreferencesStore()
    this.preferences = this.preferencesStore.load()

    this.transcriptView = new TranscriptView(this.i18n, this.theme, this.clock)
    this.hintBar = new HintBar(this.i18n, this.theme)
    this.statusBar = new StatusBar(this.i18n, this.theme, {
      appName: 'dsh-jing-tui',
      workspace: workspaceLabel(this.currentCwd),
    })

    this.fileCompletion = new FileCompletionProvider({
      ...(options.runtime.workspaceFiles === undefined ? {} : { files: options.runtime.workspaceFiles }),
      scope: { sessionId: '', workspaceRoot: this.currentCwd },
      i18n: this.i18n,
      now: this.clock,
      onDiagnostic: (level, key, params) => this.pushNotice(level, key, params),
    })
    this.modelCatalog = new ModelCatalog({
      ...(options.runtime.llm === undefined ? {} : { llm: options.runtime.llm }),
      now: this.clock,
    })

    this.dockController = new DockController({
      cwd: this.currentCwd,
      ...(options.runtime.sessionQuery === undefined ? {} : { sessionQuery: options.runtime.sessionQuery }),
      ...(options.runtime.subagents === undefined ? {} : { subagents: options.runtime.subagents }),
      ...(options.runtime.jobs === undefined ? {} : { jobs: options.runtime.jobs }),
      now: this.clock,
      onUpdate: (data) => {
        this.dockView.setData(data)
        this.tui.requestRender()
        this.syncDockTimer()
      },
    })
    this.dockView = new DockView({
      i18n: this.i18n,
      theme: this.theme,
      data: this.dockController.current,
      panel: this.preferences.panel,
      width: this.preferences.width,
      height: () => this.options.terminal.rows,
      now: this.clock,
      currentSessionId: () => this.adapter?.sessionId,
      onSelectSession: (row) => {
        void this.requestSessionSwitch(row)
      },
      onEscape: () => this.focusChat(),
      onPanelChange: (panel) => {
        this.preferences = { ...this.preferences, panel }
        this.savePreferences()
      },
      onWidthChange: (width) => {
        this.preferences = { ...this.preferences, width }
        this.savePreferences()
        if (this.overlayOpen) this.recreateDockOverlay()
        this.tui.requestRender()
      },
      onFocusChange: (focused) => {
        this.hintBar.setMode(focused ? 'dock' : 'chat')
        this.tui.requestRender()
        if (focused) void this.dockController.refreshActivity()
      },
    })

    this.editor = new EditorPane({
      tui: this.tui,
      i18n: this.i18n,
      theme: this.theme,
      commands: () => this.commands?.list() ?? [],
      autocomplete: new TuiAutocompleteProvider(
        new SlashCommandProvider(() => this.commands?.list() ?? []),
        this.fileCompletion,
      ),
      onFocusChange: (focused) => {
        if (!focused) return
        if (this.dockView.focused) this.dockView.focused = false
        this.hintBar.setMode('chat')
        this.tui.requestRender()
      },
      onSubmit: (text) => this.submit(text),
      onError: (error) => this.pushNotice('error', 'error.submit', { reason: errorMessage(error) }),
    })

    this.layout = createDockLayout({
      transcript: this.transcriptView,
      editor: this.editor.component,
      hintBar: this.hintBar,
      statusBar: this.statusBar,
      dock: this.dockView,
      themeIsBorder: this.theme.border,
      height: () => this.options.terminal.rows,
      isDockVisible: (columns) => columns >= 100 && this.preferences.expanded,
      onDockResize: (screenX) => {
        this.dockView.setWidth(this.options.terminal.columns - screenX - 1)
      },
    })
    this.root = this.layout.root
    this.removeInputListener = this.tui.addInputListener((data) => this.handleGlobalInput(data))
  }

  async start(sessionId?: string): Promise<void> {
    if (this.started) return
    this.started = true
    // Enter the alternate screen first so a long session restore can paint the
    // chrome and the partial transcript while history is still folding.
    this.tui.setLayoutRoot(this.root)
    this.tui.start()
    this.attachResize()
    this.editor.setDisabled(true)
    this.tui.setFocus(this.editor.editor)
    this.tui.requestRender(true)
    try {
      await this.openSession(sessionId)
    } finally {
      this.editor.setDisabled(false)
    }
    this.tui.setFocus(this.editor.editor)
    this.tui.requestRender(true)
  }

  async quit(code = 0): Promise<void> {
    if (this.quitting) return
    this.quitting = true
    this.stopStatusTimer()
    this.stopDockTimer()
    this.stopDockRefresh()
    this.hideDockOverlay()
    this.closeOverlay()
    this.editor.setDisabled(true)
    try {
      await this.adapter?.shutdown()
      this.approvalBroker?.close()
      this.questionBroker?.close()
      this.dockController.dispose()
      await this.options.runtime.dispose()
    } finally {
      this.removeInputListener()
      this.detachResize()
      // Leaving the alternate screen is enough; pi-tui's default stop also
      // paints the TUI document onto the shell's main screen, which leaves the
      // Dock and status bar behind after exit.
      this.tui.stop({ preserveScreen: true })
      this.options.onExit(code)
    }
  }

  /** Stop without exiting the process; used by the Cordis disposer. */
  async dispose(): Promise<void> {
    if (this.quitting) return
    this.quitting = true
    this.stopStatusTimer()
    this.stopDockTimer()
    this.stopDockRefresh()
    this.hideDockOverlay()
    this.closeOverlay()
    this.editor.setDisabled(true)
    try {
      await this.adapter?.shutdown()
      this.approvalBroker?.close()
      this.questionBroker?.close()
      this.dockController.dispose()
      await this.options.runtime.dispose()
    } finally {
      this.removeInputListener()
      this.detachResize()
      this.tui.stop({ preserveScreen: true })
    }
  }

  private async openSession(sessionId?: string): Promise<void> {
    const prepared = await this.options.runtime.prepare(sessionId)
    let adapter: SessionAdapter | undefined
    let approvalBroker: ApprovalBroker | undefined
    let questionBroker: QuestionBroker | undefined
    let committed = false
    try {
      let created!: SessionAdapter
      created = new SessionAdapter({
        agent: prepared.agent,
        ...(this.options.runtime.tools === undefined ? {} : { tools: this.options.runtime.tools }),
        ...(this.options.runtime.sessionQuery === undefined
          ? {}
          : { sessionQuery: this.options.runtime.sessionQuery }),
        ...(this.options.runtime.tokenMeter === undefined ? {} : { tokenMeter: this.options.runtime.tokenMeter }),
        ...(this.options.runtime.defaultModel === undefined ? {} : { defaultModel: this.options.runtime.defaultModel() }),
        ...(this.options.loadChunkSize === undefined ? {} : { loadChunkSize: this.options.loadChunkSize }),
        ...(this.options.yieldToLoop === undefined ? {} : { yieldToLoop: this.options.yieldToLoop }),
        onState: (state) => {
          if (this.adapter !== undefined && this.adapter !== created) return
          const previousTitle = this.lastTitle
          this.transcriptState = state
          this.mergedState = undefined
          this.lastTitle = state.title
          this.dockController.setTodos(state.todos, state.todosUpdatedAt)
          if (state.title !== undefined && state.title !== previousTitle) {
            this.dockController.applyTitle(created.sessionId, state.title)
          }
          this.refreshTranscript()
          this.scheduleDockRefresh()
        },
        onDraft: (draft) => {
          if (this.adapter !== undefined && this.adapter !== created) return
          this.draft = draft
          this.refreshTranscript()
        },
        onStatus: (status) => {
          if (this.adapter !== undefined && this.adapter !== created) return
          this.statusSnapshot = status
          this.refreshStatus()
        },
      })
      adapter = created
      approvalBroker = new ApprovalBroker(prepared.agent, this.approvalHost())
      questionBroker = new QuestionBroker(prepared.agent, this.questionHost())
      created.setInteractions({
        close: () => {
          approvalBroker?.close()
          questionBroker?.close()
        },
      })
      await created.load()

      await this.options.runtime.commit(prepared)
      committed = true
      const previousAdapter = this.adapter
      const previousApproval = this.approvalBroker
      const previousQuestion = this.questionBroker
      this.stopStatusTimer()
      this.adapter = created
      this.approvalBroker = approvalBroker
      this.questionBroker = questionBroker
      // The new session is committed and live. Old-session teardown is best
      // effort: a failure here must not roll back the session the user sees.
      try {
        await previousAdapter?.shutdown()
      } catch {
        // The old agent may already be disposed by runtime.commit.
      }
      previousApproval?.close()
      previousQuestion?.close()
      this.localEntries = []
      this.mergedState = undefined
      this.transcriptView.reset()
      this.transcriptState = created.state
      this.draft = created.currentDraft
      this.statusSnapshot = created.currentStatus
      this.lastTitle = created.state.title
      this.currentCwd = sessionCwd(prepared.agent, this.options.runtime.cwd)
      this.fileCompletion.setScope({ sessionId: created.sessionId, workspaceRoot: this.currentCwd })
      this.dockController.setRootSession(created.sessionId, this.currentCwd)
      this.dockController.setTodos(created.state.todos, created.state.todosUpdatedAt)
      this.commands = new CommandController({
        agent: prepared.agent,
        ...(this.options.runtime.commands === undefined ? {} : { commands: this.options.runtime.commands }),
        i18n: this.i18n,
        host: {
          newSession: () => this.requestNewSession(),
          resumeSession: () => this.showResume(),
          chooseModel: () => this.showModel(),
          renameSession: (title) => this.renameSession(title),
          quit: () => {
            void this.quit(0)
          },
          notice: (level, messageKey, params) => this.pushNotice(level, messageKey, params),
          output: (text) => this.pushTextNotice(text),
        },
      })
      this.refreshStatus()
      this.refreshTranscript()
      this.syncDockTimer()
      if (this.started && this.isDockActive()) void this.dockController.refreshSessions()
      this.guardServiceAvailability()
    } catch (error) {
      if (!committed) {
        await adapter?.shutdown()
        approvalBroker?.close()
        questionBroker?.close()
        await this.options.runtime.rollback(prepared)
        this.refreshStatus()
      }
      throw error
    }
  }

  private async switchSession(sessionId?: string): Promise<void> {
    if (this.switching) return
    const wasDock = this.isDockFocused()
    this.switching = true
    this.editor.setDisabled(true)
    try {
      await this.openSession(sessionId)
    } catch (error) {
      this.pushNotice('error', 'error.resume', { reason: errorMessage(error) })
    } finally {
      this.switching = false
      this.editor.setDisabled(false)
      if (wasDock && this.isDockActive()) this.focusDock()
      else this.focusChat()
      this.tui.requestRender(true)
    }
  }

  private async requestSessionSwitch(row: SessionRow): Promise<void> {
    if (this.isRunning()) {
      this.showSwitchConfirmation(row)
      return
    }
    await this.switchSession(row.id)
  }

  private async requestNewSession(): Promise<void> {
    if (this.isRunning()) {
      this.showSwitchConfirmation(undefined)
      return
    }
    void this.switchSession()
  }

  private showSwitchConfirmation(row: SessionRow | undefined): void {
    this.closeOverlay()
    this.editor.setDisabled(true)
    this.focusReturn = this.isDockFocused() ? 'dock' : 'editor'
    let done = false
    const finish = (confirmed: boolean): void => {
      if (done) return
      done = true
      this.finishOverlay()
      if (confirmed) void this.switchSession(row?.id)
    }
    const modal = new ConfirmModal({
      title: this.i18n.t('modal.confirm.title'),
      message: this.i18n.t('modal.confirm.running'),
      hint: this.i18n.t('modal.confirm.hint'),
      i18n: this.i18n,
      theme: this.theme,
      onConfirm: () => finish(true),
      onCancel: () => finish(false),
    })
    this.activeOverlay = { handle: this.showOverlay(modal, 60), cancel: () => modal.handleInput('\u001b') }
  }

  private async submit(text: string): Promise<void> {
    if (this.quitting || this.switching) throw new Error('TUI is busy')
    const adapter = this.adapter
    if (adapter === undefined) throw new Error('No live session')
    if (text.startsWith('/')) {
      const handled = await this.commands?.execute(text, new AbortController().signal)
      if (handled === true) return
    }
    adapter.send(text)
    this.refreshStatus()
    this.tui.requestRender()
  }

  private handleGlobalInput(data: string): TuiInputListenerResult | undefined {
    // Global listeners run before pi-tui filters Kitty key-release frames, so a
    // release would otherwise toggle shortcuts a second time.
    if (isKeyRelease(data)) return undefined

    if (this.activeOverlay !== undefined) {
      if (matchesKey(data, 'escape')) return undefined
      if (matchesKey(data, 'ctrl+c')) {
        this.activeOverlay.cancel()
        return { consume: true }
      }
      return undefined
    }

    if (matchesKey(data, 'ctrl+b') || matchesKey(data, 'ctrl+g')) {
      this.toggleDock()
      return { consume: true }
    }

    if (this.isDockFocused()) {
      // While the Dock owns focus, chat-only shortcuts must not fire.
      if (matchesKey(data, 'ctrl+t') || matchesKey(data, 'ctrl+c')) return { consume: true }
      return undefined
    }
    if (this.dockView.focused) {
      // The renderer moved focus without going through focusChat (e.g. a mouse
      // click on the editor); resynchronize the shadow flag and hint bar.
      this.dockView.focused = false
      this.hintBar.setMode('chat')
    }

    if (matchesKey(data, 'alt+h')) {
      const hidden = this.fileCompletion.toggleHidden()
      this.pushNotice('info', hidden ? 'completion.file.hiddenOn' : 'completion.file.hiddenOff')
      this.tui.requestRender()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+t')) {
      this.transcriptView.setThinkingExpanded(!this.transcriptView.isThinkingExpanded)
      this.tui.requestRender()
      return { consume: true }
    }
    if (matchesKey(data, 'ctrl+c')) {
      if (this.isRunning()) {
        try {
          this.adapter?.cancel()
          this.refreshStatus()
        } catch (error) {
          this.pushNotice('error', 'error.interrupt', { reason: errorMessage(error) })
        }
        return { consume: true }
      }
      void this.quit(0)
      return { consume: true }
    }
    return undefined
  }

  private approvalHost(): ApprovalHost {
    return {
      approval: (prompt) => this.presentApproval(prompt),
      close: () => this.closeOverlay(),
    }
  }

  private questionHost(): QuestionHost {
    return {
      question: (prompt) => this.presentQuestion(prompt),
      close: () => this.closeOverlay(),
    }
  }

  private presentApproval(prompt: ApprovalPrompt): Promise<ApprovalOutcome> {
    this.closeOverlay()
    this.focusReturn = this.isDockFocused() ? 'dock' : 'editor'
    this.dockView.focused = false
    this.editor.setDisabled(true)
    this.hintBar.setMode('chat')
    return new Promise<ApprovalOutcome>((resolve) => {
      let done = false
      const finish = (outcome: ApprovalOutcome): void => {
        if (done) return
        done = true
        this.finishOverlay()
        resolve(outcome)
      }
      const modal = new ApprovalModal(prompt, this.i18n, this.theme, finish)
      this.activeOverlay = { handle: this.showOverlay(modal, 64), cancel: () => modal.handleInput('\u001b') }
    })
  }

  private presentQuestion(prompt: QuestionPrompt): Promise<AskUserQuestionAnswer> {
    this.closeOverlay()
    this.focusReturn = this.isDockFocused() ? 'dock' : 'editor'
    this.dockView.focused = false
    this.editor.setDisabled(true)
    this.hintBar.setMode('chat')
    return new Promise<AskUserQuestionAnswer>((resolve, reject) => {
      let done = false
      const finish = (answer: AskUserQuestionAnswer): void => {
        if (done) return
        done = true
        this.finishOverlay()
        resolve(answer)
      }
      const cancel = (): void => {
        if (done) return
        done = true
        this.finishOverlay()
        const error = new Error('ASK_ABORTED')
        error.name = 'AbortError'
        reject(error)
      }
      const modal = new QuestionModal(prompt.request, this.i18n, this.theme, finish, cancel)
      this.activeOverlay = { handle: this.showOverlay(modal, 72), cancel }
    })
  }

  private showOverlay(component: Parameters<TuiAltScreen['showOverlay']>[0], width: number): OverlayHandle {
    return this.tui.showOverlay(component, {
      width,
      maxHeight: Math.max(8, this.options.terminal.rows - 4),
      anchor: 'center',
      margin: 1,
    })
  }

  private finishOverlay(): void {
    const active = this.activeOverlay
    this.activeOverlay = undefined
    active?.handle.hide()
    this.editor.setDisabled(false)
    this.restoreFocus()
    this.tui.requestRender()
  }

  private closeOverlay(): void {
    this.activeOverlay?.cancel()
  }

  private isDockFocused(): boolean {
    const focused = this.tui.getFocusedComponent()
    if (focused === this.dockView) return true
    return this.dockOverlay !== undefined && focused === this.dockOverlay.wrapper
  }

  private restoreFocus(): void {
    if (this.focusReturn === 'dock' && this.isDockActive()) {
      this.focusDock()
      return
    }
    this.focusChat()
  }

  private refreshTranscript(): void {
    const state = this.transcriptState
    if (state === undefined) return
    if (this.mergedState === undefined) {
      this.mergedState = {
        ...state,
        entries: [...state.entries, ...this.localEntries],
      }
    }
    this.transcriptView.setState(this.mergedState, this.draft)
    this.tui.requestRender()
  }

  private refreshStatus(): void {
    const snapshot = this.statusSnapshot
    this.statusBar.setData({
      appName: 'dsh-jing-tui',
      workspace: workspaceLabel(this.currentCwd),
      ...(snapshot === undefined ? {} : { snapshot }),
    })
    this.tui.requestRender()
    if (snapshot?.phase === 'running') this.startStatusTimer()
    else this.stopStatusTimer()
    this.syncDockTimer()
  }

  private startStatusTimer(): void {
    if (this.statusTimer !== undefined) return
    this.statusTimer = setInterval(() => {
      if (this.adapter === undefined) return
      this.statusSnapshot = this.adapter.currentStatus
      this.statusBar.setData({
        appName: 'dsh-jing-tui',
        workspace: workspaceLabel(this.currentCwd),
        ...(this.statusSnapshot === undefined ? {} : { snapshot: this.statusSnapshot }),
      })
      this.tui.requestRender()
    }, 1_000)
    this.statusTimer.unref?.()
  }

  private stopStatusTimer(): void {
    if (this.statusTimer === undefined) return
    clearInterval(this.statusTimer)
    this.statusTimer = undefined
  }

  private syncDockTimer(): void {
    const active = this.isDockActive() && this.hasDockActivity()
    if (!active) {
      this.stopDockTimer()
      return
    }
    if (this.dockTimer !== undefined) return
    this.dockTimer = setInterval(() => {
      if (!this.isDockActive()) {
        this.stopDockTimer()
        return
      }
      void this.dockController.refreshActivity()
    }, 1_000)
    this.dockTimer.unref?.()
  }

  private stopDockTimer(): void {
    if (this.dockTimer === undefined) return
    clearInterval(this.dockTimer)
    this.dockTimer = undefined
  }

  private scheduleDockRefresh(): void {
    if (!this.isDockActive()) return
    if (this.dockRefreshTimer !== undefined) return
    this.dockRefreshTimer = setTimeout(() => {
      this.dockRefreshTimer = undefined
      if (this.isDockActive()) void this.dockController.refreshActivity()
    }, 250)
    this.dockRefreshTimer.unref?.()
  }

  private stopDockRefresh(): void {
    if (this.dockRefreshTimer === undefined) return
    clearTimeout(this.dockRefreshTimer)
    this.dockRefreshTimer = undefined
  }

  private hasDockActivity(): boolean {
    if (this.isRunning()) return true
    return (
      this.dockController.current.jobs.some((job) => job.status === 'running' || job.status === 'stopping') ||
      this.dockController.current.subagents.some((agent) => agent.status === 'running')
    )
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

  private isDockActive(): boolean {
    return this.options.terminal.columns >= 100 ? this.preferences.expanded : this.overlayOpen
  }

  private toggleDock(): void {
    if (!this.isDockActive()) {
      this.openDock()
      return
    }
    // An open Dock whose focus is in the composer is one Ctrl+B away from
    // being usable; only a second press (from the Dock) closes it.
    if (!this.isDockFocused()) {
      this.focusDock()
      return
    }
    this.closeDock()
  }

  private openDock(): void {
    void this.dockController.refreshSessions()
    if (this.options.terminal.columns >= 100) {
      this.preferences = { ...this.preferences, expanded: true }
      this.savePreferences()
      this.focusDock()
    } else {
      this.overlayOpen = true
      this.focusDock()
    }
    this.tui.requestRender(true)
  }

  private closeDock(): void {
    if (this.overlayOpen) {
      this.hideDockOverlay()
      this.overlayOpen = false
    } else {
      this.preferences = { ...this.preferences, expanded: false }
      this.savePreferences()
    }
    this.dockView.focused = false
    this.focusChat()
    this.tui.requestRender(true)
  }

  private focusDock(): void {
    if (this.options.terminal.columns < 100) {
      this.overlayOpen = true
      this.ensureDockOverlay()
      this.dockOverlay?.handle.focus()
    } else {
      // An overlay opened in a narrow terminal becomes the persistent Dock when
      // the terminal grows again; never focus an invisible inline Dock.
      if (!this.preferences.expanded) {
        this.preferences = { ...this.preferences, expanded: true }
        this.savePreferences()
      }
      this.tui.setFocus(this.dockView)
    }
    this.dockView.focused = true
    this.hintBar.setMode('dock')
    this.tui.requestRender()
    if (!this.dockController.browser) return
    void this.dockController.refreshActivity()
  }

  private focusChat(): void {
    if (this.overlayOpen && this.dockOverlay !== undefined) {
      this.dockOverlay.handle.unfocus({ target: this.editor.editor })
    } else {
      this.tui.setFocus(this.editor.editor)
    }
    this.dockView.focused = false
    this.hintBar.setMode('chat')
    this.tui.requestRender()
  }

  private ensureDockOverlay(): void {
    if (this.dockOverlay !== undefined) return
    const wrapper = new DockOverlay(this.dockView)
    const handle = this.tui.showOverlay(wrapper, {
      width: this.preferences.width,
      maxHeight: this.options.terminal.rows,
      anchor: 'right-center',
      margin: 0,
    })
    this.dockOverlay = { wrapper, handle }
  }

  private recreateDockOverlay(): void {
    this.hideDockOverlay()
    if (!this.overlayOpen) return
    this.ensureDockOverlay()
    this.dockOverlay?.handle.focus()
  }

  private hideDockOverlay(): void {
    if (this.dockOverlay === undefined) return
    this.dockOverlay.handle.hide()
    this.dockOverlay = undefined
    // A hidden overlay can leave one stale composited row behind on some
    // terminals; force a full frame so the next render starts clean.
    this.tui.requestRender(true)
  }

  private attachResize(): void {
    const terminal = this.options.terminal as Terminal & { onResize?: () => void }
    if (typeof terminal.onResize === 'function') {
      const previous = terminal.onResize
      this.originalOnResize = previous
      this.resizeMode = 'terminal'
      terminal.onResize = () => {
        previous()
        this.handleResize()
      }
      return
    }
    this.resizeMode = 'stdout'
    process.stdout.on('resize', this.stdoutResize)
  }

  private detachResize(): void {
    if (this.resizeMode === 'terminal') {
      const terminal = this.options.terminal as Terminal & { onResize?: () => void }
      if (this.originalOnResize !== undefined) terminal.onResize = this.originalOnResize
    } else if (this.resizeMode === 'stdout') {
      process.stdout.off('resize', this.stdoutResize)
    }
    this.resizeMode = undefined
  }

  private handleResize(): void {
    const columns = this.options.terminal.columns
    const wasWide = this.lastColumns >= 100
    this.lastColumns = columns
    if (columns < 100) {
      // Crossing into a narrow terminal drops the inline Dock; a Dock the user
      // opened as an overlay stays open across further narrow resizes.
      if (wasWide) {
        this.hideDockOverlay()
        this.overlayOpen = false
        if (this.isDockFocused()) this.focusChat()
      }
    } else {
      if (this.overlayOpen) {
        const focused = this.isDockFocused()
        this.hideDockOverlay()
        this.overlayOpen = false
        if (focused) this.focusDock()
      } else if (this.preferences.expanded && (this.dockController.browser?.currentRows.length ?? 0) === 0) {
        void this.dockController.refreshSessions()
      }
    }
    this.tui.requestRender(true)
  }

  private savePreferences(): void {
    this.preferencesStore.save(this.preferences)
  }

  private async showModel(): Promise<void> {
    if (this.options.runtime.llm === undefined) {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    const adapter = this.adapter
    if (adapter === undefined) return
    this.closeOverlay()
    this.focusReturn = this.isDockFocused() ? 'dock' : 'editor'
    this.dockView.focused = false
    this.editor.setDisabled(true)
    let done = false
    const finish = (choice: ModelChoice, selection: ModelSelectionChoice): void => {
      if (done) return
      done = true
      this.finishOverlay()
      const running = this.isRunning()
      try {
        applyModelSelection(adapter.agent, selection)
        adapter.modelChanged(choice.model, running)
      } catch (error) {
        this.pushNotice('error', 'modal.model.applyFailed', { reason: errorMessage(error) })
      }
    }
    const cancel = (): void => {
      if (done) return
      done = true
      this.finishOverlay()
    }
    const current = currentSelection(adapter.agent)
    const modal = new ModelModal({
      rows: [],
      ...(current === undefined ? {} : { current }),
      i18n: this.i18n,
      theme: this.theme,
      available: true,
      maxVisible: this.choiceWindowSize(),
      onApply: finish,
      onCancel: cancel,
    })
    this.activeOverlay = { handle: this.showOverlay(modal, 72), cancel: () => modal.handleInput('\u001b') }
    void this.modelCatalog
      .list()
      .then((rows) => {
        if (done || this.quitting) return
        modal.setRows(rows)
        this.tui.requestRender()
      })
      .catch((error: unknown) => {
        if (done || this.quitting) return
        modal.setError(this.i18n.t('error.modelCatalog'))
        this.pushNotice('warn', 'error.modelCatalog', { reason: errorMessage(error) })
        this.tui.requestRender()
      })
  }

  private async renameSession(rawTitle: string): Promise<void> {
    const validation = validateSessionTitle(rawTitle)
    if (!validation.ok) {
      this.pushNotice('warn', validation.messageKey)
      return
    }
    const title = validation.title
    const service = this.options.runtime.sessionTitle
    const adapter = this.adapter
    if (service === undefined || adapter === undefined) {
      this.pushNotice('warn', 'error.sessionTitle')
      return
    }
    try {
      const snapshot = service.rename(adapter.session, title)
      const applied = snapshot?.title ?? title
      this.dockController.applyTitle(adapter.sessionId, applied)
      this.pushNotice('info', 'notice.rename', { title: applied })
    } catch (error) {
      this.pushNotice('error', 'command.rename.failed', { reason: errorMessage(error) })
    }
  }

  private async showResume(): Promise<void> {
    if (this.options.runtime.sessionQuery === undefined) {
      this.pushNotice('warn', 'error.noSessionQuery')
      return
    }
    this.closeOverlay()
    this.focusReturn = this.isDockFocused() ? 'dock' : 'editor'
    this.dockView.focused = false
    this.editor.setDisabled(true)
    this.hintBar.setMode('chat')

    const browser = this.dockController.browser
    if (browser === undefined) {
      this.pushNotice('warn', 'error.noSessionQuery')
      this.restoreFocus()
      return
    }
    browser.setCwd(this.currentCwd)
    let done = false
    let unsubscribe = (): void => {}
    const finish = (selected: SessionRow | undefined): void => {
      if (done) return
      done = true
      unsubscribe()
      this.finishOverlay()
      if (selected !== undefined) void this.requestSessionSwitch(selected)
    }
    const modal = new ResumeModal({
      rows: browser.currentRows,
      cwd: this.currentCwd,
      now: this.clock(),
      ...(this.adapter === undefined ? {} : { currentSessionId: this.adapter.sessionId }),
      i18n: this.i18n,
      theme: this.theme,
      maxVisible: this.choiceWindowSize(),
      onSelect: (row) => finish(row),
      onCancel: () => finish(undefined),
    })
    unsubscribe = browser.subscribe((rows) => {
      modal.setRows(rows)
      modal.setError(
        browser.hasError
          ? this.i18n.t('modal.resume.failed', { reason: browser.error ?? 'unknown' })
          : undefined,
      )
      this.tui.requestRender()
    })
    this.activeOverlay = { handle: this.showOverlay(modal, 80), cancel: () => modal.handleInput('\u001b') }
    await browser.load()
  }

  /**
   * Each resume row uses two lines (label + meta), so the window must leave
   * room for the modal frame, the search line and the hint.
   */
  private choiceWindowSize(): number {
    const overlayHeight = Math.max(8, this.options.terminal.rows - 4)
    return Math.max(1, Math.min(12, Math.floor((overlayHeight - 7) / 2)))
  }

  private pushNotice(
    level: 'info' | 'warn' | 'error',
    messageKey: string,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    this.localSeq += 1
    this.localEntries.push({
      kind: 'notice',
      key: `app-notice:${this.localSeq}`,
      seq: -this.localSeq,
      level,
      messageKey,
      ...(params === undefined ? {} : { params }),
    })
    this.mergedState = undefined
    this.refreshTranscript()
  }

  private pushTextNotice(text: string): void {
    this.localSeq += 1
    this.localEntries.push({
      kind: 'notice',
      key: `app-notice:${this.localSeq}`,
      seq: -this.localSeq,
      level: 'info',
      text,
    })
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

/** Durable workspace of the active session, with the process cwd as fallback. */
function sessionCwd(agent: { session: { header?: { cwd?: string } } }, fallback: string): string {
  return agent.session.header?.cwd ?? fallback
}
