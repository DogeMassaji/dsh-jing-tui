import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { HARD_SERVICES, SERVICE_WAIT_MS } from '../src/dsh/service-health.js'
import { type StartupApp, startAppWithGate, startupMissingMessage } from '../src/plugin.js'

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
    fail: (error) => failures.push(error),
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
    fail: () => calls.push('fail'),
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
    fail: (error) => failures.push(error),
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
    fail: () => calls.push('fail'),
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
