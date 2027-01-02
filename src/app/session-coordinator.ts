import type {
  InteractionBrokerLike,
  LiveAgentLike,
  PreparedSession,
  SessionFeed,
  SubagentOpenTarget,
  TuiSessionHost,
} from '../core/ports/session.js'
import type { SendWhileRunning } from '../core/preferences/settings.js'
import { resolveNewSessionContext } from '../core/session/new-session-context.js'
import {
  isSubagentReadOnly,
  resolveSubagentFrames,
  type SubagentCatalogRow,
  type SubagentFrame,
} from '../core/session/subagent-navigation.js'
import type { BranchForkInput, BranchForkOutcome } from './branch-controller.js'
import type { NoticeMessageKey } from '../core/transcript/types.js'
import type { InteractionRouter } from './interaction-router.js'
import type { SessionPresentationStore } from './session-presentation-store.js'
import {
  type SessionPhase,
  SessionStateMachine,
  type SessionTransition,
  type SessionTransitionKind,
} from './session-state-machine.js'

export interface SessionCoordinatorOptions {
  readonly runtime: TuiSessionHost
  readonly presentation: SessionPresentationStore
  readonly interactions: InteractionRouter
  readonly clock: () => number
  readonly submissionMode: () => SendWhileRunning
  readonly isClosing: () => boolean
  readonly loadChunkSize?: number
  readonly yieldToLoop?: () => Promise<void>
  /** Close picker/other dialogs before a switch transaction starts. */
  readonly closeDialogs?: (reason: 'session-switch') => void
  readonly notice?: (
    level: 'info' | 'warn' | 'error',
    messageKey: NoticeMessageKey,
    params?: Readonly<Record<string, string | number>>,
  ) => void
  readonly onBeforePublish?: () => void
  readonly recordVisit?: (sessionId: string) => void
  readonly restartDockGroups?: () => void
  readonly onTitleChanged?: (sessionId: string, title: string) => void
  readonly resetTranscriptView?: () => void
  readonly bindSessionLocation?: (sessionId: string, cwd: string) => void
  readonly scrollTranscriptToEnd?: () => void
  readonly onSessionReady?: (agent: LiveAgentLike) => void
  readonly onStatusChanged?: () => void
  readonly onTranscriptChanged?: () => void
  readonly onJobHistoryChange?: () => void
  readonly onServiceGuard?: () => void
  readonly onTransitionChange?: () => void
  readonly onSwitchStart?: () => void
  readonly onSwitchError?: (error: unknown) => void
  readonly onSwitchSettled?: () => void
}

export interface EnterSubagentInput {
  readonly row: SubagentCatalogRow
  readonly rows: readonly SubagentCatalogRow[]
}

interface StagedOpen {
  adapter: SessionFeed
}

interface NavigationUpdate {
  readonly chain: readonly SubagentFrame[]
  readonly rootSessionId?: string
}

/**
 * Owns the current session binding, the session transition FSM/serialization
 * and the prepare → adapter/broker → load → park → commit → publish/rollback
 * transaction shared by startup, switches, `/new`, resume and fork.
 *
 * The plugin process Lifecycle owns process states; this coordinator owns only
 * session transitions and never touches terminal/stderr ownership.
 */
export class SessionCoordinator {
  private readonly deps: SessionCoordinatorOptions
  private readonly fsm = new SessionStateMachine()
  private adapter: SessionFeed | undefined
  private staging: StagedOpen | undefined
  private currentCwdValue: string
  private lastTitle: string | undefined
  private subagentChainValue: readonly SubagentFrame[] = []
  private subagentRootIdValue: string | undefined
  private closing = false
  private shutdownPromise: Promise<void> | undefined

  constructor(deps: SessionCoordinatorOptions) {
    this.deps = deps
    this.currentCwdValue = deps.runtime.cwd
  }

  /** Current session transition phase (stable when no transition is active). */
  get phase(): SessionPhase {
    return this.fsm.phase
  }

  get busy(): boolean {
    return this.fsm.busy
  }

  get current(): SessionFeed | undefined {
    return this.adapter
  }

  get currentAgent(): LiveAgentLike | undefined {
    return this.adapter?.agent
  }

