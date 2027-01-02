import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import type { AgentRegistryLike } from '../src/adapters/dsh/session-host.js'
import { DshRuntime } from '../src/adapters/dsh/session-host.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { App } from '../src/app/tui-app.js'
import type { SubagentDescendantLike, SubagentPromptInputLike, SubagentsLike } from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { assistantMessage, resetFixtureSeq, turnStart, userMessage } from './fixtures/events.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

interface HeaderFields {
  readonly cwd?: string
  readonly origin?: string
  readonly parentSession?: string
  readonly agentPreset?: string
}

function setHeader(agent: FakeAgent, fields: HeaderFields): void {
  const header = (agent.session as unknown as { header: Record<string, unknown> }).header
  Object.assign(header, fields)
}

function headerOf(agent: FakeAgent): Record<string, unknown> {
  const header = (agent.session as unknown as { header: Record<string, unknown> }).header
  return { id: agent.id, createdAt: 1, ...header }
}

interface ColdSession {
  readonly header: {
    readonly id: string
    readonly createdAt: number
    readonly cwd?: string
    readonly origin?: string
    readonly parentSession?: string
    readonly agentPreset?: string
  }
  readonly events: SessionEvent[]
}

interface Observation {
  readonly source: 'live' | 'prepared'
  readonly header: Record<string, unknown>
  readonly inheritedEventCount: number
  readonly events: readonly SessionEvent[]
  readonly cursor: number
  retain(): Observation
  [Symbol.dispose](): void
}

function makeObservation(
  source: 'live' | 'prepared',
  header: Record<string, unknown>,
  events: readonly SessionEvent[],
): Observation {
  const observation: Observation = {
    source,
    header,
    inheritedEventCount: 0,
    events: [...events],
    cursor: events.at(-1)?.seq ?? -1,
    retain: () => observation,
    [Symbol.dispose]: () => {},
  }
  return observation
}

class MultiRegistry implements AgentRegistryLike {
  readonly agents = new Map<string, FakeAgent>()
  readonly created: string[] = []
  readonly resumed: string[] = []
  readonly disposed: string[] = []

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    const id = String(options.sessionId)
    const agent = new FakeAgent(id)
    const Cwd = (options.meta as { cwd?: string } | undefined)?.cwd
    setHeader(agent, {
      ...(Cwd === undefined ? {} : { cwd: Cwd }),
      ...(options.meta?.agentPreset === undefined ? {} : { agentPreset: options.meta.agentPreset }),
    })
    this.agents.set(id, agent)
    this.created.push(id)
    return { agent: agent.asAgent(), dispose: async () => this.dispose(id, agent) }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    const id = String(options.resumeSessionId)
    this.resumed.push(id)
    const agent = this.agents.get(id) ?? new FakeAgent(id)
    setHeader(agent, { cwd: '/tmp/project' })
    this.agents.set(id, agent)
    return { agent: agent.asAgent(), dispose: async () => this.dispose(id, agent) }
  }

  get(id?: unknown): Agent | undefined {
    if (id === undefined) return undefined
    return this.agents.get(String(id))?.asAgent()
  }

  liveAgent(id: string, fields: HeaderFields & { readonly status?: 'idle' | 'running' } = {}): FakeAgent {
    const agent = new FakeAgent(id)
    if (fields.status !== undefined) agent.status = fields.status
    setHeader(agent, {
      cwd: fields.cwd ?? '/tmp/project',
      origin: fields.origin ?? 'subagent',
      ...(fields.parentSession === undefined ? {} : { parentSession: fields.parentSession }),
      ...(fields.agentPreset === undefined ? {} : { agentPreset: fields.agentPreset }),
    })
    this.agents.set(id, agent)
    return agent
  }

  private dispose(id: string, agent: FakeAgent): void {
    this.disposed.push(id)
    if (this.agents.get(id) === agent) this.agents.delete(id)
  }
}

interface AppHarness {
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: MultiRegistry
  runtime: DshRuntime
  roster: Map<string, SubagentDescendantLike[]>
  cold: Map<string, ColdSession>
  promptCalls: SubagentPromptInputLike[]
  interruptCalls: unknown[][]
  drained: string[][]
  screen(): string
  settle(steps?: number): Promise<void>
  openSubagents(): Promise<void>
  setPromptHandler(handler: ((request: SubagentPromptInputLike) => void) | undefined): void
}

