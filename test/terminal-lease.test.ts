import assert from 'node:assert/strict'
import test from 'node:test'
import { acquireTerminalLease } from '../src/plugin/terminal-host.js'

test('an overlapping terminal lease stops the previous TUI once', () => {
  const stops: string[] = []
  const first = acquireTerminalLease(Symbol('first'), () => stops.push('first'))
  const second = acquireTerminalLease(Symbol('second'), () => stops.push('second'))
  assert.deepEqual(stops, ['first'], 'the old TUI is restored before the new lease installs')

  first.release()
  assert.deepEqual(stops, ['first'], 'the stale lease cannot stop the new TUI')
  second.release()
  assert.deepEqual(stops, ['first', 'second'])
  second.release()
  assert.deepEqual(stops, ['first', 'second'], 'release is idempotent')
})

test('releasing the current lease restores its terminal', () => {
  const stops: string[] = []
  const lease = acquireTerminalLease(Symbol('only'), () => stops.push('only'))
  lease.release()
  assert.deepEqual(stops, ['only'])
})
