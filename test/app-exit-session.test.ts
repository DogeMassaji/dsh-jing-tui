import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import type { AgentRegistryLike } from '../src/adapters/dsh/session-host.js'
import { DshRuntime } from '../src/adapters/dsh/session-host.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { DefaultsStore } from '../src/adapters/platform/preferences.js'
import { App } from '../src/app/tui-app.js'
import type {
  JobEventLike,
  JobLike,
  JobsLike,
  SubagentDescendantLike,
  SubagentsLike,
} from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { resetFixtureSeq, turnEnd, turnStart, userMessage } from './fixtures/events.js'
import { fakeWorkspaceRegistry, tick } from './harness/app-harness.js'

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface HeaderFields {
  readonly cwd?: string
  readonly origin?: string
  readonly parentSession?: string
  readonly agentPreset?: string
}

function setHeader(agent: FakeAgent, fields: HeaderFields): void {
  const header = (agent.session as unknown as { header: Record<string, unknown> }).header
  Object.assign(header, fields)
}

function headerOf(agent: FakeAgent, createdAt: number): Record<string, unknown> {
  const header = (agent.session as unknown as { header: Record<string, unknown> }).header
  return { id: agent.id, createdAt, ...header }
}

interface CorpusSession {
  readonly id: string
  readonly createdAt: number
  readonly cwd?: string
  readonly origin?: string
}

interface Observed {
  readonly source: 'live' | 'prepared'
  readonly header: Record<string, unknown>
  readonly inheritedEventCount: number
  readonly events: readonly SessionEvent[]
  readonly cursor: number
  retain(): Observed
  [Symbol.dispose](): void
}

function makeObservation(
  source: 'live' | 'prepared',
  header: Record<string, unknown>,
  events: readonly SessionEvent[],
): Observed {
  const observation: Observed = {
    source,
    header,
    inheritedEventCount: 0,
    events: [...events],
    cursor: events.at(-1)?.seq ?? -1,
    retain: () => observation,
    [Symbol.dispose]: () => {},
  }
  return observation
}

class ExitRegistry implements AgentRegistryLike {
  readonly agents = new Map<string, FakeAgent>()
  readonly known = new Map<string, CorpusSession>()
  readonly events = new Map<string, SessionEvent[]>()
  readonly created: string[] = []
  readonly resumed: string[] = []
  readonly disposed: string[] = []
  defaultId: string
  resumeGateFor: string | undefined
  resumeGate: Promise<void> | undefined
  onResumeEntered: (() => void) | undefined
  private taken = new Set<string>()
  private next = 1

  constructor(options: {
    defaultId: string
    sessions: readonly CorpusSession[]
    events: ReadonlyMap<string, SessionEvent[]>
  }) {
    this.defaultId = options.defaultId
    for (const session of options.sessions) this.known.set(session.id, session)
    if (!this.known.has(options.defaultId)) {
      this.known.set(options.defaultId, { id: options.defaultId, createdAt: 1, cwd: '/tmp/project' })
    }
    for (const [id, list] of options.events) this.events.set(id, [...list])
  }

  private uniqueId(requested: string): string {
    if (!this.taken.has(requested)) {
      this.taken.add(requested)
      return requested
    }
    while (this.taken.has(`session-new-${this.next}`)) this.next += 1
    const id = `session-new-${this.next++}`
    this.taken.add(id)
    return id
  }

  private makeAgent(id: string, fields: HeaderFields = {}): FakeAgent {
    const known = this.known.get(id)
    const createdAt = known?.createdAt ?? 1
    const session = known ?? { id, createdAt, cwd: '/tmp/project' }
    if (!this.known.has(id)) this.known.set(id, session)
    const agent = new FakeAgent(id)
    setHeader(agent, {
      cwd: fields.cwd ?? known?.cwd ?? '/tmp/project',
      ...(known?.origin === undefined ? {} : { origin: known.origin }),
      ...fields,
    })
    for (const item of this.events.get(id) ?? []) agent.log.push(item)
    agent.session.seq = agent.log.length
    return agent
  }

