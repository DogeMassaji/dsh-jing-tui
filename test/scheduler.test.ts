import assert from 'node:assert/strict'
import test from 'node:test'
import type { ScheduledTimer } from '../src/core/ports/scheduler.js'
import { createSystemScheduler, systemScheduler } from '../src/adapters/platform/scheduler.js'
import { FakeScheduler } from './fake-scheduler.js'

test('fake scheduler runs one-shot timers in due order and advances the clock', () => {
  const scheduler = new FakeScheduler(100)
  const calls: string[] = []
  scheduler.setTimeout(() => calls.push('late'), 20)
  scheduler.setTimeout(() => calls.push('early'), 5)
  assert.deepEqual(scheduler.delays, [5, 20])
  assert.equal(scheduler.activeCount, 2)

  scheduler.advance(10)
  assert.deepEqual(calls, ['early'])
  assert.equal(scheduler.now(), 110)
  assert.equal(scheduler.activeCount, 1)

  scheduler.advance(20)
  assert.deepEqual(calls, ['early', 'late'])
  assert.equal(scheduler.now(), 130)
  assert.equal(scheduler.activeCount, 0)
})

test('fake scheduler repeats intervals and stops them when cancelled', () => {
  const scheduler = new FakeScheduler()
  let ticks = 0
  const timer: ScheduledTimer = scheduler.setInterval(() => {
    ticks += 1
    if (ticks === 3) timer.cancel()
  }, 10)
  scheduler.advance(35)
  assert.equal(ticks, 3)
  assert.equal(scheduler.now(), 35)
  assert.equal(scheduler.activeCount, 0)
  scheduler.advance(100)
  assert.equal(ticks, 3)
})

test('fake scheduler cancels pending timers and clears teardown state', () => {
  const scheduler = new FakeScheduler()
  let fired = 0
  const timer = scheduler.setTimeout(() => {
    fired += 1
  }, 10)
  timer.cancel()
  timer.cancel()
  assert.equal(scheduler.activeCount, 0)
  assert.equal(scheduler.delays.length, 0)
  scheduler.advance(50)
  assert.equal(fired, 0)

  scheduler.setInterval(() => {
    fired += 1
  }, 5)
  scheduler.cancelAll()
  scheduler.advance(50)
  assert.equal(fired, 0)
  assert.equal(scheduler.activeCount, 0)
})

test('system scheduler uses the injected clock and cancels real timers', async () => {
  let now = 5
  let fired = 0
  const scheduler = createSystemScheduler(() => now)
  assert.equal(scheduler.now(), 5)
  now = 7
  assert.equal(scheduler.now(), 7)
  const timer = scheduler.setTimeout(() => {
    fired += 1
  }, 1)
  timer.unref?.()
  timer.cancel()
  timer.cancel()
  await new Promise((resolve) => setTimeout(resolve, 15))
  assert.equal(fired, 0)
  assert.equal(systemScheduler.now() > 0, true)
})
