import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatJobClock,
  formatJobElapsed,
  formatMessageTime,
  formatTokenCount,
  formatTokenRate,
} from '../src/ui/format.js'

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

test('formatJobElapsed renders seconds, minutes and hours without locale text', () => {
  const now = new Date(2026, 11, 14, 12, 0, 0).getTime()
  assert.equal(formatJobElapsed(now, now), '0:00')
  assert.equal(formatJobElapsed(now - 5_000, now), '0:05')
  assert.equal(formatJobElapsed(now - 65_000, now), '1:05')
  assert.equal(formatJobElapsed(now - 3_725_000, now), '1:02:05')
  assert.equal(formatJobElapsed(now + 5_000, now), '0:00', 'a skewed start clamps to zero')
  assert.equal(formatJobElapsed(Number.NaN, now), '')
  assert.equal(formatJobElapsed(now, Number.NaN), '')
})

test('formatJobClock shorts the date for today and earlier years', () => {
  const now = new Date(2026, 11, 14, 12, 0, 0).getTime()
  const today = new Date(2026, 11, 14, 9, 5, 0).getTime()
  assert.equal(formatJobClock(today, now), '09:05')
  const earlierThisYear = new Date(2026, 0, 2, 23, 5, 0).getTime()
  assert.equal(formatJobClock(earlierThisYear, now), '01-02 23:05')
  const lastYear = new Date(2025, 11, 31, 23, 59, 0).getTime()
  assert.equal(formatJobClock(lastYear, now), '2025-12-31 23:59')
  assert.equal(formatJobClock(Number.NaN, now), '')
  assert.equal(formatJobClock(today, Number.NaN), '')
})

test('formatTokenRate keeps slow rates precise and rounds fast rates', () => {
  assert.equal(formatTokenRate(0), '0')
  assert.equal(formatTokenRate(4.5), '4.5')
  assert.equal(formatTokenRate(4.04), '4')
  assert.equal(formatTokenRate(9.96), '10')
  assert.equal(formatTokenRate(10), '10')
  assert.equal(formatTokenRate(42.4), '42')
  assert.equal(formatTokenRate(42.5), '43')
  assert.equal(formatTokenRate(-1), '0')
  assert.equal(formatTokenRate(Number.NaN), '0')
})