  addLiveAgent(id: string, fields: HeaderFields = {}): FakeAgent {
    const known = this.known.get(id)
    if (!this.known.has(id)) {
      this.known.set(id, {
        id,
        createdAt: 1,
        cwd: fields.cwd ?? '/tmp/project',
        ...(fields.origin === undefined ? {} : { origin: fields.origin }),
      })
    }
    const agent = new FakeAgent(id)
    setHeader(agent, {
      cwd: fields.cwd ?? known?.cwd ?? '/tmp/project',
      ...(fields.origin === undefined ? {} : { origin: fields.origin }),
      ...fields,
    })
    this.taken.add(id)
    this.agents.set(id, agent)
    return agent
  }

  private handle(id: string, agent: FakeAgent): AgentHandle {
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(id)
        if (this.agents.get(id) === agent) this.agents.delete(id)
      },
    }
  }

  async create(options?: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    const requested = options?.sessionId === undefined ? this.defaultId : String(options.sessionId)
    const id = this.uniqueId(requested)
    const agent = this.makeAgent(id, {
      ...(options?.meta?.cwd === undefined ? {} : { cwd: options.meta.cwd }),
      ...(options?.meta?.agentPreset === undefined ? {} : { agentPreset: options.meta.agentPreset }),
    })
    this.agents.set(id, agent)
    this.created.push(id)
    return this.handle(id, agent)
  }

  async resume(options?: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    const id = String(options?.resumeSessionId)
    this.resumed.push(id)
    const gate = this.resumeGate
    if (gate !== undefined && (this.resumeGateFor === undefined || this.resumeGateFor === id)) {
      this.onResumeEntered?.()
      await gate
    }
    this.taken.add(id)
    const existing = this.agents.get(id)
    const agent = existing ?? this.makeAgent(id)
    this.agents.set(id, agent)
    return this.handle(id, agent)
  }

  get(id?: unknown): Agent | undefined {
    if (id === undefined) return undefined
    return this.agents.get(String(id))?.asAgent()
  }

  snapshot(id: string): { header: Record<string, unknown>; events: readonly SessionEvent[] } | undefined {
    const known = this.known.get(id)
    if (known === undefined) return undefined
    const live = this.agents.get(id)
    const events = live === undefined ? (this.events.get(id) ?? []) : live.log
    return {
      header: {
        id,
        createdAt: known.createdAt,
        ...(known.cwd === undefined ? {} : { cwd: known.cwd }),
        ...(known.origin === undefined ? {} : { origin: known.origin }),
      },
      events,
    }
  }
}

interface FakeJobs extends JobsLike {
  items: JobLike[]
  listeners: Map<string, Set<(event: JobEventLike) => void>>
  emit(owner: string, type: string): void
}

function fakeJobs(): FakeJobs {
  const service: FakeJobs = {
    items: [],
    listeners: new Map(),
    list: () => service.items,
    events: {
      subscribe: (filter, listener) => {
        const set = service.listeners.get(filter.owner) ?? new Set()
        set.add(listener)
        service.listeners.set(filter.owner, set)
        return () => {
          set.delete(listener)
          if (set.size === 0) service.listeners.delete(filter.owner)
        }
      },
    },
    emit: (owner, type) => {
      for (const listener of [...(service.listeners.get(owner) ?? [])]) listener({ type })
    },
  }
  return service
}

interface FakeSubagents extends SubagentsLike {
  roster: Map<string, SubagentDescendantLike[]>
  drained: string[][]
}

function fakeSubagents(): FakeSubagents {
  const roster = new Map<string, SubagentDescendantLike[]>()
  const service: FakeSubagents = {
    roster,
    drained: [],
    listDescendants: async (root) => roster.get(root) ?? [],
    drainDescendants: async (parents) => {
      service.drained.push(parents.map((parent) => String(parent.id)))
    },
  }
  return service
}

interface ExitHarness {
  readonly dir: string
  readonly defaultsPath: string
  readonly store: DefaultsStore
  readonly terminal: FakeTerminal
  readonly tui: TuiAltScreen
  readonly registry: ExitRegistry
  readonly app: App
  readonly runtime: DshRuntime
  readonly status: SessionStatusStore
  readonly jobs: FakeJobs | undefined
  readonly subagents: FakeSubagents | undefined
  screen(): string
  render(): void
  settle(ms?: number): Promise<void>
  input(data: string): void
  history(): string[]
  cleanup(): Promise<void>
}

