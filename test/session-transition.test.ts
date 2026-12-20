import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { event, resetFixtureSeq, userMessage } from './fixtures/events.js'

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function messages(prefix: string, count = 1): SessionEvent[] {
  resetFixtureSeq()
  return Array.from({ length: count }, (_, index) => userMessage(count === 1 ? prefix : `${prefix} ${index}`))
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

function queryFor(
  oldId: () => string | undefined,
  oldEvents: readonly SessionEvent[],
  targetEvents: readonly SessionEvent[],
): SessionQueryEngine {
  return {
    observeSession: async (id: string) => {
      const events = id === 'session-b' ? targetEvents : oldId() === id ? oldEvents : []
      return {
        source: 'live',
        header: { id },
        inheritedEventCount: 0,
        events: [...events],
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

async function harness(options: { oldEvents?: SessionEvent[]; targetEvents?: SessionEvent[] } = {}): Promise<{
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: Registry
  runtime: DshRuntime
  oldId: string
  exits: () => number
  screen: () => string
}> {
  resetFixtureSeq()
  const oldEvents = options.oldEvents ?? messages('old marker')
  const targetEvents = options.targetEvents ?? messages('new marker')
  const terminal = new FakeTerminal()
  terminal.columns = 100
  terminal.rows = 30
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: queryFor(() => registry.current?.id, oldEvents, targetEvents),
    cwd: '/tmp/project',
  })
  let exitCount = 0
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {
      exitCount += 1
    },
    startupHintMs: 0,
  })
  await app.start()
  const oldId = registry.current?.id
  assert.ok(oldId !== undefined)
  await tick()
  tui.renderNow(true)
  return {
    app,
    tui,
    terminal,
    registry,
    runtime,
    oldId,
    exits: () => exitCount,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
  }
}

test('a switch keeps the old screen, scroll, status and no intermediate frame while preparing', async () => {
  const h = await harness({
    oldEvents: messages('old line', 80),
    targetEvents: messages('target line', 40),
  })
  const oldAgent = h.registry.agents.get(h.oldId)
  assert.ok(oldAgent !== undefined)
  oldAgent.emitSession(event('model/selection', { model: 'old-model' }, { seq: 81, time: 2_000 }))
  oldAgent.status = 'running'
  oldAgent.emitStatus('running')
  h.tui.renderNow(true)
  const resetsBefore = h.app.transcriptResetCount
  h.app.scrollTranscriptBy(-12)
  const anchored = h.app.transcriptScrollTop
  assert.ok(anchored > 0)
  assert.equal(h.app.transcriptFollowingEnd, false)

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
  assert.equal(h.app.transcriptScrollTop, anchored, 'old viewport stays put while preparing')
  assert.equal(h.app.transcriptFollowingEnd, false)
  assert.equal(h.app.transcriptResetCount, resetsBefore, 'no reset before commit')
  assert.equal(h.app.isRunning(), true)
  h.tui.renderNow(true)
  const current = h.screen()
  assert.match(current, /old line/u)
  assert.match(current, /old-model/u)
  assert.doesNotMatch(current, /target line/u, 'no intermediate frame of the new session')
  assert.doesNotMatch(current, /fake-model/u)

  gate.resolve()
  await switching
  await tick()
  h.tui.renderNow(true)
  assert.equal(commits, 1)
  assert.equal(h.app.sessionPhase, 'stable')
  assert.equal(h.app.sessionBusy, false)
  assert.equal(h.app.transcriptResetCount, resetsBefore + 1, 'commit resets the view once')
  assert.equal(h.app.transcriptFollowingEnd, true, 'the final page opens at the latest content')
  assert.equal(h.app.isRunning(), false)
  assert.match(h.screen(), /target line 39/u)
  assert.match(h.screen(), /fake-model/u)
  assert.doesNotMatch(h.screen(), /old line/u)
  assert.doesNotMatch(h.screen(), /old-model/u)
  await h.app.quit(0)
})

test('a failed commit keeps the old screen, scroll and live pending row', async () => {
  const h = await harness({
    oldEvents: messages('old line', 60),
    targetEvents: messages('target line', 20),
  })
  const oldAgent = h.registry.agents.get(h.oldId)
  assert.ok(oldAgent !== undefined)
  h.app.scrollTranscriptBy(-20)
  const anchored = h.app.transcriptScrollTop
  assert.ok(anchored > 0)
  assert.equal(h.app.transcriptFollowingEnd, false)
  oldAgent.status = 'running'
  oldAgent.acceptInbox({
    id: 'pending-1',
    role: 'user',
    content: [{ type: 'text', text: 'old pending text' }],
    source: { kind: 'user' },
  } as never)
  const resetsBefore = h.app.transcriptResetCount
  const originalCommit = h.runtime.commit.bind(h.runtime)
  h.runtime.commit = async () => {
    throw new Error('commit failed')
  }
  const gate = deferred()
  h.registry.gate = gate.promise
  h.registry.gateTarget = 'session-b'
  const switching = h.app.switchSession('session-b')
  await tick()
  h.tui.renderNow(true)
  assert.equal(h.app.transcriptScrollTop, anchored, 'hydration never moves the old viewport')
  assert.equal(h.app.transcriptFollowingEnd, false)
  assert.equal(h.app.transcriptResetCount, resetsBefore)
  assert.doesNotMatch(h.screen(), /target line/u)
  assert.equal(h.app.isRunning(), true)

  gate.resolve()
  await switching
  await tick()
  h.tui.renderNow(true)
  assert.equal(h.app.sessionPhase, 'stable')
  assert.equal(h.app.transcriptResetCount, resetsBefore, 'failed commit never resets the view')
  assert.equal(h.app.transcriptScrollTop, anchored, 'failed commit keeps the old viewport position')
  assert.equal(h.app.transcriptFollowingEnd, false)
  assert.doesNotMatch(h.screen(), /target line/u)
  assert.match(h.screen(), /old line/u)
  assert.equal(h.app.currentSessionId, h.oldId)
  assert.equal(h.registry.disposed.includes('session-b'), true)

  h.app.scrollTranscriptTo(100_000)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old pending text/u, 'the old adapter pending row stayed live')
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

  await Promise.all([h.app.quit(0), h.app.quit(0)])
  assert.equal(h.exits(), 1, 'repeat exit reports once')
  assert.equal(h.registry.disposed.includes('session-b'), false, 'the pending create was not awaited')
  gate.resolve()
  await switching
  await tick(10)
  assert.equal(h.registry.disposed.includes('session-b'), true, 'the late handle is disposed during rollback')
  assert.equal(h.app.sessionPhase, 'stable')
})

