import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { type Terminal, TuiAltScreen } from '@earendil-works/pi-tui'
import type { AgentRegistryLike } from '../src/dsh/runtime.js'
import { type LifecycleDeps, Lifecycle } from '../src/plugin.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

class Registry implements AgentRegistryLike {
  readonly created: string[] = []
  readonly disposed: string[] = []
  pending: (() => void) | undefined
  defer = false

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    if (this.defer) {
      await new Promise<void>((resolve) => {
        this.pending = resolve
      })
    }
    const agent = new FakeAgent(String(options.sessionId))
    this.created.push(agent.id)
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(agent.id)
      },
    }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    return this.create({ sessionId: options.resumeSessionId })
  }

  get(_id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return undefined
  }
}

function setup(deps: Partial<LifecycleDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jing-lifecycle-state-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const ctx = new Context()
  const registry = new Registry()
  const terminal = new FakeTerminal()
  terminal.columns = 100
  terminal.rows = 30
  const tuis: Array<{ starts: number; stops: number }> = []
  const lifecycleDeps: LifecycleDeps = {
    isTTY: () => true,
    env: { DSH_HOME: dir },
    createTerminal: () => terminal as unknown as Terminal,
    createTui: (t) => {
      const tui = new TuiAltScreen(t, false, undefined, { mouse: false })
      const spy = { starts: 0, stops: 0 }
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
    tuis,
    lifecycleDeps,
    restore: () => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function provideServices(ctx: Context, registry: Registry): void {
  ctx.provide('agents', registry)
  ctx.provide('agentLoop', {})
}

test('cold start walks mounting, waitingCore, opening, ready and disposed', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    assert.equal(lifecycle.state, 'mounting')
    assert.equal(Object.hasOwn(lifecycle, 'switching'), false, 'plugin lifecycle has no session switching state')
    const starting = lifecycle.start()
    await tick(20)
    assert.equal(lifecycle.state, 'waitingCore')
    assert.equal(h.registry.created.length, 0)
    provideServices(h.ctx, h.registry)
    await starting
    assert.equal(lifecycle.state, 'ready')
    assert.equal(h.registry.created.length, 1)
    await lifecycle.dispose()
    assert.equal(lifecycle.state, 'disposed')
    assert.equal(process.stderr.write, originalWrite)
  } finally {
    h.restore()
  }
})

test('a non-TTY startup fails directly to failed', async () => {
  const h = setup({ isTTY: () => false })
  const originalWrite = process.stderr.write
  const exitCodes: number[] = []
  ;(h.ctx as unknown as { appExit?: (code: number) => void }).appExit = (code) => exitCodes.push(code)
  process.stderr.write = (() => true) as typeof process.stderr.write
  try {
    const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    await lifecycle.start()
    assert.equal(lifecycle.state, 'failed')
    assert.deepEqual(exitCodes, [1])
  } finally {
    process.stderr.write = originalWrite
    h.restore()
  }
})

test('a startup timeout ends in failed after restoring resources', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  const exitCodes: number[] = []
  let captured = ''
  ;(h.ctx as unknown as { appExit?: (code: number) => void }).appExit = (code) => exitCodes.push(code)
  process.stderr.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stderr.write
  try {
    let now = 0
    const lifecycle = new Lifecycle(h.ctx, {}, { ...h.lifecycleDeps, now: () => now })
    now = 20_000
    await lifecycle.start()
    assert.equal(lifecycle.state, 'failed')
    assert.equal(h.tuis[0]?.starts, 1)
    assert.equal(h.tuis[0]?.stops, 1)
    assert.deepEqual(exitCodes, [1])
    assert.match(captured, /requires these DSH services/u)
  } finally {
    process.stderr.write = originalWrite
    h.restore()
  }
})

test('dispose while waitingCore ends disposed and never begins', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const starting = lifecycle.start()
    await tick(20)
    assert.equal(lifecycle.state, 'waitingCore')
    await lifecycle.dispose()
    assert.equal(lifecycle.state, 'disposed')
    provideServices(h.ctx, h.registry)
    await starting
    await tick(20)
    assert.equal(lifecycle.state, 'disposed')
    assert.equal(h.registry.created.length, 0)
    assert.equal(process.stderr.write, originalWrite)
  } finally {
    h.restore()
  }
})

test('dispose during opening ends disposed and rolls back the pending handle', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    provideServices(h.ctx, h.registry)
    h.registry.defer = true
    const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const starting = lifecycle.start().catch(() => {})
    await tick(50)
    assert.equal(lifecycle.state, 'opening')
    assert.equal(typeof h.registry.pending, 'function')
    await lifecycle.dispose()
    assert.equal(lifecycle.state, 'disposed')
    h.registry.pending?.()
    await starting
    await tick(20)
    assert.equal(lifecycle.state, 'disposed')
    assert.equal(h.registry.created.length, 1)
    assert.deepEqual(h.registry.disposed, h.registry.created)
    assert.equal(process.stderr.write, originalWrite)
  } finally {
    h.restore()
  }
})

test('concurrent dispose and fail keep the first dispose outcome', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  const exitCodes: number[] = []
  let captured = ''
  ;(h.ctx as unknown as { appExit?: (code: number) => void }).appExit = (code) => exitCodes.push(code)
  process.stderr.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stderr.write
  try {
    const lifecycle = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const starting = lifecycle.start()
    await tick(20)
    const disposing = lifecycle.dispose()
    const failing = lifecycle.fail(new Error('late failure'))
    await Promise.all([disposing, failing, starting])
    await tick(10)
    assert.equal(lifecycle.state, 'disposed')
    assert.deepEqual(exitCodes, [])
    assert.equal(captured, '')
  } finally {
    process.stderr.write = originalWrite
    h.restore()
  }
})

test('a newer activation supersedes the old one into disposed while reaching ready', async () => {
  const h = setup()
  const originalWrite = process.stderr.write
  try {
    provideServices(h.ctx, h.registry)
    const first = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const firstStart = first.start()
    await tick(20)
    const second = new Lifecycle(h.ctx, {}, h.lifecycleDeps)
    const secondStart = second.start()
    await secondStart
    await firstStart
    await tick(20)
    assert.equal(first.state, 'disposed')
    assert.equal(second.state, 'ready')
    await second.dispose()
    assert.equal(second.state, 'disposed')
    assert.equal(process.stderr.write, originalWrite)
  } finally {
    h.restore()
  }
})
