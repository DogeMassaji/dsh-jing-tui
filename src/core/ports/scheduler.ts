/** Injectable clock and timer port; UI/app code must use it instead of global timers. */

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
