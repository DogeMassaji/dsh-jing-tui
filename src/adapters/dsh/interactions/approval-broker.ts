import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { ApprovalHost, ApprovalOutcome, ApprovalPrompt } from '../../../core/interaction/types.js'

export type { ApprovalHost, ApprovalOutcome, ApprovalPrompt } from '../../../core/interaction/types.js'

interface PendingApproval {
  prompt: ApprovalPrompt
  settled: boolean
  resolve: (outcome: ApprovalOutcome) => void
  onAbort: () => void
  abortWait: Promise<void>
  signalAbort: () => void
}

/**
 * Agent-scoped approval answerer. Requests are queued FIFO and exactly one is
 * presented at a time; cancellation and teardown always settle the promise.
 */
export class ApprovalBroker {
  private readonly agent: Agent
  private readonly host: ApprovalHost
  private readonly unsubscribe: () => boolean
  private readonly queue: PendingApproval[] = []
  private active: PendingApproval | undefined
  private pumping = false
  private closed = false

  constructor(agent: Agent, host: ApprovalHost) {
    this.agent = agent
    this.host = host
    this.unsubscribe = agent.ctx.on('approval/request', (request, next) => {
      if (request.agent !== this.agent) return next()
      return this.enqueue(request)
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.unsubscribe()
    this.host.close?.()
    const active = this.active
    if (active !== undefined) {
      this.settle(active, 'cancelled')
      active.signalAbort()
    }
    for (const pending of this.queue.splice(0)) {
      this.settle(pending, 'cancelled')
      pending.signalAbort()
    }
  }

  private enqueue(request: ApprovalRequest): Promise<ApprovalOutcome> {
    if (this.closed) return Promise.resolve('cancelled')
    if (request.signal?.aborted === true) return Promise.resolve('cancelled')

    return new Promise<ApprovalOutcome>((resolve) => {
      let signalAbort!: () => void
      const abortWait = new Promise<void>((settle) => {
        signalAbort = settle
      })
      const pending: PendingApproval = {
        prompt: {
          toolName: request.toolName,
          ...(request.displayReason?.en === undefined && request.reason === undefined
            ? {}
            : { reason: request.displayReason?.en ?? request.reason }),
          ...(request.callId === undefined ? {} : { callId: request.callId }),
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        },
        settled: false,
        resolve,
        abortWait,
        signalAbort,
        onAbort: () => {
          this.settle(pending, 'cancelled')
          signalAbort()
          this.pump()
        },
      }
      request.signal?.addEventListener('abort', pending.onAbort, { once: true })
      this.queue.push(pending)
      this.pump()
    })
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.closed) return
    this.pumping = true
    try {
      while (!this.closed) {
        const pending = this.queue.shift()
        if (pending === undefined) break
        if (pending.settled) continue
        this.active = pending
        try {
          // Race the host prompt against abort/close so one abandoned modal
          // can never hold the queue behind a settled request.
          const result = await Promise.race([
            this.host.approval(pending.prompt).then(
              (outcome) => ({ kind: 'outcome' as const, outcome }),
              () => ({ kind: 'error' as const }),
            ),
            pending.abortWait.then(() => ({ kind: 'aborted' as const })),
          ])
          if (this.active === pending) this.active = undefined
          if (pending.settled || this.closed || result.kind === 'aborted') continue
          this.settle(pending, result.kind === 'outcome' ? result.outcome : 'unavailable')
        } catch {
          if (this.active === pending) this.active = undefined
          this.settle(pending, 'unavailable')
        }
      }
    } finally {
      this.pumping = false
    }
  }

  private settle(pending: PendingApproval, outcome: ApprovalOutcome): void {
    if (pending.settled) return
    pending.settled = true
    pending.prompt.signal?.removeEventListener('abort', pending.onAbort)
    pending.resolve(outcome)
  }
}
