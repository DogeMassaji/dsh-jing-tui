import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultTestFiles, findUnexpectedWarnings, runTests } from '../scripts/test-gate.js'

test('unexpected listener, YAML and unhandled warnings are detected', () => {
  const output = [
    '(node:44572) MaxListenersExceededWarning: Possible EventEmitter memory leak detected.',
    '(node:44114) [TAG_RESOLVE_FAILED] YAMLWarning: Unresolved tag: tag:yaml.org,2002:js',
    '(node:1) ExperimentalWarning: something',
  ].join('\n')
  assert.equal(findUnexpectedWarnings(output).length, 3)
  assert.equal(findUnexpectedWarnings('TAG_RESOLVE_FAILED without prefix').length, 1)
  assert.equal(findUnexpectedWarnings('Unhandled rejection in worker').length, 1)
  assert.equal(findUnexpectedWarnings('UnhandledPromiseRejectionWarning: x').length, 1)
})

test('clean test output and ordinary messages pass', () => {
  assert.deepEqual(findUnexpectedWarnings('✔ test name\nℹ pass 10\nno warning here\n'), [])
  assert.deepEqual(findUnexpectedWarnings('a warning: lowercase prose is fine\n'), [])
})

test('default suite discovers top-level test files only', () => {
  const files = defaultTestFiles()
  assert.ok(files.includes('test/bundle.test.ts'))
  assert.ok(files.every((path) => !path.includes('/live/')))
  assert.ok(files.every((path) => !path.includes('/l6/')))
  assert.equal(
    files.some((path) => path.includes('bench-resume')),
    false,
    'L6 bench tests stay out of the default suite',
  )
  assert.ok(files.every((path) => path.startsWith('test/') && path.endsWith('.test.ts')))
  assert.equal(
    files.some((path) => path.includes('scripts/') || path.endsWith('bench-resume.ts')),
    false,
    'bench-resume script stays an L6 opt-in, not part of the default test glob',
  )
})

test('runTests preserves exit codes and turns warnings into failure', async () => {
  const quiet = { command: process.execPath, forward: false }
  assert.equal(await runTests([], { ...quiet, args: ['-e', "console.log('ok')"] }), 0)
  assert.equal(await runTests([], { ...quiet, args: ['-e', 'process.exit(3)'] }), 3)
  assert.equal(
    await runTests([], { ...quiet, args: ['-e', "console.error('(node:1) MaxListenersExceededWarning: leak')"] }),
    1,
  )
  assert.equal(await runTests([], { ...quiet, args: ['-e', "console.error('TAG_RESOLVE_FAILED: bad tag')"] }), 1)
})
