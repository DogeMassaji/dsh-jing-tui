import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { apply } from '../src/index.js'
import { HARD_SERVICES, SERVICE_WAIT_MS } from '../src/plugin/capabilities.js'
import { type StartupApp, startAppWithGate, startupMissingMessage } from '../src/plugin/lifecycle.js'

/** Context slice that records the injection and fires it on demand. */
class FakeContext {
  readonly services = new Map<string, unknown>()
  readonly injected: string[][] = []
  private callbacks: Array<() => void> = []

  get(name: string): unknown {
    return this.services.get(name)
  }

  inject(names: readonly string[], callback: () => void): { dispose(): Promise<void> } {
    this.injected.push([...names])
    this.callbacks.push(callback)
    return { dispose: async () => {} }
  }

  provide(...names: readonly string[]): void {
    for (const name of names) this.services.set(name, { name })
  }

  fire(): void {
    for (const callback of this.callbacks.splice(0)) callback()
  }
}

function fakeApp(calls: string[]): StartupApp {
  return {
    mount: async () => {
      calls.push('mount')
    },
    begin: async () => {
      calls.push('begin')
    },
  }
}

test('the startup gate mounts then begins when every hard service is ready', async () => {
  const source = new FakeContext()
  source.provide(...HARD_SERVICES)
  const calls: string[] = []
  const failures: Error[] = []

  await startAppWithGate({
    app: fakeApp(calls),
    ctx: source as unknown as Context,
    sessionId: 'session-a',
    fail: (error) => {
      failures.push(error)
    },
    timeoutMs: 50,
  })

  assert.deepEqual(calls, ['mount', 'begin'])
  assert.deepEqual(failures, [])
  assert.deepEqual(source.injected, [])
})

test('the startup gate waits for a late service before beginning', async () => {
  const source = new FakeContext()
  const calls: string[] = []

  const pending = startAppWithGate({
    app: fakeApp(calls),
    ctx: source as unknown as Context,
    fail: () => {
      calls.push('fail')
    },
    timeoutMs: 1_000,
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, ['mount'])
  assert.deepEqual(source.injected, [[...HARD_SERVICES]])

  source.provide(...HARD_SERVICES)
  source.fire()
  await pending

  assert.deepEqual(calls, ['mount', 'begin'])
})

test('the startup gate never begins on a timeout and reports every missing service', async () => {
  const source = new FakeContext()
  const calls: string[] = []
  const failures: Error[] = []

  await startAppWithGate({
    app: fakeApp(calls),
    ctx: source as unknown as Context,
    fail: (error) => {
      failures.push(error)
    },
    timeoutMs: 10,
  })

  assert.deepEqual(calls, ['mount'])
  assert.equal(failures.length, 1)
  for (const name of HARD_SERVICES) assert.match(failures[0]?.message ?? '', new RegExp(name, 'u'))
})

test('a cancelled startup gate neither fails nor begins', async () => {
  const source = new FakeContext()
  const calls: string[] = []
  const controller = new AbortController()

  const pending = startAppWithGate({
    app: fakeApp(calls),
    ctx: source as unknown as Context,
    fail: () => {
      calls.push('fail')
    },
    timeoutMs: 1_000,
    signal: controller.signal,
  })
  controller.abort()
  await pending

  assert.deepEqual(calls, ['mount'])
})

test('the startup failure message is localized and lists the missing names', () => {
  const message = startupMissingMessage(['commands', 'tools'])

  assert.equal(message, 'requires these DSH services: commands, tools')
  assert.equal(SERVICE_WAIT_MS, 10_000)
})

test('the startup budget is counted from the deadline and includes mount time', async () => {
  const source = new FakeContext()
  const calls: string[] = []
  let now = 0
  const startedAt = Date.now()
  await startAppWithGate({
    app: {
      mount: async () => {
        calls.push('mount')
        now = 120
      },
      begin: async () => {
        calls.push('begin')
      },
    },
    ctx: source as unknown as Context,
    fail: () => {
      calls.push('fail')
    },
    deadlineAt: 100,
    now: () => now,
    timeoutMs: 1_000,
  })
  assert.deepEqual(calls, ['mount', 'fail'])
  assert.ok(Date.now() - startedAt < 500, 'the expired budget fails immediately instead of waiting the full fallback')
})

test('index apply starts immediately without pre-waiting for services or registering an inject', () => {
  const originalIn = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  const originalOut = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
  const originalWrite = process.stderr.write
  const codes: number[] = []
  const injected: string[][] = []
  let stderr = ''
  let effectDisposer: (() => Promise<void>) | undefined
  try {
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
      return true
    }) as typeof process.stderr.write
    const ctx = {
      effect: (callback: () => (() => Promise<void>) | undefined) => {
        effectDisposer = callback()
        return () => {}
      },
      get: () => undefined,
      inject: (names: readonly string[]) => {
        injected.push([...names])
        return { dispose: async () => {} }
      },
      appExit: (code: number) => codes.push(code),
    }
    apply(ctx as never, {})
  } finally {
    if (originalIn !== undefined) Object.defineProperty(process.stdin, 'isTTY', originalIn)
    if (originalOut !== undefined) Object.defineProperty(process.stdout, 'isTTY', originalOut)
    process.stderr.write = originalWrite
  }
  assert.deepEqual(codes, [1], 'non-TTY startup reports synchronously instead of waiting for services')
  assert.deepEqual(injected, [], 'apply must not register the legacy service pre-wait')
  assert.equal(typeof effectDisposer, 'function')
  assert.match(stderr, /needs an interactive terminal/u)
})

test('the startup timeout lists only the missing hard gates', async () => {
  const source = new FakeContext()
  source.provide('commands', 'sessionQuery', 'llm')
  source.provide('agents')
  const failures: Error[] = []
  await startAppWithGate({
    app: fakeApp([]),
    ctx: source as unknown as Context,
    fail: (error) => {
      failures.push(error)
    },
    timeoutMs: 10,
  })
  assert.equal(failures.length, 1)
  assert.match(failures[0]?.message ?? '', /agentLoop/u)
  assert.doesNotMatch(failures[0]?.message ?? '', /commands|sessionQuery|llm/u)
})
