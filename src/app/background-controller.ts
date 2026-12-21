import type { DialogHost } from './dialog-host.js'
import type { NoticeService } from './notice-service.js'
import type { NoticeMessageKey } from '../core/transcript/types.js'
import type { I18n, MessageKey } from '../i18n/index.js'
import { resolveNewSessionContext } from '../core/session/new-session-context.js'
import type { Scheduler, ScheduledTimer } from '../core/ports/scheduler.js'
import { fallbackScheduler } from '../ui/runtime-defaults.js'
import {
  type BackgroundData,
  type BackgroundTab,
  type JobSummary,
  jobRunState,
  type SubagentSummary,
  taskRunState,
} from '../core/session/background.js'
import type { BackgroundLoadOptions } from '../core/ports/background.js'
import type { SessionQueryEngineLike } from '../core/ports/session.js'
import type { JobHistoryRow } from '../core/session/jobs.js'
import type { SessionStatusSource } from '../core/session/status.js'
import type {
  AgentLike,
  AgentTeamsLike,
  JobsLike,
  SessionProjectionCacheLike,
  SubagentsLike,
  WorkspaceRegistryLike,
} from '../core/ports/services.js'
import { validateSessionTitle } from '../core/session/title.js'
import { type WorkspaceRow, type WorkspaceSessionRow, workspaceKey } from '../core/session/workspaces.js'
import type {
  BackgroundJobActions,
  BackgroundSubagentActions,
  BackgroundSubagentOpenActions,
  BackgroundWorkspaceActions,
} from './background-modal.js'
import { BackgroundModal } from './background-modal.js'
import type { PromptService } from '../app/prompt-service.js'
import type { Theme } from '../ui/theme.js'

export interface BackgroundTabState {
  readonly phase: 'loading' | 'ready' | 'failed'
  readonly data?: BackgroundData
  readonly error?: string
}

export interface BackgroundControllerOptions {
  readonly tab: BackgroundTab
  /** One tab's read; omitted uses the DSH service accessors below. */
  readonly load?: (tab: BackgroundTab, signal?: AbortSignal) => Promise<BackgroundData>
  /** Adapter loader injected by the composition root for accessor-based reads. */
  readonly loader?: (options: BackgroundLoadOptions) => Promise<BackgroundData>
  readonly scheduler?: Scheduler
  readonly status?: SessionStatusSource
  /** Re-read a running read-only tab at this cadence; 0 disables the refresh. */
  readonly refreshIntervalMs?: number
  readonly hintsVisible?: boolean
  readonly onHintsVisibleChange?: (visible: boolean) => void
  /** Called after any controller-visible state change. */
  readonly onChange?: () => void
  /** Called once when the view is closed by the user or host. */
  readonly onCancel?: () => void
  /** Skip the initial load when the composition will call `show`/`reopen`. */
  readonly autoStart?: boolean

  // View/dialogs for the full `/bg` command flow.
  readonly dialogs?: DialogHost
  readonly prompts?: PromptService
  readonly notices?: NoticeService
  readonly i18n?: I18n
  readonly theme?: Theme
  readonly home?: string
  readonly modalMaxRows?: () => number
  readonly dockWindowSize?: () => number
  readonly now?: () => number
  readonly requestRender?: (force?: boolean) => void