interface ExitHarnessOptions {
  sessions?: readonly CorpusSession[]
  events?: Record<string, readonly SessionEvent[]>
  history?: readonly string[]
  archived?: readonly string[]
  startId?: string
  nonNewCurrent?: boolean
  columns?: number
  rows?: number
  jobs?: FakeJobs
  subagents?: FakeSubagents
}

async function setup(options: ExitHarnessOptions = {}): Promise<ExitHarness> {
  resetFixtureSeq()
  const dir = mkdtempSync(join(tmpdir(), 'jing-exit-session-'))
  const defaultsPath = join(dir, 'defaults.json')
  const store = new DefaultsStore({ path: defaultsPath })
  if (options.history !== undefined) store.setResumeHistory(options.history)

  const sessions = options.sessions ?? [{ id: 'session-test', createdAt: 1, cwd: '/tmp/project' }]
  const startId = options.startId ?? sessions[0]?.id ?? 'session-test'
  const eventMap = new Map<string, SessionEvent[]>()
  for (const [id, list] of Object.entries(options.events ?? {})) eventMap.set(id, [...list])
  if (options.nonNewCurrent === true && !eventMap.has(startId)) {
    eventMap.set(startId, [userMessage(`${startId} history`)])
  }

  const terminal = new FakeTerminal()
  terminal.columns = options.columns ?? 120
  terminal.rows = options.rows ?? 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new ExitRegistry({ defaultId: startId, sessions, events: eventMap })
  const displaySessions = new Set(sessions.map((session) => session.id))

  const query = {
    observeSession: async (id: string) => {
      const live = registry.agents.get(id)
      if (live !== undefined) {
        const createdAt = registry.known.get(id)?.createdAt ?? 1
        return makeObservation('live', headerOf(live, createdAt), live.log)
      }
      const snapshot = registry.snapshot(id)
      if (snapshot === undefined) throw new Error('SESSION_QUERY_NOT_FOUND')
      return makeObservation('prepared', snapshot.header, snapshot.events)
    },
    readSession: async () => {
      throw new Error('the adapter must hydrate from the live cut, not the log')
    },
    listSessions: async () =>
      [...registry.known.values()].map((session) => ({
        header: {
          id: session.id,
          createdAt: session.createdAt,
          cwd: session.cwd ?? '/tmp/project',
          ...(session.origin === undefined ? {} : { origin: session.origin }),
        },
        live: registry.agents.has(session.id),
        persisted: true,
      })),
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine

  const workspaces = fakeWorkspaceRegistry({
    workspaces: [
      {
        id: 'w1',
        path: '/tmp/project',
        title: 'Project A',
        sessionIds: [...displaySessions],
      },
    ],
    archived: options.archived ?? [],
  })

  const status = new SessionStatusStore()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query,
    sessionStatus: status,
    sessionProjectionCache: {
      cachedSnapshot: (header: { id: string }) => ({ asOfSeq: 0, values: { title: `title ${String(header.id)}` } }),
      cachedPredecessorTitle: () => undefined,
    },
    workspaceRegistry: workspaces.registry,
    defaults: store,
    ...(options.jobs === undefined ? {} : { jobs: options.jobs }),
    ...(options.subagents === undefined ? {} : { subagents: options.subagents }),
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    startupHintMs: 0,
  })

  const settle = async (ms = 20): Promise<void> => {
    await delay(ms)
    for (let step = 0; step < 4; step += 1) await tick()
  }

  await app.start(startId)
  await settle()

  return {
    dir,
    defaultsPath,
    store,
    terminal,
    tui,
    registry,
    app,
    runtime,
    status,
    jobs: options.jobs,
    subagents: options.subagents,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
    render: () => tui.renderNow(true),
    settle,
    input: (data: string) => terminal.input(data),
    history: () => new DefaultsStore({ path: defaultsPath }).resumeHistory(),
    cleanup: async () => {
      try {
        await app.quit(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  }
}

async function press(h: ExitHarness, key: string): Promise<string> {
  h.input(key)
  await h.settle()
  h.render()
  return h.screen()
}

async function openResume(h: ExitHarness): Promise<string> {
  h.input('/resume')
  h.input('\r')
  await h.settle(50)
  h.render()
  return h.screen()
}

test('ctrl+q exits an idle visited session to the next visible visit and drops it from resume history', async () => {
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      { id: 'oldest', createdAt: 3, cwd: '/tmp/project' },
    ],
    history: ['session-test', 'older', 'oldest'],
    nonNewCurrent: true,
  })
  try {
    assert.equal(h.app.currentSessionId, 'session-test')
    assert.deepEqual(h.history(), ['session-test', 'older', 'oldest'])

    await press(h, '\u0011')

    assert.equal(h.app.currentSessionId, 'older', 'switches to the next visible visited session')
    assert.deepEqual(h.history(), ['older', 'oldest'], 'removes the old id and keeps older visits')
    assert.equal(h.registry.disposed.includes('session-test'), true, 'releases the idle old session')
    assert.equal(h.registry.disposed.includes('older'), false, 'keeps the new current session')

    const resume = await openResume(h)
    assert.match(resume, /Resume session/u)
    const lines = resume.split('\n')
    const target = lines.find((line) => line.includes('title older'))
    assert.ok(target?.includes('[current]'), `older must be current: ${resume}`)
    assert.doesNotMatch(resume, /title session-test/u, 'the old session is gone from /resume')
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q with no other visible session removes history, releases the old session, and creates a new one', async () => {
  const h = await setup({
    sessions: [{ id: 'session-test', createdAt: 1, cwd: '/tmp/project' }],
    history: ['session-test'],
    nonNewCurrent: true,
  })
  try {
    assert.equal(h.app.currentSessionId, 'session-test')
    await press(h, '\u0011')

    const next = h.app.currentSessionId
    assert.ok(next !== undefined)
    assert.notEqual(next, 'session-test', 'enters a new session')
    assert.equal(h.registry.created.includes(next), true, 'creates the new current session')
    assert.equal(h.registry.disposed.includes('session-test'), true, 'releases the old session')
    assert.equal(h.history().includes('session-test'), false, 'removes the old id from persisted history')

    const resume = await openResume(h)
    assert.match(resume, /Resume session/u)
    assert.doesNotMatch(resume, /title session-test/u, 'the released old session stays out of /resume')
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q refuses while the current agent is running and succeeds once it settles', async () => {
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
    ],
    history: ['session-test', 'older'],
    nonNewCurrent: true,
  })
  try {
    const agent = h.registry.agents.get('session-test')
    assert.ok(agent !== undefined)
    agent.emitStatus('running')
    await h.settle()

    const before = h.history()
    const created = [...h.registry.created]
    const resumed = [...h.registry.resumed]
    const disposed = [...h.registry.disposed]
    const screen = await press(h, '\u0011')
    assert.ok(
      screen.includes('Cannot exit the current session while it is still working.'),
      `busy refusal copy missing from screen: ${screen}`,
    )
    assert.equal(h.app.currentSessionId, 'session-test')
    assert.deepEqual(h.history(), before)
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.resumed, resumed)
    assert.deepEqual(h.registry.disposed, disposed)

    agent.emitStatus('idle')
    await h.settle()
    await press(h, '\u0011')

    assert.equal(h.app.currentSessionId, 'older', 'exits after the work ends')
    assert.equal(h.history().includes('session-test'), false)
    assert.equal(h.registry.disposed.includes('session-test'), true)
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q refuses while the current session has an unclosed turn and succeeds after it closes', async () => {
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
    ],
    history: ['session-test', 'older'],
    nonNewCurrent: true,
  })
  try {
    const agent = h.registry.agents.get('session-test')
    assert.ok(agent !== undefined)
    agent.emitSession(turnStart(1_000))
    await h.settle()

    const before = h.history()
    const created = [...h.registry.created]
    const disposed = [...h.registry.disposed]
    const screen = await press(h, '\u0011')
    assert.ok(
      screen.includes('Cannot exit the current session while it is still working.'),
      `unclosed-turn refusal copy missing from screen: ${screen}`,
    )
    assert.equal(h.app.currentSessionId, 'session-test')
    assert.deepEqual(h.history(), before)
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.disposed, disposed)

    agent.emitSession(turnEnd('completed', 2_000))
    await h.settle()
    await press(h, '\u0011')

    assert.equal(h.app.currentSessionId, 'older')
    assert.equal(h.history().includes('session-test'), false)
    assert.equal(h.registry.disposed.includes('session-test'), true)
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q refuses while a queued message is pending and succeeds after it is claimed', async () => {
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
    ],
    history: ['session-test', 'older'],
    nonNewCurrent: true,
  })
  try {
    const agent = h.registry.agents.get('session-test')
    assert.ok(agent !== undefined)
    agent.mirrorInbox = true
    agent.status = 'running'
    h.input('queued follow-up')
    h.input('\r')
    await h.settle()
    agent.emitStatus('idle')
    await h.settle()

    const queued = agent.inbox.nextStep[0] ?? agent.inbox.nextTurn[0]
    assert.ok(queued !== undefined, 'the fixture must hold a queued message')
    const before = h.history()
    const created = [...h.registry.created]
    const resumed = [...h.registry.resumed]
    const disposed = [...h.registry.disposed]

    const screen = await press(h, '\u0011')
    assert.ok(
      screen.includes('Cannot exit the current session while it is still working.'),
      `queued-message refusal copy missing from screen: ${screen}`,
    )
    assert.equal(h.app.currentSessionId, 'session-test')
    assert.deepEqual(h.history(), before)
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.resumed, resumed)
    assert.deepEqual(h.registry.disposed, disposed)

    agent.claimInbox(queued.id)
    await h.settle()
    await press(h, '\u0011')

    assert.equal(h.app.currentSessionId, 'older')
    assert.equal(h.history().includes('session-test'), false)
    assert.equal(h.registry.disposed.includes('session-test'), true)
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q refuses while a background job is running and succeeds once it settles', async () => {
  const jobs = fakeJobs()
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
    ],
    history: ['session-test', 'older'],
    nonNewCurrent: true,
    jobs,
  })
  try {
    const current = h.app.currentSessionId
    assert.ok(current !== undefined)
    jobs.items = [{ id: 'j1', label: 'long run', status: 'running', owner: current }]
    jobs.emit(current, 'registered')
    await h.settle()
    h.render()
    assert.match(h.screen(), /jobs\(●:1\)/u, 'the fixture must observe the running job')

    const before = h.history()
    const created = [...h.registry.created]
    const resumed = [...h.registry.resumed]
    const disposed = [...h.registry.disposed]

    const screen = await press(h, '\u0011')
    assert.ok(
      screen.includes('Cannot exit the current session while it is still working.'),
      `background-job refusal copy missing from screen: ${screen}`,
    )
    assert.equal(h.app.currentSessionId, current)
    assert.deepEqual(h.history(), before)
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.resumed, resumed)
    assert.deepEqual(h.registry.disposed, disposed)

    jobs.items = [{ id: 'j1', label: 'long run', status: 'completed', owner: current }]
    jobs.emit(current, 'settled')
    await h.settle()
    await press(h, '\u0011')

    assert.equal(h.app.currentSessionId, 'older')
    assert.equal(h.history().includes('session-test'), false)
    assert.equal(h.registry.disposed.includes('session-test'), true)
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q refuses a new blank startup session and exits after content is recorded', async () => {
  const h = await setup({
    sessions: [{ id: 'session-test', createdAt: 1, cwd: '/tmp/project' }],
    history: ['session-test'],
  })
  try {
    assert.equal(h.app.currentSessionId, 'session-test')
    const before = h.history()
    const created = [...h.registry.created]
    const resumed = [...h.registry.resumed]
    const disposed = [...h.registry.disposed]

    const screen = await press(h, '\u0011')
    assert.ok(screen.includes('Cannot exit a new session.'), `new-session refusal copy missing from screen: ${screen}`)
    assert.equal(h.app.currentSessionId, 'session-test')
    assert.deepEqual(h.history(), before)
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.resumed, resumed)
    assert.deepEqual(h.registry.disposed, disposed)

    const agent = h.registry.agents.get('session-test')
    assert.ok(agent !== undefined)
    agent.emitSession(userMessage('first message'))
    await h.settle()
    await press(h, '\u0011')

    const next = h.app.currentSessionId
    assert.ok(next !== undefined && next !== 'session-test')
    assert.equal(h.registry.disposed.includes('session-test'), true)
    assert.equal(h.history().includes('session-test'), false)
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q refuses a /new blank session and exits after content is recorded', async () => {
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
    ],
    events: { 'session-test': [userMessage('existing history')] },
    history: ['session-test'],
  })
  try {
    h.input('/new')
    h.input('\r')
    await h.settle(50)
    const blankId = h.app.currentSessionId
    assert.ok(blankId !== undefined && blankId !== 'session-test')
    const blankAgent = h.registry.agents.get(blankId)
    assert.ok(blankAgent !== undefined)
    assert.equal(blankAgent.log.length, 0, 'the /new session starts blank')

    const before = h.history()
    const created = [...h.registry.created]
    const resumed = [...h.registry.resumed]
    const disposed = [...h.registry.disposed]
    h.render()
    const screen = await press(h, '\u0011')
    assert.ok(
      screen.includes('Cannot exit a new session.'),
      `new /new-session refusal copy missing from screen: ${screen}`,
    )
    assert.equal(h.app.currentSessionId, blankId)
    assert.deepEqual(h.history(), before)
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.resumed, resumed)
    assert.deepEqual(h.registry.disposed, disposed)

    blankAgent.emitSession(userMessage('first message'))
    await h.settle()
    await press(h, '\u0011')

    assert.notEqual(h.app.currentSessionId, blankId)
    assert.equal(h.registry.disposed.includes(blankId), true)
    assert.equal(h.history().includes(blankId), false)
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q inside a subagent returns to its direct parent without exiting or touching history', async () => {
  const subagents = fakeSubagents()
  const h = await setup({
    sessions: [
      { id: 'root', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
    ],
    events: {
      root: [userMessage('root transcript')],
      older: [userMessage('older transcript')],
    },
    history: ['root', 'older'],
    startId: 'root',
    subagents,
  })
  try {
    const child = h.registry.addLiveAgent('c-reviewer', {
      cwd: '/tmp/project',
      origin: 'subagent',
      parentSession: 'root',
      agentPreset: 'standard',
    })
    child.status = 'running'
    child.emitSession(userMessage('child transcript'))
    subagents.roster.set('root', [
      { kind: 'child', id: 'c-reviewer', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'running' },
    ])

    h.input('/subagents')
    h.input('\r')
    await h.settle(50)
    h.input('\r')
    await h.settle(50)
    h.render()
    assert.equal(h.app.currentSessionId, 'c-reviewer')
    assert.match(h.screen(), /child transcript/u)

    const before = h.history()
    const created = [...h.registry.created]
    const resumed = [...h.registry.resumed]
    const disposed = [...h.registry.disposed]

    const screen = await press(h, '\u0011')
    assert.equal(h.app.currentSessionId, 'root', 'returns to the direct parent agent')
    assert.match(screen, /root transcript/u)
    assert.deepEqual(h.history(), before, 'subagent navigation never rewrites resume history')
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.resumed, resumed)
    assert.deepEqual(h.registry.disposed, disposed)
    assert.doesNotMatch(screen, /Cannot exit/u)
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q is inert for exiting while /help or /resume is open', async () => {
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
    ],
    history: ['session-test', 'older'],
    nonNewCurrent: true,
  })
  try {
    h.input('/help')
    h.input('\r')
    await h.settle(50)
    h.render()
    assert.match(h.screen(), /Keyboard shortcuts/u)
    let before = h.history()
    let created = [...h.registry.created]
    let resumed = [...h.registry.resumed]
    let disposed = [...h.registry.disposed]

    let screen = await press(h, '\u0011')
    assert.equal(h.app.currentSessionId, 'session-test')
    assert.deepEqual(h.history(), before)
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.resumed, resumed)
    assert.deepEqual(h.registry.disposed, disposed)
    assert.match(screen, /Keyboard shortcuts/u, 'the help modal stays open')
    assert.doesNotMatch(screen, /Cannot exit/u)

    await press(h, '\u001b')
    assert.doesNotMatch(h.screen(), /Keyboard shortcuts/u)

    const resume = await openResume(h)
    assert.match(resume, /Resume session/u)
    before = h.history()
    created = [...h.registry.created]
    resumed = [...h.registry.resumed]
    disposed = [...h.registry.disposed]

    screen = await press(h, '\u0011')
    assert.equal(h.app.currentSessionId, 'session-test')
    assert.deepEqual(h.history(), before)
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.resumed, resumed)
    assert.deepEqual(h.registry.disposed, disposed)
    assert.match(screen, /Resume session/u, 'the resume modal stays open')
    assert.doesNotMatch(screen, /Cannot exit/u)

    await press(h, '\u001b')
    assert.doesNotMatch(h.screen(), /Resume session/u)
    await press(h, '\u0011')
    assert.equal(h.app.currentSessionId, 'older', 'ctrl+q exits once the overlay is closed')
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q does not preempt an in-flight session switch', async () => {
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
    ],
    events: {
      'session-test': [userMessage('current history')],
      older: [userMessage('older history')],
    },
    history: ['session-test', 'older'],
  })
  try {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve
    })
    h.registry.resumeGateFor = 'older'
    h.registry.resumeGate = gate
    h.registry.onResumeEntered = entered

    const switching = h.app.switchSession('older')
    await enteredPromise
    await delay(10)

    const before = h.history()
    const created = [...h.registry.created]
    const resumed = [...h.registry.resumed]
    const disposed = [...h.registry.disposed]
    h.input('\u0011')
    await delay(20)
    h.render()
    assert.equal(h.app.currentSessionId, 'session-test', 'ctrl+q does not preempt the switch')
    assert.deepEqual(h.history(), before)
    assert.deepEqual(h.registry.created, created)
    assert.deepEqual(h.registry.resumed, resumed)
    assert.deepEqual(h.registry.disposed, disposed)

    release()
    await switching
    await h.settle(50)
    h.render()
    assert.equal(h.app.currentSessionId, 'older', 'the original switch completes')
    assert.equal(h.history().includes('session-test'), true, 'the in-flight ctrl+q did not prune history')
    assert.equal(h.history().includes('older'), true)

    await press(h, '\u0011')
    assert.equal(h.app.currentSessionId, 'session-test', 'after the switch, ctrl+q exits normally')
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q skips archived and missing resume-history entries when choosing its target', async () => {
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'archived', createdAt: 2, cwd: '/tmp/project' },
      { id: 'older', createdAt: 3, cwd: '/tmp/project' },
    ],
    events: {
      'session-test': [userMessage('current history')],
      archived: [userMessage('archived history')],
      older: [userMessage('older history')],
    },
    history: ['session-test', 'archived', 'ghost', 'older'],
    archived: ['archived'],
  })
  try {
    assert.deepEqual(h.history(), ['session-test', 'archived', 'ghost', 'older'])
    await press(h, '\u0011')

    assert.equal(h.app.currentSessionId, 'older', 'skips archived and missing history entries')
    assert.equal(h.history().includes('session-test'), false)
    assert.equal(h.registry.disposed.includes('session-test'), true)
    assert.equal(h.registry.disposed.includes('archived'), false)

    const resume = await openResume(h)
    assert.match(resume, /Resume session/u)
    const lines = resume.split('\n')
    const target = lines.find((line) => line.includes('title older'))
    assert.ok(target?.includes('[current]'), `older must be current: ${resume}`)
    assert.doesNotMatch(resume, /title session-test/u)
    assert.doesNotMatch(resume, /title archived/u)
  } finally {
    await h.cleanup()
  }
})

test('ctrl+q creates a new session when only archived and missing targets remain', async () => {
  const h = await setup({
    sessions: [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'archived', createdAt: 2, cwd: '/tmp/project' },
    ],
    events: {
      'session-test': [userMessage('current history')],
      archived: [userMessage('archived history')],
    },
    history: ['session-test', 'archived', 'ghost'],
    archived: ['archived'],
  })
  try {
    assert.deepEqual(h.history(), ['session-test', 'archived', 'ghost'])
    await press(h, '\u0011')

    const next = h.app.currentSessionId
    assert.ok(next !== undefined)
    assert.notEqual(next, 'session-test', 'creates a new current session')
    assert.equal(h.registry.created.includes(next), true)
    assert.equal(h.registry.disposed.includes('session-test'), true)
    assert.equal(h.history().includes('session-test'), false)
    assert.equal(h.registry.resumed.includes('archived'), false, 'never resumes an archived target')
  } finally {
    await h.cleanup()
  }
})
