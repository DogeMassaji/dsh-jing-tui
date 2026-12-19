import type { Scheduler, ScheduledTimer } from '../shared/scheduler.js'
import { systemScheduler } from '../shared/scheduler.js'
import { type BackgroundData, type BackgroundTab, jobRunState, taskRunState } from '../dsh/background.js'
import type { SessionStatusSource } from '../dsh/session-status.js'

export interface BackgroundTabState {
  readonly phase: 'loading' | 'ready' | 'failed'
  readonly data?: BackgroundData
  readonly error?: string
}

export interface BackgroundControllerOptions {
  readonly tab: BackgroundTab
  /** One tab's read; `signal` aborts on the next tab switch or on close. */
  readonly load: (tab: BackgroundTab, signal?: AbortSignal) => Promise<BackgroundData>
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

  constructor(options: BackgroundControllerOptions) {
    this.options = options
    this.tab = options.tab
    this.scheduler = options.scheduler ?? systemScheduler
    this.status = options.status
    this.hintsVisibleState = options.hintsVisible ?? true
    this.refreshIntervalMs = options.refreshIntervalMs ?? 1_000
    this.unsubscribeStatus =
      options.status?.subscribe(() => {
        if (this.closed) return
        this.notify()
        this.syncRefreshTimer()
      }) ?? (() => {})
    this.reload(this.tab)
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
    void this.options
      .load(tab, controller.signal)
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
}
