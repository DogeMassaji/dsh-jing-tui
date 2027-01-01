import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import type { AgentRegistryLike } from '../src/adapters/dsh/session-host.js'
import { DshRuntime } from '../src/adapters/dsh/session-host.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { App } from '../src/app/tui-app.js'
import type {
  AdmittedPromptContentPartLike,
  AttachmentsLike,
  SubagentDescendantLike,
  SubagentsLike,
} from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { event, resetFixtureSeq, userMessage } from './fixtures/events.js'
import { fakeLlm } from './harness/app-harness.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const IMAGE_BYTES = new Uint8Array(readFileSync(new URL('../docs/assets/Jing-logo.png', import.meta.url)))
const IMAGE_BASE64 = Buffer.from(IMAGE_BYTES).toString('base64')

type PromptContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mediaType: string; readonly data: string; readonly name?: string }

interface PromptRequest {
  readonly requestId: string
  readonly childSessionId: string
  readonly delivery: 'queue' | 'steer'
  readonly content: readonly PromptContentPart[]
  readonly clientTimeZone?: string
}

interface SelectModelRequest {
  readonly childSessionId: string
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

type PromptHandler = (request: PromptRequest) => Promise<{ messageId?: string }> | { messageId?: string }
type SelectModelHandler = (request: SelectModelRequest) => Promise<{ selected?: unknown }> | { selected?: unknown }

type ExtendedSubagents = Omit<SubagentsLike, 'prompt'> & {
  prompt(request: PromptRequest, signal?: AbortSignal): Promise<{ messageId?: string }>
  selectModelByUser?(request: SelectModelRequest, signal?: AbortSignal): Promise<{ selected?: unknown }>
}

function expectedLocalTimeZone(): string | undefined {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    }).resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

