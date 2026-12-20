import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { Config } from '../src/index.js'

const schema = Config['~standard']

function issuesOf(
  value: unknown,
): readonly { readonly message: string; readonly path?: readonly (string | number)[] }[] {
  const result = schema.validate(value)
  return 'issues' in result ? result.issues : []
}

test('Config standard schema validates and normalizes cwd and sessionId', () => {
  assert.equal(schema.version, 1)
  assert.equal(schema.vendor, 'dsh-jing-tui')
  assert.deepEqual(schema.validate(undefined), { value: {} })
  assert.deepEqual(schema.validate(null), { value: {} })
  assert.deepEqual(schema.validate({}), { value: {} })
  assert.deepEqual(schema.validate({ cwd: ' /tmp/project ', sessionId: ' s1 ' }), {
    value: { cwd: resolve('/tmp/project'), sessionId: 's1' },
  })
  assert.deepEqual(schema.validate({ cwd: 'relative-path' }), { value: { cwd: resolve('relative-path') } })
  assert.deepEqual(schema.validate({ futureField: true }), { value: {} })
})

test('Config standard schema reports clear path diagnostics for invalid fields', () => {
  assert.deepEqual(issuesOf('not-an-object'), [{ message: 'config must be an object' }])
  assert.deepEqual(issuesOf([]), [{ message: 'config must be an object' }])
  assert.deepEqual(issuesOf({ cwd: '   ' }), [{ message: 'cwd must be a non-empty string', path: ['cwd'] }])
  assert.deepEqual(issuesOf({ cwd: 42 }), [{ message: 'cwd must be a non-empty string', path: ['cwd'] }])
  assert.deepEqual(issuesOf({ sessionId: '' }), [
    { message: 'sessionId must be a non-empty string', path: ['sessionId'] },
  ])
  assert.equal(issuesOf({ cwd: '', sessionId: 1 }).length, 2)
})
