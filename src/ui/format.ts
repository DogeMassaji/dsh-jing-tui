import type { I18n } from '../i18n/index.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Compact relative timestamp used by the resume list. */
export function formatRelativeTime(timestamp: number, now: number, i18n: I18n): string {
  const delta = Math.max(0, now - timestamp)
  if (delta < MINUTE) return i18n.t('time.justNow')
  if (delta < HOUR) return i18n.t('time.minutesAgo', { count: Math.floor(delta / MINUTE) })
  if (delta < DAY) return i18n.t('time.hoursAgo', { count: Math.floor(delta / HOUR) })
  if (delta < 2 * DAY) return i18n.t('time.yesterday')
  if (delta < 7 * DAY) return i18n.t('time.daysAgo', { count: Math.floor(delta / DAY) })
  return formatDate(timestamp)
}

/**
 * Compact token count for the status bar and context detail, mirroring pi's
 * footer thresholds: `999` → `999`, `1234` → `1.2k`, `49369` → `49k`,
 * `1_000_000` → `1M`.
 */
export function formatTokenCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '0'
  if (count < 1000) return String(Math.round(count))
  if (count < 10_000) {
    const thousands = count / 1000
    return thousands >= 9.95 ? '10k' : `${stripZero(thousands)}k`
  }
  if (count < 1_000_000) {
    const thousands = Math.round(count / 1000)
    return thousands >= 1000 ? '1M' : `${thousands}k`
  }
  if (count < 10_000_000) return `${stripZero(count / 1_000_000)}M`
  return `${Math.round(count / 1_000_000)}M`
}

/**
 * Live token-rate text inside the status bar: values under ten keep one
 * decimal (dropping `.0`) so slow streams still move; larger values round.
 */
export function formatTokenRate(rate: number): string {
  if (!Number.isFinite(rate) || rate < 0) return '0'
  if (rate >= 10) return String(Math.round(rate))
  const rounded = Math.round(rate * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/** `1.0` → `1`, `1.5` unchanged: keeps the status bar three characters wide for round values. */
function stripZero(value: number): string {
  return value.toFixed(1).replace(/\.0$/u, '')
}

/** Local `YYYY-MM-DD HH:mm` without locale dependencies. */
export function formatDate(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * User-message clock: `HH:MM:SS` for today, `YYYY/MM/DD HH:MM:SS` otherwise.
 * Local time, 24-hour clock, no locale dependency. An unusable timestamp yields
 * an empty string so the caller can omit the clock instead of printing `NaN`.
 */
export function formatMessageTime(timestamp: number, now: number): string {
  if (!Number.isFinite(timestamp) || !Number.isFinite(now)) return ''
  const date = new Date(timestamp)
  const current = new Date(now)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate()
  if (sameDay) return clock
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${clock}`
}

/**
 * Running-job elapsed time, language-independent: `M:SS` under an hour and
 * `H:MM:SS` above it. Negative or unusable clocks clamp to `0:00` / an empty
 * string so a skewed start time never prints `NaN`.
 */
export function formatJobElapsed(startedAt: number, now: number): string {
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return ''
  const total = Math.max(0, Math.floor((now - startedAt) / 1_000))
  const hours = Math.floor(total / 3_600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`
  return `${minutes}:${pad(seconds)}`
}

/**
 * Settled-job completion clock in local time: `HH:MM` today, `MM-DD HH:MM`
 * earlier this year, `YYYY-MM-DD HH:MM` across years. No locale dependency;
 * an unusable timestamp yields an empty string.
 */
export function formatJobClock(timestamp: number, now: number): string {
  if (!Number.isFinite(timestamp) || !Number.isFinite(now)) return ''
  const date = new Date(timestamp)
  const current = new Date(now)
  const pad = (value: number): string => String(value).padStart(2, '0')
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (date.getFullYear() !== current.getFullYear()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
  }
  const sameDay = date.getMonth() === current.getMonth() && date.getDate() === current.getDate()
  if (sameDay) return clock
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}
