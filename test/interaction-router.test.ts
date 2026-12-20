import assert from 'node:assert/strict'
import test from 'node:test'
import { DialogHost } from '../src/app/dialog-host.js'
import { InteractionRouter } from '../src/app/interaction-router.js'
import type { PromptService } from '../src/app/prompt-service.js'
import type {
  ApprovalOutcome,
  ApprovalPrompt,
  AskUserQuestionAnswer,
  QuestionPrompt,
} from '../src/core/interaction/types.js'
import type { InteractionDecision, InteractionKind } from '../src/core/interaction/router.js'

const approvalPrompt = { toolName: 'bash', reason: 'run tests' }
const questionPrompt = {
  request: { questions: [{ id: 'q1', question: 'Pick one', options: [{ label: 'A' }] }] },
}

function setup(options: { policy?: (kind: InteractionKind) => InteractionDecision; maxRecords?: number } = {}) {
  const dialogs = new DialogHost()
  const dialogCalls: string[] = []
  const prompts: Pick<PromptService, 'approval' | 'question'> = {
    approval: async (_prompt: ApprovalPrompt, _owner: object): Promise<ApprovalOutcome> => {
      dialogCalls.push('approval')
      return 'allowed-once'
    },
    question: async (_prompt: QuestionPrompt, _owner: object): Promise<AskUserQuestionAnswer> => {
      dialogCalls.push('question')
      return { answers: [{ id: 'q1', selected: ['A'] }] }
    },
  }
  const records: unknown[] = []
  const router = new InteractionRouter({
    dialogs,
    prompts,
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    ...(options.maxRecords === undefined ? {} : { maxRecords: options.maxRecords }),
    onRecord: (record) => records.push(record),
  })
  return { dialogs, dialogCalls, router, records }
}

function brokerPair() {
  let approvalCloses = 0
  let questionCloses = 0
  return {
    brokers: {
      approval: {
        close: () => {
          approvalCloses += 1
        },
      },
      question: {
        close: () => {
          questionCloses += 1
        },
      },
    },
    closes: () => ({ approval: approvalCloses, question: questionCloses }),
  }
}

test('current session approvals and questions route through the DialogHost prompts', async () => {
  const { router, dialogCalls, records } = setup()
  const hosts = router.createHosts('current')
  const pair = brokerPair()
  router.registerSession('current', hosts, pair.brokers)
  router.activate('current')

  assert.equal(await hosts.approval.approval(approvalPrompt), 'allowed-once')
  assert.deepEqual(await hosts.question.question(questionPrompt), { answers: [{ id: 'q1', selected: ['A'] }] })
  assert.deepEqual(dialogCalls, ['approval', 'question'])
  assert.deepEqual(records, [])
})

test('background session interactions fail closed immediately and are recorded', async () => {
  const { router, dialogCalls, records } = setup()
  const hosts = router.createHosts('parked')
  router.registerSession('parked', hosts, brokerPair().brokers)
  router.activate('current')

  assert.equal(await hosts.approval.approval(approvalPrompt), 'unavailable')
  await assert.rejects(
    hosts.question.question(questionPrompt) as Promise<unknown>,
    (error: unknown) => error instanceof Error && error.message === 'ASK_ABORTED',
  )
  assert.deepEqual(dialogCalls, [])
  assert.equal(records.length, 2)
})

test('the routing policy is replaceable for both current and background sessions', async () => {
  const routed: InteractionKind[] = []
  const { router, dialogCalls, records } = setup({
    policy: (kind) => {
      routed.push(kind)
      return { route: 'fail-closed', outcome: 'rejected', reason: `policy-${kind}` }
    },
  })
  const hosts = router.createHosts('current')
  router.registerSession('current', hosts, brokerPair().brokers)
  router.activate('current')

  assert.equal(await hosts.approval.approval(approvalPrompt), 'rejected')
  assert.deepEqual(dialogCalls, [])
  assert.deepEqual(routed, ['current'])
  assert.equal(records.length, 1)
})

test('activation closes the previous owner dialogs once and release/closeAll is idempotent', async () => {
  const { dialogs, router } = setup()
  const aHosts = router.createHosts('a')
  const aPair = brokerPair()
  router.registerSession('a', aHosts, aPair.brokers)
  router.activate('a')
  let settled = 0
  const pending = dialogs.open<string>({
    id: 'owner-dialog',
    priority: 'picker',
    scope: { owner: aHosts.owner },
    createView: () => ({ render: () => ['x'], handleInput: () => {} }),
    cancel: () => {
      settled += 1
      return { ok: true, value: 'cancelled' }
    },
  })
  const bHosts = router.createHosts('b')
  const bPair = brokerPair()
  router.registerSession('b', bHosts, bPair.brokers)
  router.activate('b')
  assert.equal(await pending, 'cancelled')
  assert.equal(settled, 1)
  assert.equal(dialogs.size, 0)

  router.releaseSession('a')
  router.releaseSession('a')
  assert.deepEqual(aPair.closes(), { approval: 1, question: 1 })
  router.closeAll('shutdown')
  router.closeAll('shutdown')
  assert.deepEqual(bPair.closes(), { approval: 1, question: 1 })
  assert.deepEqual(aPair.closes(), { approval: 1, question: 1 })
})

test('diagnostic records are bounded and support an injected capacity', async () => {
  const { router } = setup()
  const hosts = router.createHosts('parked')
  router.registerSession('parked', hosts, brokerPair().brokers)
  router.activate('current')
  for (let index = 0; index < 5_000; index += 1) {
    assert.equal(await hosts.approval.approval(approvalPrompt), 'unavailable')
  }
  assert.equal(router.records.length, 256)
  router.closeAll('shutdown')
  assert.equal(router.records.length, 256)

  const small = setup({ maxRecords: 4 }).router
  const smallHosts = small.createHosts('parked')
  small.registerSession('parked', smallHosts, brokerPair().brokers)
  small.activate('current')
  for (let index = 0; index < 10; index += 1) {
    assert.equal(await smallHosts.approval.approval(approvalPrompt), 'unavailable')
  }
  assert.equal(small.records.length, 4)
  assert.equal(small.records.at(-1)?.sessionId, 'parked')
})
