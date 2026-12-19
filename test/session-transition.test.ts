import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/dsh/runtime.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/ui/app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { resetFixtureSeq, userMessage } from './fixtures/events.js'

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

class Registry implements AgentRegistryLike {
  readonly agents = new Map<string, FakeAgent>()
  readonly disposed: string[] = []
  readonly resumed: string[] = []
  current: FakeAgent | undefined
  gate: Promise<void> | undefined
  gateTarget: string | undefined

  private make(id: string): FakeAgent {
    const existing = this.agents.get(id)
    if (existing !== undefined) return existing
    const agent = new FakeAgent(id)
    this.agents.set(id, agent)
    return agent
  }

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    const id = String(options.sessionId)
    const agent = this.make(id)
    this.current = agent
    await options.setup?.(agent.ctx as never, agent.asAgent())
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(id)
      },
    }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    const id = String(options.resumeSessionId)
    this.resumed.push(id)
    if (this.gate !== undefined && (this.gateTarget === undefined || this.gateTarget === id)) {
      const gate = this.gate
      this.gate = undefined
      await gate
    }
    const agent = this.make(id)
    this.current = agent
    await options.setup?.(agent.ctx as never, agent.asAgent())
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(id)
      },
    }
  }

  get(id: string): Agent | undefined {
    return this.agents.get(id)?.asAgent()
  }
}

function queryFor(oldId: () => string | undefined): SessionQueryEngine {
  return {
    observeSession: async (id: string) => {
      const events =
        id === 'session-b'
          ? [{ ...userMessage('new marker'), seq: 1 }]
          : oldId() === id
            ? [{ ...userMessage('old marker'), seq: 1 }]
            : []
      return {
        source: 'live',
        header: { id },
        inheritedEventCount: 0,
        events,
        cursor: events.at(-1)?.seq ?? -1,
        retain() {
          return this
        },
        [Symbol.dispose]: () => {},
      }
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
}

async function harness(): Promise<{
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: Registry
  runtime: DshRuntime
  screen: () => string
}> {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 100
  terminal.rows = 30
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: queryFor(() => registry.current?.id),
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
  await app.start()
  await tick()
  tui.renderNow(true)
  return {
    app,
    tui,
    terminal,
    registry,
    runtime,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
  }
}

test('a switch keeps the old screen while preparing and paints the new session only once on commit', async () => {
  const h = await harness()
  assert.match(h.screen(), /old marker/u)
  const gate = deferred()
  h.registry.gate = gate.promise
  h.registry.gateTarget = 'session-b'
  let commits = 0
  const originalCommit = h.runtime.commit.bind(h.runtime)
  h.runtime.commit = async (...args) => {
    commits += 1
    return originalCommit(...args)
  }

  const switching = h.app.switchSession('session-b')
  await tick()
  assert.equal(h.app.sessionPhase, 'preparing')
  assert.equal(h.app.sessionBusy, true)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old marker/u, 'the old page stays visible before commit')
  assert.doesNotMatch(h.screen(), /new marker/u, 'no intermediate frame of the new session')

  gate.resolve()
  await switching
  await tick()
  h.tui.renderNow(true)
  assert.equal(commits, 1)
  assert.equal(h.app.sessionPhase, 'stable')
  assert.equal(h.app.sessionBusy, false)
  assert.match(h.screen(), /new marker/u)
  assert.doesNotMatch(h.screen(), /old marker/u)
  await h.app.quit(0)
})

test('a failed commit rolls the candidate back and keeps the old session visible', async () => {
  const h = await harness()
  const originalCommit = h.runtime.commit.bind(h.runtime)
  h.runtime.commit = async () => {
    throw new Error('commit failed')
  }
  await h.app.switchSession('session-b')
  await tick()
  h.tui.renderNow(true)
  assert.equal(h.app.sessionPhase, 'stable')
  assert.equal(h.registry.disposed.includes('session-b'), true)
  assert.match(h.screen(), /old marker/u)
  assert.doesNotMatch(h.screen(), /new marker/u)
  assert.match(h.screen(), /Could not resume session: commit failed/u)
  h.runtime.commit = originalCommit
  await h.app.quit(0)
})

test('quit during a pending switch does not block and the late handle is rolled back', async () => {
  const h = await harness()
  const gate = deferred()
  h.registry.gate = gate.promise
  h.registry.gateTarget = 'session-b'
  const switching = h.app.switchSession('session-b')
  await tick()
  assert.equal(h.app.sessionPhase, 'preparing')

  await h.app.quit(0)
  assert.equal(h.registry.disposed.includes('session-b'), false, 'the pending create was not awaited')
  gate.resolve()
  await switching
  await tick(10)
  assert.equal(h.registry.disposed.includes('session-b'), true, 'the late handle is disposed during rollback')
  assert.equal(h.app.sessionPhase, 'stable')
})

test('a session switch cancels an open dock modal without deadlock', async () => {
  const h = await harness()
  h.terminal.input('/tree')
  h.terminal.input('\r')
  await tick()
  h.tui.renderNow(true)
  assert.match(h.screen(), /Session tree/u)

  await h.app.switchSession('session-b')
  await tick()
  h.tui.renderNow(true)
  assert.equal(h.app.sessionPhase, 'stable')
  assert.doesNotMatch(h.screen(), /Session tree/u)
  assert.match(h.screen(), /new marker/u)
  await h.app.quit(0)
})

test('an empty undo/switch after a rollback can start a fresh transition with stable phase', async () => {
  const h = await harness()
  const originalCommit = h.runtime.commit.bind(h.runtime)
  h.runtime.commit = async () => {
    throw new Error('first fails')
  }
  await h.app.switchSession('session-b')
  assert.equal(h.app.sessionPhase, 'stable')
  h.runtime.commit = originalCommit
  await h.app.switchSession('session-b')
  assert.equal(h.app.sessionPhase, 'stable')
  h.tui.renderNow(true)
  assert.match(h.screen(), /new marker/u)
  await h.app.quit(0)
})