  get currentSessionId(): string | undefined {
    return this.adapter?.sessionId
  }

  get currentCwd(): string {
    return this.currentCwdValue
  }

  /** The subagent layer currently bound to the UI, or undefined at an ordinary session. */
  get currentSubagent(): SubagentFrame | undefined {
    return this.subagentChainValue.at(-1)
  }

  /** Current nested subagent chain from the root toward the bound child. */
  get subagentChain(): readonly SubagentFrame[] {
    return this.subagentChainValue
  }

  get currentSubagentReadOnly(): boolean {
    const frame = this.currentSubagent
    return frame !== undefined && isSubagentReadOnly(frame.mode)
  }

  /**
   * Cancel active transitions and mark the coordinator as closing during
   * shutdown; subsequent stages roll back instead of publishing.
   */
  beginShutdown(): void {
    this.closing = true
    this.fsm.cancelActive()
  }

  /** Release the current adapter, transition cancellation and all brokers. */
  shutdown(): Promise<void> {
    this.beginShutdown()
    this.shutdownPromise ??= this.runShutdown()
    return this.shutdownPromise
  }

  private async runShutdown(): Promise<void> {
    try {
      await this.adapter?.shutdown()
    } catch {
      // Session teardown is isolated; runtime.dispose still releases handles.
    }
    this.deps.interactions.closeAll('shutdown')
  }

  /** Run the startup transaction under the session FSM. */
  async startSession(sessionId?: string): Promise<boolean> {
    const token = this.fsm.begin('startup')
    if (token === undefined) return false
    this.deps.onTransitionChange?.()
    try {
      await this.openSession(sessionId, {}, token)
      this.finishTransition(token, true)
      return true
    } catch (error) {
      this.finishTransition(token, false)
      throw error
    }
  }

  /** Switch to one session, or create a new one when id is absent. */
  async switchSession(sessionId?: string, cwd?: string, kind?: SessionTransitionKind): Promise<void> {
    const token = this.fsm.begin(kind ?? (sessionId === undefined ? 'new' : 'switch'))
    if (token === undefined) return
    // A picker holds a command's awaited promise; switching sessions must
    // settle it instead of leaving an orphan modal over the new session.
    this.deps.closeDialogs?.('session-switch')
    this.deps.onSwitchStart?.()
    this.deps.onTransitionChange?.()
    try {
      await this.openSession(sessionId, { ...(cwd === undefined ? {} : { cwd }) }, token)
      this.finishTransition(token, true)
    } catch (error) {
      this.finishTransition(token, false)
      this.deps.onSwitchError?.(error)
    } finally {
      this.deps.onTransitionChange?.()
      this.deps.onSwitchSettled?.()
    }
  }

  /** Resume one recorded session through the same transaction. */
  resumeSession(sessionId: string): Promise<void> {
    return this.switchSession(sessionId, undefined, 'resume')
  }

  /**
   * `/new`: inherit the live session's workspace, not the process cwd, so a
   * session resumed from another workspace stays in that workspace.
   */
  async requestNewSession(): Promise<void> {
    const cwd = resolveNewSessionContext({
      entry: 'new',
      currentSessionCwd: this.currentCwdValue,
      fallbackCwd: this.deps.runtime.cwd,
    })
    void this.switchSession(undefined, cwd)
  }

  /** Enter one subagent child from the current session's catalog listing. */
  async enterSubagent(input: EnterSubagentInput): Promise<void> {
    const token = this.fsm.begin('subagent')
    if (token === undefined) return
    this.deps.closeDialogs?.('session-switch')
    this.deps.onSwitchStart?.()
    this.deps.onTransitionChange?.()
    try {
      await this.enterSubagentPrepared(input, token)
      this.finishTransition(token, true)
    } catch (error) {
      this.finishTransition(token, false)
      this.deps.onSwitchError?.(error)
    } finally {
      this.deps.onTransitionChange?.()
      this.deps.onSwitchSettled?.()
    }
  }