function assertSelectionRequest(request: SelectModelRequest | undefined, expected: SelectModelRequest): void {
  assert.ok(request !== undefined, 'selectModelByUser was called')
  assert.equal(request.childSessionId, expected.childSessionId)
  assert.equal(request.provider, expected.provider)
  assert.equal(request.model, expected.model)
  assert.equal(request.reasoningEffort, expected.reasoningEffort)
}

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
    const cwd = (options.meta as { cwd?: string } | undefined)?.cwd
    setHeader(agent, {
      ...(cwd === undefined ? {} : { cwd }),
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

interface HarnessOptions {
  modelSelection?: SelectModelHandler | 'missing'
  prompt?: PromptHandler
  noAttachments?: boolean
  defaultSelection?: { provider: string; model: string; reasoningEffort?: string }
}

interface Harness {
  readonly app: App
  readonly tui: TuiAltScreen
  readonly terminal: FakeTerminal
  readonly registry: MultiRegistry
  readonly runtime: DshRuntime
  readonly roster: Map<string, SubagentDescendantLike[]>
  readonly cold: Map<string, ColdSession>
  readonly promptCalls: PromptRequest[]
  readonly modelSelectionCalls: SelectModelRequest[]
  readonly interruptCalls: unknown[][]
  readonly drained: string[][]
  readonly savedDefault: Array<{ provider: string; model: string; reasoningEffort?: string }>
  readonly attachmentAdmissionCalls: number
  screen(): string
  settle(steps?: number): Promise<void>
  openSubagents(): Promise<void>
  enterFirstSubagent(): Promise<void>
  setPromptHandler(handler: PromptHandler | undefined): void
  setAttachments(service: AttachmentsLike | undefined): void
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new MultiRegistry()
  const roster = new Map<string, SubagentDescendantLike[]>()
  const cold = new Map<string, ColdSession>()
  const promptCalls: PromptRequest[] = []
  const modelSelectionCalls: SelectModelRequest[] = []
  const interruptCalls: unknown[][] = []
  const drained: string[][] = []
  const savedDefault: Array<{ provider: string; model: string; reasoningEffort?: string }> = []
  let promptHandler = options.prompt
  let attachmentAdmissionCalls = 0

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

  const modelSelectionHandler: SelectModelHandler = async (request) => {
    modelSelectionCalls.push(request)
    if (typeof options.modelSelection === 'function') return await options.modelSelection(request)
    const target = registry.agents.get(request.childSessionId)
    const selection = {
      provider: request.provider,
      model: request.model,
      ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
    }
    if (target !== undefined) target.currentModel = selection
    return { selected: selection }
  }

  const subagents: ExtendedSubagents = {
    listDescendants: async (root: string) => roster.get(root) ?? [],
    prompt: async (request) => {
      promptCalls.push(request)
      return promptHandler === undefined ? {} : await promptHandler(request)
    },
    interrupt: (...args: unknown[]) => {
      interruptCalls.push(args)
    },
    drainDescendants: async (parents) => {
      drained.push(parents.map((parent) => String(parent.id)))
    },
    ...(options.modelSelection === 'missing'
      ? {}
      : { selectModelByUser: async (request: SelectModelRequest) => await modelSelectionHandler(request) }),
  }

  const makeAttachments = (): AttachmentsLike => ({
    readImage: async (ref) => ({ ref, data: IMAGE_BYTES }),
    admitPromptContent: async (parts) => {
      attachmentAdmissionCalls += 1
      return parts as unknown as AdmittedPromptContentPartLike[]
    },
  })
  let attachmentsService = options.noAttachments === true ? undefined : makeAttachments()
  const currentDefault = (options.defaultSelection ?? {
    provider: 'p1',
    model: 'm1',
    reasoningEffort: 'high',
  }) as { provider?: string; model?: string; reasoningEffort?: ReasoningEffortId }

  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query,
    sessionStatus: new SessionStatusStore(),
    subagents: subagents as unknown as SubagentsLike,
    llm: fakeLlm(),
    agentDefaultModel: {
      currentSelection: () => currentDefault,
      saveSelection: async (selection) => {
        savedDefault.push(selection)
      },
    },
    get attachments() {
      return attachmentsService
    },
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
    clipboard: {
      read: async () => ({ kind: 'image', image: { data: IMAGE_BYTES, mediaType: 'image/png' } }),
    },
  })
  await app.start('root')

  const h: Harness = {
    app,
    tui,
    terminal,
    registry,
    runtime,
    roster,
    cold,
    promptCalls,
    modelSelectionCalls,
    interruptCalls,
    drained,
    savedDefault,
    get attachmentAdmissionCalls() {
      return attachmentAdmissionCalls
    },
    screen: () => {
      tui.renderNow(true)
      return stripTerminalSequences(tui.getScreenLines().join('\n'))
    },
    settle: async (steps = 12) => {
      for (let index = 0; index < steps; index += 1) await tick()
    },
    openSubagents: async () => {
      terminal.input('/subagents')
      terminal.input('\r')
      await h.settle()
    },
    enterFirstSubagent: async () => {
      await h.openSubagents()
      terminal.input('\r')
      await h.settle(14)
    },
    setPromptHandler: (handler) => {
      promptHandler = handler
    },
    setAttachments: (service) => {
      attachmentsService = service
    },
  }
  return h
}

function pressArrow(h: Harness, direction: 'up' | 'down', times = 1): void {
  for (let index = 0; index < times; index += 1) {
    h.terminal.input(direction === 'down' ? '\u001b[B' : '\u001b[A')
  }
}

async function chooseModel(
  h: Harness,
  moves: { modelDown?: number; modelUp?: number; effortDown?: number } = {},
): Promise<void> {
  h.terminal.input('/model')
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /Model and reasoning/u)
  pressArrow(h, 'down', moves.modelDown ?? 0)
  pressArrow(h, 'up', moves.modelUp ?? 0)
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /Reasoning effort/u)
  pressArrow(h, 'down', moves.effortDown ?? 0)
  h.terminal.input('\r')
  await h.settle(20)
}

async function chooseEffort(h: Harness, moves: { down?: number } = {}): Promise<void> {
  h.terminal.input('/effort')
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /Reasoning effort/u)
  pressArrow(h, 'down', moves.down ?? 0)
  h.terminal.input('\r')
  await h.settle(20)
}

async function pasteImage(h: Harness): Promise<void> {
  h.terminal.input('\u0016')
  await h.settle(10)
  h.screen()
}

