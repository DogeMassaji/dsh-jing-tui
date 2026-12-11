import assert from 'node:assert/strict'
import test from 'node:test'
import { formatMessageTime, formatTokenCount } from '../src/ui/format.js'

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

test('formatMessageTime shows only the clock on the current local day', () => {
  const at = new Date(2026, 11, 11, 9, 5, 7).getTime()
  const later = new Date(2026, 11, 11, 23, 59, 59).getTime()
  assert.equal(formatMessageTime(at, later), '09:05:07')
})

test('formatMessageTime adds the local date when the message is from another day', () => {
  const at = new Date(2026, 0, 2, 23, 5, 9).getTime()
  const nextDay = new Date(2026, 0, 3, 0, 0, 1).getTime()
  assert.equal(formatMessageTime(at, nextDay), '2026/01/02 23:05:09')
  const nextYear = new Date(2027, 0, 1, 0, 0, 0).getTime()
  assert.equal(formatMessageTime(at, nextYear), '2026/01/02 23:05:09')
})

test('formatMessageTime is empty for an unusable timestamp', () => {
  const now = new Date(2026, 11, 11, 12, 0, 0).getTime()
  assert.equal(formatMessageTime(Number.NaN, now), '')
  assert.equal(formatMessageTime(Infinity, now), '')
})