  private async enterSubagentPrepared(input: EnterSubagentInput, token: SessionTransition): Promise<void> {
    const currentId = this.currentSessionId
    if (currentId === undefined) throw new Error('No live session')
    const basePath = this.currentSubagent?.path
    const resolved = resolveSubagentFrames({
      rows: input.rows,
      targetId: input.row.id,
      currentSessionId: currentId,
      ...(basePath === undefined ? {} : { basePath }),
    })
    if (resolved === undefined || resolved.length === 0) {
      throw new Error('SUBAGENT_ANCESTRY_UNRESOLVED')
    }
    const target = resolved[resolved.length - 1]
    if (target === undefined) throw new Error('SUBAGENT_ANCESTRY_UNRESOLVED')
    const chain = [...this.subagentChainValue, ...resolved]
    const rootSessionId = this.subagentRootIdValue ?? currentId
    const prepared = await this.prepareSubagentFrame(target, token)
    await this.openPreparedSession(prepared, token, { chain, rootSessionId })
  }

  /** Leave the bound subagent and return to its direct parent agent. */
  async exitSubagent(): Promise<boolean> {
    if (this.subagentChainValue.length === 0) {
      this.deps.notice?.('info', 'command.parent.noParent')
      return false
    }
    const token = this.fsm.begin('subagent')
    if (token === undefined) return false
    this.deps.closeDialogs?.('session-switch')
    this.deps.onSwitchStart?.()
    this.deps.onTransitionChange?.()
    try {
      await this.exitSubagentPrepared(token)
      this.finishTransition(token, true)
      return true
    } catch (error) {
      this.finishTransition(token, false)
      this.deps.onSwitchError?.(error)
      return false
    } finally {
      this.deps.onTransitionChange?.()
      this.deps.onSwitchSettled?.()
    }
  }

  private async exitSubagentPrepared(token: SessionTransition): Promise<void> {
    const chain = this.subagentChainValue
    const current = chain.at(-1)
    if (current === undefined) throw new Error('SUBAGENT_CHAIN_EMPTY')
    if (chain.length > 1) {
      const parent = chain[chain.length - 2]
      if (parent === undefined) throw new Error('SUBAGENT_ANCESTRY_UNRESOLVED')
      const prepared = await this.prepareSubagentFrame(parent, token)
      await this.openPreparedSession(prepared, token, {
        chain: chain.slice(0, -1),
        ...(this.subagentRootIdValue === undefined ? {} : { rootSessionId: this.subagentRootIdValue }),
      })
      return
    }
    const rootSessionId = this.subagentRootIdValue ?? current.parentId
    let prepared: PreparedSession
    try {
      prepared = await this.deps.runtime.prepare(rootSessionId)
    } catch (error) {
      if (this.transitionCancelled(token)) throw new Error('TUI is quitting')
      throw error
    }
    if (this.transitionCancelled(token)) {
      await this.deps.runtime.rollback(prepared)
      throw new Error('TUI is quitting')
    }
    await this.openPreparedSession(prepared, token, { chain: [] })
  }

  /** Prepare and bind the target subagent frame through the host's safe path. */
  private async prepareSubagentFrame(frame: SubagentFrame, token: SessionTransition): Promise<PreparedSession> {
    const prepareSubagent = this.deps.runtime.prepareSubagent
    if (prepareSubagent === undefined) throw new Error('SUBAGENT_OPEN_UNAVAILABLE')
    const target: SubagentOpenTarget = {
      sessionId: frame.sessionId,
      parentId: frame.parentId,
      mode: frame.mode,
      path: frame.path,
      ...(frame.name === undefined ? {} : { name: frame.name }),
      ...(frame.label === undefined ? {} : { label: frame.label }),
    }
    try {
      return await prepareSubagent.call(this.deps.runtime, target)
    } catch (error) {
      if (this.transitionCancelled(token)) throw new Error('TUI is quitting')
      throw error
    }
  }