test('/model in a live continuable subagent calls selectModelByUser, shows next request and current, and never saves the default', async () => {
  const h = await harness()
  const child = h.registry.liveAgent('c-live', { parentSession: 'root', status: 'running' })
  child.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' }
  h.roster.set('root', [
    { kind: 'child', id: 'c-live', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'running' },
  ])
  await h.enterFirstSubagent()
  assert.equal(h.app.currentSessionId, 'c-live')

  await chooseModel(h, { modelDown: 1, effortDown: 1 })
  assert.equal(h.modelSelectionCalls.length, 1)
  assertSelectionRequest(h.modelSelectionCalls[0], {
    childSessionId: 'c-live',
    provider: 'p2',
    model: 'm2',
    reasoningEffort: 'low',
  })
  assert.deepEqual(h.savedDefault, [])
  assert.deepEqual(child.selections, [], 'the TUI never calls the child Agent model.select directly')

  const screen = h.screen()
  assert.match(screen, /m2 next request/u)
  assert.match(screen, /· low ·/u)
  const request = h.promptCalls[0]
  assert.equal(request, undefined, 'model switching does not send a prompt')

  h.terminal.input('/model')
  h.terminal.input('\r')
  await h.settle()
  const picker = h.screen()
  assert.match(picker, /p2\/m2 · Model two \[current\]/u)
  assert.doesNotMatch(picker, /p2\/m2 · Model two \[current\] \(default\)/u)
  h.terminal.input('\u001b')
  await h.settle()
  await h.app.quit(0)
})

test('/provider Choose model in a live continuable subagent routes through selectModelByUser without saving the default', async () => {
  const h = await harness()
  const child = h.registry.liveAgent('c-live', { parentSession: 'root' })
  child.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' }
  h.roster.set('root', [
    { kind: 'child', id: 'c-live', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
  ])
  await h.enterFirstSubagent()

  h.terminal.input('/provider')
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /Provider/u)
  pressArrow(h, 'down', 1)
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /Model and reasoning/u)
  assert.match(h.screen(), /p2\/m2/u)
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /Reasoning effort/u)
  pressArrow(h, 'down', 1)
  h.terminal.input('\r')
  await h.settle(20)

  assert.equal(h.modelSelectionCalls.length, 1)
  assertSelectionRequest(h.modelSelectionCalls[0], {
    childSessionId: 'c-live',
    provider: 'p2',
    model: 'm2',
    reasoningEffort: 'low',
  })
  assert.deepEqual(h.savedDefault, [])
  assert.deepEqual(child.selections, [])
  const screen = h.screen()
  assert.match(screen, /m2 · low ·/u)
  assert.doesNotMatch(screen, /m2 next request/u)
  await h.app.quit(0)
})

test('/effort in a live continuable subagent commits the route through selectModelByUser without saving the default', async () => {
  const h = await harness()
  const child = h.registry.liveAgent('c-live', { parentSession: 'root' })
  child.currentModel = { provider: 'p2', model: 'm2', reasoningEffort: 'low' }
  h.roster.set('root', [
    { kind: 'child', id: 'c-live', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
  ])
  await h.enterFirstSubagent()

  await chooseEffort(h, { down: 1 })
  assert.equal(h.modelSelectionCalls.length, 1)
  assertSelectionRequest(h.modelSelectionCalls[0], {
    childSessionId: 'c-live',
    provider: 'p2',
    model: 'm2',
    reasoningEffort: 'high',
  })
  assert.deepEqual(h.savedDefault, [])
  assert.deepEqual(child.selections, [])
  const screen = h.screen()
  assert.match(screen, /m2 · high ·/u)
  assert.doesNotMatch(screen, /next request/u)

  h.terminal.input('/effort')
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /High \[current\]/u)
  h.terminal.input('\u001b')
  await h.settle()
  await h.app.quit(0)
})

