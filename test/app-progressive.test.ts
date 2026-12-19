import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/dsh/runtime.js'
import type { SessionEvent } from '../src/dsh/types.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/ui/app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { resetFixtureSeq, userMessage } from './fixtures/events.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

class Registry implements AgentRegistryLike {
  agent = new FakeAgent()

  async create(): Promise<AgentHandle> {
    return { agent: this.agent.asAgent(), dispose: async () => {} }
  }

  async resume(): Promise<AgentHandle> {
    return this.create()
  }

  get(): Agent | undefined {
    return this.agent.asAgent()
  }
}

test('startup hydration paints nothing until the final page is ready', async () => {
  resetFixtureSeq()
  const events = [
    { ...userMessage('message 0'), seq: 1 },
    { ...userMessage('message 1'), seq: 2 },
    { ...userMessage('message 2'), seq: 3 },
  ]
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const query = {
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
    observeSession: async (id: string) => {
      await gate
      return {
        source: 'live',
        header: { id },
        inheritedEventCount: 0,
        events,
        cursor: events.at(-1)?.seq ?? -1,
        retain() {
          return this
        },
        [Symbol.dispose]: () => {},
      }
    },
  } as unknown as SessionQueryEngine
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const app = new App({
    tui,
    terminal,
    runtime: new DshRuntime({ agents: new Registry(), sessionQuery: query, cwd: '/tmp/project' }),
    i18n: new I18n(en),
    theme: createTheme('256color'),
    loadChunkSize: 1,
    yieldToLoop: async () => gate,
    onExit: () => {},
  })

  const starting = app.start('session-test')
  await tick()
  await tick()
  tui.renderNow(true)
  const pendingScreen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.doesNotMatch(pendingScreen, /message 0/)
  assert.doesNotMatch(pendingScreen, /message 1/)
  assert.doesNotMatch(pendingScreen, /message 2/)
  assert.match(pendingScreen, /DSH starting/u)

  release()
  await starting
  tui.renderNow(true)
  const full = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(full, /message 2/)
  await app.quit(0)
})

class StagedRegistry implements AgentRegistryLike {
  readonly agents = new Map<string, FakeAgent>()
  readonly disposed: string[] = []
  readonly resumed: string[] = []

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    return this.openAgent(String(options.sessionId), options.setup)
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    const id = String(options.resumeSessionId)
    this.resumed.push(id)
    return this.openAgent(id, options.setup)
  }

  get(id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return this.agents.get(String(id))?.asAgent()
  }

  private async openAgent(
    id: string,
    setup?: Parameters<AgentRegistryLike['create']>[0]['setup'],
  ): Promise<AgentHandle> {
    const agent = new FakeAgent(id, 'standard')
    agent.session.header.cwd = '/tmp/project'
    this.agents.set(id, agent)
    await setup?.(agent.ctx as never, agent.asAgent())
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(id)
        if (this.agents.get(id) === agent) this.agents.delete(id)
      },
    }
  }
}

class StagedQuery {
  readonly observations: Array<{ id: string; projectionMode: string | undefined }> = []

  constructor(
    private readonly events: Map<string, SessionEvent[]>,
    private readonly records: ReadonlyArray<{ id: string; cwd: string; createdAt: number }> = [],
    private readonly beforeObserve?: () => Promise<void>,
  ) {}

  async listSessions(): Promise<unknown[]> {
    return this.records.map((record) => ({
      header: { version: 4, ...record, isSeeded: false },
      live: false,
      persisted: true,
    }))
  }

  async observeSession(id: string, options?: { projectionMode?: string }): Promise<unknown> {
    await this.beforeObserve?.()
    this.observations.push({ id, projectionMode: options?.projectionMode })
    const list = this.events.get(id) ?? []
    const lastSeq = list.at(-1)?.seq ?? -1
    const observation = {
      source: 'live',
      header: { id, version: 4, createdAt: 1, cwd: '/tmp/project', isSeeded: false },
      inheritedEventCount: 0,
      events: list,
      cursor: lastSeq,
      ...(options?.projectionMode === 'all'
        ? { projections: { asOfSeq: lastSeq, values: { agentPreset: 'standard' } } }
        : {}),
      retain() {
        return observation
      },
      [Symbol.dispose]: () => {},
    }
    return observation
  }

