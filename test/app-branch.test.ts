import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { AdmittedPromptContentPartLike } from '../src/core/ports/services.js'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { assistantMessage, resetFixtureSeq, turnEnd, turnStart, userMessage } from './fixtures/events.js'

const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const LOGO_URL = new URL('../docs/assets/Jing-logo.png', import.meta.url)

function at(event: SessionEvent, seq: number): SessionEvent {
  return { ...event, seq } as SessionEvent
}

class Registry implements AgentRegistryLike {
  readonly created: Array<Parameters<AgentRegistryLike['create']>[0]> = []
  readonly live = new Map<string, FakeAgent>()
  failCreate: Error | undefined
  slowCreate = false

  constructor(agent: FakeAgent) {
    this.live.set(agent.id, agent)
  }

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    if (this.failCreate !== undefined) throw this.failCreate
    if (this.slowCreate) await new Promise((resolve) => setTimeout(resolve, 50))
    this.created.push(options)
    const agent = new FakeAgent(String(options.sessionId), options.meta?.agentPreset)
    for (const event of options.seed ?? []) agent.log.push(event)
    this.live.set(agent.id, agent)
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.live.delete(agent.id)
      },
    }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    return this.create({ sessionId: options.resumeSessionId })
  }

  get(id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return this.live.get(String(id))?.asAgent()
  }
}

interface Harness {
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: Registry
  parent: FakeAgent
  now: { value: number }
  renamed: Array<{ title: string }>
  screen: () => string
}

function conversation(agent: FakeAgent): void {
  resetFixtureSeq()
  agent.emitSession(at(userMessage('first question'), 0))
  agent.emitSession(at(turnStart(), 1))
  agent.emitSession(at(assistantMessage('first answer'), 2))
  agent.emitSession(at(turnEnd('completed'), 3))
  agent.emitSession(at(userMessage('second question'), 4))
  agent.emitSession(at(turnStart(), 5))
  agent.emitSession(at(assistantMessage('second answer'), 6))
  agent.emitSession(at(turnEnd('completed'), 7))
}

async function harness(columns = 120, rows = 40, options: { failRename?: boolean } = {}): Promise<Harness> {
  const terminal = new FakeTerminal()
  terminal.columns = columns
  terminal.rows = rows
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const parent = new FakeAgent('parent', 'standard')
  const registry = new Registry(parent)
  const renamed: Array<{ title: string }> = []
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const runtime = new DshRuntime({
    agents: registry,
    sessionTitle: {
      rename: (_session, title) => {
        if (options.failRename === true) throw new Error('title service offline')
        renamed.push({ title })
        return { title }
      },
    },
    attachments: {
      readImage: async (ref) => ({ ref, data: imageBytes }),
      admitPromptContent: async (parts) => parts as unknown as AdmittedPromptContentPartLike[],
    },
    cwd: '/tmp/project',
  })
  const now = { value: 0 }
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clock: () => now.value,
    clipboard: {
      read: async () => ({ kind: 'image', image: { data: imageBytes, mediaType: 'image/png' } }),
    },
  })
  await app.start('parent')
  tui.renderNow(true)
  await tick()
  return {
    app,
    tui,
    terminal,
    registry,
    parent,
    now,
    renamed,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
  }
}

function editorText(app: App): string {
  return app.editorText
}

async function openBranch(h: Harness): Promise<void> {
  h.terminal.input('/fork')
  h.terminal.input('\r')
  await tick(30)
  h.tui.renderNow(true)
}

test('/fork opens the shared branch picker and /tree still opens the tree', async () => {
  const h = await harness()
  conversation(h.parent)
  await openBranch(h)
  const text = h.screen()
  assert.match(text, /Branch session/u)
  assert.match(text, /user\s+first question/u)
  assert.match(text, /assistant\s+first answer/u)
  assert.doesNotMatch(text, /thinking|bash/u)
  h.terminal.input('\u001b')
  await tick()

  h.terminal.input('/tree')
  h.terminal.input('\r')
  await tick(30)
  h.tui.renderNow(true)
  assert.match(h.screen(), /Session tree/u)
  assert.doesNotMatch(h.screen(), /Branch session/u)
  await h.app.quit(0)
})

