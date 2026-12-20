import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionRequest,
  QuestionHost,
  QuestionPrompt,
} from '../../../core/interaction/types.js'

export type {
  AskUserQuestionAnswer,
  AskUserQuestionRequest,
  QuestionHost,
  QuestionPrompt,
} from '../../../core/interaction/types.js'

interface PendingQuestion {
  prompt: QuestionPrompt
  settled: boolean
  resolve: (answer: AskUserQuestionAnswer) => void
  reject: (error: unknown) => void
  onAbort: () => void
  abortWait: Promise<void>
  signalAbort: () => void
}

export function abortedQuestion(): Error {
  const error = new Error('ASK_ABORTED')
  error.name = 'AbortError'
  return error
}

/**
 * Agent-scoped user-question answerer. The modal is shown one request at a
 * time; abort and teardown reject with ASK_ABORTED so the caller never hangs.
 */
export class QuestionBroker {
  private readonly agent: Agent
  private readonly host: QuestionHost
  private readonly unsubscribe: () => boolean
  private readonly queue: PendingQuestion[] = []
  private active: PendingQuestion | undefined
  private pumping = false
  private closed = false

  constructor(agent: Agent, host: QuestionHost) {
    this.agent = agent
    this.host = host
    this.unsubscribe = agent.ctx.on('user-questions/request', (request, next) => {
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
      this.reject(active)
      active.signalAbort()
    }
    for (const pending of this.queue.splice(0)) {
      this.reject(pending)
      pending.signalAbort()
    }
  }

  private enqueue(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> {
    if (this.closed) return Promise.reject(abortedQuestion())
    if (request.signal?.aborted === true) return Promise.reject(abortedQuestion())

    return new Promise<AskUserQuestionAnswer>((resolve, reject) => {
      let signalAbort!: () => void
      const abortWait = new Promise<void>((settle) => {
        signalAbort = settle
      })
      const pending: PendingQuestion = {
        prompt: { request, ...(request.signal === undefined ? {} : { signal: request.signal }) },
        settled: false,
        resolve,
        reject,
        abortWait,
        signalAbort,
        onAbort: () => {
          this.reject(pending)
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
          const result = await Promise.race([
            this.host.question(pending.prompt).then(
              (answer) => ({ kind: 'answer' as const, answer }),
              (error: unknown) => ({ kind: 'error' as const, error }),
            ),
            pending.abortWait.then(() => ({ kind: 'aborted' as const })),
          ])
          if (this.active === pending) this.active = undefined
          if (pending.settled || this.closed || result.kind === 'aborted') continue
          if (result.kind === 'answer') this.resolve(pending, result.answer)
          else this.reject(pending, result.error)
        } catch (error) {
          if (this.active === pending) this.active = undefined
          this.reject(pending, error)
        }
      }
    } finally {
      this.pumping = false
    }
  }

  private resolve(pending: PendingQuestion, answer: AskUserQuestionAnswer): void {
    if (pending.settled) return
    pending.settled = true
    pending.prompt.signal?.removeEventListener('abort', pending.onAbort)
    pending.resolve(answer)
  }

  private reject(pending: PendingQuestion, error: unknown = abortedQuestion()): void {
    if (pending.settled) return
    pending.settled = true
    pending.prompt.signal?.removeEventListener('abort', pending.onAbort)
    pending.reject(error)
  }
}
