import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { DialogHost } from '../src/app/dialog-host.js'
import { InteractionRouter } from '../src/app/interaction-router.js'
import type { PromptService } from '../src/app/prompt-service.js'
import { SessionCoordinator, type SessionCoordinatorOptions } from '../src/app/session-coordinator.js'
import { SessionPresentationStore } from '../src/app/session-presentation-store.js'
import type { ApprovalHost, ApprovalPrompt, QuestionHost, QuestionPrompt } from '../src/core/interaction/types.js'
import type {
  InteractionBrokerLike,
  LiveAgentLike,
  PreparedSession,
  SessionFeed,
  SessionHost,
  SubagentOpenTarget,
  TuiSessionHost,
} from '../src/core/ports/session.js'
import type { ModelSelectionChoice } from '../src/core/provider/model-catalog.js'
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
  workspaceRoot: string | undefined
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

  emitWorkspaceRoot(cwd: string): void {
    this.workspaceRoot = cwd
    const options = this.options as Parameters<SessionHost['createSessionAdapter']>[1] & {
      onWorkspaceRootChange?: (cwd: string) => void
    }
    options.onWorkspaceRootChange?.(cwd)
  }

  async send(): Promise<void> {}
  cancel(): void {}
  async selectModel(_selection: ModelSelectionChoice): Promise<boolean> {
    return true
  }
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
  readonly subagentPrepares: SubagentOpenTarget[] = []
  subagentPrepareImpl: ((target: SubagentOpenTarget) => Promise<PreparedSession> | PreparedSession) | undefined
  failSubagentPrepare: Error | undefined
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
  configureFeed: ((feed: FakeFeed) => void) | undefined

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

  async prepareSubagent(target: SubagentOpenTarget): Promise<PreparedSession> {
    this.subagentPrepares.push(target)
    if (this.failSubagentPrepare !== undefined) throw this.failSubagentPrepare
    if (this.subagentPrepareImpl !== undefined) return this.subagentPrepareImpl(target)
    return liveSubagentPrepared(target, this.cwd)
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
    this.configureFeed?.(feed)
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

function subagentMode(target: SubagentOpenTarget): 'continuable' | 'one-shot' | 'unknown' {
  return target.mode === 'continuable' || target.mode === 'one-shot' ? target.mode : 'unknown'
}

function liveSubagentPrepared(target: SubagentOpenTarget, cwd = '/workspace'): PreparedSession {
  const agent = new FakeAgent(target.sessionId, cwd)
  const mode = subagentMode(target)
  return {
    agent: agent.asAgent(),
    owned: false,
    contextCwd: cwd,
    handle: { id: target.sessionId },
    warnings: [],
    subagent: {
      sessionId: target.sessionId,
      ...(target.parentId === undefined ? {} : { parentId: target.parentId }),
      mode,
      ...(target.path === undefined ? {} : { path: target.path }),
      live: true,
      readOnly: mode !== 'continuable',
    },
  }
}

function snapshotSubagentPrepared(target: SubagentOpenTarget, cwd = '/workspace/child'): PreparedSession {
  const agent = new FakeAgent(target.sessionId, cwd)
  const mode = subagentMode(target)
  return {
    agent: agent.asAgent(),
    owned: false,
    contextCwd: cwd,
    handle: { id: target.sessionId },
    warnings: [],
    subagent: {
      sessionId: target.sessionId,
      ...(target.parentId === undefined ? {} : { parentId: target.parentId }),
      mode,
      ...(target.path === undefined ? {} : { path: target.path }),
      live: false,
      readOnly: mode !== 'continuable',
    },
    snapshot: {
      header: {
        id: target.sessionId,
        createdAt: 1,
        cwd,
        origin: 'subagent',
        ...(target.parentId === undefined ? {} : { parentSession: target.parentId }),
      },
      events: [],
    },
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

const grandchildRows = [
  { kind: 'child' as const, id: 'c1', parentId: 'root', path: 'reviewer', name: 'reviewer', mode: 'continuable' },
  {
    kind: 'child' as const,
    id: 'c2',
    parentId: 'c1',
    path: 'reviewer/checker',
    name: 'checker',
    label: 'Check the diff',
    mode: 'continuable',
  },
]

test('entering a grandchild directly builds its ancestor chain and exits layer by layer', async () => {
  const visits: string[] = []
  const { runtime, coordinator } = setup({ recordVisit: (id) => visits.push(id) })
  await coordinator.startSession('root')
  await coordinator.enterSubagent({ row: grandchildRows[1]!, rows: grandchildRows })
  assert.equal(coordinator.currentSessionId, 'c2')
  assert.deepEqual(coordinator.currentSubagent, {
    sessionId: 'c2',
    parentId: 'c1',
    mode: 'continuable',
    path: 'reviewer/checker',
    name: 'checker',
    label: 'Check the diff',
  })
  assert.deepEqual(
    coordinator.subagentChain.map((frame) => frame.sessionId),
    ['c1', 'c2'],
  )
  assert.deepEqual(
    runtime.subagentPrepares.map((target) => target.sessionId),
    ['c2'],
  )
  assert.equal(coordinator.currentCwd, '/workspace')
  assert.deepEqual(visits, ['root'], 'subagent opens are not recorded in /resume history')

  assert.equal(await coordinator.exitSubagent(), true)
  assert.equal(coordinator.currentSessionId, 'c1')
  assert.equal(coordinator.currentSubagent?.path, 'reviewer')
  assert.equal(runtime.subagentPrepares.at(-1)?.sessionId, 'c1')
  assert.equal(runtime.subagentPrepares.at(-1)?.parentId, 'root')
  assert.deepEqual(visits, ['root'])

  assert.equal(await coordinator.exitSubagent(), true)
  assert.equal(coordinator.currentSessionId, 'root')
  assert.equal(coordinator.currentSubagent, undefined)
  assert.deepEqual(coordinator.subagentChain, [])
  assert.equal(runtime.prepares.at(-1), 'root')
  assert.deepEqual(visits, ['root', 'root'])
})

test('entering a nested child from inside a subagent composes the path and keeps the chain', async () => {
  const { runtime, coordinator } = setup()
  await coordinator.startSession('root')
  await coordinator.enterSubagent({ row: grandchildRows[0]!, rows: grandchildRows })
  assert.equal(coordinator.currentSessionId, 'c1')

  const relativeRows = [
    { kind: 'child' as const, id: 'c2', parentId: 'c1', path: 'checker', name: 'checker', mode: 'continuable' },
  ]
  await coordinator.enterSubagent({ row: relativeRows[0]!, rows: relativeRows })
  assert.equal(coordinator.currentSessionId, 'c2')
  assert.equal(coordinator.currentSubagent?.path, 'reviewer/checker')
  assert.deepEqual(
    coordinator.subagentChain.map((frame) => frame.sessionId),
    ['c1', 'c2'],
  )
  assert.deepEqual(
    runtime.subagentPrepares.map((target) => target.path),
    ['reviewer', 'reviewer/checker'],
  )
  assert.equal(await coordinator.exitSubagent(), true)
  assert.equal(coordinator.currentSessionId, 'c1')
  assert.equal(coordinator.currentSubagent?.path, 'reviewer')
})

test('ordinary switches clear the chain on success while failed enters and switches keep it', async () => {
  const errors: unknown[] = []
  const { runtime, coordinator, presentation } = setup({ onSwitchError: (error) => errors.push(error) })
  await coordinator.startSession('root')
  await coordinator.enterSubagent({ row: grandchildRows[0]!, rows: grandchildRows })
  const stateBefore = presentation.baseState

  const nextRows = [{ kind: 'child' as const, id: 'c2', parentId: 'c1', path: 'checker', mode: 'continuable' }]
  runtime.failSubagentPrepare = new Error('enter failed')
  await coordinator.enterSubagent({ row: nextRows[0]!, rows: nextRows })
  assert.equal(coordinator.currentSessionId, 'c1')
  assert.deepEqual(
    coordinator.subagentChain.map((frame) => frame.sessionId),
    ['c1'],
  )
  assert.equal(presentation.baseState, stateBefore)
  assert.equal(errors.length, 1)

  runtime.failPrepare = new Error('switch failed')
  await coordinator.switchSession('other')
  assert.equal(coordinator.currentSessionId, 'c1')
  assert.deepEqual(
    coordinator.subagentChain.map((frame) => frame.sessionId),
    ['c1'],
  )
  assert.equal(errors.length, 2)

  runtime.failPrepare = undefined
  await coordinator.switchSession('other')
  assert.equal(coordinator.currentSessionId, 'other')
  assert.equal(coordinator.currentSubagent, undefined)
  assert.deepEqual(coordinator.subagentChain, [])
})

test('entering a cold snapshot creates no brokers but activates the child interaction scope', async () => {
  const visits: string[] = []
  const { runtime, coordinator, interactions } = setup({ recordVisit: (id) => visits.push(id) })
  await coordinator.startSession('root')
  const parentHost = runtime.approvalHosts[0]
  assert.ok(parentHost !== undefined)
  assert.equal(runtime.approvalHosts.length, 1)
  runtime.subagentPrepareImpl = (target) => snapshotSubagentPrepared(target)
  const rows = [{ kind: 'child' as const, id: 'c1', parentId: 'root', path: 'reviewer', mode: 'one-shot' }]
  await coordinator.enterSubagent({ row: rows[0]!, rows })
  assert.equal(coordinator.currentSessionId, 'c1')
  assert.equal(coordinator.currentSubagentReadOnly, true)
  assert.equal(runtime.approvalHosts.length, 1, 'no approval broker for a snapshot')
  assert.equal(runtime.questionHosts.length, 1, 'no question broker for a snapshot')
  assert.equal(interactions.currentSessionId, 'c1')
  assert.equal(await parentHost.approval({ toolName: 'bash' }), 'unavailable')
  assert.deepEqual(visits, ['root'])

  assert.equal(await coordinator.exitSubagent(), true)
  assert.equal(coordinator.currentSessionId, 'root')
  assert.equal(interactions.currentSessionId, 'root')
})

test('refreshing a cold subagent rebinds the live adapter without changing the chain', async () => {
  const { runtime, coordinator, errors } = (() => {
    const list: unknown[] = []
    return { ...setup({ onSwitchError: (error) => list.push(error) }), errors: list }
  })()
  await coordinator.startSession('root')
  runtime.subagentPrepareImpl = (target) => snapshotSubagentPrepared(target)
  const rows = [{ kind: 'child' as const, id: 'c1', parentId: 'root', path: 'reviewer', mode: 'continuable' }]
  await coordinator.enterSubagent({ row: rows[0]!, rows })
  const snapshotFeed = runtime.feeds.get('c1')
  assert.ok(snapshotFeed !== undefined)
  assert.equal(typeof snapshotFeed.options.onSubagentContinued, 'function')

  runtime.subagentPrepareImpl = (target) => liveSubagentPrepared(target)
  const continued = snapshotFeed.options.onSubagentContinued
  continued?.()
  for (let step = 0; step < 4; step += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(coordinator.currentSessionId, 'c1')
  assert.equal(runtime.subagentPrepares.at(-1)?.sessionId, 'c1')
  assert.deepEqual(
    coordinator.subagentChain.map((frame) => frame.sessionId),
    ['c1'],
  )
  const liveFeed = runtime.feeds.get('c1')
  assert.ok(liveFeed !== undefined)
  assert.notEqual(liveFeed, snapshotFeed)
  assert.equal(errors.length, 0)

  runtime.subagentPrepareImpl = (target) => snapshotSubagentPrepared(target)
  const stillCold = await coordinator.refreshCurrentSubagent()
  assert.equal(stillCold, false)
  assert.equal(runtime.feeds.get('c1'), liveFeed, 'a still-cold host result keeps the current binding')
  assert.deepEqual(
    coordinator.subagentChain.map((frame) => frame.sessionId),
    ['c1'],
  )
})

test('exiting without a subagent chain notifies and leaves the root session unchanged', async () => {
  const notices: Array<{ level: string; key: string }> = []
  const { runtime, coordinator } = setup({
    notice: (level, key) => {
      notices.push({ level, key })
    },
  })
  await coordinator.startSession('root')
  const preparesBefore = runtime.prepares.length
  assert.equal(await coordinator.exitSubagent(), false)
  assert.equal(coordinator.currentSessionId, 'root')
  assert.equal(runtime.prepares.length, preparesBefore)
  assert.deepEqual(notices, [{ level: 'info', key: 'command.parent.noParent' }])
})

test('opening a hydrated session binds the adapter workspace root before the header cwd', async () => {
  const bindings: Array<[string, string]> = []
  const { runtime, coordinator } = setup({
    bindSessionLocation: (sessionId, cwd) => bindings.push([sessionId, cwd]),
  })
  const prepare = runtime.prepare.bind(runtime)
  runtime.prepare = async (sessionId, overrides) => {
    const prepared = await prepare(sessionId, overrides)
    ;(prepared.agent as unknown as FakeAgent).session.header.cwd = '/header-cwd'
    return { ...prepared, contextCwd: '/header-cwd' }
  }
  runtime.configureFeed = (feed) => {
    const load = feed.load.bind(feed)
    feed.load = async () => {
      await load()
      feed.emitWorkspaceRoot('/hydrated-cwd')
    }
  }

  await coordinator.startSession('hydrated')

  assert.equal(coordinator.currentSessionId, 'hydrated')
  assert.equal(coordinator.currentCwd, '/hydrated-cwd')
  assert.deepEqual(bindings, [['hydrated', '/hydrated-cwd']])
})

test('a live workspace-root change updates currentCwd and rebinds the session location', async () => {
  const bindings: Array<[string, string]> = []
  const { runtime, coordinator } = setup({
    bindSessionLocation: (sessionId, cwd) => bindings.push([sessionId, cwd]),
  })
  await coordinator.startSession('live')
  assert.equal(coordinator.currentCwd, '/workspace')
  assert.deepEqual(bindings, [['live', '/workspace']])

  const feed = runtime.feeds.get('live')
  assert.ok(feed !== undefined)
  feed.emitWorkspaceRoot('/moved')

  assert.equal(coordinator.currentSessionId, 'live')
  assert.equal(coordinator.currentCwd, '/moved')
  assert.deepEqual(bindings, [
    ['live', '/workspace'],
    ['live', '/moved'],
  ])
})
