import type { Scheduler, ScheduledTimer } from '../src/core/ports/scheduler.js'

interface FakeTimer {
  id: number
  readonly callback: () => void
  readonly interval: number | undefined
  due: number
  active: boolean
}

/**
 * Deterministic scheduler for tests: time only moves when `advance` is called
 * and every active timer can be inspected or cancelled through its handle.
 */
export class FakeScheduler implements Scheduler {
  private clock: number
  private nextId = 1
  private readonly timers = new Map<number, FakeTimer>()

  constructor(now = 0) {
    this.clock = now
  }

  now(): number {
    return this.clock
  }

  /** Number of timers still scheduled (intervals count once). */
  get activeCount(): number {
    return this.timers.size
  }

  /** Pending one-shot and interval delays, for focused assertions. */
  get delays(): number[] {
    return [...this.timers.values()].map((timer) => Math.max(0, timer.due - this.clock)).sort((a, b) => a - b)
  }

  setTimeout(callback: () => void, ms: number): ScheduledTimer {
    return this.add(callback, ms, undefined)
  }

  setInterval(callback: () => void, ms: number): ScheduledTimer {
    return this.add(callback, ms, Math.max(1, ms))
  }

  /** Move the clock forward and run every timer that becomes due, in order. */
  advance(ms: number): void {
    const target = this.clock + Math.max(0, ms)
    while (true) {
      let next: FakeTimer | undefined
      for (const timer of this.timers.values()) {
        if (timer.due > target) continue
        if (next === undefined || timer.due < next.due || (timer.due === next.due && timer.id < next.id)) {
          next = timer
        }
      }
      if (next === undefined) break
      this.clock = Math.max(this.clock, next.due)
      if (next.interval === undefined) {
        next.active = false
        this.timers.delete(next.id)
      } else {
        next.due += next.interval
      }
      next.callback()
    }
    this.clock = target
  }

  /** Cancel every remaining timer (useful in teardown assertions). */
  cancelAll(): void {
    for (const timer of this.timers.values()) timer.active = false
    this.timers.clear()
  }

  private add(callback: () => void, ms: number, interval: number | undefined): ScheduledTimer {
    const timer: FakeTimer = {
      id: this.nextId++,
      callback,
      interval,
      due: this.clock + Math.max(0, ms),
      active: true,
    }
    this.timers.set(timer.id, timer)
    return {
      cancel: () => {
        if (!timer.active) return
        timer.active = false
        this.timers.delete(timer.id)
      },
      unref: () => {},
    }
  }
}
