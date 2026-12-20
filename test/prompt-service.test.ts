import assert from 'node:assert/strict'
import test from 'node:test'
import { DialogHost } from '../src/app/dialog-host.js'
import type { CommandChoice } from '../src/core/command/commands.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { PromptService } from '../src/app/prompt-service.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

function setup(options: { modalMaxRows?: () => number; dockWindowSize?: () => number } = {}): {
  host: DialogHost
  service: PromptService
  renders: number[]
} {
  const renders: number[] = []
  const host = new DialogHost()
  const service = new PromptService({
    dialogs: host,
    i18n,
    theme,
    modalMaxRows: options.modalMaxRows ?? (() => 20),
    dockWindowSize: options.dockWindowSize ?? (() => 8),
    requestRender: (force) => renders.push(force === true ? 1 : 0),
  })
  return { host, service, renders }
}

function choice(): CommandChoice {
  return {
    title: 'Pick',
    hint: 'hint',
    items: [
      { id: 'a', label: 'Alpha', active: true, default: true },
      { id: 'b', label: 'Beta' },
    ],
  }
}

test('choose navigates, supports Shift+Enter default and resolves the selected id', async () => {
  const { host, service, renders } = setup()
  const defaults: string[] = []
  const pending = service.choose({
    ...choice(),
    onDefault: (id) => {
      defaults.push(id)
      return true
    },
  })
  assert.equal(host.size, 1)
  const view = host.top?.view
  assert.ok(view !== undefined)
  view.handleInput('\u001b[13;2u')
  assert.deepEqual(defaults, ['a'])
  assert.equal(renders.length, 1)
  assert.equal(host.size, 1, 'Shift+Enter keeps the picker open')
  view.handleInput('\u001b[B')
  view.handleInput('\r')
  assert.equal(await pending, 'b')
  assert.equal(host.size, 0)
})

test('choose resolves undefined on escape and external close', async () => {
  const { host, service } = setup()
  const cancelled = service.choose(choice())
  host.top?.view.handleInput('\u001b')
  assert.equal(await cancelled, undefined)

  const closed = service.choose(choice())
  assert.equal(host.closeAll('shutdown'), 1)
  assert.equal(await closed, undefined)
  assert.equal(host.size, 0)
})

test('choose supports aborting through an AbortSignal and cleans up after settling', async () => {
  const { host, service } = setup()
  const before = new AbortController()
  before.abort()
  assert.equal(await service.choose(choice(), before.signal), undefined)
  assert.equal(host.size, 0)

  const during = new AbortController()
  const pending = service.choose(choice(), during.signal)
  assert.equal(host.size, 1)
  during.abort()
  assert.equal(await pending, undefined)
  assert.equal(host.size, 0)
  // Aborting an already-settled prompt is a no-op.
  during.abort()
})

test('text, secret and multi-select prompts resolve values and honour abort signals', async () => {
  const { host, service } = setup()
  const text = service.askText({ title: 'Name', hint: 'hint', value: 'old' })
  host.top?.view.handleInput('!')
  host.top?.view.handleInput('\r')
  assert.equal(await text, 'old!')

  const secret = service.askSecret({ title: 'Secret', hint: 'hint', placeholder: 'key' })
  host.top?.view.handleInput('sk-')
  for (const char of 'abc') host.top?.view.handleInput(char)
  host.top?.view.handleInput('\r')
  assert.equal(await secret, 'sk-abc')

  const multi = service.askMultiSelect({
    title: 'Models',
    hint: 'hint',
    items: [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ],
  })
  host.top?.view.handleInput(' ')
  host.top?.view.handleInput('\u001b[B')
  host.top?.view.handleInput(' ')
  host.top?.view.handleInput('\r')
  assert.deepEqual(await multi, ['a', 'b'])

  const controller = new AbortController()
  const aborted = service.askText({ title: 'Name', hint: 'hint', signal: controller.signal })
  controller.abort()
  assert.equal(await aborted, undefined)
  assert.equal(host.size, 0)

  const abortedSecret = service.askSecret({ title: 'Secret', hint: 'hint', signal: controller.signal })
  assert.equal(await abortedSecret, undefined)
  const abortedMulti = service.askMultiSelect({
    title: 'Models',
    hint: 'hint',
    items: [{ id: 'a', label: 'A' }],
    signal: controller.signal,
  })
  assert.equal(await abortedMulti, undefined)
})

