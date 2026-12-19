/** Opaque timer handle returned by a {@link Scheduler}. */
export interface ScheduledTimer {
  /** Stop the timer; safe to call more than once. */
  cancel(): void
  /** Keep the timer from holding the process open when the runtime supports it. */
  unref?(): void
}

/**
 * Injectable clock and timer source.
 *
 * UI flows and components must use this instead of global timers so tests can
 * drive time deterministically and assert that teardown leaves nothing behind.
 */
export interface Scheduler {
  /** Current wall-clock milliseconds. */
  now(): number
  /** Schedule one callback after `ms` milliseconds. */
  setTimeout(callback: () => void, ms: number): ScheduledTimer
  /** Schedule a repeating callback every `ms` milliseconds. */
  setInterval(callback: () => void, ms: number): ScheduledTimer
}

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
