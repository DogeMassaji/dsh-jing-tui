import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { type Terminal, TuiAltScreen } from '@earendil-works/pi-tui'
import type { AgentRegistryLike } from '../src/adapters/dsh/session-host.js'
import { type LifecycleDeps, Lifecycle } from '../src/plugin/lifecycle.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

class Registry implements AgentRegistryLike {
  readonly created: string[] = []
  readonly disposed: string[] = []
  readonly resumes: string[] = []
  pending: (() => void) | undefined
  defer = false

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    if (this.defer) {
      await new Promise<void>((resolve) => {
        this.pending = resolve
      })
    }
    const agent = new FakeAgent(String(options.sessionId))
    const handle: AgentHandle = {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(agent.id)
      },
    }
    this.created.push(agent.id)
    return handle
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.resumeSessionId))
    this.resumes.push(String(options.resumeSessionId))
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(agent.id)
      },
    }
  }

  get(_id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return undefined
  }
}

interface SpyTui {
  tui: TuiAltScreen
  starts: number
  stops: number
}

function setup(deps: Partial<LifecycleDeps> = {}): {
  ctx: Context
  registry: Registry
  terminal: FakeTerminal
  tuis: SpyTui[]
  lifecycleDeps: LifecycleDeps
  restore: () => void
} {
  const dir = mkdtempSync(join(tmpdir(), 'jing-lifecycle-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const ctx = new Context()
  const registry = new Registry()
  const terminal = new FakeTerminal()
  terminal.columns = 100
  terminal.rows = 30
  const tuis: SpyTui[] = []
  const lifecycleDeps: LifecycleDeps = {
    isTTY: () => true,
    env: { DSH_HOME: dir },
    createTerminal: () => terminal as unknown as Terminal,
    createTui: (t) => {
      const tui = new TuiAltScreen(t, false, undefined, { mouse: false })
      const spy: SpyTui = { tui, starts: 0, stops: 0 }
      const start = tui.start.bind(tui)
      const stop = tui.stop.bind(tui)
      tui.start = ((...args: Parameters<TuiAltScreen['start']>) => {
        spy.starts += 1
        return start(...args)
      }) as TuiAltScreen['start']
      tui.stop = ((...args: Parameters<TuiAltScreen['stop']>) => {
        spy.stops += 1
        return stop(...args)
      }) as TuiAltScreen['stop']
      tuis.push(spy)
      return tui
    },
    ...deps,
  }
  return {
    ctx,
    registry,
    terminal,
    tuis,
    lifecycleDeps,
    restore: () => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function provideServices(ctx: Context, registry: AgentRegistryLike): void {
  ctx.provide('agents', registry)
  ctx.provide('agentLoop', {})
}

test('cold start mounts the shell before waiting and opens a session once services arrive', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const starting = lifecycle.start()
    await tick(20)
    assert.equal(h.tuis[0]?.starts, 1, 'the shell is painted while core services are still missing')
    assert.equal(h.registry.created.length, 0)
    assert.notEqual(process.stderr.write, originalWrite, 'stderr is redirected during fullscreen ownership')

    provideServices(h.ctx, h.registry)
    await starting
    assert.equal(h.registry.created.length, 1, 'the initial session opens after the services arrive')
    await lifecycle.dispose()
    assert.equal(process.stderr.write, originalWrite, 'dispose restores the original stderr')
  } finally {
    h.restore()
  }
})

test('warm start reads services through ctx.get without an extra inject declaration', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    await h.ctx.plugin({
      apply(provider) {
        provider.provide('agents', h.registry)
        provider.provide('agentLoop', {})
      },
    })
    let lifecycle: Lifecycle | undefined
    const fiber = h.ctx.plugin({
      apply(pluginCtx) {
        lifecycle = new Lifecycle(pluginCtx as Context, {}, h.lifecycleDeps)
      },
    })
    await fiber
    assert.ok(lifecycle !== undefined)
    await lifecycle.start()
    assert.equal(h.registry.created.length, 1)
    await lifecycle.dispose()
    await fiber.dispose()
    assert.equal(process.stderr.write, originalWrite)
  } finally {
    h.restore()
  }
})

test('dispose while waiting aborts the wait and never begins a session', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const starting = lifecycle.start()
    await tick(20)
    assert.equal(h.tuis[0]?.starts, 1)

    const p1 = lifecycle.dispose()
    const p2 = lifecycle.dispose()
    assert.equal(p1, p2, 'concurrent dispose calls share one promise')
    await p1
    provideServices(h.ctx, h.registry)
    await starting
    await tick(20)
    assert.equal(h.registry.created.length, 0, 'a disposed generation never opens a session')
    assert.equal(process.stderr.write, originalWrite)
  } finally {
    h.restore()
  }
})

test('dispose during begin cleans up the pending handle and never commits the session', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    provideServices(h.ctx, h.registry)
    h.registry.defer = true
    const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const starting = lifecycle.start().catch(() => {})
    await tick(50)
    assert.equal(typeof h.registry.pending, 'function', 'begin reached agents.create')
    await lifecycle.dispose()
    h.registry.pending?.()
    await starting
    await tick(20)
    assert.equal(h.registry.created.length, 1)
    assert.deepEqual(h.registry.disposed, h.registry.created, 'the created handle is rolled back')
    assert.equal(process.stderr.write, originalWrite)
  } finally {
    h.restore()
  }
})

