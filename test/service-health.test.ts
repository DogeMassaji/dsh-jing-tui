import assert from 'node:assert/strict'
import test from 'node:test'
import {
  gateStartup,
  HARD_SERVICES,
  missingServices,
  missingServicesMessage,
  SOFT_SERVICES,
  waitForServices,
  type ServiceSource,
} from '../src/dsh/service-health.js'

/** A context slice whose services appear only when the test says so. */
class FakeSource implements ServiceSource {
  readonly present = new Map<string, unknown>()
  readonly injected: string[][] = []
  disposals = 0
  private callbacks: Array<() => void> = []

  get(name: string): unknown {
    return this.present.get(name)
  }

  inject(names: readonly string[], callback: () => void): { dispose(): unknown } {
    this.injected.push([...names])
    this.callbacks.push(callback)
    return {
      dispose: () => {
        this.disposals += 1
      },
    }
  }

  provide(...names: readonly string[]): void {
    for (const name of names) this.present.set(name, { name })
  }

  fire(): void {
    for (const callback of this.callbacks.splice(0)) callback()
  }
}

test('hard services cover every input-path dependency and never the soft ones', () => {
  assert.deepEqual(HARD_SERVICES, [
    'agents',
    'agentLoop',
    'commands',
    'sessionQuery',
    'sessionProjectionCache',
    'sessionTitle',
    'agentDefaultModel',
    'llm',
    'tools',
    'tokenMeter',
  ])
  for (const name of SOFT_SERVICES) assert.equal(HARD_SERVICES.includes(name as never), false)
})

test('a warm service set resolves without installing an injection callback', async () => {
  const source = new FakeSource()
  source.provide(...HARD_SERVICES)

  assert.deepEqual(missingServices(source), [])
  assert.deepEqual(await waitForServices(source, { timeoutMs: 50 }), [])
  assert.deepEqual(source.injected, [])
  assert.equal(source.disposals, 0)
})

test('a late service resolves through the injection callback', async () => {
  const source = new FakeSource()
  assert.deepEqual(missingServices(source), [...HARD_SERVICES])

  const pending = waitForServices(source, { timeoutMs: 1_000 })
  assert.deepEqual(source.injected, [[...HARD_SERVICES]])

  source.provide(...HARD_SERVICES)
  source.fire()

  assert.deepEqual(await pending, [])
  assert.equal(source.disposals, 1)
})

test('a timeout reports the still-missing names and disposes the fiber', async () => {
  const source = new FakeSource()
  source.provide('agents', 'agentLoop')

  const missing = await waitForServices(source, { timeoutMs: 10 })

  assert.deepEqual(missing, HARD_SERVICES.filter((name) => name !== 'agents' && name !== 'agentLoop'))
  assert.equal(source.disposals, 1)
})

test('an unusable injection surface still reports missing names', async () => {
  const source = new FakeSource()
  source.inject = () => {
    throw new Error('no registry')
  }

  assert.deepEqual(await waitForServices(source, { timeoutMs: 50 }), [...HARD_SERVICES])
})

test('gateStartup mounts, then begins only when every service is ready', async () => {
  const source = new FakeSource()
  source.provide(...HARD_SERVICES)
  const calls: string[] = []

  await gateStartup({
    source,
    mount: () => calls.push('mount'),
    begin: () => calls.push('begin'),
    fail: () => calls.push('fail'),
    timeoutMs: 50,
  })

  assert.deepEqual(calls, ['mount', 'begin'])
})

test('gateStartup never begins when the timeout expires and reports the missing set', async () => {
  const source = new FakeSource()
  const calls: string[] = []
  const failures: Array<readonly string[]> = []

  await gateStartup({
    source,
    mount: () => calls.push('mount'),
    begin: () => calls.push('begin'),
    fail: (missing) => {
      failures.push(missing)
      calls.push('fail')
    },
    timeoutMs: 10,
  })

  assert.deepEqual(calls, ['mount', 'fail'])
  assert.deepEqual(failures, [[...HARD_SERVICES]])
})

test('the missing-services message lists every missing name', () => {
  assert.equal(
    missingServicesMessage(['commands', 'tools']),
    'missing DSH services: commands, tools',
  )
})