  // Data accessors used when no explicit `load` callback is supplied.
  readonly sessionQuery?: () => SessionQueryEngineLike | undefined
  readonly sessionProjectionCache?: () => SessionProjectionCacheLike | undefined
  readonly jobsService?: () => JobsLike | undefined
  readonly agentTeams?: () => AgentTeamsLike | undefined
  readonly subagentsService?: () => SubagentsLike | undefined
  readonly workspaceRegistry?: () => WorkspaceRegistryLike | undefined
  readonly flushPendingAttachments?: () => Promise<string | undefined>
  readonly currentAgent?: () => AgentLike | undefined
  readonly currentSessionId?: () => string | undefined
  readonly currentCwd?: () => string
  readonly jobHistory?: () =>
    | {
        readonly rows: readonly JobHistoryRow[]
        readonly hydrated: boolean
        readonly isVisible?: (id: string) => boolean
      }
    | undefined
  readonly lastActivity?: (ids: readonly string[]) => Promise<ReadonlyMap<string, number>>
  /** Called after a workspace registry mutation so the shell can refresh its title cache. */
  readonly onWorkspaceRegistryChanged?: () => void
  /** Enter one subagent child from the loaded catalog; independent of stop controls. */
  readonly enterSubagent?: (row: SubagentSummary, rows: readonly SubagentSummary[]) => Promise<void> | void
  readonly session?: {
    readonly switchSession: (sessionId?: string, cwd?: string) => Promise<void> | void
    readonly renameSession: (title: string) => Promise<void> | void
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Data and lifecycle state for the background view.
 *
 * Owns the four tab states, in-flight cancellation/generation, the running-row
 * refresh timer (through the injected scheduler) and the process-wide hint
 * toggle. The modal is only the view/input mapping over this controller.
 */
export class BackgroundController {
  private readonly options: BackgroundControllerOptions
  readonly scheduler: Scheduler
  readonly status: SessionStatusSource | undefined
  private readonly states = new Map<BackgroundTab, BackgroundTabState>()
  private readonly listeners = new Set<() => void>()
  private tab: BackgroundTab
  private hintsVisibleState: boolean
  private readonly refreshIntervalMs: number
  private generation = 0
  private inflight: AbortController | undefined
  private loadPending = false
  private closed = false
  private refreshTimer: ScheduledTimer | undefined
  private unsubscribeStatus: () => void = () => {}
  private runningCheck: (() => boolean) | undefined
  private readonly outcomeCache = new Map<string, 'completed' | 'failed' | 'none'>()

  constructor(options: BackgroundControllerOptions) {
    this.options = options
    this.tab = options.tab
    this.scheduler = options.scheduler ?? fallbackScheduler
    this.status = options.status
    this.hintsVisibleState = options.hintsVisible ?? true
    this.refreshIntervalMs = options.refreshIntervalMs ?? 1_000
    this.subscribeStatus()
    if (options.autoStart !== false) this.reload(this.tab)
  }

  private subscribeStatus(): void {
    const status = this.status
    this.unsubscribeStatus =
      status?.subscribe(() => {
        if (this.closed) return
        this.notify()
        this.syncRefreshTimer()
      }) ?? (() => {})
  }

  private get dialogs(): DialogHost {
    const dialogs = this.options.dialogs
    if (dialogs === undefined) throw new Error('BackgroundController requires dialogs for show()')
    return dialogs
  }

  private get prompts(): PromptService {
    const prompts = this.options.prompts
    if (prompts === undefined) throw new Error('BackgroundController requires prompts for actions')
    return prompts
  }

  private get i18n(): I18n {
    const i18n = this.options.i18n
    if (i18n === undefined) throw new Error('BackgroundController requires i18n for actions')
    return i18n
  }

  private pushNotice(
    level: 'info' | 'warn' | 'error',
    messageKey: NoticeMessageKey,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    this.options.notices?.notice(level, messageKey, params)
  }

  get activeTab(): BackgroundTab {
    return this.tab
  }

  get hintsVisible(): boolean {
    return this.hintsVisibleState
  }

  get closedState(): boolean {
    return this.closed
  }

  state(tab: BackgroundTab): BackgroundTabState | undefined {
    return this.states.get(tab)
  }

  /** Re-open after a close, keeping the process-wide hints state. */
  reopen(tab: BackgroundTab): void {
    if (this.closed) {
      this.closed = false
      this.subscribeStatus()
    }
    this.tab = tab
    this.reload(tab, false)
  }

  /** Open the `/bg` modal on one tab through the shell's DialogHost. */
  show(tab: BackgroundTab): Promise<void> {
    const dialogs = this.dialogs
    const i18n = this.i18n
    const theme = this.options.theme
    if (theme === undefined) throw new Error('BackgroundController requires theme for show()')
    this.reopen(tab)
    let modal: import('./background-modal.js').BackgroundModal | undefined
    return dialogs.open<undefined>({
      id: 'background',
      priority: 'picker',
      createView: (handlers) => {
        modal = new BackgroundModal({
          tab,
          controller: this,
          i18n,
          theme,
          ...(this.options.home === undefined ? {} : { home: this.options.home }),
          maxVisible: this.options.dockWindowSize ?? (() => 8),
          maxRows: this.options.modalMaxRows ?? (() => 20),
          now: this.options.now ?? (() => this.scheduler.now()),
          notify: (messageKey) => this.pushNotice('warn', messageKey),
          onCancel: () => handlers.resolve(undefined),
        })
        return modal
      },
      cancel: () => {
        modal?.handleInput('\u001b')
        return { ok: true, value: undefined }
      },
    })
  }

  /** Register the view's running-row predicate; it includes filter/fold visibility. */
  setRunningCheck(check: (() => boolean) | undefined): void {
    this.runningCheck = check
    this.syncRefreshTimer()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Switch the active tab and start a fresh read for it. */
  activateTab(tab: BackgroundTab): void {
    if (this.closed) return
    this.tab = tab
    this.reload(tab, false)
  }

  /**
   * Start one tab read with a fresh generation and abort the previous read.
   * `keepData` keeps ready data visible while refreshing.
   */
  reload(tab: BackgroundTab, keepData = false): void {
    if (this.closed) return
    const generation = ++this.generation
    this.inflight?.abort()
    const controller = new AbortController()
    this.inflight = controller
    this.loadPending = true
    const ready = this.states.get(tab)?.phase === 'ready'
    if (!keepData || !ready) {
      this.states.set(tab, { phase: 'loading' })
      this.notify()
    }
    void this.load(tab, controller.signal)
      .then((data) => {
        if (this.closed || generation !== this.generation || this.tab !== tab) return
        this.states.set(tab, { phase: 'ready', data })
        this.notify()
      })
      .catch((error: unknown) => {
        if (this.closed || generation !== this.generation || this.tab !== tab) return
        this.states.set(tab, { phase: 'failed', error: errorMessage(error) })
        this.notify()
      })
      .finally(() => {
        if (this.inflight === controller) this.loadPending = false
        this.syncRefreshTimer()
      })
  }

  private async load(tab: BackgroundTab, signal: AbortSignal): Promise<BackgroundData> {
    if (this.options.load !== undefined) return this.options.load(tab, signal)
    const pendingAttachWarning = await this.options.flushPendingAttachments?.()
    if (pendingAttachWarning !== undefined) {
      this.pushNotice('warn', 'notice.workspace.attachFailed', { reason: pendingAttachWarning })
    }
    const query = this.options.sessionQuery?.()
    const cache = this.options.sessionProjectionCache?.()
    const jobs = this.options.jobsService?.()
    const teams = this.options.agentTeams?.()
    const subagents = this.options.subagentsService?.()
    const registry = this.options.workspaceRegistry?.()
    const agent = this.options.currentAgent?.()
    const sessionId = this.options.currentSessionId?.()
    const jobHistorySource = this.options.jobHistory
    const lastActivity = this.options.lastActivity
    const loader = this.options.loader
    if (loader === undefined) return { kind: 'unavailable', reason: 'service' }
    return loader({
      tab,
      signal,
      ...(query === undefined ? {} : { query }),
      ...(cache === undefined ? {} : { cache }),
      ...(jobs === undefined ? {} : { jobs }),
      ...(teams === undefined ? {} : { agentTeams: teams }),
      ...(subagents === undefined ? {} : { subagents }),
      ...(agent === undefined ? {} : { agent }),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(agent === undefined || jobHistorySource === undefined
        ? {}
        : { jobHistory: () => jobHistorySource() ?? { rows: [], hydrated: true } }),
      ...(registry === undefined ? {} : { workspaceRegistry: registry }),
      currentCwd: this.options.currentCwd?.() ?? '',
      subagentOutcomeCache: this.outcomeCache,
      ...(lastActivity === undefined ? {} : { lastActivity }),
      ...(sessionId === undefined ? {} : { currentSessionId: sessionId }),
    })
  }

  toggleHints(): void {
    if (this.closed) return
    this.hintsVisibleState = !this.hintsVisibleState
    this.options.onHintsVisibleChange?.(this.hintsVisibleState)
    this.notify()
  }

  /** Close from any state: cancel reads/timers/subscriptions, then notify host. */
  close(): void {
    if (this.closed) return
    this.dispose()
    this.options.onCancel?.()
  }

  /** Stop timers/reads/subscriptions without invoking the host cancel callback. */
  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.inflight?.abort()
    this.inflight = undefined
    this.loadPending = false
    this.unsubscribeStatus()
    this.unsubscribeStatus = () => {}
    this.stopRefreshTimer()
    this.listeners.clear()
  }

  /** Start/stop the one-second refresh timer for the active tab. */
  syncRefreshTimer(): void {
    const shouldRefresh = !this.closed && this.refreshIntervalMs > 0 && this.hasRunning()
    if (!shouldRefresh) {
      this.stopRefreshTimer()
      return
    }
    if (this.refreshTimer !== undefined) return
    const timer = this.scheduler.setInterval(() => {
      if (this.closed || !this.hasRunning()) {
        this.stopRefreshTimer()
        return
      }
      if (this.tab === 'workspace') {
        this.notify()
        return
      }
      if (!this.loadPending) this.reload(this.tab, true)
    }, this.refreshIntervalMs)
    timer.unref?.()
    this.refreshTimer = timer
  }

  private stopRefreshTimer(): void {
    if (this.refreshTimer === undefined) return
    this.refreshTimer.cancel()
    this.refreshTimer = undefined
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
    this.options.onChange?.()
    this.options.requestRender?.()
  }

  private hasRunning(): boolean {
    if (this.closed) return false
    if (this.runningCheck !== undefined) return this.runningCheck()
    return this.fallbackHasRunning()
  }

  private fallbackHasRunning(): boolean {
    const state = this.states.get(this.tab)
    const data = state?.phase === 'ready' ? state.data : undefined
    if (data === undefined) return false
    if (data.kind === 'jobs') return data.items.some((item) => jobRunState(item.status) === 'running')
    if (data.kind === 'team') return data.items.some((item) => taskRunState(item.status) === 'running')
    if (data.kind === 'subagents') {
      return data.items.some((item) => item.kind === 'child' && item.activity === 'running')
    }
    if (data.kind === 'workspace') {
      const status = this.status
      if (status === undefined) return false
      for (const sessions of data.board.sessions.values()) {
        for (const session of sessions) {
          if (status.get(session.id) === 'running') return true
        }
      }
    }
    return false
  }
  /** Workspace/session mutations delegated by the modal to this controller. */
  workspaceActions(): BackgroundWorkspaceActions | undefined {
    if (this.options.i18n === undefined || this.options.prompts === undefined || this.options.notices === undefined) {
      return undefined
    }
    return {
      renameWorkspace: (row) => this.renameWorkspaceRow(row),
      createWorkspace: () => this.createWorkspacePrompt(),
      deleteWorkspace: (row) => this.deleteWorkspaceRow(row),
      newSession: (path) => {
        const cwd = resolveNewSessionContext({ entry: 'workspace', workspaceCwd: path })
        return this.options.session?.switchSession(undefined, cwd)
      },
      openSession: (row) => this.options.session?.switchSession(row.id),
      renameSession: (row) => this.renameBackgroundSession(row),
      archiveSession: (row) => this.archiveBackgroundSession(row),
      unarchiveSession: (row) => this.unarchiveBackgroundSession(row),
      togglePin: (row) => this.toggleBackgroundPin(row),
    }
  }

  jobActions(): BackgroundJobActions | undefined {
    if (this.options.i18n === undefined || this.options.prompts === undefined || this.options.notices === undefined) {
      return undefined
    }
    const service = this.options.jobsService?.()
    if (service === undefined || typeof service.kill !== 'function') return undefined
    return {
      killJob: (row) => this.killBackgroundJob(row),
      killAllJobs: (rows) => this.killAllBackgroundJobs(rows),
    }
  }

  subagentOpenActions(): BackgroundSubagentOpenActions | undefined {
    const enterSubagent = this.options.enterSubagent
    if (enterSubagent === undefined) return undefined
    return {
      openSubagent: (row, rows) => enterSubagent(row, rows),
    }
  }

  subagentActions(): BackgroundSubagentActions | undefined {
    if (this.options.i18n === undefined || this.options.prompts === undefined || this.options.notices === undefined) {
      return undefined
    }
    const service = this.options.subagentsService?.()
    if (service === undefined || typeof service.interrupt !== 'function') return undefined
    return {
      killSubagent: (row) => this.killBackgroundSubagent(row),
      killAllSubagents: (rows) => this.killAllBackgroundSubagents(rows),
    }
  }

  private async killBackgroundJob(row: JobSummary): Promise<boolean> {
    const service = this.options.jobsService?.()
    if (service === undefined || typeof service.kill !== 'function') {
      this.pushNotice('warn', 'command.bg.jobControlUnavailable')
      return false
    }
    const kill = service.kill.bind(service)
    try {
      await kill(row.id, this.options.currentSessionId?.())
    } catch (error) {
      this.pushNotice('error', 'command.bg.killJobFailed', { reason: errorMessage(error) })
    }
    return true
  }

  private async killAllBackgroundJobs(rows: readonly JobSummary[]): Promise<boolean> {
    const service = this.options.jobsService?.()
    if (service === undefined || typeof service.kill !== 'function') {
      this.pushNotice('warn', 'command.bg.jobControlUnavailable')
      return false
    }
    if (!(await this.confirmBackground('command.bg.killAllJobsTitle', 'command.bg.killAllJobsHint'))) {
      return false
    }
    const kill = service.kill.bind(service)
    const caller = this.options.currentSessionId?.()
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

  private async killBackgroundSubagent(row: SubagentSummary): Promise<boolean> {
    const service = this.options.subagentsService?.()
    if (service === undefined || typeof service.interrupt !== 'function') {
      this.pushNotice('warn', 'command.bg.subagentControlUnavailable')
      return false
    }
    const interrupt = service.interrupt.bind(service)
    try {
      await interrupt(row.id, { kind: 'user' })
    } catch (error) {
      this.pushNotice('error', 'command.bg.interruptSubagentFailed', { reason: errorMessage(error) })
    }
    return true
  }

  private async killAllBackgroundSubagents(rows: readonly SubagentSummary[]): Promise<boolean> {
    const service = this.options.subagentsService?.()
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
    this.pushNotice(failed > 0 ? 'warn' : 'info', 'notice.bg.killAllSubagents', {
      stopped,
      total: rows.length,
      failed,
    })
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
    const registry = this.options.workspaceRegistry?.()
    if (registry === undefined) {
      this.pushNotice('warn', 'command.bg.serviceMissing')
      return
    }
    try {
      if (row.synthetic || row.id === undefined) {
        const entity = await registry.create(row.path, validation.title)
        if (entity.title !== validation.title) await entity.setTitle(validation.title)
      } else {
        const entity = registry.list().find((candidate) => String(candidate.id) === row.id)
        if (entity === undefined) throw new Error(this.i18n.t('command.bg.workspaceGone'))
        await entity.setTitle(validation.title)
      }
      this.options.onWorkspaceRegistryChanged?.()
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
    const registry = this.options.workspaceRegistry?.()
    if (registry === undefined) {
      this.pushNotice('warn', 'command.bg.serviceMissing')
      return
    }
    try {
      const before = new Set(registry.list().map((entity) => String(entity.id)))
      const workspace = await registry.create(path)
      const created = !before.has(String(workspace.id))
      this.options.onWorkspaceRegistryChanged?.()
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
    const registry = this.options.workspaceRegistry?.()
    if (registry === undefined) {
      this.pushNotice('warn', 'command.bg.serviceMissing')
      return
    }
    if (!(await this.confirmBackground('command.bg.deleteTitle', 'command.bg.deleteHint'))) return
    try {
      await registry.delete(row.id)
      this.options.onWorkspaceRegistryChanged?.()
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
    await this.options.session?.renameSession(title)
  }

  private async archiveBackgroundSession(row: WorkspaceSessionRow): Promise<void> {
    if (row.current) {
      this.pushNotice('warn', 'command.bg.currentSession')
      return
    }
    const registry = this.options.workspaceRegistry?.()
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
    const registry = this.options.workspaceRegistry?.()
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
    const registry = this.options.workspaceRegistry?.()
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

  private askText(options: {
    titleKey: MessageKey
    hintKey?: MessageKey
    value?: string
    placeholder?: string
    allowEmpty?: boolean
  }): Promise<string | undefined> {
    return this.prompts.askText({
      title: this.i18n.t(options.titleKey),
      hint: options.hintKey === undefined ? '' : this.i18n.t(options.hintKey),
      ...(options.value === undefined ? {} : { value: options.value }),
      ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
      ...(options.allowEmpty === true ? { allowEmpty: true } : {}),
    })
  }

  private confirmBackground(titleKey: MessageKey, hintKey: MessageKey): Promise<boolean> {
    return this.prompts.confirm({ title: this.i18n.t(titleKey), hint: this.i18n.t(hintKey) })
  }
}
