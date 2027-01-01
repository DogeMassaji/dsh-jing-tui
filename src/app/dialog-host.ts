/**
 * Single owner of the dock modal stack and dialog result promises.
 *
 * Views never create their own result promise; they receive settle handlers
 * and report an outcome through them. External closes (ctrl+c, owner/session
 * scope, shutdown) ask the request for a cancel outcome, so every opened
 * dialog always settles exactly once.
 */

export type DialogPriority = 'picker' | 'question' | 'approval'

export type CancelReason = 'escape' | 'ctrl-c' | 'scope' | 'session-switch' | 'shutdown'

export interface DialogScope {
  readonly owner?: object
  readonly sessionId?: string
}

/** Minimal component face the host needs; pi-tui components satisfy it. */
export interface DockModalView {
  render(width: number): readonly string[]
  handleInput(data: string): void
  invalidate?(): void
  readonly focused?: boolean
  readonly capturesViewportInput?: boolean
}

export interface DialogHandlers<T> {
  /** Settle with a value and remove the dialog. Safe to call repeatedly. */
  resolve(value: T): void
  /** Reject and remove the dialog. Safe to call repeatedly. */
  reject(error: unknown): void
}

export type DialogOutcome<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown }

export interface DialogRequest<T> {
  readonly id: string
  readonly priority: DialogPriority
  readonly scope?: DialogScope
  /** Build the view with handlers that settle this dialog. */
  createView(handlers: DialogHandlers<T>): DockModalView
  /**
   * Optional guard consulted before an external cancel settles this dialog.
   * Returning false leaves the dialog open and unresolved for this reason.
   */
  canCancel?(reason: CancelReason): boolean
  /** Outcome used when an external path closes this dialog. */
  cancel(reason: CancelReason): DialogOutcome<T>
  /** Cleanup invoked once when the dialog leaves the stack. */
  dispose?(): void
}

export interface DialogEntry<T = unknown> {
  readonly request: DialogRequest<T>
  readonly view: DockModalView
  readonly scope: DialogScope | undefined
}

export interface DialogHostOptions {
  /** Called after any stack change (open, settle, external cancel). */
  readonly onChange?: () => void
}

const PRIORITY: Record<DialogPriority, number> = {
  picker: 0,
  question: 1,
  approval: 2,
}

interface MutableEntry {
  readonly request: DialogRequest<unknown>
  readonly view: DockModalView
  readonly scope: DialogScope | undefined
  readonly resolve: (value: unknown) => void
  readonly reject: (error: unknown) => void
  settled: boolean
}

export class DialogHost {
  private readonly stack: MutableEntry[] = []
  private readonly onChange: (() => void) | undefined

  constructor(options: DialogHostOptions = {}) {
    this.onChange = options.onChange
  }

  get size(): number {
    return this.stack.length
  }

  get top(): DialogEntry | undefined {
    const entry = this.stack[this.stack.length - 1]
    return entry === undefined ? undefined : { request: entry.request, view: entry.view, scope: entry.scope }
  }

  /** Whether any dialog is open. */
  get hasOpen(): boolean {
    return this.stack.length > 0
  }

  /**
   * Open one dialog and return its result promise. The promise is created here,
   * never by the view or its controller.
   */
  open<T>(request: DialogRequest<T>): Promise<T> {
    return new Promise<T>((resolvePromise, rejectPromise) => {
      let entry: MutableEntry | undefined
      let earlySettled = false
      const finish = (settle: () => void): void => {
        if (entry?.settled === true || earlySettled) return
        if (entry === undefined) {
          // createView settled synchronously before the entry could be pushed.
          earlySettled = true
          settle()
          return
        }
        entry.settled = true
        const index = this.stack.indexOf(entry)
        if (index !== -1) this.stack.splice(index, 1)
        try {
          entry.request.dispose?.()
        } catch {
          // Disposal is isolated from promise settlement and stack updates.
        }
        if (index !== -1) this.notify()
        settle()
      }
      const resolve = (value: unknown): void => finish(() => resolvePromise(value as T))
      const reject = (error: unknown): void => finish(() => rejectPromise(error))
      const handlers: DialogHandlers<T> = {
        resolve: (value) => resolve(value),
        reject: (error) => reject(error),
      }
      let view: DockModalView
      try {
        view = request.createView(handlers)
      } catch (error) {
        rejectPromise(error)
        try {
          request.dispose?.()
        } catch {
          // Disposal is isolated; the original view-construction error wins.
        }
        return
      }
      if (earlySettled) {
        try {
          request.dispose?.()
        } catch {
          // Disposal is isolated from promise settlement.
        }
        return
      }
      entry = {
        request: request as DialogRequest<unknown>,
        view,
        scope: request.scope,
        resolve,
        reject,
        settled: false,
      }
      const priority = PRIORITY[request.priority]
      const index = this.stack.findIndex((candidate) => PRIORITY[candidate.request.priority] > priority)
      if (index === -1) this.stack.push(entry)
      else this.stack.splice(index, 0, entry)
      this.notify()
    })
  }

  /** Cancel the visible dialog with the given reason. */
  cancelTop(reason: CancelReason): boolean {
    const entry = this.stack[this.stack.length - 1]
    if (entry === undefined) return false
    return this.cancelEntry(entry, reason)
  }

  /** Cancel every dialog owned by one broker/scope owner, top-down. */
  closeOwner(owner: object, reason: CancelReason): number {
    return this.closeMatching((entry) => entry.scope?.owner === owner, reason)
  }

  /** Cancel every dialog scoped to one session, top-down. */
  closeSession(sessionId: string, reason: CancelReason): number {
    return this.closeMatching((entry) => entry.scope?.sessionId === sessionId, reason)
  }

  /** Cancel every open dialog, top-down. */
  closeAll(reason: CancelReason): number {
    return this.closeMatching(() => true, reason)
  }

  private closeMatching(predicate: (entry: MutableEntry) => boolean, reason: CancelReason): number {
    let closed = 0
    for (const entry of [...this.stack].reverse()) {
      if (!predicate(entry) || entry.settled) continue
      if (this.cancelEntry(entry, reason)) closed += 1
    }
    return closed
  }

  private cancelEntry(entry: MutableEntry, reason: CancelReason): boolean {
    if (entry.settled) return false
    let allowed = true
    try {
      allowed = entry.request.canCancel?.(reason) !== false
    } catch {
      allowed = true
    }
    if (!allowed) return false
    let outcome: DialogOutcome<unknown>
    try {
      outcome = entry.request.cancel(reason)
    } catch (error) {
      outcome = { ok: false, error }
    }
    // A cancel implementation may have settled the dialog through its captured
    // handlers already; the handler is idempotent and ignores a late outcome.
    if (outcome.ok) entry.resolve(outcome.value)
    else entry.reject(outcome.error)
    return true
  }

  private notify(): void {
    try {
      this.onChange?.()
    } catch {
      // A shell render failure must not break stack settlement.
    }
  }
}