  /**
   * Re-bind the current subagent after a cold continuation accepts its first
   * prompt. The navigation chain stays unchanged; a still-cold host result or
   * any failure leaves the read-only snapshot bound.
   */
  async refreshCurrentSubagent(): Promise<boolean> {
    const frame = this.currentSubagent
    if (frame === undefined || this.busy) return false
    const token = this.fsm.begin('subagent')
    if (token === undefined) return false
    this.deps.onTransitionChange?.()
    let succeeded = false
    try {
      const prepared = await this.prepareSubagentFrame(frame, token)
      if (this.transitionCancelled(token)) {
        await this.deps.runtime.rollback(prepared)
        throw new Error('TUI is quitting')
      }
      if (prepared.snapshot !== undefined) {
        await this.deps.runtime.rollback(prepared)
        return false
      }
      await this.openPreparedSession(prepared, token, {
        chain: this.subagentChainValue,
        ...(this.subagentRootIdValue === undefined ? {} : { rootSessionId: this.subagentRootIdValue }),
      })
      succeeded = true
      return true
    } catch (error) {
      this.deps.onSwitchError?.(error)
      return false
    } finally {
      this.finishTransition(token, succeeded)
      this.deps.onTransitionChange?.()
      this.deps.onSwitchSettled?.()
    }
  }

  /** Run a fork transaction under the session FSM and apply its title. */
  async fork(input: BranchForkInput): Promise<BranchForkOutcome> {
    const token = this.fsm.begin('fork')
    if (token === undefined) return 'busy'
    this.deps.onTransitionChange?.()
    let succeeded = false
    try {
      const prepared = await this.deps.runtime.prepareFork(input.boundary)
      if (this.transitionCancelled(token)) {
        await this.deps.runtime.rollback(prepared)
        return 'cancelled'
      }
      this.applyForkTitle(prepared.agent.session, input.title)
      await this.openPreparedSession(prepared, token)
      succeeded = true
      return 'committed'
    } finally {
      this.finishTransition(token, succeeded)
      this.deps.onTransitionChange?.()
    }
  }

  private transitionCancelled(token: SessionTransition): boolean {
    return token.cancelled || this.closing || this.deps.isClosing()
  }