test('dispose then start again gives the new generation fresh resources', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    provideServices(h.ctx, h.registry)
    const first = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    await first.start()
    assert.equal(h.registry.created.length, 1)
    await first.dispose()
    assert.equal(process.stderr.write, originalWrite)

    const second = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    await second.start()
    assert.equal(h.registry.created.length, 2)
    assert.equal(h.tuis[1]?.starts, 1)
    assert.equal(second.generation > first.generation, true)
    await second.dispose()
    assert.equal(process.stderr.write, originalWrite)
    assert.equal(h.tuis[0]?.stops, 1)
    assert.equal(h.tuis[1]?.stops, 1)
  } finally {
    h.restore()
  }
})

test('an old generation cannot begin or restore the new generation stderr and terminal', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    const first = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const firstStart = first.start().catch(() => {})
    await tick(20)
    assert.equal(h.tuis[0]?.starts, 1)
    const firstWrapper = process.stderr.write
    assert.notEqual(firstWrapper, originalWrite)

    const second = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const secondStart = second.start()
    await tick(10)
    const secondWrapper = process.stderr.write
    assert.notEqual(secondWrapper, originalWrite)
    assert.notEqual(secondWrapper, firstWrapper, 'the new generation installs its own wrapper')
    assert.equal(h.tuis[0]?.stops, 1, 'the superseded generation restores its terminal before the new one starts')

    provideServices(h.ctx, h.registry)
    await secondStart
    assert.equal(h.registry.created.length, 1, 'only the current generation opens a session')

    await first.dispose()
    assert.equal(process.stderr.write, secondWrapper, 'the old generation cannot restore stderr')
    assert.equal(h.tuis[0]?.stops, 1, 'the old generation cannot stop the new terminal')

    await firstStart
    await second.dispose()
    assert.equal(process.stderr.write, originalWrite)
    assert.equal(h.tuis[1]?.stops, 1)
  } finally {
    h.restore()
  }
})

test('repeated activations clean up event listeners without warning', async () => {
  const h = setup()
  const warnings: Error[] = []
  const onWarning = (warning: Error): void => {
    if (warning.name === 'MaxListenersExceededWarning') warnings.push(warning)
  }
  process.on('warning', onWarning)
  try {
    provideServices(h.ctx, h.registry)
    for (let index = 0; index < 12; index += 1) {
      const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
      await lifecycle.start()
      await lifecycle.dispose()
    }
    assert.deepEqual(warnings, [])
    assert.equal(h.registry.created.length, 12)
  } finally {
    process.off('warning', onWarning)
    h.restore()
  }
})

test('startup timeout cleans up, restores terminal/stderr and writes the missing list to original stderr', async () => {
  const h = setup()
  let now = 0
  const deps: LifecycleDeps = { ...h.lifecycleDeps, now: () => now }
  const originalWrite = process.stderr.write
  const exitCodes: number[] = []
  let captured = ''
  const captureWrite = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stderr.write
  ;(h.ctx as unknown as { appExit?: (code: number) => void }).appExit = (code) => exitCodes.push(code)
  process.stderr.write = captureWrite
  try {
    const lifecycle = new Lifecycle(h.ctx, {}, deps)
    now = 20_000 // the single deadline (10s) expires after the shell painted
    await lifecycle.start()
    assert.equal(h.tuis[0]?.starts, 1, 'the shell mounted before the timeout')
    assert.equal(h.tuis[0]?.stops, 1, 'the failed generation restores the terminal')
    assert.equal(process.stderr.write, captureWrite, 'the failed generation restores the original stderr')
    assert.deepEqual(exitCodes, [1])
    assert.match(captured, /requires these DSH services: agents, agentLoop/u)
  } finally {
    process.stderr.write = originalWrite
    h.restore()
  }
})

test('fail concurrent with an in-progress dispose never writes an exit error', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  const exitCodes: number[] = []
  let captured = ''
  const captureWrite = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stderr.write
  ;(h.ctx as unknown as { appExit?: (code: number) => void }).appExit = (code) => exitCodes.push(code)
  process.stderr.write = captureWrite
  try {
    const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const starting = lifecycle.start()
    await tick(20)
    const disposing = lifecycle.dispose()
    const failing = lifecycle.fail(new Error('concurrent failure'))
    await Promise.all([disposing, failing, starting])
    await tick(10)
    assert.deepEqual(exitCodes, [])
    assert.equal(captured, '')
    assert.equal(process.stderr.write, captureWrite)
  } finally {
    process.stderr.write = originalWrite
    h.restore()
  }
})

test('a superseding activation waits for the old generation cleanup before creating a session', async () => {
  const h = setup()
  const order: string[] = []
  let releaseDispose!: () => void
  const disposeGate = new Promise<void>((resolve) => {
    releaseDispose = resolve
  })
  const registry: AgentRegistryLike = {
    create: async (options) => {
      order.push('create')
      const agent = new FakeAgent(String(options.sessionId))
      return {
        agent: agent.asAgent(),
        dispose: async () => {
          order.push('dispose-start')
          await disposeGate
          order.push('dispose-end')
        },
      }
    },
    resume: async () => {
      throw new Error('unexpected resume')
    },
    get: () => undefined,
  }
  try {
    provideServices(h.ctx, registry)
    const first = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    await first.start()
    const second = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const starting = second.start()
    await tick(20)
    assert.deepEqual(order, ['create', 'dispose-start'], 'the new activation waits for old disposal')
    releaseDispose()
    await starting
    assert.deepEqual(order, ['create', 'dispose-start', 'dispose-end', 'create'])
    await second.dispose()
  } finally {
    releaseDispose()
    h.restore()
  }
})