async function harness(options: { columns?: number; rows?: number } = {}): Promise<AppHarness> {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = options.columns ?? 120
  terminal.rows = options.rows ?? 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new MultiRegistry()
  const roster = new Map<string, SubagentDescendantLike[]>()
  const cold = new Map<string, ColdSession>()
  const promptCalls: SubagentPromptInputLike[] = []
  const interruptCalls: unknown[][] = []
  const drained: string[][] = []
  let onPrompt: ((request: SubagentPromptInputLike) => void) | undefined

  const query = {
    observeSession: async (id: string) => {
      const live = registry.agents.get(id)
      if (live !== undefined) return makeObservation('live', headerOf(live), live.log)
      const snapshot = cold.get(id)
      if (snapshot === undefined) throw new Error('SESSION_QUERY_NOT_FOUND')
      return makeObservation('prepared', { ...snapshot.header }, snapshot.events)
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine

  const subagents: SubagentsLike = {
    listDescendants: async (root: string) => roster.get(root) ?? [],
    prompt: async (request) => {
      promptCalls.push(request)
      onPrompt?.(request)
      return {}
    },
    interrupt: (...args: unknown[]) => {
      interruptCalls.push(args)
    },
    drainDescendants: async (parents) => {
      drained.push(parents.map((parent) => String(parent.id)))
    },
  }

  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query,
    sessionStatus: new SessionStatusStore(),
    subagents,
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    startupHintMs: 0,
  })
  await app.start('root')

  const h: AppHarness = {
    app,
    tui,
    terminal,
    registry,
    runtime,
    roster,
    cold,
    promptCalls,
    interruptCalls,
    drained,
    screen: () => {
      tui.renderNow(true)
      return stripTerminalSequences(tui.getScreenLines().join('\n'))
    },
    settle: async (steps = 10) => {
      for (let index = 0; index < steps; index += 1) await tick()
    },
    openSubagents: async () => {
      terminal.input('/subagents')
      terminal.input('\r')
      await h.settle()
    },
    setPromptHandler: (handler) => {
      onPrompt = handler
    },
  }
  return h
}

function assertFits(tui: TuiAltScreen, columns: number): void {
  for (const line of tui.getScreenLines()) {
    assert.ok(
      visibleWidth(stripTerminalSequences(line)) <= columns,
      `line exceeds ${columns} columns: ${stripTerminalSequences(line)}`,
    )
  }
}

test('live subagents open from /subagents, nest, exit with ctrl+q and /parent, and reuse the parked root', async () => {
  const h = await harness()
  const root = h.registry.agents.get('root')
  assert.ok(root !== undefined)
  const reviewer = h.registry.liveAgent('c-reviewer', { parentSession: 'root', status: 'running' })
  reviewer.emitSession(userMessage('reviewer transcript'))
  const checker = h.registry.liveAgent('c-checker', { parentSession: 'c-reviewer' })
  checker.emitSession(userMessage('checker transcript'))
  h.roster.set('root', [
    { kind: 'child', id: 'c-reviewer', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'running' },
  ])
  h.roster.set('c-reviewer', [
    {
      kind: 'child',
      id: 'c-checker',
      parentId: 'c-reviewer',
      path: 'checker',
      mode: 'continuable',
      activity: 'inactive',
    },
  ])

  await h.openSubagents()
  assert.match(h.screen(), /enter open/u)
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c-reviewer')
  const reviewerScreen = h.screen()
  assert.match(reviewerScreen, /reviewer transcript/u)
  assert.match(reviewerScreen, /↳ reviewer/u)
  assert.match(reviewerScreen, /ctrl\+q parent · \/parent/u)
  assert.equal(h.registry.resumed.includes('c-reviewer'), false)
  assert.equal(h.registry.created.includes('c-reviewer'), false)

  await h.openSubagents()
  assert.match(h.screen(), /checker/u)
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c-checker')
  const checkerScreen = h.screen()
  assert.match(checkerScreen, /checker transcript/u)
  assert.match(checkerScreen, /↳ reviewer\/checker/u)
  assert.match(checkerScreen, /ctrl\+q parent · \/parent/u)
  assert.equal(h.registry.resumed.includes('c-checker'), false)

  h.terminal.input('\u0011')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c-reviewer')
  assert.match(h.screen(), /reviewer transcript/u)
  assert.match(h.screen(), /↳ reviewer/u)

  h.terminal.input('/parent')
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'root')
  assert.equal(h.registry.agents.get('root'), root, 'the parked root is reused instead of resumed again')
  assert.equal(h.registry.resumed.filter((id) => id === 'root').length, 1)
  const rootScreen = h.screen()
  assert.doesNotMatch(rootScreen, /↳/u)
  assert.match(rootScreen, /ctrl\+d quit/u)
  assert.equal(h.registry.disposed.includes('c-reviewer'), false)
  assert.equal(h.registry.disposed.includes('c-checker'), false)
  assert.deepEqual(h.drained, [], 'entering/exiting subagents never drains the parent tree')
  await h.app.quit(0)
})

