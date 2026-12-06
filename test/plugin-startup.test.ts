import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { HARD_SERVICES } from '../src/dsh/service-health.js'
import { startAppWithGate, type StartupApp } from '../src/plugin.js'

/** Fake context slice: services are readable, injection is inert. */
function fakeContext(ready: boolean): Context {
  return {
    get: (name: string) => (ready && (HARD_SERVICES as readonly string[]).includes(name) ? { name } : undefined),
    inject: () => ({ dispose: async () => {} }),
  } as unknown as Context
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
  const calls: string[] = []
  const failures: Error[] = []

  await startAppWithGate({
    app: fakeApp(calls),
    ctx: fakeContext(true),
    sessionId: 'session-a',
    fail: (error) => failures.push(error),
    timeoutMs: 50,
  })

  assert.deepEqual(calls, ['mount', 'begin'])
  assert.deepEqual(failures, [])
})

test('the startup gate never begins on a timeout and reports every missing service', async () => {
  const calls: string[] = []
  const failures: Error[] = []

  await startAppWithGate({
    app: fakeApp(calls),
    ctx: fakeContext(false),
    fail: (error) => failures.push(error),
    timeoutMs: 10,
  })

  assert.deepEqual(calls, ['mount'])
  assert.equal(failures.length, 1)
  for (const name of HARD_SERVICES) assert.match(failures[0]?.message ?? '', new RegExp(name, 'u'))
})