  asQuery(): SessionQueryEngine {
    return this as unknown as SessionQueryEngine
  }
}

function userLine(text: string, seq: number): SessionEvent {
  return {
    type: 'user/message',
    seq,
    time: 1_000 + seq,
    data: {
      id: `user-${seq}`,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    },
  } as unknown as SessionEvent
}

function manyLines(prefix: string, count: number): SessionEvent[] {
  return Array.from({ length: count }, (_, index) => userLine(`${prefix} line ${index}`, index))
}

interface StagedHarness {
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: StagedRegistry
  query: StagedQuery
  runtime: DshRuntime
  waiters: Array<() => void>
  hold: () => void
  release: () => void
  screen: () => string
}

async function stagedHarness(
  events: Record<string, SessionEvent[]>,
  records: ReadonlyArray<{ id: string; cwd: string; createdAt: number }> = [],
): Promise<StagedHarness> {
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new StagedRegistry()
  const waiters: Array<() => void> = []
  let holding = false
  const query = new StagedQuery(new Map(Object.entries(events)), records, () =>
    holding
      ? new Promise<void>((resolve) => {
          waiters.push(resolve)
        })
      : Promise.resolve(),
  )
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query.asQuery(),
    sessionProjectionCache: {
      cachedSnapshot: (header) => ({
        asOfSeq: 1,
        values: { title: `title ${String((header as { id?: unknown }).id)}` },
      }),
      cachedPredecessorTitle: () => undefined,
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
  })
  return {
    app,
    tui,
    terminal,
    registry,
    query,
    runtime,
    waiters,
    hold: () => {
      holding = true
    },
    release: () => {
      holding = false
      for (const resolve of waiters.splice(0)) resolve()
    },
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

test('switching hydrates out of view and paints only the final page on commit', async () => {
  resetFixtureSeq()
  const h = await stagedHarness({
    'session-a': [userLine('old session marker', 0)],
    'session-b': manyLines('target', 40),
  })
  await h.app.start('session-a')
  h.tui.renderNow(true)
  assert.match(h.screen(), /old session marker/)

  const view = (
    h.app as unknown as {
      transcriptView: { reset(): void; renderStats: { renderedBlocks: number; reusedBlocks: number } }
    }
  ).transcriptView
  let resets = 0
  const originalReset = view.reset.bind(view)
  view.reset = () => {
    resets += 1
    originalReset()
  }
  h.hold()
  let switched = false
  const switching = (h.app as unknown as { switchSession(id?: string): Promise<void> }).switchSession('session-b')
  void switching.then(() => {
    switched = true
  })
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  const current = h.screen()
  assert.match(current, /old session marker/)
  assert.doesNotMatch(current, /target line/u, 'no intermediate page of the new history is painted')
  assert.equal(switched, false)
  assert.equal(resets, 0, 'the view is not reset for intermediate hydration chunks')

  // The old adapter stays live while the candidate hydrates out of view.
  h.registry.agents.get('session-a')?.emitSession(userLine('old late event', 1))
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  assert.match(h.screen(), /old late event/)

  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  const full = h.screen()
  assert.match(full, /target line 39/)
  assert.doesNotMatch(full, /target line 0/u, 'the first page is not shown when the final page is painted')
  assert.doesNotMatch(full, /old session marker/)
  assert.doesNotMatch(full, /old late event/)
  assert.equal(switched, true)
  assert.equal(resets, 1, 'commit resets the view once and paints the final page')
  const scroll = (
    h.app as unknown as {
      root: { transcriptScroll: { readonly isFollowingEnd: boolean } }
    }
  ).root.transcriptScroll
  assert.equal(scroll.isFollowingEnd, true, 'the final page opens at the latest content')
  await h.app.quit(0)
})

test('a failed commit keeps the old session and its live updates without ever showing the candidate', async () => {
  resetFixtureSeq()
  const h = await stagedHarness({
    'session-a': [userLine('old session marker', 0)],
    'session-b': manyLines('target', 20),
  })
  await h.app.start('session-a')
  h.runtime.commit = async () => {
    throw new Error('commit failed')
  }
  h.hold()
  const switching = (h.app as unknown as { switchSession(id?: string): Promise<void> }).switchSession('session-b')
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old session marker/)
  assert.doesNotMatch(h.screen(), /target line/u)

  h.registry.agents.get('session-a')?.emitSession(userLine('old late event', 1))
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  const restored = h.screen()
  assert.match(restored, /old session marker/)
  assert.match(restored, /old late event/)
  assert.doesNotMatch(restored, /target line/u)
  assert.match(restored, /Could not resume session: commit failed/u)
  assert.equal(h.registry.agents.has('session-a'), true)
  assert.equal(h.registry.agents.has('session-b'), false)
  await h.app.quit(0)
})

