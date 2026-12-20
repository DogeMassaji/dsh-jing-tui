import assert from 'node:assert/strict'
import test from 'node:test'
import { createStreamDraft } from '../src/core/transcript/stream-draft.js'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { buildStepPlan } from '../src/core/transcript/step-view.js'
import {
  collectLabelCopyCandidates,
  DRAFT_LABEL_ID,
  hitTestTranscriptMouse,
  resolveDraftLabelCopyPayload,
  resolveLabelCopyPayload,
  sanitizeCopyText,
  type TranscriptHitRegion,
} from '../src/core/transcript/copy.js'
import {
  assistantMessage,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

function settledConversation() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, assistantMessage('first answer'))
  state = applySessionEvent(state, userMessage('follow up'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'output'))
  state = applySessionEvent(state, assistantMessage('second answer'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

function collapsedContinuationState() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('first part'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'output'))
  state = applySessionEvent(state, assistantMessage('second part'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

test('sanitizeCopyText strips terminal escapes, keeps newlines and cleans controls', () => {
  const input = '\u001b[31mred\u001b[0m\r\nline2\t\u001b]8;;https://x\u0007link\u001b]8;;\u0007\u0000\u009b'
  assert.equal(sanitizeCopyText(input), 'red\nline2   link  ')
  assert.equal(sanitizeCopyText('a\nb'), 'a\nb')
  assert.doesNotMatch(sanitizeCopyText('\u001b[48;2;1;2;3mtext\u001b[0m'), /\u001b/u)
})

test('collects You and Assistant payloads from source entries and never includes chrome', () => {
  const state = settledConversation()
  const plan = buildStepPlan(state, 'expand', new Set())
  const candidates = collectLabelCopyCandidates(state, plan)
  const you = candidates.filter((item) => item.kind === 'user')
  const assistant = candidates.filter((item) => item.kind === 'assistant')
  assert.deepEqual(
    you.map((item) => item.text),
    ['run tests', 'follow up'],
  )
  assert.deepEqual(
    assistant.map((item) => item.text),
    ['first answer', 'second answer'],
  )
  const payload = resolveLabelCopyPayload(state, plan, you[0]?.labelId ?? '', 'user')
  assert.ok(payload !== undefined)
  assert.equal(payload.text, 'run tests')
  assert.equal(resolveLabelCopyPayload(state, plan, you[0]?.labelId ?? '', 'assistant'), undefined)
})

test('collapsed Assistant continuation blocks share one label and join with a blank line', () => {
  const state = collapsedContinuationState()
  const closed = collectLabelCopyCandidates(state, buildStepPlan(state, 'afterTurn', new Set())).filter(
    (item) => item.kind === 'assistant',
  )
  const first = closed[0]
  assert.ok(first !== undefined)
  assert.equal(first.text, 'first part\n\nsecond part')
  assert.equal(closed.length, 1)
  const resolved = resolveLabelCopyPayload(
    state,
    buildStepPlan(state, 'afterTurn', new Set()),
    first.labelId,
    'assistant',
  )
  assert.equal(resolved?.text, 'first part\n\nsecond part')

  const opened = collectLabelCopyCandidates(state, buildStepPlan(state, 'afterTurn', new Set([1]))).filter(
    (item) => item.kind === 'assistant',
  )
  assert.deepEqual(
    opened.map((item) => item.text),
    ['first part', 'second part'],
  )
})

test('interrupted or visible thinking breaks continuation grouping; thinking-only has no label', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, assistantMessage('first'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"x"}'))
  state = applySessionEvent(state, toolResult('call-1', 'y'))
  state = applySessionEvent(state, assistantMessage('interrupted part', '', { interrupted: true }))
  state = applySessionEvent(state, toolCall('call-2', 'bash', '{"command":"x"}'))
  state = applySessionEvent(state, toolResult('call-2', 'y'))
  state = applySessionEvent(state, assistantMessage('after'))
  const collapsed = collectLabelCopyCandidates(state, buildStepPlan(state, 'afterTurn', new Set()))
  assert.deepEqual(
    collapsed.filter((item) => item.kind === 'assistant').map((item) => item.text),
    ['first', 'interrupted part', 'after'],
  )

  resetFixtureSeq()
  let thinkingOnly = emptyTranscriptState()
  thinkingOnly = applySessionEvent(thinkingOnly, assistantMessage('', 'reasoning'))
  assert.deepEqual(
    collectLabelCopyCandidates(thinkingOnly, buildStepPlan(thinkingOnly, 'expand', new Set())).filter(
      (item) => item.kind === 'assistant',
    ),
    [],
  )
})

test('user entries with only images keep an empty payload and draft payloads follow pushed text', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, {
    type: 'user/message',
    seq: 1,
    time: 1_000,
    data: {
      id: 'img-user',
      role: 'user',
      content: [{ type: 'image', attachment: { attachmentId: 'a' } }],
      source: { kind: 'user' },
    },
  } as never)
  const candidates = collectLabelCopyCandidates(state, buildStepPlan(state, 'expand', new Set()))
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0]?.text, '')

  const draft = { ...createStreamDraft(), turn: 2, text: ' streaming\n\u001b[31manswer ' }
  const payload = resolveDraftLabelCopyPayload(draft)
  assert.equal(payload?.labelId, DRAFT_LABEL_ID)
  assert.equal(payload?.turn, 2)
  assert.equal(payload?.text, ' streaming\nanswer ')
  assert.equal(resolveDraftLabelCopyPayload({ ...draft, text: '' }), undefined)
})

test('hitTestTranscriptMouse accepts only left clicks and prefers copy buttons', () => {
  const regions: TranscriptHitRegion[] = [
    { y: 3, xStart: 0, xEnd: 40, target: { kind: 'steps', turn: 1 } },
    { y: 3, xStart: 8, xEnd: 14, target: { kind: 'copy', labelId: 'u1', labelKind: 'user', turn: 1 } },
    { y: 4, xStart: 0, xEnd: 40, target: { kind: 'tool', entryKey: 't1' } },
    { y: 5, xStart: 8, xEnd: 14, target: { kind: 'copy', labelId: 'u2', labelKind: 'user', turn: 1 } },
  ]
  assert.deepEqual(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 10, y: 3 }), {
    kind: 'copy',
    labelId: 'u1',
    labelKind: 'user',
    turn: 1,
  })
  assert.deepEqual(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 20, y: 3 }), {
    kind: 'steps',
    turn: 1,
  })
  assert.equal(hitTestTranscriptMouse(regions, { type: 'press', button: 'left', x: 10, y: 3 }), undefined)
  assert.equal(hitTestTranscriptMouse(regions, { type: 'drag', button: 'left', x: 10, y: 3 }), undefined)
  assert.equal(hitTestTranscriptMouse(regions, { type: 'click', button: 'right', x: 10, y: 3 }), undefined)
  assert.deepEqual(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 14, y: 3 }), {
    kind: 'steps',
    turn: 1,
  })
  assert.equal(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 14, y: 5 }), undefined)
  assert.equal(hitTestTranscriptMouse(regions, { type: 'click', button: 'left', x: 0, y: 4 })?.kind, 'tool')
})
