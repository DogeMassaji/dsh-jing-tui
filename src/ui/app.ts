import {
  isKeyRelease,
  matchesKey,
  type Component,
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
import { workspaceLabel, SessionBrowser, type SessionRow } from '../dsh/session-browser.js'
import { FileCompletionProvider } from '../dsh/file-completion.js'
import { ModelCatalog, applyModelSelection, currentSelection } from '../dsh/model-catalog.js'
import type { ModelChoice, ModelSelectionChoice } from '../dsh/model-catalog.js'
import { validateSessionTitle } from '../dsh/session-title.js'
import type { I18n } from '../i18n/index.js'
import { SlashCommandProvider, TuiAutocompleteProvider } from './autocomplete.js'
import { EditorPane } from './editor-pane.js'
import { HintBar } from './hint-bar.js'
import { createLayout } from './layout.js'
import { ApprovalModal, QuestionModal } from './modal.js'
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
  /** Test seam: events per hydration chunk before yielding a frame. */
  loadChunkSize?: number
  /** Test seam: hydration yield; defaults to a macrotask. */
  yieldToLoop?: () => Promise<void>
}

interface ActiveOverlay {
  handle: OverlayHandle
  cancel: () => void
}

interface ActiveDockModal {
  component: Component
  cancel: () => void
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
  private readonly hintBar: HintBar
  private readonly statusBar: StatusBar
  private readonly editor: EditorPane
  private readonly root: ReturnType<typeof createLayout>
  private readonly removeInputListener: () => void
  private readonly sessionBrowser: SessionBrowser | undefined
  private readonly fileCompletion: FileCompletionProvider
  private readonly modelCatalog: ModelCatalog
  private readonly clock: () => number
  private currentCwd: string

  private adapter: SessionAdapter | undefined
  private approvalBroker: ApprovalBroker | undefined
  private questionBroker: QuestionBroker | undefined
  private commands: CommandController | undefined
  private activeOverlay: ActiveOverlay | undefined
  private activeDockModal: ActiveDockModal | undefined
  private transcriptState: TranscriptState | undefined
  private mergedState: TranscriptState | undefined
  private localEntries: TranscriptEntry[] = []
  private draft: StreamDraft | undefined
  private statusSnapshot: StatusSnapshot | undefined
  private statusTimer: NodeJS.Timeout | undefined
  private localSeq = 0
  private quitting = false
  private switching = false
  private started = false
  private lastTitle: string | undefined

  constructor(options: AppOptions) {
    this.options = options
    this.tui = options.tui
    this.i18n = options.i18n
    this.theme = options.theme
    this.clock = options.clock ?? Date.now
    this.currentCwd = options.runtime.cwd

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

    this.sessionBrowser =
      options.runtime.sessionQuery === undefined
        ? undefined
        : new SessionBrowser({ query: options.runtime.sessionQuery, cwd: this.currentCwd, now: this.clock })

    this.editor = new EditorPane({
      tui: this.tui,
      i18n: this.i18n,
      theme: this.theme,
      commands: () => this.commands?.list() ?? [],
      autocomplete: new TuiAutocompleteProvider(
        new SlashCommandProvider(() => this.commands?.list() ?? []),
        this.fileCompletion,
      ),
      onSubmit: (text) => this.submit(text),
      onError: (error) => this.pushNotice('error', 'error.submit', { reason: errorMessage(error) }),
    })

    this.root = createLayout({
      transcript: this.transcriptView,
      editor: this.editor.component,
      hintBar: this.hintBar,
      statusBar: this.statusBar,
    })
    this.removeInputListener = this.tui.addInputListener((data) => this.handleGlobalInput(data))
  }

  async start(sessionId?: string): Promise<void> {
    if (this.started) return
    this.started = true
    // Enter the alternate screen first so a long session restore can paint the
    // chrome and the partial transcript while history is still folding.
    this.tui.setLayoutRoot(this.root)
    this.tui.start()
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
    this.closeOverlay()
    this.cancelDockModal()
    this.editor.setDisabled(true)
    try {
      await this.adapter?.shutdown()
      this.approvalBroker?.close()
      this.questionBroker?.close()
      this.sessionBrowser?.dispose()
      await this.options.runtime.dispose()
    } finally {
      this.removeInputListener()
      // Leaving the alternate screen is enough; pi-tui's default stop also
      // paints the TUI document onto the shell's main screen, which leaves the
      // status bar behind after exit.
      this.tui.stop({ preserveScreen: true })
      this.options.onExit(code)
    }
  }

