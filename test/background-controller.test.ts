import assert from 'node:assert/strict'
import test from 'node:test'
import type { BackgroundData } from '../src/dsh/background.js'
import { SessionStatusStore } from '../src/dsh/session-status.js'
import { BackgroundController } from '../src/ui/background-controller.js'
import { FakeScheduler } from './fake-scheduler.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function jobs(items: Array<{ id: string; status: string }>): BackgroundData {
  return {
    kind: 'jobs',
    items: items.map((item) => ({ id: item.id, label: item.id, status: item.status })),
  }
}

function workspace(sessionId: string): BackgroundData {
  return {
    kind: 'workspace',
    board: {
      workspaces: [{ id: 'w1', path: '/a', title: 'project', sessionCount: 1, current: true, synthetic: false }],
      sessions: new Map([
        ['id:w1', [{ id: sessionId, title: 'Live', createdAt: 1, current: true, archived: false, pinned: false }]],
      ]),
      managed: true,
    },
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('controller loads the active tab and notifies subscribers before onChange', async () => {
  const scheduler = new FakeScheduler()
  const calls: string[] = []
  const gate = deferred<BackgroundData>()
  const controller = new BackgroundController({
    tab: 'jobs',
    load: () => {
      calls.push('load')
      return gate.promise
    },
    scheduler,
    onChange: () => calls.push('change'),
  })
  const events: string[] = []
  controller.subscribe(() => {
    events.push(`listener:${controller.state('jobs')?.phase ?? 'none'}`)
  })
  assert.equal(controller.state('jobs')?.phase, 'loading')
  gate.resolve(jobs([{ id: 'j1', status: 'completed' }]))
  await tick()
  assert.deepEqual(events, ['listener:ready'])
  assert.equal(controller.state('jobs')?.data?.kind, 'jobs')
  assert.deepEqual(calls, ['change', 'load', 'change'])
})

test('activating another tab aborts the previous read and ignores stale responses', async () => {
  const scheduler = new FakeScheduler()
  const first = deferred<BackgroundData>()
  const second = deferred<BackgroundData>()
  const signals: Array<AbortSignal | undefined> = []
  let count = 0
  const controller = new BackgroundController({
    tab: 'workspace',
    load: (_tab, signal) => {
      signals.push(signal)
      count += 1
      return count === 1 ? first.promise : second.promise
    },
    scheduler,
  })
  controller.activateTab('jobs')
  assert.equal(signals[0]?.aborted, true)
  second.resolve(jobs([{ id: 'j2', status: 'completed' }]))
  await tick()
  assert.equal(controller.state('jobs')?.phase, 'ready')
  first.resolve(workspace('s1'))
  await tick()
  assert.equal(controller.state('jobs')?.data?.kind, 'jobs')
  assert.notEqual(controller.state('jobs')?.data, undefined)
})

test('failed reads surface an error state and a later reload recovers', async () => {
  const scheduler = new FakeScheduler()
  let fail = true
  const controller = new BackgroundController({
    tab: 'jobs',
    load: async () => {
      if (fail) throw new Error('offline')
      return jobs([])
    },
    scheduler,
  })
  await tick()
  assert.equal(controller.state('jobs')?.phase, 'failed')
  assert.equal(controller.state('jobs')?.error, 'offline')
  fail = false
  controller.reload('jobs')
  await tick()
  assert.equal(controller.state('jobs')?.phase, 'ready')
  assert.equal(controller.state('jobs')?.error, undefined)
})

test('running jobs drive the scheduler interval until they settle', async () => {
  const scheduler = new FakeScheduler()
  let current: BackgroundData = jobs([{ id: 'j1', status: 'running' }])
  let loads = 0
  const controller = new BackgroundController({
    tab: 'jobs',
    load: async () => {
      loads += 1
      return current
    },
    scheduler,
    refreshIntervalMs: 50,
  })
  await tick()
  assert.equal(loads, 1)
  assert.equal(controller.state('jobs')?.phase, 'ready')
  assert.equal(scheduler.activeCount, 1)
  assert.deepEqual(scheduler.delays, [50])

  current = jobs([{ id: 'j1', status: 'completed' }])
  scheduler.advance(50)
  await tick()
  await tick()
  assert.equal(loads, 2)
  assert.equal(scheduler.activeCount, 0)
})

test('workspace refreshes repaint through onChange without reloading the board', async () => {
  const scheduler = new FakeScheduler()
  const status = new SessionStatusStore()
  status.set('s1', 'running')
  let loads = 0
  let changes = 0
  const controller = new BackgroundController({
    tab: 'workspace',
    load: async () => {
      loads += 1
      return workspace('s1')
    },
    scheduler,
    status,
    refreshIntervalMs: 50,
    onChange: () => {
      changes += 1
    },
  })
  await tick()
  assert.equal(loads, 1)
  assert.equal(controller.state('workspace')?.phase, 'ready')
  assert.equal(scheduler.activeCount, 1)
  const before = changes
  scheduler.advance(50)
  await tick()
  assert.equal(loads, 1, 'workspace refresh never re-reads the board')
  assert.ok(changes > before, 'workspace refresh repaints through onChange')

  status.set('s1', 'completed')
  await tick()
  assert.equal(scheduler.activeCount, 0, 'timer stops once nothing runs')
})

test('the view running check pauses and resumes the refresh timer', async () => {
  const scheduler = new FakeScheduler()
  let visible = false
  const controller = new BackgroundController({
    tab: 'jobs',
    load: async () => jobs([{ id: 'j1', status: 'running' }]),
    scheduler,
    refreshIntervalMs: 50,
  })
  controller.setRunningCheck(() => visible)
  await tick()
  assert.equal(scheduler.activeCount, 0)
  visible = true
  controller.syncRefreshTimer()
  assert.equal(scheduler.activeCount, 1)
  visible = false
  controller.syncRefreshTimer()
  assert.equal(scheduler.activeCount, 0)
})

test('toggleHints updates the process state and notifies once', () => {
  const scheduler = new FakeScheduler()
  const hints: boolean[] = []
  let changes = 0
  const controller = new BackgroundController({
    tab: 'jobs',
    load: async () => jobs([]),
    scheduler,
    onHintsVisibleChange: (visible) => hints.push(visible),
    onChange: () => {
      changes += 1
    },
  })
  changes = 0
  assert.equal(controller.hintsVisible, true)
  controller.toggleHints()
  assert.equal(controller.hintsVisible, false)
  controller.toggleHints()
  assert.equal(controller.hintsVisible, true)
  assert.deepEqual(hints, [false, true])
  assert.equal(changes, 2)
})

test('close aborts, unsubscribes, stops timers and invokes onCancel once', async () => {
  const scheduler = new FakeScheduler()
  const status = new SessionStatusStore()
  status.set('s1', 'running')
  const gate = deferred<BackgroundData>()
  let signal: AbortSignal | undefined
  let cancels = 0
  const controller = new BackgroundController({
    tab: 'jobs',
    load: (_tab, nextSignal) => {
      signal = nextSignal
      return gate.promise
    },
    scheduler,
    status,
    refreshIntervalMs: 50,
    onCancel: () => {
      cancels += 1
    },
  })
  controller.close()
  assert.equal(signal?.aborted, true)
  assert.equal(cancels, 1)
  assert.equal(scheduler.activeCount, 0)
  controller.close()
  assert.equal(cancels, 1)
  gate.resolve(jobs([]))
  await tick()
  assert.equal(controller.state('jobs')?.phase, 'loading')
})

test('controller does not start refresh timers after close while its read settles', async () => {
  const scheduler = new FakeScheduler()
  const gate = deferred<BackgroundData>()
  const controller = new BackgroundController({
    tab: 'jobs',
    load: () => gate.promise,
    scheduler,
    refreshIntervalMs: 50,
  })
  controller.dispose()
  gate.resolve(jobs([{ id: 'j1', status: 'running' }]))
  await tick()
  assert.equal(scheduler.activeCount, 0)
})
