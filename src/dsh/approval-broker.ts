import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'

export interface ApprovalPrompt {
  toolName: string
  reason?: string
  callId?: string
  signal?: AbortSignal
}

export interface ApprovalHost {
  approval(prompt: ApprovalPrompt): Promise<ApprovalOutcome>
  close?(): void
}

interface PendingApproval {
  prompt: ApprovalPrompt
  settled: boolean
  resolve: (outcome: ApprovalOutcome) => void
  onAbort: () => void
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
    for (const pending of this.queue.splice(0)) {
      this.settle(pending, 'cancelled')
    }
  }

  private enqueue(request: ApprovalRequest): Promise<ApprovalOutcome> {
    if (this.closed) return Promise.resolve('cancelled')
    if (request.signal?.aborted === true) return Promise.resolve('cancelled')

    return new Promise<ApprovalOutcome>((resolve) => {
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
        onAbort: () => {
          this.settle(pending, 'cancelled')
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
        try {
          const outcome = await this.host.approval(pending.prompt)
          this.settle(pending, outcome)
        } catch {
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