  /** Stop without exiting the process; used by the Cordis disposer. */
  async dispose(): Promise<void> {
    if (this.quitting) return
    this.quitting = true
    this.stopStatusTimer()
    this.closeOverlay()
    this.cancelDockModal()
    this.editor.setDisabled(true)
    try {
      await this.adapter?.shutdown()
      this.approvalBroker?.close()
      this.questionBroker?.close()
      this.sessionBrowser?.dispose()
      await this.options.runtime.dispose()
    } finally {
      this.removeInputListener()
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
          if (state.title !== undefined && state.title !== previousTitle) {
            this.sessionBrowser?.applyTitle(created.sessionId, state.title)
          }
          this.refreshTranscript()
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
      this.sessionBrowser?.setCwd(this.currentCwd)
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
    this.switching = true
    this.editor.setDisabled(true)
    try {
      await this.openSession(sessionId)
    } catch (error) {
      this.pushNotice('error', 'error.resume', { reason: errorMessage(error) })
    } finally {
      this.switching = false
      this.editor.setDisabled(false)
      this.focusChat()
      this.tui.requestRender(true)
    }
  }

  private requestSessionSwitch(row: SessionRow): Promise<void> {
    return this.switchSession(row.id)
  }

  private async requestNewSession(): Promise<void> {
    void this.switchSession()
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

    if (this.activeDockModal !== undefined) {
      if (matchesKey(data, 'ctrl+c')) {
        this.activeDockModal.cancel()
        return { consume: true }
      }
      return undefined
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
    this.editor.setDisabled(true)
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
    this.editor.setDisabled(true)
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
    if (this.activeDockModal === undefined) {
      this.editor.setDisabled(false)
      this.focusChat()
    } else {
      this.tui.setFocus(this.activeDockModal.component)
    }
    this.tui.requestRender()
  }

  private closeOverlay(): void {
    this.activeOverlay?.cancel()
  }

  private openDockModal(component: Component, cancel: () => void): void {
    this.cancelDockModal()
    this.activeDockModal = { component, cancel }
    this.editor.setDisabled(true)
    this.root.setModal(component)
    this.tui.setFocus(component)
    this.tui.requestRender(true)
  }

  private finishDockModal(): void {
    if (this.activeDockModal === undefined) return
    this.activeDockModal = undefined
    this.root.setModal(undefined)
    if (this.activeOverlay === undefined) {
      this.editor.setDisabled(false)
      this.focusChat()
    }
    this.tui.requestRender(true)
  }

  private cancelDockModal(): void {
    this.activeDockModal?.cancel()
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

  private async showModel(): Promise<void> {
    if (this.options.runtime.llm === undefined) {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    const adapter = this.adapter
    if (adapter === undefined) return
    let done = false
    const finish = (choice: ModelChoice, selection: ModelSelectionChoice): void => {
      if (done) return
      done = true
      this.finishDockModal()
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
      this.finishDockModal()
    }
    const current = currentSelection(adapter.agent)
    const modal = new ModelModal({
      rows: [],
      ...(current === undefined ? {} : { current }),
      i18n: this.i18n,
      theme: this.theme,
      available: true,
      maxVisible: () => this.dockWindowSize(),
      onApply: finish,
      onCancel: cancel,
    })
    this.openDockModal(modal, () => modal.handleInput('\u001b'))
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
      this.sessionBrowser?.applyTitle(adapter.sessionId, applied)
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

    const browser = this.sessionBrowser
    if (browser === undefined) {
      this.pushNotice('warn', 'error.noSessionQuery')
      return
    }
    browser.setCwd(this.currentCwd)
    let done = false
    let unsubscribe = (): void => {}
    const finish = (selected: SessionRow | undefined): void => {
      if (done) return
      done = true
      unsubscribe()
      this.finishDockModal()
      if (selected !== undefined) void this.requestSessionSwitch(selected)
    }
    const modal = new ResumeModal({
      rows: browser.currentRows,
      cwd: this.currentCwd,
      now: this.clock(),
      ...(this.adapter === undefined ? {} : { currentSessionId: this.adapter.sessionId }),
      i18n: this.i18n,
      theme: this.theme,
      maxVisible: () => this.dockWindowSize(),
      onSelect: (row) => finish(row),
      onCancel: () => finish(undefined),
    })
    unsubscribe = browser.subscribe((rows) => {
      if (done || this.quitting) return
      modal.setRows(rows)
      modal.setError(
        browser.hasError
          ? this.i18n.t('modal.resume.failed', { reason: browser.error ?? 'unknown' })
          : undefined,
      )
      this.tui.requestRender()
    })
    this.openDockModal(modal, () => modal.handleInput('\u001b'))
    await browser.load()
  }

  /**
   * Each picker row uses two lines. The modal replaces the editor and hint bar
   * in the dock, so the budget must cover the worst-case frame (2 rows plus
   * search, scope, two blank lines, pager and hint = 8). A transient picker
   * must not crowd out the transcript, so the whole modal is also capped at
   * 60% of the terminal (8–24 rows) instead of filling the dock. Re-evaluated
   * on each render so a resize reflows instead of clipping the bottom border.
   */
  private dockWindowSize(): number {
    const chromeRows = 8
    const rows = Math.max(1, this.options.terminal.rows)
    const modalRows = Math.max(8, Math.min(24, Math.floor(rows * 0.6)))
    return Math.max(1, Math.min(12, Math.floor((modalRows - chromeRows) / 2)))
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
