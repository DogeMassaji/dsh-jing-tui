import assert from 'node:assert/strict'
import test from 'node:test'
import { formatTokenCount } from '../src/ui/format.js'

test('formatTokenCount keeps three or four visible characters', () => {
  assert.equal(formatTokenCount(0), '0')
  assert.equal(formatTokenCount(999), '999')
  assert.equal(formatTokenCount(1000), '1k')
  assert.equal(formatTokenCount(1234), '1.2k')
  assert.equal(formatTokenCount(9999), '10k')
  assert.equal(formatTokenCount(10_000), '10k')
  assert.equal(formatTokenCount(49_369), '49k')
  assert.equal(formatTokenCount(999_499), '999k')
  assert.equal(formatTokenCount(999_500), '1M')
  assert.equal(formatTokenCount(999_999), '1M')
  assert.equal(formatTokenCount(1_000_000), '1M')
  assert.equal(formatTokenCount(1_500_000), '1.5M')
  assert.equal(formatTokenCount(-1), '0')
  assert.equal(formatTokenCount(Number.NaN), '0')
})
