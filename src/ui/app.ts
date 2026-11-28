import {
  isKeyRelease,
  matchesKey,
  type OverlayHandle,
  type Terminal,
  type TuiInputListenerResult,
  TuiAltScreen,
} from '@earendil-works/pi-tui'
import type { ApprovalOutcome, AskUserQuestionAnswer, SessionQueryEngine } from '../dsh/types.js'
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
import type { I18n } from '../i18n/index.js'
import { EditorPane } from './editor-pane.js'
import { HintBar } from './hint-bar.js'
import { createLayout } from './layout.js'
import { ApprovalModal, QuestionModal } from './modal.js'
import { ChoiceModal, type ChoiceItem } from './choice-modal.js'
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
}

interface ActiveOverlay {
  handle: OverlayHandle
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

  private adapter: SessionAdapter | undefined
  private approvalBroker: ApprovalBroker | undefined
  private questionBroker: QuestionBroker | undefined
  private commands: CommandController | undefined
  private activeOverlay: ActiveOverlay | undefined
  private transcriptState: TranscriptState | undefined
  private localEntries: TranscriptEntry[] = []
  private draft: StreamDraft | undefined
  private statusSnapshot: StatusSnapshot | undefined
  private statusTimer: NodeJS.Timeout | undefined
  private localSeq = 0
  private quitting = false
  private switching = false
  private started = false

