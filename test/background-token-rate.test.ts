import assert from 'node:assert/strict'
import test from 'node:test'
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { LlmAttemptId } from '@deepseek-ai/dsh-llm'
import { BackgroundTokenRateTracker, type TokenRateAgentLike } from '../src/adapters/dsh/background-token-rate.js'

function agent(id: string, parentSession?: string): TokenRateAgentLike {
  return {
    id,
    session: {
      id,
      header: parentSession === undefined ? {} : { parentSession },
    },
  }
}

function start(attempt = 'a1'): AssistantStreamFrame {
  return { type: 'start', attemptId: attempt as LlmAttemptId, revision: 1, turn: 1, step: 1 }
}

function chunk(index: number, text: string, attempt = 'a1'): AssistantStreamFrame {
  return {
    type: 'chunk',
    attemptId: attempt as LlmAttemptId,
    revision: index + 2,
    index,
    time: 0,
    chunk: { type: 'text-delta', index, text },
  }
}

function end(attempt = 'a1'): AssistantStreamFrame {
  return {
    type: 'end',
    attemptId: attempt as LlmAttemptId,
    revision: 99,
    index: 1,
    outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 as never },
  }
}

test('background token rate follows running descendants and ignores the root stream', () => {
  let now = 0
  const tracker = new BackgroundTokenRateTracker({ clock: () => now })
  const root = agent('root')
  const child = agent('child', 'root')

  tracker.observeStatus(root, 'running')
  tracker.observeStatus(child, 'running')
  now = 1_000
  tracker.observeStream(root, start('root-a'))
  tracker.observeStream(child, start('child-a'))
  now = 2_000
  tracker.observeStream(root, chunk(0, 'r'.repeat(4_000), 'root-a'))
  tracker.observeStream(child, chunk(0, 'x'.repeat(400), 'child-a'))

  assert.equal(tracker.descendantRate('root', 2_000), 100, 'the child stream supplies the background rate')
  assert.equal(tracker.descendantRate('child', 2_000), undefined, 'the viewed session is not its own descendant')
  assert.equal(tracker.hasRunningDescendant('root'), true)

  tracker.observeStatus(child, 'idle')
  assert.equal(tracker.descendantRate('root', 2_000), undefined)
  assert.equal(tracker.hasRunningDescendant('root'), false)
})

test('background token rate includes nested descendants and retains rates between subagent streams', () => {
  let now = 0
  const tracker = new BackgroundTokenRateTracker({ clock: () => now })
  const root = agent('root')
  const child = agent('child', 'root')
  const grandchild = agent('grandchild', 'child')
  for (const value of [root, child, grandchild]) tracker.observeStatus(value, 'running')

  tracker.observeStream(grandchild, start('g'))
  now = 1_000
  tracker.observeStream(grandchild, chunk(0, 'x'.repeat(800), 'g'))
  now = 1_000
  assert.equal(tracker.descendantRate('root', 1_000), 200, 'nested active streams are included')

  tracker.observeStream(grandchild, end('g'))
  now = 1_500
  assert.equal(
    tracker.descendantRate('root', 1_500),
    200,
    'a running subagent keeps its last rate while it works between model streams',
  )

  tracker.observeStatus(grandchild, 'idle')
  tracker.observeDisposed(grandchild)
  assert.equal(tracker.descendantRate('root', 1_500), undefined)
})

test('background token rate sums concurrent active stream descendants', () => {
  let now = 0
  const tracker = new BackgroundTokenRateTracker({ clock: () => now })
  const root = agent('root')
  const first = agent('first', 'root')
  const second = agent('second', 'root')
  for (const value of [root, first, second]) tracker.observeStatus(value, 'running')

  tracker.observeStream(first, start('f'))
  tracker.observeStream(second, start('s'))
  now = 1_000
  tracker.observeStream(first, chunk(0, 'x'.repeat(400), 'f'))
  tracker.observeStream(second, chunk(0, 'x'.repeat(800), 's'))
  assert.equal(tracker.descendantRate('root', 1_000), 300)
  assert.equal(tracker.hasRunningDescendant('root'), true)
})
