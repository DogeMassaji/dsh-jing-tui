import assert from 'node:assert/strict'
import test from 'node:test'
import { DialogHost } from '../src/app/dialog-host.js'
import { InteractionRouter } from '../src/app/interaction-router.js'
import { SessionCoordinator, type SessionCoordinatorOptions } from '../src/app/session-coordinator.js'
import { SessionPresentationStore } from '../src/app/session-presentation-store.js'
import type { PromptService } from '../src/app/prompt-service.js'
import { emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import type {
  InteractionBrokerLike,
  LiveAgentLike,
  PreparedSession,
  SessionFeed,
  SessionHost,
  TuiSessionHost,
} from '../src/core/ports/session.js'
import type { ApprovalHost, ApprovalPrompt, QuestionHost, QuestionPrompt } from '../src/core/interaction/types.js'
import { createStreamDraft } from '../src/core/transcript/stream-draft.js'
import type { TranscriptState } from '../src/core/transcript/types.js'

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

class FakeAgent {
  readonly id: string
  status = 'idle'
  readonly session: { header: { cwd?: string } }
  readonly model = {
    current: () => undefined,
    select: () => {},
  }

  constructor(id: string, cwd = '/workspace') {
    this.id = id
    this.session = { header: { cwd } }
  }

  asAgent(): LiveAgentLike {
    return this as LiveAgentLike
  }
}

class FakeBroker implements InteractionBrokerLike {
  private closed = false
  closeCalls = 0
  readonly host: { close?(): void }

  constructor(host: { close?(): void }) {
    this.host = host
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.closeCalls += 1
    this.host.close?.()
  }
}

class FakeFeed implements SessionFeed {
  readonly sessionId: string
  readonly agent: LiveAgentLike
  readonly session: unknown
  state: TranscriptState = emptyTranscriptState()
  readonly currentDraft = createStreamDraft()
  readonly currentStatus = { phase: 'idle' as const, elapsedMs: 0 }
  readonly jobHistoryRows = []
  readonly isHydrated = true
  readonly hasContent = false
  readonly pendingSubmissions = []
  interactions: { close(): void } | undefined
  loadCalls = 0
  detachCalls = 0
  shutdownCalls = 0
  readonly options: Parameters<SessionHost['createSessionAdapter']>[1]
  private readonly loadGate: Deferred<void> | undefined

  constructor(
    agent: FakeAgent,
    options: Parameters<SessionHost['createSessionAdapter']>[1],
    loadGate?: Deferred<void>,
  ) {
    this.agent = agent.asAgent()
    this.sessionId = agent.id
    this.session = agent.session
    this.options = options
    this.loadGate = loadGate
  }

  async load(): Promise<void> {
    this.loadCalls += 1
    await this.loadGate?.promise
  }

  async send(): Promise<void> {}
  cancel(): void {}
  modelChanged(): void {}
  removePending(): boolean {
    return false
  }
  isJobVisible(): boolean {
    return true
  }
  setInteractions(interactions: { close(): void }): void {
    this.interactions = interactions
  }
  detach(): void {
    this.detachCalls += 1
  }
  shutdown(): void {
    this.shutdownCalls += 1
    this.interactions?.close()
  }
}

class FakeRuntime implements TuiSessionHost {
  readonly cwd = '/workspace'
  readonly prepares: Array<string | undefined> = []
  readonly commits: Array<{ id: string; park: boolean }> = []
  readonly rollbacks: string[] = []
  readonly closedCurrent: string[] = []
  readonly brokerCloses: number[] = []
  readonly approvalHosts: ApprovalHost[] = []
  readonly questionHosts: QuestionHost[] = []
  readonly approvalBrokers: FakeBroker[] = []
  readonly questionBrokers: FakeBroker[] = []
  readonly feeds = new Map<string, FakeFeed>()
  prepareGate: ((id: string | undefined) => Promise<void> | void) | undefined
  commitGate: (() => Promise<void> | void) | undefined
  shouldParkValue = false
  failPrepare: Error | undefined
  nextLoadGate: Deferred<void> | undefined

  sessionIdFor(agent: LiveAgentLike): string {
    return String(agent.id)
  }

  async prepare(sessionId?: string, overrides?: { cwd?: string }): Promise<PreparedSession> {
    this.prepares.push(sessionId)
    if (this.failPrepare !== undefined) throw this.failPrepare
    await this.prepareGate?.(sessionId)
    const id = sessionId ?? `session-${this.prepares.length}`
    const agent = new FakeAgent(id, overrides?.cwd ?? this.cwd)
    return {
      agent: agent.asAgent(),
      owned: true,
      contextCwd: agent.session.header.cwd,
      handle: { id },
    }
  }

  async prepareFork(): Promise<PreparedSession> {
    const agent = new FakeAgent('fork-child', this.cwd)
    return { agent: agent.asAgent(), owned: true, contextCwd: this.cwd, handle: { id: agent.id } }
  }

  async commit(prepared: PreparedSession, options?: { park?: boolean }): Promise<void> {
    await this.commitGate?.()
    this.commits.push({ id: String(prepared.agent.id), park: options?.park === true })
  }

  async rollback(prepared: PreparedSession): Promise<void> {
    this.rollbacks.push(String(prepared.agent.id))
  }

  async releaseCurrent(): Promise<void> {}
  async closeCurrent(): Promise<void> {
    this.closedCurrent.push('closed')
  }
  async dispose(): Promise<void> {}
  markUsed(): void {}
  defaultModel(): undefined {
    return undefined
  }
  isBlankSession(): boolean {
    return true
  }
  async shouldPark(): Promise<boolean> {
    return false
  }
  async shouldParkCurrent(): Promise<boolean> {
    return this.shouldParkValue
  }
  async flushPendingAttachments(): Promise<undefined> {
    return undefined
  }
  createSessionAdapter(
    prepared: PreparedSession,
    options: Parameters<SessionHost['createSessionAdapter']>[1],
  ): SessionFeed {
    const feed = new FakeFeed(prepared.agent as FakeAgent, options, this.nextLoadGate)
    this.nextLoadGate = undefined
    this.feeds.set(feed.sessionId, feed)
    return feed
  }
  createApprovalBroker(_agent: unknown, host: ApprovalHost): InteractionBrokerLike {
    this.approvalHosts.push(host)
    const broker = new FakeBroker(host)
    this.approvalBrokers.push(broker)
    return broker
  }
  createQuestionBroker(_agent: unknown, host: QuestionHost): InteractionBrokerLike {
    this.questionHosts.push(host)
    const broker = new FakeBroker(host)
    this.questionBrokers.push(broker)
    return broker
  }
  createCommandGateway() {
    return {
      descriptors: () => [],
      handles: () => false,
      execute: async () => ({ kind: 'notRegistered' as const }),
      skills: async () => [],
    }
  }
  createSessionBrowser(): undefined {
    return undefined
  }
  createLastActivityIndex() {
    return { resolve: async () => new Map<string, number>(), clear: () => {} }
  }
  async loadBackgroundData() {
    return { kind: 'unavailable' as const, reason: 'service' as const }
  }
}

function setup(extra: Partial<SessionCoordinatorOptions> = {}) {
  const runtime = new FakeRuntime()
  const dialogs = new DialogHost()
  const prompts: Pick<PromptService, 'approval' | 'question'> = {
    approval: async (_prompt: ApprovalPrompt) => 'allowed-once',
    question: async (_prompt: QuestionPrompt) => ({ answers: [] }),
  }
  const interactions = new InteractionRouter({ dialogs, prompts })
  const presentation = new SessionPresentationStore()
  const calls: string[] = []
  const coordinator = new SessionCoordinator({
    runtime,
    presentation,
    interactions,
    clock: () => 1_000,
    submissionMode: () => 'interject',
    isClosing: () => false,
    resetTranscriptView: () => calls.push('reset'),
    scrollTranscriptToEnd: () => calls.push('scroll'),
    onTransitionChange: () => calls.push('sync'),
    ...extra,
  })
  return { runtime, coordinator, presentation, interactions, calls }
}

test('coordinator disables hydration frames and clears overlay with one reset per commit', async () => {
  const { runtime, coordinator, presentation, calls } = setup()
  await coordinator.startSession('old')
  const oldFeed = runtime.feeds.get('old')
  assert.ok(oldFeed !== undefined)
  assert.equal(oldFeed.options.emitHydrationFrames, false)
  assert.equal(calls.filter((call) => call === 'reset').length, 1)
  assert.equal(calls.filter((call) => call === 'scroll').length, 1)

  presentation.appendNotice('info', 'notice.attempt')
  assert.equal(presentation.localEntries.length, 1)
  await coordinator.switchSession('next')
  const nextFeed = runtime.feeds.get('next')
  assert.ok(nextFeed !== undefined)
  assert.equal(nextFeed.options.emitHydrationFrames, false)
  assert.equal(presentation.localEntries.length, 0, 'commit clears the previous overlay once')
  assert.equal(calls.filter((call) => call === 'reset').length, 2)
  assert.equal(calls.filter((call) => call === 'scroll').length, 2)
})

test('concurrent and repeated switch requests are serialized and only one transition commits', async () => {
  const { runtime, coordinator, calls } = setup()
  const gate = deferred<void>()
  runtime.prepareGate = (id) => (id === 'a' ? gate.promise : undefined)

  const first = coordinator.switchSession('a')
  const second = coordinator.switchSession('b')
  assert.equal(coordinator.busy, true)
  assert.equal(coordinator.phase, 'preparing')
  await second
  assert.deepEqual(runtime.prepares, ['a'])

  gate.resolve()
  await first
  assert.equal(coordinator.busy, false)
  assert.equal(coordinator.phase, 'stable')
  assert.equal(coordinator.currentSessionId, 'a')
  assert.equal(runtime.prepares.length, 1)
  assert.equal(calls.filter((call) => call === 'reset').length, 1)
  assert.equal(calls.filter((call) => call === 'scroll').length, 1)
})

test('cancelling while a commit is in flight releases the candidate and keeps the old binding', async () => {
  const { runtime, coordinator } = setup()
  await coordinator.startSession('old')
  assert.equal(coordinator.currentSessionId, 'old')
  const oldFeed = runtime.feeds.get('old')
  assert.ok(oldFeed !== undefined)

  const commitGate = deferred<void>()
  runtime.commitGate = () => commitGate.promise
  const switching = coordinator.switchSession('candidate')
  await new Promise((resolve) => setTimeout(resolve, 0))
  coordinator.beginShutdown()
  commitGate.resolve()
  await switching

  assert.equal(coordinator.currentSessionId, 'old')
  assert.equal(coordinator.current, oldFeed)
  assert.equal(runtime.closedCurrent.length, 1)
  assert.equal(runtime.feeds.get('candidate')?.shutdownCalls, 1)
  assert.equal(coordinator.phase, 'stable')
})

test('a failed prepare rolls back to stable and reports the switch error without changing the binding', async () => {
  const errors: unknown[] = []
  const { runtime, coordinator, presentation } = setup({ onSwitchError: (error) => errors.push(error) })
  await coordinator.startSession('old')
  const oldState = presentation.baseState
  runtime.failPrepare = new Error('prepare failed')
  await coordinator.switchSession('broken')
  assert.equal(coordinator.phase, 'stable')
  assert.equal(coordinator.currentSessionId, 'old')
  assert.equal(presentation.baseState, oldState)
  assert.equal(errors.length, 1)
})

test('repeated shutdown shares one cleanup and closes the current adapter once', async () => {
  const { runtime, coordinator } = setup()
  await coordinator.startSession('old')
  const feed = runtime.feeds.get('old')
  assert.ok(feed !== undefined)
  const first = coordinator.shutdown()
  const second = coordinator.shutdown()
  assert.equal(first, second)
  await Promise.all([first, second])
  assert.equal(feed.shutdownCalls, 1)
  assert.equal(coordinator.phase, 'stable')
})

test('parked session brokers stay owned and background requests fail closed and record', async () => {
  const { runtime, coordinator, interactions } = setup()
  await coordinator.startSession('running')
  const runningHost = runtime.approvalHosts[0]
  const runningQuestionHost = runtime.questionHosts[0]
  const runningBroker = runtime.approvalBrokers[0]
  assert.ok(runningHost !== undefined && runningQuestionHost !== undefined && runningBroker !== undefined)
  assert.equal(await runningHost.approval({ toolName: 'bash' }), 'allowed-once')
  assert.equal(interactions.records.length, 0)

  runtime.shouldParkValue = true
  await coordinator.switchSession('next')
  assert.equal(runtime.feeds.get('running')?.detachCalls, 1)
  assert.equal(runtime.feeds.get('running')?.shutdownCalls, 0)
  assert.equal(await runningHost.approval({ toolName: 'bash' }), 'unavailable')
  await assert.rejects(
    runningQuestionHost.question({ request: { questions: [] } }) as Promise<unknown>,
    (error: unknown) => error instanceof Error && error.message === 'ASK_ABORTED',
  )
  const records = interactions.records
  assert.equal(records.length, 2)
  assert.deepEqual(
    records.map((record) => [record.sessionId, record.route]),
    [
      ['running', 'fail-closed'],
      ['running', 'fail-closed'],
    ],
  )
  await coordinator.shutdown()
  assert.equal(runningBroker.closeCalls, 1)
  assert.equal(runtime.approvalBrokers[1]?.closeCalls, 1)
})

test('a hanging workspace flush never blocks session commit or startup', async () => {
  const { runtime, coordinator } = setup()
  runtime.flushPendingAttachments = () => new Promise<undefined>(() => {})
  await coordinator.startSession('a')
  assert.equal(coordinator.currentSessionId, 'a')
  assert.equal(coordinator.busy, false)
  await coordinator.shutdown()
})