test('one-shot subagents are read-only snapshots: no agent activation, writes or prompt calls', async () => {
  const h = await harness()
  h.cold.set('c-one-shot', {
    header: {
      id: 'c-one-shot',
      createdAt: 1,
      cwd: '/tmp/project',
      origin: 'subagent',
      parentSession: 'root',
      agentPreset: 'standard',
    },
    events: [userMessage('one-shot transcript')],
  })
  h.roster.set('root', [
    { kind: 'child', id: 'c-one-shot', parentId: 'root', path: 'worker', mode: 'one-shot', activity: 'inactive' },
  ])
  await h.openSubagents()
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c-one-shot')
  const opened = h.screen()
  assert.match(opened, /one-shot transcript/u)
  assert.match(opened, /↳ worker · read-only/u)
  assert.match(opened, /ctrl\+q parent · \/parent/u)

  h.terminal.input('blocked follow-up')
  h.terminal.input('\r')
  await h.settle()
  const blocked = h.screen()
  assert.match(blocked, /This subagent is read-only; only a continuable subagent accepts follow-ups\./u)
  assert.match(blocked, /blocked follow-up/u, 'the unsent draft is restored')
  assert.equal(h.promptCalls.length, 0)
  assert.equal(h.registry.resumed.includes('c-one-shot'), false)
  assert.equal(h.registry.created.includes('c-one-shot'), false)
  assert.equal(h.registry.agents.has('c-one-shot'), false)
  assert.equal(h.interruptCalls.length, 0)

  h.terminal.input('\u0011')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'root')
  await h.app.quit(0)
})

test('a cold continuable subagent accepts a prompt through the subagent route and rebinds live', async () => {
  const h = await harness()
  const root = h.registry.agents.get('root')
  assert.ok(root !== undefined)
  const coldEvents = [userMessage('cold start')]
  h.cold.set('c-cold', {
    header: {
      id: 'c-cold',
      createdAt: 1,
      cwd: '/tmp/project',
      origin: 'subagent',
      parentSession: 'root',
      agentPreset: 'standard',
    },
    events: coldEvents,
  })
  h.roster.set('root', [
    { kind: 'child', id: 'c-cold', parentId: 'root', path: 'cold', mode: 'continuable', activity: 'inactive' },
  ])
  h.setPromptHandler((request) => {
    const resumed = h.registry.liveAgent('c-cold', { parentSession: 'root' })
    for (const event of coldEvents) resumed.log.push(event)
    const text = request.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
    resumed.log.push(userMessage(`continued: ${text}`))
  })

  await h.openSubagents()
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c-cold')
  assert.equal(h.registry.agents.get('root'), root, 'the subagent tree root stays live for continuation')
  assert.equal(h.registry.disposed.includes('root'), false, 'entering a subagent never disposes its root')
  assert.match(h.screen(), /cold start/u)
  assert.match(h.screen(), /↳ cold/u)

  h.terminal.input('continue please')
  h.terminal.input('\r')
  await h.settle(14)
  assert.equal(h.promptCalls.length, 1)
  assert.deepEqual(h.promptCalls[0]?.content, [{ type: 'text', text: 'continue please' }])
  assert.equal(h.promptCalls[0]?.delivery, 'steer')
  assert.equal(h.promptCalls[0]?.childSessionId, 'c-cold')
  assert.equal(h.promptCalls[0]?.requestId.length > 0, true)
  assert.equal(h.app.currentSessionId, 'c-cold')
  const continued = h.screen()
  assert.match(continued, /continued: continue please/u)
  assert.match(continued, /↳ cold/u)
  assert.equal(h.registry.resumed.includes('c-cold'), false)
  assert.equal(h.registry.created.includes('c-cold'), false)
  await h.app.quit(0)
})

