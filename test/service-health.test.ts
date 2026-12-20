import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import {
  gateStartup,
  HARD_SERVICES,
  missingServices,
  SERVICE_WAIT_MS,
  type ServiceSource,
  SOFT_SERVICES,
  type StartupReadiness,
  waitForServices,
} from '../src/plugin/capabilities.js'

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

function ready(): StartupReadiness {
  return { kind: 'ready' }
}

test('only agents and agentLoop are hard gates; every optional capability is soft', () => {
  assert.deepEqual(HARD_SERVICES, ['agents', 'agentLoop'])
  assert.deepEqual(SOFT_SERVICES, [
    'commands',
    'sessionQuery',
    'sessionProjectionCache',
    'sessionTitle',
    'agentDefaultModel',
    'llm',
    'tools',
    'tokenMeter',
    'workspaceFiles',
    'workspaceRegistry',
    'permissionPresets',
    'jingTuiAgentPresets',
    'attachments',
    'jobs',
    'subagents',
    'agentTeams',
    'sessionPersistence',
    'settings',
    'credentials',
    'authorization',
    'deepseekAccount',
    'approval',
    'userQuestions',
  ])
  for (const name of SOFT_SERVICES) assert.equal(HARD_SERVICES.includes(name as never), false)
  for (const name of [
    'commands',
    'sessionQuery',
    'sessionProjectionCache',
    'sessionTitle',
    'agentDefaultModel',
    'llm',
    'tools',
    'tokenMeter',
  ]) {
    assert.ok((SOFT_SERVICES as readonly string[]).includes(name), `${name} must degrade instead of gating startup`)
  }
  assert.equal(SERVICE_WAIT_MS, 10_000)
})

test('a warm service set resolves without installing an injection callback', async () => {
  const source = new FakeSource()
  source.provide(...HARD_SERVICES)

  assert.deepEqual(missingServices(source), [])
  assert.deepEqual(await waitForServices(source, { timeoutMs: 50 }), ready())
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

  assert.deepEqual(await pending, ready())
  assert.equal(source.disposals, 1)
})

test('a timeout reports the still-missing names and disposes the fiber', async () => {
  const source = new FakeSource()
  source.provide('commands', 'tools', 'llm')

  const outcome = await waitForServices(source, { timeoutMs: 10 })

  assert.deepEqual(outcome, {
    kind: 'missing',
    missing: ['agents', 'agentLoop'],
  })
  assert.equal(source.disposals, 1)
})

test('an aborted wait resolves as cancelled and releases the fiber', async () => {
  const source = new FakeSource()
  const controller = new AbortController()
  const pending = waitForServices(source, { timeoutMs: 1_000, signal: controller.signal })
  assert.deepEqual(source.injected, [[...HARD_SERVICES]])

  controller.abort()

  assert.deepEqual(await pending, { kind: 'cancelled' })
  assert.equal(source.disposals, 1)
})

test('an already-aborted wait never installs an injection callback', async () => {
  const source = new FakeSource()
  const controller = new AbortController()
  controller.abort()

  assert.deepEqual(await waitForServices(source, { signal: controller.signal }), { kind: 'cancelled' })
  assert.deepEqual(source.injected, [])
})

test('an unusable injection surface still reports missing names', async () => {
  const source = new FakeSource()
  source.inject = () => {
    throw new Error('no registry')
  }

  assert.deepEqual(await waitForServices(source, { timeoutMs: 50 }), {
    kind: 'missing',
    missing: [...HARD_SERVICES],
  })
})

test('gateStartup mounts, then begins only when every service is ready', async () => {
  const source = new FakeSource()
  source.provide(...HARD_SERVICES)
  const calls: string[] = []

  await gateStartup({
    source,
    mount: () => {
      calls.push('mount')
    },
    begin: () => {
      calls.push('begin')
    },
    fail: () => {
      calls.push('fail')
    },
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
    mount: () => {
      calls.push('mount')
    },
    begin: () => {
      calls.push('begin')
    },
    fail: (missing) => {
      failures.push(missing)
      calls.push('fail')
    },
    timeoutMs: 10,
  })

  assert.deepEqual(calls, ['mount', 'fail'])
  assert.deepEqual(failures, [[...HARD_SERVICES]])
})

test('a cancelled gate neither fails nor begins', async () => {
  const source = new FakeSource()
  const controller = new AbortController()
  const calls: string[] = []

  const pending = gateStartup({
    source,
    mount: () => {
      calls.push('mount')
    },
    begin: () => {
      calls.push('begin')
    },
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

test('real Cordis resolves a service provided after the wait starts', async () => {
  const ctx = new Context()
  for (const name of HARD_SERVICES.slice(0, -1)) ctx.provide(name, { name })
  const pending = waitForServices(ctx as unknown as ServiceSource, { timeoutMs: 2_000 })
  setTimeout(() => ctx.provide(HARD_SERVICES.at(-1)!, {}), 10)

  assert.deepEqual(await pending, ready())
})

test('real Cordis reports a timeout without leaving a rejection', async () => {
  const ctx = new Context()

  assert.deepEqual(await waitForServices(ctx as unknown as ServiceSource, { timeoutMs: 10 }), {
    kind: 'missing',
    missing: [...HARD_SERVICES],
  })
})