test('double Esc within 400ms opens the picker; single or slow Esc does not', async () => {
  const h = await harness()
  conversation(h.parent)

  h.now.value = 1_000
  h.terminal.input('\u001b')
  h.now.value = 1_300
  h.terminal.input('\u001b')
  await tick(20)
  h.tui.renderNow(true)
  assert.match(h.screen(), /Branch session/u)
  h.terminal.input('\u001b')
  await tick(10)

  h.now.value = 5_000
  h.terminal.input('\u001b')
  h.now.value = 5_500
  h.terminal.input('\u001b')
  await tick(20)
  h.tui.renderNow(true)
  assert.doesNotMatch(h.screen(), /Branch session/u)
  await h.app.quit(0)
})

test('an unsent draft blocks double Esc and is never overwritten', async () => {
  const h = await harness()
  conversation(h.parent)
  h.terminal.input('draft')
  h.now.value = 1_000
  h.terminal.input('\u001b')
  h.now.value = 1_100
  h.terminal.input('\u001b')
  await tick(20)
  h.tui.renderNow(true)
  assert.doesNotMatch(h.screen(), /Branch session/u)
  assert.equal(editorText(h.app), 'draft')
  await h.app.quit(0)
})

test('a running session refuses /fork and esc interrupts instead of opening a branch', async () => {
  const h = await harness()
  conversation(h.parent)
  h.parent.status = 'running'

  h.now.value = 1_000
  h.terminal.input('\u001b')
  h.now.value = 1_100
  h.terminal.input('\u001b')
  await tick(20)
  h.tui.renderNow(true)
  assert.doesNotMatch(h.screen(), /Branch session/u)
  assert.ok(h.parent.cancels.length >= 1, 'esc interrupts the running session')
  assert.equal(h.registry.created.length, 0)

  await openBranch(h)
  assert.doesNotMatch(h.screen(), /Branch session/u)
  assert.match(h.screen(), /Finish or interrupt the current turn/u)
  assert.equal(h.registry.created.length, 0)
  await h.app.quit(0)
})

test('a user row forks before the message and refills it without sending', async () => {
  const h = await harness()
  conversation(h.parent)
  await openBranch(h)
  h.terminal.input('\u001b[A') // second user row
  h.terminal.input('\r')
  await tick(60)
  h.tui.renderNow(true)

  assert.equal(h.registry.created.length, 1)
  const options = h.registry.created[0]!
  assert.equal(options.inheritedEventCount, 4)
  assert.equal(options.seed?.length, 5, 'four inherited events plus the seed marker')
  assert.equal(options.seed?.at(-1)?.type, 'session/end-seed')
  assert.equal(options.meta?.parentSession, 'parent')
  assert.equal(options.meta?.isSeeded, true)
  assert.equal(options.meta?.agentPreset, 'standard')
  assert.equal(editorText(h.app), 'second question')
  const childId = String(options.sessionId)
  assert.equal(h.registry.live.get(childId)?.followups.length, 0, 'the refill is not auto-sent')
  assert.equal(h.parent.log.length, 8, 'the parent log is untouched')
  assert.ok(h.registry.get('parent' as never) !== undefined, 'the parent stays live for /resume')
  assert.doesNotMatch(h.screen(), /Branch session/u, 'the picker closes after success')
  await h.app.quit(0)
})

test('an assistant row forks inclusively and leaves the composer empty', async () => {
  const h = await harness()
  conversation(h.parent)
  await openBranch(h)
  h.terminal.input('\r') // latest row is the second assistant answer
  await tick(60)
  h.tui.renderNow(true)

  const options = h.registry.created[0]!
  assert.equal(options.inheritedEventCount, 7)
  assert.equal(options.seed?.length, 9, 'seven inherited events, the marker and the open-turn closer')
  assert.equal(editorText(h.app), '')
  await h.app.quit(0)
})

test('the first user message becomes an empty-history branch that refills the text', async () => {
  const h = await harness()
  conversation(h.parent)
  await openBranch(h)
  for (let index = 0; index < 3; index += 1) h.terminal.input('\u001b[A')
  h.terminal.input('\r')
  await tick(60)
  h.tui.renderNow(true)

  const options = h.registry.created[0]!
  assert.equal('seed' in options, false)
  assert.equal('inheritedEventCount' in options, false)
  assert.equal(options.meta?.parentSession, 'parent')
  assert.equal(editorText(h.app), 'first question')
  await h.app.quit(0)
})