  constructor(options: AppOptions) {
    this.options = options
    this.tui = options.tui
    this.i18n = options.i18n
    this.theme = options.theme

    this.transcriptView = new TranscriptView(this.i18n, this.theme, options.clock ?? Date.now)
    this.hintBar = new HintBar(this.i18n, this.theme)
    this.statusBar = new StatusBar(this.i18n, this.theme, {
      appName: 'dsh-jing-tui',
      workspace: formatWorkspace(options.runtime.cwd),
    })
    this.editor = new EditorPane({
      tui: this.tui,
      i18n: this.i18n,
      theme: this.theme,
      commands: () => this.commands?.list() ?? [],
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
    await this.openSession(sessionId)
    this.tui.setLayoutRoot(this.root)
    this.tui.start()
    this.tui.setFocus(this.editor.editor)
    this.tui.requestRender(true)
  }

  async quit(code = 0): Promise<void> {
    if (this.quitting) return
    this.quitting = true
    this.stopStatusTimer()
    this.closeOverlay()
    this.editor.setDisabled(true)
    try {
      await this.adapter?.shutdown()
      this.approvalBroker?.close()
      this.questionBroker?.close()
      await this.options.runtime.dispose()
    } finally {
      this.removeInputListener()
      this.tui.stop()
      this.options.onExit(code)
    }
  }

  /** Stop without exiting the process; used by the Cordis disposer. */
  async dispose(): Promise<void> {
    if (this.quitting) return
    this.quitting = true
    this.stopStatusTimer()
    this.closeOverlay()
    this.editor.setDisabled(true)
    try {
      await this.adapter?.shutdown()
      this.approvalBroker?.close()
      this.questionBroker?.close()
      await this.options.runtime.dispose()
    } finally {
      this.removeInputListener()
      this.tui.stop()
    }
  }

  private async openSession(sessionId?: string): Promise<void> {
    const prepared = await this.options.runtime.prepare(sessionId)
    let adapter: SessionAdapter | undefined
    let approvalBroker: ApprovalBroker | undefined
    let questionBroker: QuestionBroker | undefined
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
        onState: (state) => {
          if (this.adapter !== created) return
          this.transcriptState = state
          this.refreshTranscript()
        },
        onDraft: (draft) => {
          if (this.adapter !== created) return
          this.draft = draft
          this.refreshTranscript()
        },
        onStatus: (status) => {
          if (this.adapter !== created) return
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

      this.stopStatusTimer()
      await this.adapter?.shutdown()
      this.approvalBroker?.close()
      this.questionBroker?.close()
      await this.options.runtime.commit(prepared)

      this.adapter = created
      this.approvalBroker = approvalBroker
      this.questionBroker = questionBroker
      this.localEntries = []
      this.transcriptView.reset()
      this.transcriptState = created.state
      this.draft = created.currentDraft
      this.statusSnapshot = created.currentStatus
      this.commands = new CommandController({
        agent: prepared.agent,
        ...(this.options.runtime.commands === undefined ? {} : { commands: this.options.runtime.commands }),
        i18n: this.i18n,
        host: {
          newSession: () => this.switchSession(),
          resumeSession: () => this.showResume(),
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
      await adapter?.shutdown()
      approvalBroker?.close()
      questionBroker?.close()
      await this.options.runtime.rollback(prepared)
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
      this.tui.setFocus(this.editor.editor)
      this.tui.requestRender(true)
    }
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
    if (matchesKey(data, 'ctrl+t')) {
      this.transcriptView.setThinkingExpanded(!this.transcriptView.isThinkingExpanded)
      this.tui.requestRender()
      return { consume: true }
    }
    if (matchesKey(data, 'escape') && this.activeOverlay !== undefined) {
      // Let the focused overlay handle Esc itself; QuestionModal uses it to
      // leave custom-text mode before cancelling the whole question.
      return undefined
    }
    if (matchesKey(data, 'ctrl+c')) {
      if (this.activeOverlay !== undefined) {
        this.activeOverlay.cancel()
        return { consume: true }
      }
      const running =
        this.statusSnapshot?.phase === 'running' ||
        this.adapter?.currentStatus.phase === 'running' ||
        this.options.runtime.agent?.status === 'running'
      if (running) {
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
    this.editor.setDisabled(false)
    this.tui.setFocus(this.editor.editor)
    this.tui.requestRender()
  }

  private closeOverlay(): void {
    this.activeOverlay?.cancel()
  }

  private refreshTranscript(): void {
    const state = this.transcriptState
    if (state === undefined) return
    const merged: TranscriptState = {
      ...state,
      entries: [...state.entries, ...this.localEntries],
    }
    this.transcriptView.setState(merged, this.draft)
    this.tui.requestRender()
  }

  private refreshStatus(): void {
    const snapshot = this.statusSnapshot
    this.statusBar.setData({
      appName: 'dsh-jing-tui',
      workspace: formatWorkspace(this.options.runtime.cwd),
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
        workspace: formatWorkspace(this.options.runtime.cwd),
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
    this.refreshTranscript()
  }

  private guardServiceAvailability(): void {
    if (this.options.runtime.commands === undefined) this.pushNotice('warn', 'error.noCommands')
  }

  private async showResume(): Promise<void> {
    const query = this.options.runtime.sessionQuery
    if (query === undefined) {
      this.pushNotice('warn', 'error.noSessionQuery')
      return
    }
    this.pushNotice('info', 'modal.resume.loading')
    try {
      const records = (await query.listSessions())
        .filter((record) => record.header.cwd === this.options.runtime.cwd)
        .filter((record) => record.header.origin !== 'subagent')
        .sort((a, b) => b.header.createdAt - a.header.createdAt)
        .slice(0, 20)
      if (records.length === 0) {
        this.pushNotice('info', 'modal.resume.empty')
        return
      }
      const ids = records.map((record) => record.header.id)
      const titles = new Map<string, string>()
      try {
        for (const result of await query.readTitleSnapshots(ids)) {
          if (result.status === 'fulfilled' && result.value.title !== undefined) {
            titles.set(String(result.sessionId), result.value.title.title)
          }
        }
      } catch {
        // Titles are optional.
      }
      const counts = await Promise.all(records.map((record) => countTurns(query, record.header.id)))
      const items: ChoiceItem[] = records.map((record, index) => {
        const turns = counts[index] ?? 0
        const title = titles.get(String(record.header.id)) ?? this.i18n.t('modal.resume.untitled')
        return {
          id: String(record.header.id),
          label: `${formatDate(record.header.createdAt)} · ${title}`,
          description:
            turns === 1
              ? this.i18n.t('modal.resume.turn')
              : this.i18n.t('modal.resume.turns', { count: turns }),
        }
      })
      this.showChoice(items)
    } catch (error) {
      this.pushNotice('error', 'modal.resume.failed', { reason: errorMessage(error) })
    }
  }

  private showChoice(items: readonly ChoiceItem[]): void {
    this.closeOverlay()
    this.editor.setDisabled(true)
    let done = false
    const finish = (id: string | undefined): void => {
      if (done) return
      done = true
      this.finishOverlay()
      if (id !== undefined) void this.switchSession(id)
    }
    const modal = new ChoiceModal(
      this.i18n,
      this.theme,
      this.i18n.t('modal.resume.title'),
      items,
      this.i18n.t('modal.resume.hint'),
      (item) => finish(item.id),
      () => finish(undefined),
      { maxVisible: this.choiceWindowSize() },
    )
    this.activeOverlay = { handle: this.showOverlay(modal, 72), cancel: () => modal.handleInput('\u001b') }
  }

  /**
   * Each resume row uses two lines (label + description), so the window must
   * leave room for the modal frame, the blank line and the hint.
   */
  private choiceWindowSize(): number {
    const overlayHeight = Math.max(8, this.options.terminal.rows - 4)
    return Math.max(1, Math.min(12, Math.floor((overlayHeight - 5) / 2)))
  }
}

async function countTurns(
  query: SessionQueryEngine,
  id: Parameters<SessionQueryEngine['readSession']>[0],
): Promise<number> {
  try {
    const snapshot = await query.readSession(id)
    return snapshot.events.filter((event) => event.type === 'turn/start').length
  } catch {
    return 0
  }
}

function formatWorkspace(cwd: string): string {
  const home = process.env.HOME
  if (home !== undefined && (cwd === home || cwd.startsWith(`${home}/`))) return `~${cwd.slice(home.length)}`
  return cwd
}

function formatDate(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