test('selectModelByUser rejection or absence keeps the old selection, shows failure notices, and never saves the default', async () => {
  for (const mode of ['reject', 'missing'] as const) {
    const h =
      mode === 'reject'
        ? await harness({
            modelSelection: async () => {
              throw new Error('model unavailable')
            },
          })
        : await harness({ modelSelection: 'missing' })
    const child = h.registry.liveAgent('c-live', { parentSession: 'root' })
    child.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' }
    h.roster.set('root', [
      { kind: 'child', id: 'c-live', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
    ])
    await h.enterFirstSubagent()

    await chooseModel(h, { modelDown: 1, effortDown: 1 })
    assert.match(
      h.screen(),
      mode === 'reject' ? /Could not switch model: model unavailable/u : /Could not switch model: \S/u,
    )
    assert.equal(h.modelSelectionCalls.length, mode === 'reject' ? 1 : 0)
    assert.deepEqual(h.savedDefault, [])
    assert.deepEqual(child.selections, [])
    assert.deepEqual(child.currentModel, { provider: 'p1', model: 'm1', reasoningEffort: 'high' })
    assert.match(h.screen(), /m1 · high ·/u)

    if (mode === 'reject') {
      h.terminal.input('/provider')
      h.terminal.input('\r')
      await h.settle()
      pressArrow(h, 'down', 1)
      h.terminal.input('\r')
      await h.settle()
      assert.match(h.screen(), /Model and reasoning/u)
      h.terminal.input('\r')
      await h.settle()
      assert.match(h.screen(), /Reasoning effort/u)
      pressArrow(h, 'down', 1)
      h.terminal.input('\r')
      await h.settle(20)
      assert.match(h.screen(), /Could not switch model: model unavailable/u)
      assert.equal(h.modelSelectionCalls.length, 2)
      assert.deepEqual(h.savedDefault, [])
      assert.deepEqual(child.currentModel, { provider: 'p1', model: 'm1', reasoningEffort: 'high' })
    }

    await chooseEffort(h, { down: 1 })
    assert.match(
      h.screen(),
      mode === 'reject' ? /Could not change.*effort.*model unavailable/u : /Could not change.*effort.*\S/u,
    )
    assert.equal(h.modelSelectionCalls.length, mode === 'reject' ? 3 : 0)
    assert.deepEqual(h.savedDefault, [])
    assert.deepEqual(child.selections, [])
    assert.deepEqual(child.currentModel, { provider: 'p1', model: 'm1', reasoningEffort: 'high' })
    assert.match(h.screen(), /m1 · high ·/u)
    await h.app.quit(0)
  }
})

test('cold continuable snapshot shows the recorded model and switches through selectModelByUser via /model and /effort', async () => {
  const h = await harness()
  h.cold.set('c-cold', {
    header: {
      id: 'c-cold',
      createdAt: 1,
      cwd: '/tmp/project',
      origin: 'subagent',
      parentSession: 'root',
      agentPreset: 'standard',
    },
    events: [
      userMessage('cold history'),
      event('model/selection', { provider: 'p2', model: 'm2', reasoningEffort: 'low' }),
    ],
  })
  h.roster.set('root', [
    { kind: 'child', id: 'c-cold', parentId: 'root', path: 'cold', mode: 'continuable', activity: 'inactive' },
  ])
  await h.enterFirstSubagent()
  assert.equal(h.app.currentSessionId, 'c-cold')
  assert.match(h.screen(), /m2 · low ·/u)

  h.terminal.input('/model')
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /p2\/m2 · Model two \[current\]/u)
  h.terminal.input('\u001b')
  await h.settle()

  await chooseEffort(h, { down: 1 })
  assert.equal(h.modelSelectionCalls.length, 1)
  assertSelectionRequest(h.modelSelectionCalls[0], {
    childSessionId: 'c-cold',
    provider: 'p2',
    model: 'm2',
    reasoningEffort: 'high',
  })
  assert.deepEqual(h.savedDefault, [])
  assert.match(h.screen(), /m2 · high ·/u)
  assert.doesNotMatch(h.screen(), /next request/u)

  h.terminal.input('/effort')
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /High \[current\]/u)
  h.terminal.input('\u001b')
  await h.settle()

  await chooseModel(h, { modelUp: 1 })
  assert.equal(h.modelSelectionCalls.length, 2)
  assertSelectionRequest(h.modelSelectionCalls[1], {
    childSessionId: 'c-cold',
    provider: 'p1',
    model: 'm1',
    reasoningEffort: 'high',
  })
  assert.deepEqual(h.savedDefault, [])
  assert.match(h.screen(), /m1 · high ·/u)
  assert.doesNotMatch(h.screen(), /next request/u)

  h.terminal.input('/model')
  h.terminal.input('\r')
  await h.settle()
  assert.match(h.screen(), /p1\/m1 · Model one \[current\]/u)
  h.terminal.input('\u001b')
  await h.settle()
  await h.app.quit(0)
})