test('confirm and review prompts cancel safely and return booleans', async () => {
  const { host, service } = setup()
  const confirmed = service.confirm({ title: 'Delete?', hint: 'hint' })
  host.top?.view.handleInput('\u001b[B')
  host.top?.view.handleInput('\r')
  assert.equal(await confirmed, true)

  const cancelled = service.confirm({ title: 'Delete?', hint: 'hint' })
  host.top?.view.handleInput('\u001b')
  assert.equal(await cancelled, false)

  const review = service.confirmReview({
    title: 'Review',
    lines: [{ label: 'route', value: 'openai' }],
    warnings: ['warn'],
  })
  host.top?.view.handleInput('\r')
  assert.equal(await review, true)

  const rejectedReview = service.confirmReview({ title: 'Review', lines: [], warnings: [] })
  host.top?.view.handleInput('\u001b')
  assert.equal(await rejectedReview, false)
})

test('approval settles once and owner close cancels it', async () => {
  const { host, service } = setup()
  const owner = {}
  const allowed = service.approval({ toolName: 'bash', reason: 'run' }, owner)
  assert.equal(host.top?.request.priority, 'approval')
  host.top?.view.handleInput('\r')
  assert.equal(await allowed, 'allowed-once')
  assert.equal(host.size, 0)

  const cancelled = service.approval({ toolName: 'bash', reason: 'run' }, owner)
  assert.equal(host.closeOwner(owner, 'scope'), 1)
  assert.equal(await cancelled, 'cancelled')

  const shutdown = service.approval({ toolName: 'bash', reason: 'run' }, owner)
  host.closeAll('shutdown')
  assert.equal(await shutdown, 'cancelled')
})

test('question answers once and rejects with ASK_ABORTED when closed', async () => {
  const { host, service } = setup()
  const owner = {}
  const request = {
    questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }, { label: 'B' }] }],
  }
  const answered = service.question({ request } as never, owner)
  assert.equal(host.top?.request.priority, 'question')
  host.top?.view.handleInput('\r')
  assert.deepEqual(await answered, { answers: [{ id: 'q1', selected: ['A'] }] })

  const cancelled = service.question({ request } as never, owner)
  host.closeOwner(owner, 'scope')
  await assert.rejects(cancelled, (error: unknown) => {
    return error instanceof Error && error.name === 'AbortError' && error.message === 'ASK_ABORTED'
  })
  assert.equal(host.size, 0)
})

test('question modal respects the dock row budget like approval', async () => {
  const { host, service } = setup({ modalMaxRows: () => 9 })
  const owner = {}
  const request = {
    questions: [
      {
        id: 'q1',
        question: 'A very long question '.repeat(8),
        detail: 'Detail '.repeat(30),
        options: Array.from({ length: 12 }, (_, index) => ({ label: `Option ${index}` })),
      },
    ],
  }
  const pending = service.question({ request } as never, owner)
  assert.equal(host.size, 1)
  const lines = host.top?.view.render(40) ?? []
  assert.ok(lines.length <= 9, `expected at most 9 rows, got ${lines.length}`)
  assert.match(lines.join('\n'), /Question 1 \/ 1/u)
  host.closeAll('shutdown')
  await assert.rejects(pending, (error: unknown) => error instanceof Error && error.name === 'AbortError')
})

test('approval and question abort signals close their modal and settle the prompt', async () => {
  const { host, service } = setup()
  const owner = {}
  const approvalController = new AbortController()
  const approval = service.approval({ toolName: 'bash', reason: 'run', signal: approvalController.signal }, owner)
  assert.equal(host.size, 1)
  approvalController.abort()
  assert.equal(await approval, 'cancelled')
  assert.equal(host.size, 0, 'the abort closes the approval modal')

  const questionController = new AbortController()
  const question = service.question(
    {
      request: { questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }] }] },
      signal: questionController.signal,
    },
    owner,
  )
  assert.equal(host.size, 1)
  questionController.abort()
  await assert.rejects(question, (error: unknown) => {
    return error instanceof Error && error.name === 'AbortError' && error.message === 'ASK_ABORTED'
  })
  assert.equal(host.size, 0, 'the abort closes the question modal')
})