test('a live continuable subagent rebinds when a continuation resumes a fresh agent', async () => {
  const h = await harness()
  const history: SessionEvent[] = [userMessage('initial hello')]
  const first = h.registry.liveAgent('c-live', { parentSession: 'root' })
  for (const item of history) first.log.push(item)
  h.roster.set('root', [
    { kind: 'child', id: 'c-live', parentId: 'root', path: 'live', mode: 'continuable', activity: 'running' },
  ])
  let resumed = 0
  h.setPromptHandler((request) => {
    const text = request.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
    // DSH disposes the settled activation and cold-resumes a fresh Agent on
    // the next prompt; the old adapter's event subscription cannot see it.
    const next = h.registry.liveAgent('c-live', { parentSession: 'root' })
    for (const item of history) next.log.push(item)
    const sent = userMessage(`sent ${text}`)
    const reply = assistantMessage(`reply ${text}`)
    next.log.push(sent, reply)
    history.push(sent, reply)
    resumed += 1
  })

  await h.openSubagents()
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c-live')
  assert.match(h.screen(), /initial hello/u)

  for (const text of ['turn 3', 'turn 4']) {
    h.terminal.input(text)
    h.terminal.input('\r')
    await h.settle(16)
    const screen = h.screen()
    assert.match(screen, new RegExp(`sent ${text}`, 'u'))
    assert.match(screen, new RegExp(`reply ${text}`, 'u'))
  }
  assert.equal(resumed, 2)
  await h.app.quit(0)
})

test('ordinary session switches clear the subagent chain and /parent then reports the root state', async () => {
  const h = await harness()
  h.registry.liveAgent('c1', { parentSession: 'root' })
  h.roster.set('root', [
    { kind: 'child', id: 'c1', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
  ])
  await h.openSubagents()
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c1')
  assert.match(h.screen(), /↳ reviewer/u)

  h.terminal.input('/new')
  h.terminal.input('\r')
  await h.settle()
  const createdSession = h.app.currentSessionId
  assert.ok(createdSession !== undefined)
  assert.notEqual(createdSession, 'c1')
  assert.notEqual(createdSession, 'root')
  assert.equal(h.registry.created.includes(createdSession), true)
  assert.doesNotMatch(h.screen(), /↳/u)

  h.terminal.input('/parent')
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, createdSession)
  assert.match(h.screen(), /Not inside a subagent\./u)
  await h.app.quit(0)
})

test('a parked parent with pending interactions stays fail-closed while inside a subagent', async () => {
  const h = await harness()
  const root = h.registry.agents.get('root')
  assert.ok(root !== undefined)
  root.status = 'running'
  h.registry.liveAgent('c1', { parentSession: 'root' })
  h.roster.set('root', [
    { kind: 'child', id: 'c1', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
  ])
  await h.openSubagents()
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c1')

  const backgroundApproval = root.emitApproval({
    agent: root.asAgent(),
    toolName: 'bash',
    reason: 'run tests',
  } as never)
  assert.equal(await backgroundApproval, 'unavailable')
  const backgroundQuestion = root.emitQuestion({
    agent: root.asAgent(),
    questions: [{ id: 'q1', question: 'Pick one', options: [{ label: 'A' }] }],
  } as never)
  await assert.rejects(
    backgroundQuestion as Promise<unknown>,
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  )
  await h.settle()
  const childScreen = h.screen()
  assert.doesNotMatch(childScreen, /Confirmation needed|Question/u)

  h.terminal.input('\u0011')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'root')
  const foregroundApproval = root.emitApproval({
    agent: root.asAgent(),
    toolName: 'bash',
    reason: 'run tests again',
  } as never)
  await h.settle()
  assert.match(h.screen(), /Confirmation needed/u)
  h.terminal.input('\r')
  assert.equal(await foregroundApproval, 'allowed-once')
  await h.app.quit(0)
})