test('/resume selection hydrates out of view and paints only the final page', async () => {
  resetFixtureSeq()
  const h = await stagedHarness(
    {
      'session-a': [userLine('old session marker', 0)],
      'session-b': manyLines('target', 30),
    },
    [
      { id: 'session-a', cwd: '/tmp/project', createdAt: 1 },
      { id: 'session-b', cwd: '/tmp/project', createdAt: 2 },
    ],
  )
  await h.app.start('session-a')
  const switchSession = (h.app as unknown as { switchSession(id?: string): Promise<void> }).switchSession.bind(h.app)
  await switchSession('session-b')
  await switchSession('session-a')

  h.hold()
  h.terminal.input('/resume')
  h.terminal.input('\r')
  await new Promise((resolve) => setTimeout(resolve, 30))
  h.tui.renderNow(true)
  assert.match(h.screen(), /Resume session/)
  h.terminal.input('\u001b[B')
  h.terminal.input('\r')
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old session marker/)
  assert.doesNotMatch(h.screen(), /target line/u)

  h.release()
  await new Promise((resolve) => setTimeout(resolve, 30))
  h.tui.renderNow(true)
  assert.match(h.screen(), /target line 29/)
  assert.doesNotMatch(h.screen(), /target line 0/u)
  await h.app.quit(0)
})

test('/bg openSession action hydrates out of view and paints only the final page', async () => {
  resetFixtureSeq()
  const h = await stagedHarness({
    'session-a': [userLine('old session marker', 0)],
    'session-b': manyLines('target', 30),
  })
  await h.app.start('session-a')
  h.hold()
  const openSession = h.app.backgroundController.workspaceActions()?.openSession
  assert.ok(openSession !== undefined)
  const switching = Promise.resolve(
    openSession({ id: 'session-b', createdAt: 0, current: false, archived: false, pinned: false }),
  )
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old session marker/)
  assert.doesNotMatch(h.screen(), /target line/u)
  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  assert.match(h.screen(), /target line 29/)
  assert.doesNotMatch(h.screen(), /target line 0/u)
  await h.app.quit(0)
})