test('quit right after runtime.commit releases the candidate without replacing the old view', async () => {
  const h = await harness({ oldEvents: messages('old line', 8) })
  const oldAgent = h.registry.agents.get(h.oldId)
  assert.ok(oldAgent !== undefined)
  oldAgent.status = 'running'
  oldAgent.acceptInbox({
    id: 'pending-1',
    role: 'user',
    content: [{ type: 'text', text: 'old pending text' }],
    source: { kind: 'user' },
  } as never)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old pending text/u)
  h.app.scrollTranscriptBy(-2)
  const anchored = h.app.transcriptScrollTop
  assert.equal(h.app.transcriptFollowingEnd, false)
  h.tui.renderNow(true)
  const resetsBefore = h.app.transcriptResetCount
  const originalCommit = h.runtime.commit.bind(h.runtime)
  let quitting: Promise<void> | undefined
  h.runtime.commit = async (...args) => {
    const result = await originalCommit(...args)
    assert.equal(h.app.pendingSubmissionCount, 1, 'commit alone keeps the old pending row')
    assert.equal(h.app.transcriptScrollTop, anchored)
    assert.equal(h.app.transcriptFollowingEnd, false)
    quitting = h.app.quit(0)
    return result
  }
  const switching = h.app.switchSession('session-b')
  await switching
  await quitting
  await tick()
  assert.equal(h.app.sessionPhase, 'stable')
  assert.equal(h.app.transcriptResetCount, resetsBefore, 'cancelled after commit never swaps the view')
  assert.equal(h.app.transcriptScrollTop, anchored, 'the old scroll position stays untouched')
  assert.equal(h.app.transcriptFollowingEnd, false)
  assert.equal(h.registry.disposed.includes('session-b'), true, 'the committed candidate is released')
  assert.equal(h.exits(), 1)
  const preserved = h.screen()
  assert.match(preserved, /old line/u)
  assert.doesNotMatch(preserved, /new marker/u)
})

test('concurrent switches are refused and repeated quit/dispose settle once', async () => {
  const h = await harness()
  const gate = deferred()
  h.registry.gate = gate.promise
  h.registry.gateTarget = 'session-b'
  let commits = 0
  const originalCommit = h.runtime.commit.bind(h.runtime)
  h.runtime.commit = async (...args) => {
    commits += 1
    return originalCommit(...args)
  }
  const first = h.app.switchSession('session-b')
  await tick()
  await h.app.switchSession('session-b')
  assert.equal(h.registry.resumed.length, 1, 'a second switch while busy is refused')
  assert.equal(commits, 0)
  gate.resolve()
  await first
  await tick()
  assert.equal(commits, 1)
  assert.equal(h.registry.resumed.length, 1)
  assert.equal(h.app.sessionPhase, 'stable')
  assert.equal(h.app.currentSessionId, 'session-b')

  await Promise.all([h.app.quit(0), h.app.quit(0), h.app.dispose()])
  assert.equal(h.exits(), 1)
  assert.equal(h.app.sessionPhase, 'stable')
  assert.equal(h.app.sessionBusy, false)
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
