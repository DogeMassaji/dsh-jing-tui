import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { JobEventLike, JobLike, JobsLike, SubagentDescendantLike, SubagentsLike } from '../src/dsh/services.js'
import { DshRuntime, type AgentRegistryLike } from '../src/dsh/runtime.js'
import { SessionStatusStore } from '../src/dsh/session-status.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { App } from '../src/ui/app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { event, toolResult } from './fixtures/events.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function settle(): Promise<void> {
  for (let step = 0; step < 8; step += 1) await tick()
}

class SwitchRegistry implements AgentRegistryLike {
  agent: FakeAgent | undefined
  readonly disposed: string[] = []
  readonly resumed: string[] = []
  failDisposeFor: string | undefined

  async create(options?: { sessionId?: unknown }): Promise<AgentHandle> {
    const id = options?.sessionId === undefined ? 'session-test' : String(options.sessionId)
    const agent = new FakeAgent(id)
    this.agent = agent
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        if (this.failDisposeFor === id) throw new Error('dispose failed')
        this.disposed.push(id)
      },
    }
  }

  async resume(options?: { resumeSessionId?: unknown }): Promise<AgentHandle> {
    const id = options?.resumeSessionId === undefined ? undefined : String(options.resumeSessionId)
    if (id !== undefined) this.resumed.push(id)
    return this.create(id === undefined ? undefined : { sessionId: id })
  }

  get(id?: unknown): Agent | undefined {
    if (this.agent === undefined) return undefined
    if (id !== undefined && String(this.agent.id) !== String(id)) return undefined
    return this.agent.asAgent()
  }
}

