import type { Scheduler, ScheduledTimer } from '../../core/ports/scheduler.js'

export type { Scheduler, ScheduledTimer } from '../../core/ports/scheduler.js'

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

/** Build a scheduler backed by Node's real timers and the given clock. */
export function createSystemScheduler(now: () => number = Date.now): Scheduler {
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

/** Production scheduler using `Date.now` and Node timers. */
export const systemScheduler: Scheduler = createSystemScheduler()