test('read-only live one-shot subagent rejects model and effort switches without host calls, state changes, or global saves', async () => {
  const h = await harness()
  const child = h.registry.liveAgent('c-readonly', { parentSession: 'root' })
  child.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' }
  h.roster.set('root', [
    { kind: 'child', id: 'c-readonly', parentId: 'root', path: 'worker', mode: 'one-shot', activity: 'inactive' },
  ])
  await h.enterFirstSubagent()
  assert.match(h.screen(), /read-only/u)

  await chooseModel(h, { modelDown: 1, effortDown: 1 })
  assert.match(h.screen(), /Could not switch model: .*read-only/u)
  assert.equal(h.modelSelectionCalls.length, 0)
  assert.deepEqual(h.savedDefault, [])
  assert.deepEqual(child.selections, [])
  assert.deepEqual(child.currentModel, { provider: 'p1', model: 'm1', reasoningEffort: 'high' })
  assert.match(h.screen(), /m1 · high ·/u)

  await chooseEffort(h, { down: 1 })
  assert.match(h.screen(), /Could not change.*effort.*read-only/u)
  assert.equal(h.modelSelectionCalls.length, 0)
  assert.deepEqual(h.savedDefault, [])
  assert.deepEqual(child.selections, [])
  assert.deepEqual(child.currentModel, { provider: 'p1', model: 'm1', reasoningEffort: 'high' })
  assert.match(h.screen(), /m1 · high ·/u)
  await h.app.quit(0)
})

test('unknown-mode live and cold subagents are read-only for model switching', async () => {
  const live = await harness()
  const child = live.registry.liveAgent('c-unknown', { parentSession: 'root' })
  child.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' }
  live.roster.set('root', [
    { kind: 'child', id: 'c-unknown', parentId: 'root', path: 'mystery', mode: 'experimental', activity: 'inactive' },
  ])
  await live.enterFirstSubagent()
  await chooseModel(live, { modelDown: 1, effortDown: 1 })
  assert.match(live.screen(), /Could not switch model: .*read-only/u)
  assert.equal(live.modelSelectionCalls.length, 0)
  assert.deepEqual(live.savedDefault, [])
  assert.deepEqual(child.selections, [])
  await chooseEffort(live, { down: 1 })
  assert.match(live.screen(), /Could not change.*effort.*read-only/u)
  assert.equal(live.modelSelectionCalls.length, 0)
  assert.deepEqual(live.savedDefault, [])
  assert.deepEqual(child.selections, [])
  await live.app.quit(0)

  const cold = await harness()
  cold.cold.set('c-unknown-cold', {
    header: {
      id: 'c-unknown-cold',
      createdAt: 1,
      cwd: '/tmp/project',
      origin: 'subagent',
      parentSession: 'root',
      agentPreset: 'standard',
    },
    events: [
      userMessage('unknown cold'),
      event('model/selection', { provider: 'p1', model: 'm1', reasoningEffort: 'high' }),
    ],
  })
  cold.roster.set('root', [
    {
      kind: 'child',
      id: 'c-unknown-cold',
      parentId: 'root',
      path: 'mystery-cold',
      mode: 'experimental',
      activity: 'inactive',
    },
  ])
  await cold.enterFirstSubagent()
  await chooseModel(cold, { modelDown: 1, effortDown: 1 })
  assert.match(cold.screen(), /Could not switch model: .*read-only/u)
  assert.equal(cold.modelSelectionCalls.length, 0)
  assert.deepEqual(cold.savedDefault, [])
  await chooseEffort(cold, { down: 1 })
  assert.match(cold.screen(), /Could not change.*effort.*read-only/u)
  assert.equal(cold.modelSelectionCalls.length, 0)
  assert.deepEqual(cold.savedDefault, [])
  await cold.app.quit(0)
})