function fakeQuery(events: readonly unknown[] = []): SessionQueryEngine {
  return {
    observeSession: async (id: string) => ({
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events,
      cursor: events.length - 1,
      retain() {
        return this
      },
      [Symbol.dispose]: () => {},
    }),
    readSession: async () => {
      throw new Error('unused')
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
}

interface FakeSubagents extends SubagentsLike {
  rows: readonly SubagentDescendantLike[]
  calls: Array<{ sessionId: string; signal?: AbortSignal }>
  drained: string[][]
}

function fakeSubagents(rows: readonly SubagentDescendantLike[] = []): FakeSubagents {
  const service: FakeSubagents = {
    rows,
    calls: [],
    drained: [],
    listDescendants: async (sessionId, signal) => {
      service.calls.push({ sessionId, ...(signal === undefined ? {} : { signal }) })
      return service.rows
    },
    drainDescendants: async (parents) => {
      service.drained.push(parents.map((parent) => String(parent.id)))
    },
  }
  return service
}

interface FakeJobs extends JobsLike {
  items: JobLike[]
  calls: number
  /** Live listeners by owner filter; each disposer removes exactly one. */
  listeners: Map<string, Set<(event: JobEventLike) => void>>
  unsubscribed: number
  emit(owner: string, type: string): void
}

function fakeJobs(): FakeJobs {
  const service: FakeJobs = {
    items: [],
    calls: 0,
    listeners: new Map(),
    unsubscribed: 0,
    list: () => {
      service.calls += 1
      return service.items
    },
    events: {
      subscribe: (filter, listener) => {
        const set = service.listeners.get(filter.owner) ?? new Set()
        set.add(listener)
        service.listeners.set(filter.owner, set)
        return () => {
          if (!set.delete(listener)) return
          service.unsubscribed += 1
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

async function startLive(terminal: FakeTerminal, registry: SwitchRegistry): Promise<FakeAgent> {
  terminal.input('seed')
  terminal.input('\r')
  for (let step = 0; step < 4; step += 1) await tick()
  const agent = registry.agent
  assert.ok(agent !== undefined)
  agent.followups.length = 0
  return agent
}

function screen(tui: TuiAltScreen): string {
  return stripTerminalSequences(tui.getScreenLines().join('\n'))
}

function switchSession(app: App, id?: string): Promise<void> {
  return (app as unknown as { switchSession(id?: string): Promise<void> }).switchSession(id)
}

function makeApp(
  options: {
    subagents?: SubagentsLike
    jobs?: JobsLike
    query?: SessionQueryEngine
    columns?: number
    rows?: number
  } = {},
): {
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: SwitchRegistry
  status: SessionStatusStore
  runtime: DshRuntime
} {
  const terminal = new FakeTerminal()
  terminal.columns = options.columns ?? 120
  terminal.rows = options.rows ?? 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new SwitchRegistry()
  const status = new SessionStatusStore()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: options.query ?? fakeQuery(),
    sessionStatus: status,
    ...(options.subagents === undefined ? {} : { subagents: options.subagents }),
    ...(options.jobs === undefined ? {} : { jobs: options.jobs }),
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
  return { app, tui, terminal, registry, status, runtime }
}

test('dock groups follow live status, subagent and job transitions', async () => {
  const subagents = fakeSubagents([
    { kind: 'child', id: 'child-running', activity: 'running' },
    { kind: 'child', id: 'child-done', activity: 'inactive' },
    { kind: 'child', id: 'child-unknown', activity: 'inactive' },
    { kind: 'diagnostic', id: 'broken', reason: 'unreadable' },
  ])
  const jobs = fakeJobs()
  jobs.items = [
    { id: 'j1', status: 'completed', label: 'done' },
    { id: 'j2', status: 'running', label: 'running' },
  ]
  const { app, tui, terminal, registry, status } = makeApp({
    subagents,
    jobs,
  })

  await app.start()
  await startLive(terminal, registry)
  status.observe('other', {})
  status.set('other', 'completed')
  status.observe('child-running', { origin: 'subagent' })
  status.set('child-running', 'running')
  status.observe('child-done', { origin: 'subagent' })
  status.set('child-done', 'completed')
  await sleep(250)
  tui.renderNow(true)

  const rendered = screen(tui)
  assert.match(rendered, /sessions\(●:1\)/, 'the current session is not counted')
  assert.match(rendered, /subagents\(●:1\|●:1\)/, 'completed and running children both count')
  assert.match(rendered, /jobs\(●:1\|●:1\)/, 'completed and running jobs both count')
  assert.ok(jobs.calls >= 1)

  status.observe('other-2', {})
  jobs.items = [
    { id: 'j1', status: 'completed', label: 'done' },
    { id: 'j2', status: 'stopping', label: 'stopping' },
    { id: 'j3', status: 'failed', label: 'broken' },
  ]
  status.set('other-2', 'running')
  await settle()
  tui.renderNow(true)
  assert.match(screen(tui), /sessions\(●:1\|●:1\)/)
  assert.match(screen(tui), /jobs\(●:1\|●:1\|●:1\)/, 'settled jobs keep their green / red dots')
})

test('job lifecycle events drive the dock count without a turn transition', async () => {
  const jobs = fakeJobs()
  const { app, tui, terminal, registry } = makeApp({ jobs })
  await app.start()
  await startLive(terminal, registry)
  const sessionId = registry.agent?.id
  assert.ok(sessionId !== undefined)
  assert.doesNotMatch(screen(tui), /jobs\(/)
  assert.equal(jobs.listeners.get(sessionId)?.size, 1, 'the session roster is watched')

  jobs.items = [{ id: 'j1', label: 'run', status: 'running', owner: sessionId }]
  const callsBefore = jobs.calls
  jobs.emit(sessionId, 'output')
  jobs.emit(sessionId, 'progress')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(tui), /jobs\(/)
  assert.equal(jobs.calls, callsBefore, 'output and progress do not trigger a roster read')

  jobs.emit(sessionId, 'registered')
  await settle()
  tui.renderNow(true)
  assert.match(screen(tui), /jobs\(●:1\)/, 'registration lights the dock without a turn event')

  jobs.items = [{ id: 'j1', label: 'run', status: 'completed', owner: sessionId }]
  jobs.emit(sessionId, 'settled')
  await settle()
  tui.renderNow(true)
  assert.match(screen(tui), /jobs\(●:1\)/, 'settlement keeps the completed count')

  jobs.items = [{ id: 'j1', label: 'run', status: 'running', owner: sessionId }]
  jobs.emit(sessionId, 'registered')
  jobs.items = []
  jobs.emit(sessionId, 'removed')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(tui), /jobs\(/, 'removal clears the live count')
  await app.dispose()
})

test('switching sessions releases the old job watch and never stacks subscriptions', async () => {
  const jobs = fakeJobs()
  const { app, tui, terminal, registry } = makeApp({ jobs })
  await app.start()
  await startLive(terminal, registry)
  const first = registry.agent?.id
  assert.ok(first !== undefined)

  terminal.input('/new')
  terminal.input('\r')
  await settle()
  const second = registry.agent?.id
  assert.ok(second !== undefined && second !== first)
  assert.equal(jobs.listeners.get(first)?.size ?? 0, 0, 'the old session is unsubscribed')
  assert.equal(jobs.listeners.get(second)?.size, 1, 'the new session is watched')
  assert.equal(
    [...jobs.listeners.values()].reduce((count, set) => count + set.size, 0),
    1,
    'one listener survives repeated switches',
  )

  jobs.items = [{ id: 'old', label: 'old', status: 'running', owner: first }]
  jobs.emit(first, 'registered')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(tui), /jobs\(/, 'a stale owner event cannot touch the new session')

  jobs.items = [{ id: 'new', label: 'new', status: 'running', owner: second }]
  jobs.emit(second, 'registered')
  await settle()
  tui.renderNow(true)
  assert.match(screen(tui), /jobs\(●:1\)/, 'the new session owns the count')

  await app.dispose()
  assert.equal(
    [...jobs.listeners.values()].reduce((count, set) => count + set.size, 0),
    0,
    'dispose releases the job watch',
  )
})

test('/jobs opens with the adapter durable history and filters a fork parent owner', async () => {
  const query = {
    observeSession: async (id: string) => ({
      source: 'live' as const,
      header: { id },
      inheritedEventCount: 0,
      events: [
        event(
          'job/registered',
          { jobId: 'bash-old', owner: id, kind: 'bash', label: 'old build', startedAt: 1_000 },
          { seq: 1 },
        ),
        event(
          'job/settled',
          {
            jobId: 'bash-old',
            owner: id,
            kind: 'bash',
            label: 'old build',
            startedAt: 1_000,
            finishedAt: 2_000,
            status: 'completed',
            cause: 'producer',
            producerReported: true,
          },
          { seq: 2 },
        ),
        event(
          'job/registered',
          {
            jobId: 'bash-parent',
            owner: 'parent',
            kind: 'bash',
            label: 'parent work',
            startedAt: 3_000,
          },
          { seq: 3 },
        ),
      ],
      cursor: 3,
      retain() {
        return this
      },
      [Symbol.dispose]: () => {},
    }),
    readSession: async () => {
      throw new Error('unused')
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
  const { app, tui, terminal, registry } = makeApp({ query, jobs: fakeJobs() })

  await app.start()
  await startLive(terminal, registry)
  terminal.input('/jobs')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  const rendered = screen(tui)
  assert.match(rendered, /bash-old\s+·\s+completed\s+·\s+old build/u)
  assert.doesNotMatch(rendered, /bash-parent/u, 'fork-inherited parent jobs stay hidden')
  assert.doesNotMatch(rendered, /jobs\(/, 'a completed history row does not light the dock')
  terminal.input('\u001b')
  await settle()
  await app.dispose()
})

test('a running job parks its session and a settled one lets the switch dispose it', async () => {
  const jobs = fakeJobs()
  const { app, tui, terminal, registry, runtime } = makeApp({ jobs })
  const switchTo = (id?: string): Promise<void> =>
    (app as unknown as { switchSession(id?: string): Promise<void> }).switchSession(id)
  await app.start()
  await startLive(terminal, registry)
  const first = registry.agent?.id
  assert.ok(first !== undefined)
  jobs.items = [{ id: 'j1', label: 'long run', status: 'running', owner: first }]
  jobs.emit(first, 'registered')
  await settle()
  tui.renderNow(true)
  assert.match(screen(tui), /jobs\(●:1\)/)

  await switchTo()
  const second = registry.agent?.id
  assert.equal(
    (runtime as unknown as { parked: Map<string, unknown> }).parked.has(first),
    true,
    'the old handle is parked',
  )
  assert.equal(
    (app as unknown as { adapter?: { sessionId: string } }).adapter?.sessionId,
    second,
    'the new session is current',
  )
  assert.ok(second !== undefined && second !== first)
  assert.equal(registry.disposed.includes(first), false, 'a live job keeps the old session alive')

  await switchTo(first)
  assert.equal(
    (runtime as unknown as { handle?: { agent: { id: string } } }).handle?.agent.id,
    first,
    'runtime bound the parked session',
  )
  await settle()
  assert.equal(
    (app as unknown as { adapter?: { sessionId: string } }).adapter?.sessionId,
    first,
    'the returned session is current',
  )
  tui.renderNow(true)
  assert.equal(registry.resumed.includes(first), false, 'returning does not resume a parked session')
  assert.match(screen(tui), /jobs\(●:1\)/, 'the running job is still counted')

  jobs.items = [{ id: 'j1', label: 'long run', status: 'completed', owner: first }]
  jobs.emit(first, 'settled')
  await settle()
  tui.renderNow(true)
  assert.match(screen(tui), /jobs\(●:1\)/, 'the completed job stays visible while the session lives')

  await switchTo()
  await settle()
  assert.equal(registry.disposed.includes(first), true, 'a settled session is disposed on switch')
  await app.dispose()
})

test('a running subagent parks its parent and is not drained', async () => {
  const subagents = fakeSubagents([{ kind: 'child', id: 'child', activity: 'running' }])
  const { app, tui, terminal, registry, runtime } = makeApp({ subagents })
  await app.start()
  await startLive(terminal, registry)
  const first = registry.agent?.id
  assert.ok(first !== undefined)

  await switchSession(app)
  const second = registry.agent?.id
  assert.ok(second !== undefined && second !== first)
  assert.equal(
    (runtime as unknown as { parked: Map<string, unknown> }).parked.has(first),
    true,
    'the running child keeps the parent parked',
  )
  assert.equal(registry.disposed.includes(first), false)
  assert.deepEqual(subagents.drained, [], 'a parked parent is not drained')

  await switchSession(app, first)
  await settle()
  tui.renderNow(true)
  assert.match(screen(tui), /subagents\(●:1\)/, 'the child is still live after returning')
  await app.dispose()
})

test('a settled subagent is drained before the idle parent is disposed', async () => {
  const subagents = fakeSubagents([{ kind: 'child', id: 'child', activity: 'inactive' }])
  const { app, terminal, registry } = makeApp({ subagents })
  let disposedAtDrain: number | undefined
  subagents.drainDescendants = async (parents) => {
    subagents.drained.push(parents.map((parent) => String(parent.id)))
    disposedAtDrain = registry.disposed.length
  }
  await app.start()
  await startLive(terminal, registry)
  const first = registry.agent?.id
  assert.ok(first !== undefined)

  await switchSession(app)
  assert.equal(registry.disposed.includes(first), true, 'the idle parent is disposed')
  assert.equal(disposedAtDrain, 0, 'the child tree stops before the parent handle')
  assert.deepEqual(subagents.drained, [[first]], 'the child tree stops first')
  await app.dispose()
})

test('a failed subagent drain does not block the switch', async () => {
  const subagents = fakeSubagents([{ kind: 'child', id: 'child', activity: 'inactive' }])
  subagents.drainDescendants = async (parents) => {
    subagents.drained.push(parents.map((parent) => String(parent.id)))
    throw new Error('drain failed')
  }
  const { app, terminal, registry } = makeApp({ subagents })
  await app.start()
  await startLive(terminal, registry)
  const first = registry.agent?.id
  assert.ok(first !== undefined)

  await switchSession(app)
  const second = registry.agent?.id
  assert.ok(second !== undefined && second !== first)
  assert.equal(
    (app as unknown as { adapter?: { sessionId: string } }).adapter?.sessionId,
    second,
    'the new session is current',
  )
  assert.equal(registry.disposed.includes(first), true, 'the old session is still released')
  assert.deepEqual(subagents.drained, [[first]])
  await app.dispose()
})

test('a failed dispose after draining rolls back the prepared session', async () => {
  const subagents = fakeSubagents([{ kind: 'child', id: 'child', activity: 'inactive' }])
  const { app, tui, terminal, registry } = makeApp({ subagents })
  await app.start()
  await startLive(terminal, registry)
  const first = registry.agent?.id
  assert.ok(first !== undefined)
  registry.failDisposeFor = first

  await switchSession(app)
  const prepared = registry.agent?.id
  assert.ok(prepared !== undefined && prepared !== first)
  assert.equal(
    (app as unknown as { adapter?: { sessionId: string } }).adapter?.sessionId,
    first,
    'the old session stays current',
  )
  assert.equal(registry.disposed.includes(prepared), true, 'the prepared session is rolled back')
  assert.equal(registry.disposed.includes(first), false, 'the failed handle is not recorded')
  assert.deepEqual(subagents.drained, [[first]])
  tui.renderNow(true)
  assert.match(screen(tui), /Could not resume session: dispose failed/u)

  registry.failDisposeFor = undefined
  await app.dispose()
})

test('foreground bash jobs never flash the dock and stay out of /jobs history', async () => {
  const jobs = fakeJobs()
  const { app, tui, terminal, registry } = makeApp({ jobs })
  await app.start()
  await startLive(terminal, registry)
  const agent = registry.agent
  assert.ok(agent !== undefined)
  const first = agent.id
  jobs.items = [
    { id: 'bash-fg', label: 'echo hi', status: 'running', owner: first },
    { id: 'bash-bg', label: 'sleep 60', status: 'running', owner: first },
  ]
  agent.emitSession(
    event('job/registered', {
      jobId: 'bash-fg',
      owner: first,
      kind: 'bash',
      label: 'echo hi',
      startedAt: 100,
      toolCall: { callId: 'call-fg', rootCallId: 'call-fg' },
    }),
  )
  agent.emitSession(
    event('job/registered', {
      jobId: 'bash-bg',
      owner: first,
      kind: 'bash',
      label: 'sleep 60',
      startedAt: 200,
      toolCall: { callId: 'call-bg', rootCallId: 'call-bg' },
    }),
  )
  jobs.emit(first, 'registered')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(tui), /jobs\(/, 'a foreground bash job does not flash the dock')

  agent.emitSession(toolResult('call-fg', 'hi'))
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(tui), /jobs\(/, 'the foreground result does not light the dock')

  agent.emitSession(toolResult('call-bg', 'started background job bash-bg'))
  await settle()
  tui.renderNow(true)
  assert.match(screen(tui), /jobs\(●:1\)/, 'the confirmed background job appears')

  terminal.input('/jobs')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  const rendered = screen(tui)
  assert.match(rendered, /bash-bg/u, 'background bash is in /bg history')
  assert.doesNotMatch(rendered, /bash-fg/u, 'foreground bash is not in /bg history')
  terminal.input('\u001b')
  await settle()
  await app.dispose()
})

test('a cold settled subagent is hidden from the dock', async () => {
  const subagents = fakeSubagents([{ kind: 'child', id: 'child', activity: 'inactive' }])
  const { app, tui, terminal, registry } = makeApp({ subagents })
  await app.start()
  await startLive(terminal, registry)
  tui.renderNow(true)
  assert.doesNotMatch(screen(tui), /subagents\(/, 'dock history is not shown after a cold start')
  await app.dispose()
})

test('missing subagent and job services hide their groups instead of faking zero', async () => {
  const { app, tui, terminal, registry, status } = makeApp()
  await app.start()
  await startLive(terminal, registry)
  status.observe('other', {})
  status.set('other', 'completed')
  await settle()
  tui.renderNow(true)
  const rendered = screen(tui)
  assert.match(rendered, /sessions\(●:1\)/)
  assert.doesNotMatch(rendered, /subagents\(/)
  assert.doesNotMatch(rendered, /jobs\(/)
})

test('a slow subagent read from the previous session cannot overwrite the new one', async () => {
  let releaseFirst: ((rows: readonly SubagentDescendantLike[]) => void) | undefined
  let firstSignal: AbortSignal | undefined
  let calls = 0
  const subagents: SubagentsLike = {
    listDescendants: async (_sessionId, signal) => {
      // The park probe carries no signal; keep the sequenced catalog reads for
      // the dock's own refresh.
      if (signal === undefined) return []
      calls += 1
      if (calls === 1) {
        firstSignal = signal
        return new Promise<readonly SubagentDescendantLike[]>((resolve) => {
          releaseFirst = resolve
        })
      }
      if (calls === 2) return []
      return [{ kind: 'child', id: 'fresh', activity: 'running' }]
    },
  }
  const { app, tui, terminal, registry, status } = makeApp({ subagents })

  await app.start()
  await startLive(terminal, registry)
  await sleep(20)
  assert.equal(calls, 1, 'the initial catalog read is in flight')

  terminal.input('/new')
  terminal.input('\r')
  await settle()
  assert.equal(firstSignal?.aborted, true, 'switching aborts the previous read')

  releaseFirst?.([{ kind: 'child', id: 'stale', activity: 'running' }])
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(tui), /subagents\(/, 'the stale session result is discarded')

  status.observe('other', {})
  status.set('other', 'completed')
  await sleep(250)
  tui.renderNow(true)
  assert.match(screen(tui), /subagents\(●:1\)/, 'the new session loads its own catalog')
})

test('dispose aborts an in-flight subagent read', async () => {
  let captured: AbortSignal | undefined
  const subagents: SubagentsLike = {
    listDescendants: async (_sessionId, signal) => {
      captured = signal
      return new Promise<readonly SubagentDescendantLike[]>(() => {})
    },
  }
  const { app, terminal, registry } = makeApp({ subagents })
  await app.start()
  await startLive(terminal, registry)
  await sleep(20)
  assert.ok(captured !== undefined)
  await app.dispose()
  assert.equal(captured?.aborted, true)
})

test('the dock groups stay width-bounded at 80x24 and 120x40', async () => {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    const jobs = fakeJobs()
    jobs.items = [
      { id: 'j1', status: 'completed', label: 'done' },
      { id: 'j2', status: 'running', label: 'running' },
    ]
    const { app, tui, terminal, registry, status } = makeApp({
      subagents: fakeSubagents([{ kind: 'child', id: 'child', activity: 'running' }]),
      jobs,
      columns,
      rows,
    })
    await app.start()
    await startLive(terminal, registry)
    status.observe('other', {})
    status.set('other', 'completed')
    await sleep(250)
    tui.renderNow(true)
    const dock = stripTerminalSequences(tui.getScreenLines().join('\n'))
      .split('\n')
      .find((line) => line.includes('sessions('))
    assert.ok(dock !== undefined, `${columns}x${rows} shows the session group`)
    assert.ok(visibleWidth(dock) <= columns)
    await app.dispose()
  }
})
