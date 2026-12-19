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

test('the first hydrated chunk is painted before the whole history finishes', async () => {
  resetFixtureSeq()
  const events = [
    { ...userMessage('message 0'), seq: 1 },
    { ...userMessage('message 1'), seq: 2 },
    { ...userMessage('message 2'), seq: 3 },
  ]
  const query = {
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
    observeSession: async (id: string) => ({
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events,
      cursor: events.at(-1)?.seq ?? -1,
      retain() {
        return this
      },
      [Symbol.dispose]: () => {},
    }),
  } as unknown as SessionQueryEngine

  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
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

  // Lazy sessions mean startup no longer hydrates; resume exercises the same path.
  const starting = app.start('session-test')
  await tick()
  await tick()
  tui.renderNow(true)
  const partial = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(partial, /message 0/)
  assert.doesNotMatch(partial, /message 2/)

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
  ) {}

  async listSessions(): Promise<unknown[]> {
    return this.records.map((record) => ({
      header: { version: 4, ...record, isSeeded: false },
      live: false,
      persisted: true,
    }))
  }

  async observeSession(id: string, options?: { projectionMode?: string }): Promise<unknown> {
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
  const query = new StagedQuery(new Map(Object.entries(events)), records)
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
  const waiters: Array<() => void> = []
  let holding = false
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    loadChunkSize: 1,
    yieldToLoop: () =>
      holding
        ? new Promise<void>((resolve) => {
            waiters.push(resolve)
          })
        : Promise.resolve(),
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

test('switching to a long session stages its first chunk and ignores the old session while loading', async () => {
  resetFixtureSeq()
  const h = await stagedHarness({
    'session-a': [userLine('old session marker', 0)],
    'session-b': [userLine('target message 0', 0), userLine('target message 1', 1), userLine('target message 2', 2)],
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
  const partial = h.screen()
  assert.match(partial, /target message 0/)
  assert.doesNotMatch(partial, /target message 2/)
  assert.doesNotMatch(partial, /old session marker/)
  assert.equal(switched, false, 'the switch is not complete while the rest of history is folding')

  // The old adapter stays live during staging; its updates must not clobber the staged view.
  h.registry.agents.get('session-a')?.emitSession(userLine('old late event', 1))
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  assert.doesNotMatch(h.screen(), /old late event/)

  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  const full = h.screen()
  assert.match(full, /target message 2/)
  assert.doesNotMatch(full, /old session marker/)
  assert.doesNotMatch(full, /old late event/)
  assert.equal(switched, true)
  assert.equal(resets, 1, 'staging resets the view once on its first frame and never again on commit')
  await h.app.quit(0)
})

test('a failed commit after staging restores the previous session and its late events', async () => {
  resetFixtureSeq()
  const h = await stagedHarness({
    'session-a': [userLine('old session marker', 0)],
    'session-b': [userLine('target message 0', 0), userLine('target message 1', 1), userLine('target message 2', 2)],
  })
  await h.app.start('session-a')
  h.runtime.commit = async () => {
    throw new Error('commit failed')
  }
  h.hold()
  const switching = (h.app as unknown as { switchSession(id?: string): Promise<void> }).switchSession('session-b')
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  assert.match(h.screen(), /target message 0/)
  assert.doesNotMatch(h.screen(), /old session marker/)

  h.registry.agents.get('session-a')?.emitSession(userLine('old late event', 1))
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  const restored = h.screen()
  assert.match(restored, /old session marker/)
  assert.match(restored, /old late event/)
  assert.doesNotMatch(restored, /target message 0/)
  assert.match(restored, /Could not resume session: commit failed/u)
  assert.equal(h.registry.agents.has('session-a'), true)
  assert.equal(h.registry.agents.has('session-b'), false)
  await h.app.quit(0)
})

test('/resume selection stages the chosen session through the same progressive path', async () => {
  resetFixtureSeq()
  const h = await stagedHarness(
    {
      'session-a': [userLine('old session marker', 0)],
      'session-b': [userLine('target message 0', 0), userLine('target message 1', 1), userLine('target message 2', 2)],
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
  const partial = h.screen()
  assert.match(partial, /target message 0/)
  assert.doesNotMatch(partial, /target message 2/)
  assert.doesNotMatch(partial, /old session marker/)

  h.release()
  await new Promise((resolve) => setTimeout(resolve, 30))
  h.tui.renderNow(true)
  assert.match(h.screen(), /target message 2/)
  await h.app.quit(0)
})

test('/bg openSession action stages the selected session progressively', async () => {
  resetFixtureSeq()
  const h = await stagedHarness({
    'session-a': [userLine('old session marker', 0)],
    'session-b': [userLine('target message 0', 0), userLine('target message 1', 1), userLine('target message 2', 2)],
  })
  await h.app.start('session-a')
  h.hold()
  const actions = (
    h.app as unknown as { backgroundActions(): { openSession(row: { id: string }): Promise<void> } }
  ).backgroundActions()
  const switching = actions.openSession({ id: 'session-b' })
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  const partial = h.screen()
  assert.match(partial, /target message 0/)
  assert.doesNotMatch(partial, /target message 2/)
  assert.doesNotMatch(partial, /old session marker/)
  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  assert.match(h.screen(), /target message 2/)
  await h.app.quit(0)
})

test('a failed staged switch restores the old scroll position and current pending rows', async () => {
  resetFixtureSeq()
  const oldEvents = Array.from({ length: 60 }, (_, index) => userLine(`old line ${index}`, index))
  const h = await stagedHarness({
    'session-a': oldEvents,
    'session-b': [userLine('target message 0', 0), userLine('target message 1', 1)],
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
  assert.match(h.screen(), /target message 0/)
  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)

  assert.equal(scroll.scrollTop, anchored, 'rollback keeps the old viewport position')
  assert.equal(scroll.isFollowingEnd, false)
  assert.doesNotMatch(h.screen(), /target message 0/)
  assert.match(h.screen(), /old line/)

  scroll.scrollTo(100_000)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old pending text/, 'rollback rebuilds pending rows from the live old adapter')
  await h.app.quit(0)
})

test('staging reads status chrome and running state from the staged adapter', async () => {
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
  const partial = h.screen()
  assert.match(partial, /target message 0/)
  assert.match(partial, /fake-model/, 'the status bar shows the staged session model')
  assert.doesNotMatch(partial, /old-model/)
  assert.equal(
    (h.app as unknown as { isRunning(): boolean }).isRunning(),
    false,
    'the staged idle session is not reported as running',
  )
  h.release()
  await switching
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  assert.match(h.screen(), /target message 2/)
  await h.app.quit(0)
})

test('returning to a parked session still stages progressive frames without resuming', async () => {
  resetFixtureSeq()
  const parkedEvents = [userLine('parked line 0', 0), userLine('parked line 1', 1), userLine('parked line 2', 2)]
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
  const partial = h.screen()
  assert.match(partial, /parked line 0/)
  assert.doesNotMatch(partial, /parked line 2/)
  assert.doesNotMatch(partial, /other session marker/)
  h.release()
  await returning
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.tui.renderNow(true)
  assert.match(h.screen(), /parked line 2/)
  assert.deepEqual(h.registry.resumed, ['session-a', 'session-b'], 'returning from parked never resumes')
  await h.app.quit(0)
})