test('live continuable subagent sends pending images through host prompt and clears them on success', async () => {
  const h = await harness()
  h.registry.liveAgent('c-live', { parentSession: 'root' })
  h.roster.set('root', [
    { kind: 'child', id: 'c-live', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
  ])
  await h.enterFirstSubagent()
  await pasteImage(h)
  await pasteImage(h)
  assert.match(h.screen(), /🖼 2 images/u)

  h.terminal.input('look at these')
  h.terminal.input('\r')
  await h.settle(20)
  assert.equal(h.promptCalls.length, 1)
  const request = h.promptCalls[0]
  assert.ok(request !== undefined)
  assert.equal(request.childSessionId, 'c-live')
  assert.equal(request.delivery, 'steer')
  assert.ok(request.requestId.length > 0)
  const expectedZone = expectedLocalTimeZone()
  if (expectedZone !== undefined) assert.equal(request.clientTimeZone, expectedZone)
  assert.deepEqual(request.content, [
    { type: 'text', text: 'look at these' },
    { type: 'image', mediaType: 'image/png', data: IMAGE_BASE64, name: 'image-1.png' },
    { type: 'image', mediaType: 'image/png', data: IMAGE_BASE64, name: 'image-2.png' },
  ])
  assert.equal(h.attachmentAdmissionCalls, 0, 'subagent images are admitted by the host, not the local store')
  assert.equal(h.app.editorText, '')
  assert.doesNotMatch(h.screen(), /🖼/u)

  h.setPromptHandler(async () => {
    throw Object.assign(new Error('host offline'), { code: 'subagent/temporary-unavailable' })
  })
  await pasteImage(h)
  h.terminal.input('keep this draft')
  h.terminal.input('\r')
  await h.settle(20)
  assert.equal(h.promptCalls.length, 2)
  assert.match(h.screen(), /🖼 1 image/u)
  assert.equal(h.app.editorText, 'keep this draft')
  assert.match(h.screen(), /keep this draft/u)
  await h.app.quit(0)
})

test('cold continuable subagent sends images through host prompt and rebinds live', async () => {
  const h = await harness()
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
    for (const item of coldEvents) resumed.log.push(item)
    const text = request.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
    resumed.log.push(userMessage(`continued: ${text}`))
    return {}
  })
  await h.enterFirstSubagent()
  await pasteImage(h)
  h.terminal.input('cold image')
  h.terminal.input('\r')
  await h.settle(24)

  assert.equal(h.promptCalls.length, 1)
  const request = h.promptCalls[0]
  assert.ok(request !== undefined)
  assert.equal(request.childSessionId, 'c-cold')
  assert.equal(request.delivery, 'steer')
  assert.deepEqual(request.content, [
    { type: 'text', text: 'cold image' },
    { type: 'image', mediaType: 'image/png', data: IMAGE_BASE64, name: 'image-1.png' },
  ])
  assert.doesNotMatch(h.screen(), /🖼/u)
  const screen = h.screen()
  assert.match(screen, /continued: cold image/u)
  assert.match(screen, /↳ cold/u)
  assert.equal(h.app.currentSessionId, 'c-cold')
  assert.equal(h.registry.resumed.includes('c-cold'), false)
  assert.equal(h.registry.created.includes('c-cold'), false)
  await h.app.quit(0)
})