test('an unresolved subagent ancestry reports a clear notice and keeps the current session', async () => {
  const h = await harness()
  h.roster.set('root', [
    {
      kind: 'child',
      id: 'c-orphan',
      parentId: 'missing-parent',
      path: 'orphan',
      mode: 'continuable',
      activity: 'running',
    },
  ])
  await h.openSubagents()
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'root')
  const failed = h.screen()
  assert.match(failed, /Could not resolve this subagent.s parent from the catalog/u)
  assert.doesNotMatch(failed, /SUBAGENT_ANCESTRY_UNRESOLVED/u)
  await h.app.quit(0)
})

test('entering and exiting subagent views stay within 80 and 120 columns', async () => {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    const h = await harness({ columns, rows })
    h.registry.liveAgent('c-long', { parentSession: 'root' })
    h.roster.set('root', [
      {
        kind: 'child',
        id: 'c-long',
        parentId: 'root',
        path: 'reviewer/very-long-checker-name-that-needs-truncation',
        mode: 'one-shot',
        activity: 'inactive',
      },
    ])
    await h.openSubagents()
    assertFits(h.tui, columns)
    h.terminal.input('\r')
    await h.settle()
    h.screen()
    assertFits(h.tui, columns)
    assert.match(h.screen(), /↳/u)
    await h.app.quit(0)
  }
})

test('a failed subagent open keeps the current session and reports the error', async () => {
  const h = await harness()
  h.roster.set('root', [
    // A resident-looking row keeps the tab load free of per-row outcome reads;
    // opening it then fails because no live Agent or durable log exists.
    { kind: 'child', id: 'c-missing', parentId: 'root', path: 'ghost', mode: 'continuable', activity: 'running' },
  ])
  await h.openSubagents()
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'root')
  const failed = h.screen()
  assert.match(failed, /Could not resume session: could not read subagent history: SESSION_QUERY_NOT_FOUND/u)
  assert.doesNotMatch(failed, /Background/u, 'the failed open still settles the background modal')
  await h.app.quit(0)
})

test('ctrl+q does not leave a subagent while a modal is open', async () => {
  const h = await harness()
  h.registry.liveAgent('c1', { parentSession: 'root' })
  h.roster.set('root', [
    { kind: 'child', id: 'c1', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
  ])
  await h.openSubagents()
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c1')

  h.terminal.input('/bg')
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /Background/u)
  h.terminal.input('\u0011')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c1', 'ctrl+q is inert while a modal owns input')
  assert.match(h.screen(), /Background/u, 'the modal remains open')
  h.terminal.input('\u001b')
  await h.settle()
  assert.doesNotMatch(h.screen(), /Background/u)

  h.terminal.input('\u0011')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'root')
  await h.app.quit(0)
})

test('a running subagent triggers exit confirmation and esc interrupts it while keeping the draft', async () => {
  const h = await harness()
  const reviewer = h.registry.liveAgent('c-reviewer', { parentSession: 'root', status: 'running' })
  reviewer.emitSession(userMessage('reviewer transcript'))
  reviewer.emitSession(turnStart(1_000))
  h.roster.set('root', [
    { kind: 'child', id: 'c-reviewer', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'running' },
  ])
  // Trigger the debounced dock catalogue refresh so the running child is known.
  h.runtime.sessionStatus?.set('root', 'completed')
  await new Promise((resolve) => setTimeout(resolve, 260))
  await h.settle()
  assert.match(h.screen(), /ctrl\+d quit/u)

  h.terminal.input('\u0004')
  await h.settle()
  assert.match(h.screen(), /agent working · press ctrl\+d again to quit/u)
  h.terminal.input('x')
  await h.settle()
  assert.match(h.screen(), /ctrl\+d quit/u)
  h.terminal.input('\u0003')
  await h.settle()

  await h.openSubagents()
  h.terminal.input('\r')
  await h.settle()
  assert.equal(h.app.currentSessionId, 'c-reviewer')
  const subagentScreen = h.screen()
  assert.match(subagentScreen, /↳ reviewer/u)
  assert.match(subagentScreen, /ctrl\+q parent · \/parent · esc interrupt/u)

  h.terminal.input('draft')
  await h.settle()
  h.terminal.input('\u001b')
  await h.settle()
  assert.equal(h.interruptCalls.length, 1)
  assert.equal(h.app.editorText, 'draft')
  assert.match(h.screen(), /draft/u)
  await h.app.quit(0)
})
