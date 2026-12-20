import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { installSessionStatusEvents, runtimeServices } from '../src/plugin/capabilities.js'
import { resetFixtureSeq, turnEnd, turnStart } from './fixtures/events.js'

type Handler = (...args: never[]) => void

function recordingContext(): { ctx: Context; handlers: Map<string, Handler[]> } {
  const handlers = new Map<string, Handler[]>()
  const ctx = {
    agents: {},
    get: () => undefined,
    on: (name: string, handler: Handler) => {
      const list = handlers.get(name) ?? []
      list.push(handler)
      handlers.set(name, list)
      return () => {}
    },
  } as unknown as Context
  return { ctx, handlers }
}

function fire(handlers: Map<string, Handler[]>, name: string, ...args: unknown[]): void {
  const handler = handlers.get(name)?.[0]
  assert.ok(handler !== undefined, `missing ${name} listener`)
  ;(handler as unknown as (...values: unknown[]) => void)(...args)
}

test('the runtime exposes the injected status source and stays usable without it', () => {
  const { ctx } = recordingContext()
  const store = new SessionStatusStore()
  assert.equal(runtimeServices(ctx, '/w/a', store).sessionStatus, store)
  assert.equal(runtimeServices(ctx, '/w/a').sessionStatus, undefined)
})

test('agent and session events feed the store through the installed listeners', () => {
  resetFixtureSeq()
  const { ctx, handlers } = recordingContext()
  const store = new SessionStatusStore()
  installSessionStatusEvents(ctx, store)

  fire(handlers, 'agent/status', {
    agent: { session: { id: 's1' } },
    status: 'running',
  })
  assert.equal(store.get('s1'), 'running')

  fire(handlers, 'session/event', { id: 's1' }, turnStart())
  assert.equal(store.get('s1'), 'running')

  fire(handlers, 'session/event', { id: 's1' }, turnEnd('completed'))
  assert.equal(store.get('s1'), 'completed', 'the turn outcome wins over idle')

  fire(handlers, 'session/event', { id: 's1' }, turnEnd('aborted'))
  assert.equal(store.get('s1'), 'failed')

  fire(handlers, 'agent/status', {
    agent: { session: { id: 's1' } },
    status: 'idle',
  })
  assert.equal(store.get('s1'), 'failed', 'idle must not clear the failure')
})

test('installed listeners record the header origin so subagents never join the dock sessions', () => {
  resetFixtureSeq()
  const { ctx, handlers } = recordingContext()
  const store = new SessionStatusStore()
  installSessionStatusEvents(ctx, store)

  fire(handlers, 'agent/status', {
    agent: { session: { id: 'top', header: {} } },
    status: 'running',
  })
  fire(handlers, 'session/event', { id: 'top', header: {} }, turnEnd('completed'))
  fire(handlers, 'agent/status', {
    agent: { session: { id: 'child', header: { origin: 'subagent' } } },
    status: 'running',
  })
  fire(handlers, 'session/event', { id: 'child', header: { origin: 'subagent' } }, turnStart())

  assert.equal(store.get('child'), 'running')
  assert.deepEqual(store.topLevelSessions(), [{ id: 'top', state: 'completed' }])
})
