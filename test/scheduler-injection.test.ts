import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeScheduler } from './fake-scheduler.js'
import { FakeTerminal } from './fake-terminal.js'
import { turnEnd, turnStart } from './fixtures/events.js'

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

class Registry implements AgentRegistryLike {
  agent: FakeAgent | undefined

  async create(): Promise<AgentHandle> {
    const agent = new FakeAgent()
    this.agent = agent
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(): Promise<AgentHandle> {
    return this.create()
  }

  get(id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return this.agent !== undefined && String(this.agent.id) === String(id) ? this.agent.asAgent() : undefined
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
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
}

test('App timers follow the injected scheduler and all stop on dispose', async () => {
  const scheduler = new FakeScheduler(1_000)
  const terminal = new FakeTerminal()
  terminal.columns = 100
  terminal.rows = 30
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    scheduler,
    startupHintMs: 2_000,
  })
  await app.start()
  assert.deepEqual(scheduler.delays, [2_000])
  assert.equal(scheduler.activeCount, 1)
  scheduler.advance(2_000)
  assert.equal(scheduler.activeCount, 0, 'the startup hint timer fires and clears')

  const agent = registry.agent
  assert.ok(agent !== undefined)
  await tick()
  let renders = 0
  tui.requestRender = () => {
    renders += 1
    tui.renderNow()
  }
  agent.emitStatus('running')
  agent.emitSession(turnStart(2_000))
  await tick()
  const delays = scheduler.delays
  assert.ok(delays.includes(80), 'spinner interval is managed by the scheduler')
  assert.ok(delays.includes(1_000), 'status interval is managed by the scheduler')
  const before = renders
  scheduler.advance(80)
  assert.ok(renders > before, 'spinner repaint is driven by the fake scheduler')

  agent.emitSession(turnEnd('completed', 2_500))
  agent.emitStatus('idle')
  await tick()
  const idleDelays = scheduler.delays
  assert.equal(idleDelays.includes(80), false, 'no spinner timer remains while idle')
  assert.equal(idleDelays.includes(1_000), false, 'no status timer remains while idle')
  await app.dispose()
  const settled = renders
  assert.equal(scheduler.activeCount, 0, 'dispose cancels every app timer')
  scheduler.advance(5_000)
  assert.equal(renders, settled, 'no callback runs after dispose')
})
