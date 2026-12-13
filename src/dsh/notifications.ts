import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { I18n } from '../i18n/index.js'
import type { FocusSource } from './focus-tracker.js'
import type { NotificationHandle, NotificationRequest, Notifier } from './notifier.js'
import { notificationText } from './notifier.js'
import { statusFromTurnEnd, type SessionRunState } from './session-status.js'

/** How a settled turn is described in a desktop notification. */
export type NotificationOutcome = 'completed' | 'interrupted' | 'failed'

/** Active notifications kept per process; older ones are closed first. */
export const MAX_ACTIVE_NOTIFICATIONS = 5

/**
 * The part of a DSH session a notification needs. `origin` distinguishes a
 * subagent session: its internal turns must not ring the desktop bell.
 */
export interface NotificationSessionLike {
  readonly id: string | number
  readonly header?: { readonly origin?: 'subagent' }
}

export interface DesktopNotificationsOptions {
  readonly focus: FocusSource
  readonly notifier: Notifier
  readonly i18n: Pick<I18n, 't'>
  /** Latest title for a session, used when no live `session/title` arrived. */
  readonly titleOf: (sessionId: string) => string | undefined
  readonly currentSessionId: () => string | undefined
  /** Existing session-switch path; called for a notification of another session. */
  readonly switchTo: (sessionId: string) => void
  /** Best-effort terminal-window activation; never blocks the switch. */
  readonly raiseWindow: () => void
  /** Master switch, read at trigger time so `/settings` needs no restart. */
  readonly desktopNotifications: () => boolean
  readonly isQuitting: () => boolean
}

/**
 * Turn notifications for top-level sessions observed by this process.
 *
 * `Running -> settled` is detected from the live event stream rather than from
 * the status store: a turn only notifies when this process actually saw its
 * `turn/start`, which keeps startup seeding and resume-repair closers silent.
 * The controller owns replacement, the active cap and click dispatch; the
 * platform adapter only spawns the notification.
 */
export class DesktopNotifications {
  private readonly options: DesktopNotificationsOptions
  private readonly active = new Map<string, NotificationHandle>()
  private readonly running = new Set<string>()
  private readonly titles = new Map<string, string>()
  private disposed = false

  constructor(options: DesktopNotificationsOptions) {
    this.options = options
  }

  /** Feed one live session event; unrelated events are ignored. */
  observe(session: NotificationSessionLike, event: SessionEvent): void {
    // A turn can settle during shutdown (cancel/dispose); by then the user has
    // asked to leave, so even an unfocused terminal must stay silent.
    if (this.disposed || this.options.isQuitting()) return
    const sessionId = String(session.id)

    if (event.type === 'session/title') {
      // Subagent turns never notify, so their titles are not worth retaining.
      if (session.header?.origin === 'subagent') return
      const title = event.data.title
      if (typeof title === 'string' && title.trim() !== '') this.titles.set(sessionId, title)
      return
    }
    if (event.type === 'turn/start') {
      this.running.add(sessionId)
      return
    }
    if (event.type !== 'turn/end') return

    // No live start means this closer describes history (startup seed, resume
    // repair, fork seed) rather than work the user just waited for.
    if (!this.running.delete(sessionId)) return
    if (session.header?.origin === 'subagent') return
    if (!this.shouldNotify()) return

    const state = statusFromTurnEnd(event.data.reason)
    const outcome = notificationOutcome(state, event.data.reason.kind)
    if (outcome === undefined) return

    const title = this.titles.get(sessionId) ?? this.options.titleOf(sessionId)
    const summary = (title === undefined ? '' : notificationText(title)) || sessionId
    const body = this.options.i18n.t(`notification.${outcome}`)
    this.show(sessionId, summary, body)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const handle of this.active.values()) handle.close()
    this.active.clear()
    this.running.clear()
    this.titles.clear()
    this.options.notifier.dispose()
  }

  /**
   * Off means never notify. On only fires when the terminal is known to be
   * unfocused; a terminal that cannot report focus is treated as unfocused
   * because the user explicitly turned notifications on.
   */
  private shouldNotify(): boolean {
    if (!this.options.desktopNotifications()) return false
    const focus = this.options.focus
    return !focus.focusKnown || !focus.terminalFocused
  }

  private show(sessionId: string, summary: string, body: string): void {
    // One live notification per session. GNOME keeps a notification in its
    // center after the client is killed, so replacing it would leave the old
    // row visible with no click handler; the next turn waits until this one is
    // clicked or dismissed.
    if (this.active.has(sessionId)) return
    const request: NotificationRequest = { sessionId, summary, body }
    const handle = this.options.notifier.notify(request)
    this.active.set(sessionId, handle)
    this.trimActive()
    void handle.result
      .then((action) => {
        if (this.active.get(sessionId) === handle) this.active.delete(sessionId)
        if (action !== 'default' || this.disposed) return
        if (this.options.isQuitting()) return
        this.activate(sessionId)
      })
      .catch(() => {
        // A notification must never surface an unhandled rejection.
      })
  }

  private trimActive(): void {
    while (this.active.size > MAX_ACTIVE_NOTIFICATIONS) {
      const oldest = this.active.entries().next().value
      if (oldest === undefined) return
      const [sessionId, handle] = oldest
      this.active.delete(sessionId)
      handle.close()
    }
  }

  private activate(sessionId: string): void {
    if (this.options.currentSessionId() !== sessionId) this.options.switchTo(sessionId)
    try {
      this.options.raiseWindow()
    } catch {
      // Raising the terminal is optional; the in-app switch already happened.
    }
  }
}

/**
 * Map a settled turn to notification text. Reasons that mean "the user
 * cancelled" get their own wording; when only the dot state is available, an
 * abnormal end is simply `failed`.
 */
export function notificationOutcome(
  state: SessionRunState | undefined,
  kind?: TurnEndReason['kind'],
): NotificationOutcome | undefined {
  if (state === undefined) return undefined
  if (kind === 'aborted' || kind === 'interrupted') return 'interrupted'
  return state === 'completed' ? 'completed' : 'failed'
}

/** Subscribe the controller to the one event source it needs. */
export function installNotificationEvents(
  ctx: Context,
  notifications: Pick<DesktopNotifications, 'observe'>,
): void {
  ctx.on('session/event', (session, event) => {
    notifications.observe(session, event)
  })
}