test('a failed fork keeps the picker interactive and the current session bound', async () => {
  const h = await harness()
  conversation(h.parent)
  await openBranch(h)
  h.registry.failCreate = new Error('agent factory offline')
  h.terminal.input('\r')
  await tick(60)
  h.tui.renderNow(true)
  assert.equal(h.registry.created.length, 0)
  assert.match(h.screen(), /Branch session/u)
  assert.match(h.screen(), /Could not create branch/u)

  // The modal still owns the keyboard: Enter retries, it does not reach the editor.
  h.registry.failCreate = undefined
  h.terminal.input('\r')
  await tick(80)
  h.tui.renderNow(true)
  assert.equal(h.registry.created.length, 1)
  assert.doesNotMatch(h.screen(), /Branch session/u)
  await h.app.quit(0)
})

test('a second Enter while the first fork is still creating does not branch twice', async () => {
  const h = await harness()
  conversation(h.parent)
  await openBranch(h)
  h.registry.slowCreate = true
  h.terminal.input('\r')
  h.terminal.input('\r')
  await tick(120)
  h.tui.renderNow(true)
  assert.equal(h.registry.created.length, 1)
  await h.app.quit(0)
})

test('pending messages and pending images both refuse to open the picker', async () => {
  const h = await harness()
  conversation(h.parent)
  // A real inbox insertion while running becomes a pending submission; once
  // the turn is idle the pending row alone blocks branching.
  h.parent.status = 'running'
  h.parent.mirrorInbox = true
  h.terminal.input('queued')
  h.terminal.input('\r')
  await tick()
  h.parent.emitStatus('idle')
  await tick()
  await openBranch(h)
  assert.doesNotMatch(h.screen(), /Branch session/u)
  assert.match(h.screen(), /Finish or interrupt the current turn/u)
  const queued = h.parent.inbox.nextStep[0] ?? h.parent.inbox.nextTurn[0]
  assert.ok(queued !== undefined)
  h.parent.claimInbox(queued.id)
  await tick()

  h.terminal.input('\u0016')
  await tick()
  await openBranch(h)
  assert.doesNotMatch(h.screen(), /Branch session/u)
  assert.match(h.screen(), /Finish or interrupt the current turn/u)
  await h.app.quit(0)
})

test('the branch picker fits an 80x24 terminal', async () => {
  const h = await harness(80, 24)
  conversation(h.parent)
  await openBranch(h)
  for (const line of h.tui.getScreenLines()) {
    assert.ok(stripTerminalSequences(line).length <= 80, `too wide: ${line}`)
  }
  await h.app.quit(0)
})

test('opening and closing a dock modal clears a stale lone-Esc timestamp', async () => {
  const h = await harness()
  conversation(h.parent)
  h.now.value = 1_000
  h.terminal.input('\u001b')

  const pending = h.parent.emitApproval({
    agent: h.parent.asAgent(),
    toolName: 'bash',
    reason: 'confirm',
  } as never)
  await tick(20)
  h.tui.renderNow(true)
  assert.match(h.screen(), /Confirmation needed/u)
  h.terminal.input('\u001b')
  assert.equal(await pending, 'cancelled')
  await tick(20)

  h.now.value = 1_100
  h.terminal.input('\u001b')
  await tick(20)
  h.tui.renderNow(true)
  assert.doesNotMatch(h.screen(), /Branch session/u)
  await h.app.quit(0)
})

test('a forked session is renamed Fork: parent title before the switch', async () => {
  const h = await harness()
  conversation(h.parent)
  await openBranch(h)
  h.terminal.input('\u001b[A')
  h.terminal.input('\r')
  await tick(60)
  h.tui.renderNow(true)
  assert.deepEqual(h.renamed, [{ title: 'Fork: first question' }])
  await h.app.quit(0)
})

test('the generated parent title wins over the first user line', async () => {
  const h = await harness()
  conversation(h.parent)
  h.parent.emitSession({
    type: 'session/title',
    seq: 8,
    time: 9_000,
    data: { title: 'Parent title', messageSeqs: [], source: { kind: 'user' } },
  } as never)
  await tick(10)
  await openBranch(h)
  h.terminal.input('\r')
  await tick(60)
  assert.deepEqual(h.renamed, [{ title: 'Fork: Parent title' }])
  await h.app.quit(0)
})

test('a title failure never blocks the branch', async () => {
  const h = await harness(120, 40, { failRename: true })
  conversation(h.parent)
  await openBranch(h)
  h.terminal.input('\u001b[A')
  h.terminal.input('\r')
  await tick(60)
  h.tui.renderNow(true)
  assert.equal(h.registry.created.length, 1)
  assert.equal(editorText(h.app), 'second question')
  assert.deepEqual(h.renamed, [])
  await h.app.quit(0)
})
