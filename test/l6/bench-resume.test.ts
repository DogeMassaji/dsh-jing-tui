import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { measureComponents, measureSwitchTimeline, parseSessionLog } from '../../scripts/bench-resume.js'

function syntheticEvents(count: number): SessionEvent[] {
  const events: SessionEvent[] = []
  for (let index = 0; index < count; index += 1) {
    const isUser = index % 2 === 0
    events.push({
      type: isUser ? 'user/message' : 'assistant/message',
      seq: index,
      time: 1_000 + index,
      data: isUser
        ? {
            id: `user-${index}`,
            role: 'user',
            content: [{ type: 'text', text: `target message ${index}` }],
            source: { kind: 'user' },
          }
        : {
            turn: Math.floor(index / 20) + 1,
            step: 1,
            message: {
              id: `assistant-${index}`,
              role: 'assistant',
              content: [{ type: 'text', text: `answer ${index}` }],
              source: { kind: 'model' },
            },
            stream: [],
          },
    } as unknown as SessionEvent)
  }
  return events
}

test('parseSessionLog reads one header line and the event lines', () => {
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-a' }),
    JSON.stringify({ type: 'user/message', seq: 0, time: 1, data: {} }),
    JSON.stringify({ type: 'assistant/message', seq: 1, time: 2, data: {} }),
  ].join('\n')
  const parsed = parseSessionLog(`${lines}\n`)
  assert.equal(parsed.header.id, 'session-a')
  assert.equal(parsed.events.length, 2)
  assert.deepEqual(
    parsed.events.map((event) => event.seq),
    [0, 1],
  )
  assert.throws(() => parseSessionLog(' \n'), /empty/u)
})

test('measureComponents folds and progressively renders a synthetic history', () => {
  const events = syntheticEvents(120)
  const result = measureComponents(events, { chunkSize: 20, width: 100 })
  assert.equal(result.events, 120)
  assert.equal(result.chunkSize, 20)
  assert.equal(result.width, 100)
  assert.ok(result.entries > 0)
  assert.ok(result.foldMs >= 0)
  assert.ok(result.fullRenderMs >= 0)
  assert.ok(result.fullRenderLines > 0)
  assert.equal(result.progressiveFrames, 6)
  assert.ok(result.progressiveFirstFrameMs >= 0)
  assert.ok(result.progressiveFirstFrameMs <= result.progressiveMs)
  assert.ok(result.progressiveMaxRenderMs >= 0)
  assert.ok(result.progressiveRenderedBlocks > 0)
})

test('measureSwitchTimeline switches sessions through the real App and reports timings', async () => {
  const events = syntheticEvents(80)
  const timeline = await measureSwitchTimeline(events, { chunkSize: 20 })
  assert.equal(timeline.events, 80)
  assert.equal(timeline.chunkSize, 20)
  assert.ok(timeline.firstMarker.length >= 4)
  assert.ok(timeline.lastMarker.length >= 4)
  assert.notEqual(timeline.firstMarker, timeline.lastMarker)
  assert.ok(timeline.firstFrameMs !== null && timeline.firstFrameMs >= 0)
  assert.ok(timeline.inputMs !== null && timeline.inputMs >= 0)
  assert.ok(timeline.fullHistoryMs !== null && timeline.fullHistoryMs >= 0)
  assert.ok(timeline.frames > 0)
  assert.ok(timeline.observations >= 1)
})

test('syntheticEvents builds a repeatable stream for L6 trend runs', () => {
  const first = syntheticEvents(4)
  const second = syntheticEvents(4)
  assert.equal(first.length, 4)
  assert.deepEqual(first, second)
  assert.deepEqual(
    first.map((event) => event.seq),
    [0, 1, 2, 3],
  )
})

test('component and switch benchmarks include memory trend samples', async () => {
  const events = syntheticEvents(20)
  const components = measureComponents(events, { chunkSize: 10, width: 80 })
  assert.ok(components.memory.heapUsedBefore > 0)
  assert.ok(components.memory.heapUsedAfter > 0)
  assert.equal(Number.isFinite(components.memory.heapUsedDelta), true)
  assert.ok(components.memory.rssBefore > 0)
  const timeline = await measureSwitchTimeline(events, { chunkSize: 10 })
  assert.ok(timeline.memory.rssAfter > 0)
  assert.equal(Number.isFinite(timeline.memory.rssDelta), true)
})
