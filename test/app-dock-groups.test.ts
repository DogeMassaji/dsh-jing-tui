import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type {
  SubagentDescendantLike,
  SubagentsLike,
} from '../src/dsh/services.js'
import { DshRuntime, type AgentRegistryLike } from '../src/dsh/runtime.js'
import { SessionStatusStore } from '../src/dsh/session-status.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { App } from '../src/ui/app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function settle(): Promise<void> {
  for (let step = 0; step < 8; step += 1) await tick()
}

class SwitchRegistry implements AgentRegistryLike {
  agent: FakeAgent | undefined

  async create(options?: { sessionId?: unknown }): Promise<AgentHandle> {
    const id = options?.sessionId === undefined ? 'session-test' : String(options.sessionId)
    const agent = new FakeAgent(id)
    this.agent = agent
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(options?: { resumeSessionId?: unknown }): Promise<AgentHandle> {
    return this.create(options?.resumeSessionId === undefined ? undefined : { sessionId: options.resumeSessionId })
  }

  get(id?: unknown): Agent | undefined {
    if (this.agent === undefined) return undefined
    if (id !== undefined && String(this.agent.id) !== String(id)) return undefined
    return this.agent.asAgent()
  }
}

function fakeQuery(): SessionQueryEngine {
  return {
    observeSession: async (id: string) => ({
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events: [],
      cursor: -1,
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
}

function fakeSubagents(rows: readonly SubagentDescendantLike[] = []): FakeSubagents {
  const service: FakeSubagents = {
    rows,
    calls: [],
    listDescendants: async (sessionId, signal) => {
      service.calls.push({ sessionId, ...(signal === undefined ? {} : { signal }) })
      return service.rows
    },
  }
  return service
}

interface FakeTeams {
  tasks: Array<{ id: string; status: string; subject: string }>
  calls: number
}

function fakeTeams(): FakeTeams & { listTasks(): FakeTeams['tasks'] } {
  const service = {
    tasks: [] as FakeTeams['tasks'],
    calls: 0,
    listTasks: () => {
      service.calls += 1
      return service.tasks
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

function makeApp(options: {
  subagents?: SubagentsLike
  agentTeams?: { listTasks(): FakeTeams['tasks'] }
  columns?: number
  rows?: number
} = {}): {
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: SwitchRegistry
  status: SessionStatusStore
} {
  const terminal = new FakeTerminal()
  terminal.columns = options.columns ?? 120
  terminal.rows = options.rows ?? 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new SwitchRegistry()
  const status = new SessionStatusStore()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    sessionStatus: status,
    ...(options.subagents === undefined ? {} : { subagents: options.subagents }),
    ...(options.agentTeams === undefined ? {} : { agentTeams: options.agentTeams }),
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
  return { app, tui, terminal, registry, status }
}

test('dock groups follow live status, subagent and Team task transitions', async () => {
  const subagents = fakeSubagents([
    { kind: 'child', id: 'child-running', activity: 'running' },
    { kind: 'child', id: 'child-done', activity: 'inactive' },
    { kind: 'child', id: 'child-unknown', activity: 'inactive' },
    { kind: 'diagnostic', id: 'broken', reason: 'unreadable' },
  ])
  const teams = fakeTeams()
  teams.tasks = [
    { id: 't1', status: 'completed', subject: 'done' },
    { id: 't2', status: 'pending', subject: 'queued' },
  ]
  const { app, tui, terminal, registry, status } = makeApp({
    subagents,
    agentTeams: teams,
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
  assert.match(rendered, /sessions\(1:●1\)/, 'the current session is not counted')
  assert.match(rendered, /subagents\(2:●1\|●1\)/, 'unknown inactive children stay in the denominator')
  assert.match(rendered, /tasks\(2:●1\|●1\)/, 'pending shares the yellow bucket')
  assert.ok(teams.calls >= 1)

  status.observe('other-2', {})
  teams.tasks = [
    { id: 't1', status: 'completed', subject: 'done' },
    { id: 't2', status: 'in_progress', subject: 'working' },
    { id: 't3', status: 'failed', subject: 'broken' },
  ]
  status.set('other-2', 'running')
  await settle()
  tui.renderNow(true)
  assert.match(screen(tui), /sessions\(2:●1\|●1\)/)
  assert.match(screen(tui), /tasks\(3:●1\|●1\|●1\)/, 'tasks refresh with session transitions')
})

test('missing subagent and Team services hide their groups instead of faking zero', async () => {
  const { app, tui, terminal, registry, status } = makeApp()
  await app.start()
  await startLive(terminal, registry)
  status.observe('other', {})
  status.set('other', 'completed')
  await settle()
  tui.renderNow(true)
  const rendered = screen(tui)
  assert.match(rendered, /sessions\(1:●1\)/)
  assert.doesNotMatch(rendered, /subagents\(/)
  assert.doesNotMatch(rendered, /tasks\(/)
})

test('a slow subagent read from the previous session cannot overwrite the new one', async () => {
  let releaseFirst: ((rows: readonly SubagentDescendantLike[]) => void) | undefined
  let firstSignal: AbortSignal | undefined
  let calls = 0
  const subagents: SubagentsLike = {
    listDescendants: async (_sessionId, signal) => {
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
  assert.match(screen(tui), /subagents\(1:●1\)/, 'the new session loads its own catalog')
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
  for (const [columns, rows] of [[80, 24], [120, 40]] as const) {
    const teams = fakeTeams()
    teams.tasks = [
      { id: 't1', status: 'completed', subject: 'done' },
      { id: 't2', status: 'pending', subject: 'queued' },
    ]
    const { app, tui, terminal, registry, status } = makeApp({
      subagents: fakeSubagents([{ kind: 'child', id: 'child', activity: 'running' }]),
      agentTeams: teams,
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
