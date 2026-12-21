import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isSubagentReadOnly,
  normalizeSubagentMode,
  resolveSubagentFrames,
} from '../src/core/session/subagent-navigation.js'

test('normalizes catalog modes and treats unknown values as read-only', () => {
  assert.equal(normalizeSubagentMode('continuable'), 'continuable')
  assert.equal(normalizeSubagentMode('one-shot'), 'one-shot')
  assert.equal(normalizeSubagentMode('unknown'), 'unknown')
  assert.equal(normalizeSubagentMode('external'), 'unknown')
  assert.equal(normalizeSubagentMode(undefined), 'unknown')
  assert.equal(isSubagentReadOnly('continuable'), false)
  assert.equal(isSubagentReadOnly('one-shot'), true)
  assert.equal(isSubagentReadOnly('unknown'), true)
})

test('resolves a direct child frame relative to the current session', () => {
  const frames = resolveSubagentFrames({
    currentSessionId: 'root',
    targetId: 'c1',
    rows: [{ kind: 'child', id: 'c1', parentId: 'root', path: 'reviewer', mode: 'continuable' }],
  })
  assert.deepEqual(frames, [
    { sessionId: 'c1', parentId: 'root', mode: 'continuable', path: 'reviewer' },
  ])
})

test('resolves ancestor frames when entering a grandchild from the root list', () => {
  const frames = resolveSubagentFrames({
    currentSessionId: 'root',
    targetId: 'c2',
    rows: [
      {
        kind: 'child',
        id: 'c1',
        parentId: 'root',
        path: 'reviewer',
        name: 'reviewer',
        mode: 'continuable',
      },
      {
        kind: 'child',
        id: 'c2',
        parentId: 'c1',
        path: 'reviewer/checker',
        name: 'checker',
        label: 'Check the diff',
        mode: 'continuable',
      },
    ],
  })
  assert.deepEqual(frames, [
    { sessionId: 'c1', parentId: 'root', mode: 'continuable', path: 'reviewer', name: 'reviewer' },
    {
      sessionId: 'c2',
      parentId: 'c1',
      mode: 'continuable',
      path: 'reviewer/checker',
      name: 'checker',
      label: 'Check the diff',
    },
  ])
})

test('composes nested relative paths under the already-entered base path', () => {
  const frames = resolveSubagentFrames({
    currentSessionId: 'c1',
    targetId: 'c3',
    basePath: 'reviewer',
    rows: [
      { kind: 'child', id: 'c2', parentId: 'c1', path: 'checker', mode: 'continuable' },
      { kind: 'child', id: 'c3', parentId: 'c2', path: 'checker/leaf', mode: 'one-shot' },
    ],
  })
  assert.deepEqual(frames, [
    { sessionId: 'c2', parentId: 'c1', mode: 'continuable', path: 'reviewer/checker' },
    { sessionId: 'c3', parentId: 'c2', mode: 'one-shot', path: 'reviewer/checker/leaf' },
  ])
})

test('treats legacy rows without parentId as direct children', () => {
  const frames = resolveSubagentFrames({
    currentSessionId: 'root',
    targetId: 'c1',
    rows: [{ kind: 'child', id: 'c1', path: 'legacy', mode: 'one-shot' }],
  })
  assert.deepEqual(frames, [
    { sessionId: 'c1', parentId: 'root', mode: 'one-shot', path: 'legacy' },
  ])
})

test('rejects missing targets, diagnostics, missing parents and cycles', () => {
  assert.equal(
    resolveSubagentFrames({
      currentSessionId: 'root',
      targetId: 'missing',
      rows: [{ kind: 'child', id: 'c1', parentId: 'root', mode: 'continuable' }],
    }),
    undefined,
  )
  assert.equal(
    resolveSubagentFrames({
      currentSessionId: 'root',
      targetId: 'bad',
      rows: [{ kind: 'diagnostic', id: 'bad', parentId: 'root' }],
    }),
    undefined,
  )
  assert.equal(
    resolveSubagentFrames({
      currentSessionId: 'root',
      targetId: 'c2',
      rows: [{ kind: 'child', id: 'c2', parentId: 'missing-parent', mode: 'continuable' }],
    }),
    undefined,
  )
  assert.equal(
    resolveSubagentFrames({
      currentSessionId: 'root',
      targetId: 'a',
      rows: [
        { kind: 'child', id: 'a', parentId: 'b', mode: 'continuable' },
        { kind: 'child', id: 'b', parentId: 'a', mode: 'continuable' },
      ],
    }),
    undefined,
  )
})
