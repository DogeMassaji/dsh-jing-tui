import type { I18n } from '../i18n/index.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Compact relative timestamp used by the Dock and the resume list. */
export function formatRelativeTime(timestamp: number, now: number, i18n: I18n): string {
  const delta = Math.max(0, now - timestamp)
  if (delta < MINUTE) return i18n.t('time.justNow')
  if (delta < HOUR) return i18n.t('time.minutesAgo', { count: Math.floor(delta / MINUTE) })
  if (delta < DAY) return i18n.t('time.hoursAgo', { count: Math.floor(delta / HOUR) })
  if (delta < 2 * DAY) return i18n.t('time.yesterday')
  if (delta < 7 * DAY) return i18n.t('time.daysAgo', { count: Math.floor(delta / DAY) })
  return formatDate(timestamp)
}

/** Local `YYYY-MM-DD HH:mm` without locale dependencies. */
export function formatDate(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Clock-only time (`HH:mm`) for same-day dock rows. */
export function formatClock(timestamp: number): string {
  const date = new Date(timestamp)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
