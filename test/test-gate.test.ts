import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultTestFiles, findUnexpectedWarnings } from '../scripts/test-gate.js'

test('unexpected listener and YAML warnings are detected', () => {
  const output = [
    '(node:44572) MaxListenersExceededWarning: Possible EventEmitter memory leak detected.',
    '(node:44114) [TAG_RESOLVE_FAILED] YAMLWarning: Unresolved tag: tag:yaml.org,2002:js',
    '(node:1) ExperimentalWarning: something',
  ].join('\n')
  assert.equal(findUnexpectedWarnings(output).length, 3)
})

test('clean test output and ordinary messages pass', () => {
  assert.deepEqual(findUnexpectedWarnings('✔ test name\nℹ pass 10\nno warning here\n'), [])
  assert.deepEqual(findUnexpectedWarnings('a warning: lowercase prose is fine\n'), [])
})

test('default suite discovers top-level test files only', () => {
  const files = defaultTestFiles()
  assert.ok(files.includes('test/bundle.test.ts'))
  assert.ok(files.every((path) => !path.includes('/live/')))
})