  private finishTransition(token: SessionTransition, succeeded: boolean): void {
    if (!succeeded && (token.phase === 'preparing' || token.phase === 'committing')) {
      this.fsm.toRollingBack(token)
    }
    if (token.phase === 'preparing') {
      this.fsm.toRollingBack(token)
    }
    if (token.phase === 'committing' || token.phase === 'rollingBack') {
      this.fsm.settle(token)
    }
    this.deps.onTransitionChange?.()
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
            configCwd: this.deps.runtime.cwd,
            startupCwd: this.deps.runtime.cwd,
          })
        : undefined)
    let prepared: PreparedSession
    try {
      prepared = await this.deps.runtime.prepare(sessionId, {
        ...(cwd === undefined ? {} : { cwd }),
      })
    } catch (error) {
      if (this.transitionCancelled(token)) throw new Error('TUI is quitting')
      throw error
    }
    if (this.transitionCancelled(token)) {
      await this.deps.runtime.rollback(prepared)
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
        ...(prepared.agent.session?.header?.cwd === undefined ? {} : { sessionCwd: prepared.agent.session.header.cwd }),
        fallbackCwd: this.deps.runtime.cwd,
      })
    )
  }

  /** Whether callbacks may update the visible view (never the staged candidate). */
  private acceptsAdapterUpdate(adapter: SessionFeed): boolean {
    if (this.staging?.adapter === adapter) return false
    return this.adapter === undefined || this.adapter === adapter
  }

  /** Remember a candidate adapter while its history hydrates out of view. */
  private beginStaging(adapter: SessionFeed): void {
    this.staging = { adapter }
  }

  private applyForkTitle(session: unknown, title: string | undefined): void {
    if (title === undefined) return
    const service = this.deps.runtime.sessionTitle
    if (service === undefined || service.available?.() === false) return
    try {
      service.rename(session, title)
    } catch {
      // Naming is a convenience; the child is still usable without it.
    }
  }

  /**
   * Bind an already-prepared session: build the adapter and brokers, commit,
   * then publish it to the UI. Plain switches and forks share this path so
   * rollback, access history and status refresh cannot drift apart.
   */
  private async openPreparedSession(
    prepared: PreparedSession,
    token: SessionTransition,
    navigation: NavigationUpdate = { chain: [] },
  ): Promise<void> {
    if (this.transitionCancelled(token)) {
      // A quit during creation must not leave an owned handle behind.
      await this.deps.runtime.rollback(prepared)
      throw new Error('TUI is quitting')
    }
    const presentation = this.deps.presentation
    const snapshot = prepared.snapshot !== undefined
    let adapter: SessionFeed | undefined
    let approvalBroker: InteractionBrokerLike | undefined
    let questionBroker: InteractionBrokerLike | undefined
    let brokers: { approval: InteractionBrokerLike; question: InteractionBrokerLike } | undefined
    let committed = false
    try {
      let created!: SessionFeed
      created = this.deps.runtime.createSessionAdapter(prepared, {
        clock: this.deps.clock,
        ...(this.deps.loadChunkSize === undefined ? {} : { loadChunkSize: this.deps.loadChunkSize }),
        ...(this.deps.yieldToLoop === undefined ? {} : { yieldToLoop: this.deps.yieldToLoop }),
        // Long histories hydrate out of view; the TUI paints only the final
        // page on commit instead of scrolling through intermediate pages.
        emitHydrationFrames: false,
        submissionMode: () => this.deps.submissionMode(),
        ...(prepared.subagent === undefined
          ? {}
          : {
              onSubagentContinued: () => {
                if (this.adapter !== created || this.currentSubagent?.sessionId !== created.sessionId) return
                queueMicrotask(() => {
                  void this.refreshCurrentSubagent()
                })
              },
            }),
        onState: (state) => {
          if (!this.acceptsAdapterUpdate(created)) return
          const previousTitle = this.lastTitle
          presentation.setBaseState(state, {
            sessionId: created.sessionId,
            hasContent: created.hasContent,
          })
          this.lastTitle = state.title
          if (state.title !== undefined && state.title !== previousTitle) {
            this.deps.onTitleChanged?.(created.sessionId, state.title)
          }
          this.deps.onTranscriptChanged?.()
        },
        onDraft: (draft) => {
          if (!this.acceptsAdapterUpdate(created)) return
          presentation.setDraft(draft)
          this.deps.onTranscriptChanged?.()
        },
        onStatus: (status) => {
          if (!this.acceptsAdapterUpdate(created)) return
          presentation.setStatus(status)
          this.deps.onStatusChanged?.()
        },
        onPending: (pending) => {
          if (!this.acceptsAdapterUpdate(created)) return
          presentation.syncPending(pending)
          this.deps.onTranscriptChanged?.()
        },
        onJobHistoryChange: () => {
          // A tool result can confirm or reject a bash job's visibility; the
          // job events alone cannot tell foreground calls from background ones.
          if (!this.acceptsAdapterUpdate(created)) return
          this.deps.onJobHistoryChange?.()
        },
        onWorkspaceRootChange: (cwd) => {
          if (!this.acceptsAdapterUpdate(created)) return
          this.currentCwdValue = cwd
          this.deps.bindSessionLocation?.(created.sessionId, cwd)
        },
      })
      adapter = created
      this.beginStaging(created)
      const hosts = snapshot ? undefined : this.deps.interactions.createHosts(created.sessionId)
      if (hosts !== undefined) {
        const approval = this.deps.runtime.createApprovalBroker(prepared.agent, hosts.approval)
        const question = this.deps.runtime.createQuestionBroker(prepared.agent, hosts.question)
        approvalBroker = approval
        questionBroker = question
        brokers = { approval, question }
        // Broker ownership lives with the session coordinator/router, not the
        // adapter's detach hook: parking keeps the brokers alive for background
        // fail-closed routing, while failures/cancellation close them explicitly.
        created.setInteractions({
          close: () => {
            if (!this.staging || this.staging.adapter !== created) return
            approval.close()
            question.close()
          },
        })
      }
      await created.load()
      if (this.transitionCancelled(token)) throw new Error('TUI is quitting')

      const previousAdapter = this.adapter
      // A session that still has work keeps running after the switch; one that
      // is idle is disposed exactly as before.
      // Identity, not id: tests and a same-session no-op hand back the very
      // same Agent object, while a freshly created session is always new.
      // Entering a subagent from its root always keeps the root live: the host
      // continuation route requires the subagent tree root to stay resident,
      // even when the child itself is currently inactive.
      const enteringSubagentFromRoot = prepared.subagent !== undefined && this.subagentChainValue.length === 0
      const parkPrevious =
        previousAdapter !== undefined &&
        previousAdapter.agent !== prepared.agent &&
        (enteringSubagentFromRoot || (await this.deps.runtime.shouldParkCurrent()))
      if (this.transitionCancelled(token)) throw new Error('TUI is quitting')
      if (!this.fsm.toCommitting(token)) throw new Error('TUI is quitting')
      await this.deps.runtime.commit(prepared, { park: parkPrevious })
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
        approvalBroker?.close()
        questionBroker?.close()
        await this.deps.runtime.closeCurrent().catch(() => {})
        throw new Error('TUI is quitting')
      }
      this.deps.onBeforePublish?.()
      this.staging = undefined
      this.adapter = created
      this.subagentChainValue = navigation.chain
      this.subagentRootIdValue = navigation.rootSessionId
      if (prepared.subagent === undefined) this.deps.recordVisit?.(created.sessionId)
      const status = this.deps.runtime.sessionStatus
      if (status !== undefined) {
        status.observe(created.sessionId, prepared.snapshot?.header ?? prepared.agent.session?.header)
        status.activate(created.sessionId)
      }
      this.deps.restartDockGroups?.()
      if (hosts !== undefined && brokers !== undefined) {
        this.deps.interactions.registerSession(created.sessionId, hosts, brokers)
      }
      this.deps.interactions.activate(created.sessionId)
      // The new session is committed and live. Old-session teardown is best
      // effort: a failure here must not roll back the session the user sees.
      try {
        if (parkPrevious) previousAdapter?.detach()
        else await previousAdapter?.shutdown()
      } catch {
        // The old agent may already be disposed by runtime.commit.
      }
      if (previousAdapter !== undefined && previousAdapter.sessionId !== created.sessionId && !parkPrevious) {
        this.deps.interactions.releaseSession(previousAdapter.sessionId, 'session-switch')
      }
      presentation.clearOverlay()
      this.deps.resetTranscriptView?.()
      presentation.setBaseState(created.state, {
        sessionId: created.sessionId,
        hasContent: created.hasContent,
      })
      presentation.setDraft(created.currentDraft)
      presentation.setStatus(created.currentStatus)
      this.lastTitle = created.state.title ?? this.lastTitle
      const cwd = created.workspaceRoot ?? this.sessionCwdForResume(prepared)
      this.currentCwdValue = cwd
      this.deps.bindSessionLocation?.(created.sessionId, cwd)
      this.deps.scrollTranscriptToEnd?.()
      for (const warning of prepared.warnings ?? []) {
        if (warning.kind === 'workspace-attach') {
          this.deps.notice?.('warn', 'notice.workspace.attachFailed', { reason: warning.reason })
        } else if (warning.kind === 'preset') {
          this.deps.notice?.('warn', warning.key, warning.params)
        } else {
          this.deps.notice?.('error', 'command.permission.failed', { reason: warning.reason })
        }
      }
      // Workspace registration is best-effort background work: never await it
      // on the switch path, but still surface a late failure once.
      void this.deps.runtime
        .flushPendingAttachments()
        .then((pendingAttachWarning) => {
          if (pendingAttachWarning !== undefined && !this.closing && !this.deps.isClosing()) {
            this.deps.notice?.('warn', 'notice.workspace.attachFailed', { reason: pendingAttachWarning })
          }
        })
        .catch(() => {})
      this.deps.onSessionReady?.(created.agent)
      this.deps.onStatusChanged?.()
      presentation.syncPending(created.pendingSubmissions)
      this.deps.onTranscriptChanged?.()
      this.deps.onServiceGuard?.()
    } catch (error) {
      if (!committed) {
        // A failed return to a parked session must not cancel its background
        // turn: detach only. A brand-new session still goes through shutdown.
        if (prepared.parked === true) adapter?.detach()
        else await adapter?.shutdown()
        approvalBroker?.close()
        questionBroker?.close()
        await this.deps.runtime.rollback(prepared)
        if (this.staging?.adapter === adapter) this.staging = undefined
        this.deps.onStatusChanged?.()
      } else if (this.staging?.adapter === adapter) {
        this.staging = undefined
      }
      throw error
    }
  }
}
