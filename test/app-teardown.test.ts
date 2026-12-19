import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/dsh/runtime.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/ui/app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeScheduler } from './fake-scheduler.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { turnEnd, turnStart, userMessage } from './fixtures/events.js'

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
    readSession: async () => {
      throw new Error('unused')
    },
    inspectSession: async () => undefined,
  } as unknown as SessionQueryEngine
}

interface HarnessOptions {
  onExit?: (code: number) => void
  releaseTerminal?: () => void
  reclaim?: (sessionId: string) => Promise<{ status: 'removed' | 'kept' | 'failed'; reason?: string }>
  scheduler?: FakeScheduler
}

async function harness(options: HarnessOptions = {}): Promise<{
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  runtime: DshRuntime
  registry: Registry
}> {
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime(
    { agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' },
    options.reclaim === undefined ? {} : { reclaim: options.reclaim },
  )
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: options.onExit ?? (() => {}),
    ...(options.releaseTerminal === undefined ? {} : { releaseTerminal: options.releaseTerminal }),
    ...(options.scheduler === undefined ? {} : { scheduler: options.scheduler }),
    startupHintMs: 0,
  })
  await app.start()
  return { app, tui, terminal, runtime, registry }
}

test('quit and dispose share one shutdown and report exit once', async () => {
  const calls: string[] = []
  const h = await harness({
    onExit: (code) => calls.push(`exit:${code}`),
    releaseTerminal: () => calls.push('release'),
  })
  let disposeCalls = 0
  const originalDispose = h.runtime.dispose.bind(h.runtime)
  h.runtime.dispose = async () => {
    disposeCalls += 1
    await tick(10)
    await originalDispose()
  }

  await Promise.all([h.app.quit(0), h.app.quit(0), h.app.dispose(), h.app.quit(3)])

  assert.equal(disposeCalls, 1)
  assert.deepEqual(calls, ['release', 'exit:0'])
  await h.app.quit(0)
  await h.app.dispose()
  assert.deepEqual(calls, ['release', 'exit:0'])
})

test('dispose stops the spinner timer and never schedules repaints after teardown', async () => {
  const scheduler = new FakeScheduler(0)
  const h = await harness({ releaseTerminal: () => {}, scheduler })
  const agent = h.registry.agent
  assert.ok(agent !== undefined)
  await tick()
  let renders = 0
  h.tui.requestRender = () => {
    renders += 1
  }
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()
  const active = renders
  scheduler.advance(80)
  assert.ok(renders > active, 'the spinner is active while running')

  await h.app.dispose()
  const settled = renders
  scheduler.advance(240)
  assert.equal(renders, settled, 'no spinner repaint is scheduled after dispose')
  assert.equal(scheduler.activeCount, 0, 'all app timers are cancelled')
})

test('a session with transcript content skips the reclaim scan on quit', async () => {
  const reclaimed: string[] = []
  const h = await harness({
    reclaim: async (id) => {
      reclaimed.push(id)
      return { status: 'kept' }
    },
  })
  const agent = h.registry.agent
  assert.ok(agent !== undefined)

  agent.emitSession(userMessage('hello'))
  await tick()
  await h.app.quit(0)

  assert.deepEqual(reclaimed, [])
})

test('a failing runtime dispose still cancels modals, restores the terminal and exits', async () => {
  const calls: string[] = []
  const h = await harness({
    onExit: (code) => calls.push(`exit:${code}`),
    releaseTerminal: () => calls.push('release'),
  })
  const agent = h.registry.agent
  assert.ok(agent !== undefined)
  const approval = agent.emitApproval({
    agent: agent.asAgent(),
    toolName: 'bash',
    reason: 'run tests',
  } as never)
  await tick(10)
  h.runtime.dispose = async () => {
    throw new Error('runtime dispose failed')
  }

  await h.app.quit(0)

  assert.equal(await approval, 'cancelled')
  assert.deepEqual(calls, ['release', 'exit:0'])
})

test('dispose without quit releases the terminal without reporting exit', async () => {
  const calls: string[] = []
  const h = await harness({
    onExit: (code) => calls.push(`exit:${code}`),
    releaseTerminal: () => calls.push('release'),
  })
  const agent = h.registry.agent
  assert.ok(agent !== undefined)
  await h.app.dispose()
  assert.deepEqual(calls, ['release'])
})

test('agents emitting a turn end before teardown leave no status timer behind', async () => {
  const calls: string[] = []
  const h = await harness({
    releaseTerminal: () => calls.push('release'),
    onExit: (code) => calls.push(`exit:${code}`),
  })
  const agent = h.registry.agent
  assert.ok(agent !== undefined)
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()
  agent.emitSession(turnEnd('completed', 2_000))
  agent.emitStatus('idle')
  await tick()
  await h.app.dispose()
  await h.app.dispose()
  await h.app.quit(0)
  assert.deepEqual(calls, ['release'])
})

test('refreshTranscript after teardown does not schedule repaints', async () => {
  const h = await harness({ releaseTerminal: () => {} })
  let renders = 0
  h.tui.requestRender = () => {
    renders += 1
  }
  await h.app.dispose()
  const after = renders
  ;(h.app as unknown as { refreshTranscript(): void }).refreshTranscript()
  assert.equal(renders, after)
})