test('subagent image prompt maps MODEL_DOES_NOT_SUPPORT_IMAGES to the image-unsupported notice and retains draft/images', async () => {
  const h = await harness()
  h.registry.liveAgent('c-live', { parentSession: 'root' })
  h.roster.set('root', [
    { kind: 'child', id: 'c-live', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
  ])
  await h.enterFirstSubagent()
  h.setPromptHandler(async () => {
    throw {
      code: 'subagent/attachment-invalid',
      details: { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' },
      message: 'Model does not accept images',
    }
  })
  await pasteImage(h)
  h.terminal.input('look')
  h.terminal.input('\r')
  await h.settle(20)
  assert.equal(h.promptCalls.length, 1)
  const screen = h.screen()
  assert.match(screen, /The current model does not support image input\./u)
  assert.doesNotMatch(screen, /Subagent follow-ups accept text only/u)
  assert.equal(h.app.editorText, 'look')
  assert.match(screen, /🖼 1 image/u)
  assert.match(screen, /look/u)
  await h.app.quit(0)
})

test('other subagent attachment-invalid errors map to the image-rejected notice and retain draft/images', async () => {
  const h = await harness()
  h.registry.liveAgent('c-live', { parentSession: 'root' })
  h.roster.set('root', [
    { kind: 'child', id: 'c-live', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
  ])
  await h.enterFirstSubagent()
  h.setPromptHandler(async () => {
    throw {
      code: 'subagent/attachment-invalid',
      details: { reason: 'TOO_MANY_IMAGES' },
      message: 'Too many images',
    }
  })
  await pasteImage(h)
  h.terminal.input('look')
  h.terminal.input('\r')
  await h.settle(20)
  assert.equal(h.promptCalls.length, 1)
  const screen = h.screen()
  assert.match(screen, /Could not attach the image: Too many images/u)
  assert.equal(h.app.editorText, 'look')
  assert.match(screen, /🖼 1 image/u)
  await h.app.quit(0)
})

test('missing attachments service fails a subagent image send before host prompt and retains draft/images', async () => {
  const h = await harness()
  h.registry.liveAgent('c-live', { parentSession: 'root' })
  h.roster.set('root', [
    { kind: 'child', id: 'c-live', parentId: 'root', path: 'reviewer', mode: 'continuable', activity: 'inactive' },
  ])
  await h.enterFirstSubagent()
  await pasteImage(h)
  assert.match(h.screen(), /🖼 1 image/u)
  h.setAttachments(undefined)
  h.terminal.input('no store')
  h.terminal.input('\r')
  await h.settle(20)
  assert.equal(h.promptCalls.length, 0, 'the host prompt is not called without an attachments service')
  const screen = h.screen()
  assert.match(screen, /Image attachments are unavailable in this profile\./u)
  assert.equal(h.app.editorText, 'no store')
  assert.match(screen, /🖼 1 image/u)
  await h.app.quit(0)
})

test('read-only subagent rejects text and images with the read-only notice, keeps draft/images, and never calls host prompt', async () => {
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
  await h.enterFirstSubagent()
  await pasteImage(h)
  h.terminal.input('blocked image')
  h.terminal.input('\r')
  await h.settle(20)
  assert.equal(h.promptCalls.length, 0)
  const screen = h.screen()
  assert.match(screen, /This subagent is read-only; only a continuable subagent accepts follow-ups\./u)
  assert.match(screen, /🖼 1 image/u)
  assert.equal(h.app.editorText, 'blocked image')
  assert.match(screen, /blocked image/u)
  await h.app.quit(0)
})

test('main session model and effort changes still apply to the Agent and save the global default', async () => {
  const h = await harness()
  const root = h.registry.agents.get('root')
  assert.ok(root !== undefined)
  root.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' }
  await h.settle()

  await chooseModel(h, { modelDown: 1, effortDown: 1 })
  assert.deepEqual(root.selections.at(-1), { provider: 'p2', model: 'm2', reasoningEffort: 'low' })
  assert.deepEqual(h.savedDefault.at(-1), { provider: 'p2', model: 'm2', reasoningEffort: 'low' })
  assert.equal(h.modelSelectionCalls.length, 0)

  await chooseEffort(h, { down: 1 })
  assert.deepEqual(root.selections.at(-1), { provider: 'p2', model: 'm2', reasoningEffort: 'high' })
  assert.deepEqual(h.savedDefault.at(-1), { provider: 'p2', model: 'm2', reasoningEffort: 'high' })
  assert.equal(h.modelSelectionCalls.length, 0)
  await h.app.quit(0)
})
