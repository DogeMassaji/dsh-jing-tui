/** UI-only fallbacks when a component is exercised outside the composition root. */
import type { Scheduler, ScheduledTimer } from '../core/ports/scheduler.js'
import { createImageLineCodec, type ImageLineCodec } from '../core/text/sanitize.js'

function wrapTimeout(handle: ReturnType<typeof setTimeout>): ScheduledTimer {
  let cancelled = false
  return {
    cancel() {
      if (cancelled) return
      cancelled = true
      clearTimeout(handle)
    },
    unref() {
      handle.unref?.()
    },
  }
}

function wrapInterval(handle: ReturnType<typeof setInterval>): ScheduledTimer {
  let cancelled = false
  return {
    cancel() {
      if (cancelled) return
      cancelled = true
      clearInterval(handle)
    },
    unref() {
      handle.unref?.()
    },
  }
}

/** Fallback scheduler used when a view is constructed without injected composition wiring. */
export function createFallbackScheduler(now: () => number = Date.now): Scheduler {
  return {
    now,
    setTimeout(callback, ms) {
      return wrapTimeout(setTimeout(callback, ms))
    },
    setInterval(callback, ms) {
      return wrapInterval(setInterval(callback, ms))
    },
  }
}

export const fallbackScheduler: Scheduler = createFallbackScheduler()

/**
 * Deterministic fallback marker codec for direct view tests. The composition
 * root always injects a codec bound to a platform-generated per-process nonce.
 */
export const fallbackImageLineCodec: ImageLineCodec = createImageLineCodec('ui-default')