test('a failed switch leaves the old scroll position and live pending rows untouched', async () => {
  resetFixtureSeq()
  const oldEvents = manyLines('old', 60)
  const h = await stagedHarness({
    'session-a': oldEvents,
    'session-b': manyLines('target', 20),
  })
  await h.app.start('session-a')
  h.tui.renderNow(true)
  const oldAgent = h.registry.agents.get('session-a')
  assert.ok(oldAgent !== undefined)
  const scroll = (
    h.app as unknown as {
      root: {
        transcriptScroll: {
          readonly scrollTop: number
          readonly isFollowingEnd: boolean
          scrollBy(lines: number): number
          scrollTo(scrollTop: number): void
        }
      }
    }
  ).root.transcriptScroll
  scroll.scrollBy(-20)
  const anchored = scroll.scrollTop
  assert.ok(anchored > 0)
  assert.equal(scroll.isFollowingEnd, false)

  oldAgent.status = 'running'
  oldAgent.acceptInbox({
    id: 'pending-1',
    role: 'user',
    content: [{ type: 'text', text: 'old pending text' }],
    source: { kind: 'user' },
  } as never)
  h.runtime.commit = async () => {
    throw new Error('commit failed')
  }
  h.hold()
  const switching = (h.app as unknown as { switchSession(id?: string): Promise<void> }).switchSession('session-b')
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  assert.equal(scroll.scrollTop, anchored, 'hydration never moves the old viewport')
  assert.equal(scroll.isFollowingEnd, false)
  assert.doesNotMatch(h.screen(), /target line/u)
  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)

  assert.equal(scroll.scrollTop, anchored, 'failed commit keeps the old viewport position')
  assert.equal(scroll.isFollowingEnd, false)
  assert.doesNotMatch(h.screen(), /target line/u)
  assert.match(h.screen(), /old line/)

  scroll.scrollTo(100_000)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old pending text/, 'the old adapter pending row stayed live')
  await h.app.quit(0)
})

test('status chrome stays on the old session while loading and switches on commit', async () => {
  resetFixtureSeq()
  const h = await stagedHarness({
    'session-a': [userLine('old session marker', 0)],
    'session-b': [userLine('target message 0', 0), userLine('target message 1', 1), userLine('target message 2', 2)],
  })
  await h.app.start('session-a')
  const oldAgent = h.registry.agents.get('session-a')
  assert.ok(oldAgent !== undefined)
  oldAgent.emitSession({
    type: 'model/selection',
    seq: 1,
    time: 2,
    data: { model: 'old-model' },
  } as unknown as SessionEvent)
  oldAgent.status = 'running'
  oldAgent.emitStatus('running')
  h.tui.renderNow(true)
  assert.match(h.screen(), /old-model/)

  h.hold()
  const switching = (h.app as unknown as { switchSession(id?: string): Promise<void> }).switchSession('session-b')
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  const pendingScreen = h.screen()
  assert.match(pendingScreen, /old session marker/)
  assert.match(pendingScreen, /old-model/)
  assert.doesNotMatch(pendingScreen, /fake-model/)
  assert.doesNotMatch(pendingScreen, /target message/u)
  assert.equal((h.app as unknown as { isRunning(): boolean }).isRunning(), true)

  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  const committed = h.screen()
  assert.match(committed, /target message 2/)
  assert.match(committed, /fake-model/)
  assert.doesNotMatch(committed, /old-model/)
  assert.equal((h.app as unknown as { isRunning(): boolean }).isRunning(), false)
  await h.app.quit(0)
})

test('returning to a parked session paints only the final page without resuming', async () => {
  resetFixtureSeq()
  const parkedEvents = manyLines('parked', 30)
  const h = await stagedHarness({
    'session-a': parkedEvents,
    'session-b': [userLine('other session marker', 0)],
  })
  await h.app.start('session-a')
  const parked = h.registry.agents.get('session-a')
  assert.ok(parked !== undefined)
  parked.status = 'running'
  const switchSession = (h.app as unknown as { switchSession(id?: string): Promise<void> }).switchSession.bind(h.app)
  await switchSession('session-b')
  h.tui.renderNow(true)
  assert.match(h.screen(), /other session marker/)
  assert.equal(h.registry.agents.has('session-a'), true, 'the running old session stays parked')
  assert.deepEqual(h.registry.resumed, ['session-a', 'session-b'])

  h.hold()
  const returning = switchSession('session-a')
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  assert.match(h.screen(), /other session marker/)
  assert.doesNotMatch(h.screen(), /parked line/u)
  h.release()
  await returning
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  assert.match(h.screen(), /parked line 29/)
  assert.doesNotMatch(h.screen(), /parked line 0/u)
  assert.deepEqual(h.registry.resumed, ['session-a', 'session-b'], 'returning from parked never resumes')
  await h.app.quit(0)
})
