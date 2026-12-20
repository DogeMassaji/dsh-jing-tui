import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionObservation, SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { SessionAdapter } from '../src/adapters/dsh/session-adapter.js'
import { applySessionEvents, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { TranscriptState } from '../src/core/transcript/types.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import {
  assistantMessage,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function buildHistory(turns: number, label: string): SessionEvent[] {
  resetFixtureSeq()
  const events: SessionEvent[] = []
  for (let index = 0; index < turns; index += 1) {
    const longText = `${label} user ${index} ${'segment '.repeat(18)}`
    events.push(
      userMessage(longText),
      turnStart(1_000 + index * 100),
      toolCall(`call-${label}-${index}`, 'bash', '{"command":"echo ok"}'),
      toolResult(`call-${label}-${index}`, `${label} tool output ${index} ${'detail '.repeat(16)}`),
      assistantMessage(`${label} answer ${index}`, `${label} thinking ${index}`),
      turnEnd('completed', 1_050 + index * 100),
    )
  }
  return events
}

class HarnessRegistry implements AgentRegistryLike {
  readonly agents = new Map<string, FakeAgent>()

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    return this.openAgent(String(options.sessionId), options.setup)
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    return this.openAgent(String(options.resumeSessionId), options.setup)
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
        if (this.agents.get(id) === agent) this.agents.delete(id)
      },
    }
  }
}

class HarnessQuery {
  constructor(
    private readonly events: Map<string, SessionEvent[]>,
    private readonly beforeObserve?: () => Promise<void>,
  ) {}

  async observeSession(id: string): Promise<SessionObservation> {
    await this.beforeObserve?.()
    const list = this.events.get(id) ?? []
    const observation = {
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events: list,
      cursor: list.at(-1)?.seq ?? -1,
      retain() {
        return observation
      },
      [Symbol.dispose]: () => {},
    }
    return observation as unknown as SessionObservation
  }

  asQuery(): SessionQueryEngine {
    return this as unknown as SessionQueryEngine
  }
}

interface ScrollHandle {
  readonly scrollTop: number
  readonly isFollowingEnd: boolean
  scrollTo(scrollTop: number): void
  scrollBy(lines: number): number
}

interface RenderHarness {
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: HarnessRegistry
  query: HarnessQuery
  waiters: Array<() => void>
  hold: () => void
  releaseNext: () => void
  releaseAll: () => void
  switchTo: (id: string) => Promise<void>
  screen: () => string
  screenLines: () => string[]
  rawLines: () => string[]
  scroll: () => ScrollHandle
}

async function renderHarness(
  events: Record<string, SessionEvent[]>,
  options: { columns?: number; rows?: number; chunkSize?: number } = {},
): Promise<RenderHarness> {
  const terminal = new FakeTerminal()
  terminal.columns = options.columns ?? 100
  terminal.rows = options.rows ?? 24
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new HarnessRegistry()
  const waiters: Array<() => void> = []
  let holding = false
  const query = new HarnessQuery(new Map(Object.entries(events)), () =>
    holding
      ? new Promise<void>((resolve) => {
          waiters.push(resolve)
        })
      : Promise.resolve(),
  )
  const runtime = new DshRuntime({ agents: registry, sessionQuery: query.asQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  const switchTo = (id: string): Promise<void> => app.switchSession(id)
  return {
    app,
    tui,
    terminal,
    registry,
    query,
    waiters,
    hold: () => {
      holding = true
    },
    releaseNext: () => {
      const next = waiters.shift()
      next?.()
    },
    releaseAll: () => {
      holding = false
      for (const resolve of waiters.splice(0)) resolve()
    },
    switchTo,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
    screenLines: () => tui.getScreenLines().map(stripTerminalSequences),
    rawLines: () => tui.getScreenLines(),
    scroll: (): ScrollHandle => ({
      get scrollTop() {
        return app.transcriptScrollTop
      },
      get isFollowingEnd() {
        return app.transcriptFollowingEnd
      },
      scrollTo: (scrollTop) => app.scrollTranscriptTo(scrollTop),
      scrollBy: (lines) => app.scrollTranscriptBy(lines),
    }),
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await tick()
  }
}

function assertCleanScreen(h: RenderHarness, width: number): void {
  for (const raw of h.rawLines()) {
    assert.doesNotMatch(raw, /[\r\n\t]/u)
    assert.ok(visibleWidth(raw) <= width, `line wider than ${width}: ${JSON.stringify(raw)}`)
  }
  for (const line of h.screenLines()) {
    assert.doesNotMatch(line, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u)
  }
}

test('chunked hydration emits contiguous key prefixes and matches one-shot folding', async () => {
  const events = buildHistory(10, 'prefix')
  const states: TranscriptState[] = []
  const agent = new FakeAgent('prefix-session', 'standard')
  const observation = {
    source: 'live',
    header: { id: 'prefix-session' },
    inheritedEventCount: 0,
    events,
    cursor: events.at(-1)?.seq ?? -1,
    retain() {
      return observation
    },
    [Symbol.dispose]: () => {},
  }
  const query = {
    observeSession: async () => observation,
    readSession: async () => {
      throw new Error('adapter must use the live observation')
    },
  } as unknown as SessionQueryEngine
  const adapter = new SessionAdapter({
    agent: agent.asAgent(),
    sessionQuery: query,
    loadChunkSize: 11,
    yieldToLoop: async () => {},
    onState: (state) => states.push(state),
    onDraft: () => {},
    onStatus: () => {},
    clock: () => 0,
  })
  await adapter.load()
  assert.ok(states.length > 1, 'hydration emitted multiple progressive frames')
  const expected = applySessionEvents(emptyTranscriptState(), events)
  const final = states.at(-1)!
  assert.deepEqual(
    final.entries.map((entry) => entry.key),
    expected.entries.map((entry) => entry.key),
  )
  assert.deepEqual(final.entries, expected.entries)
  const finalKeys = final.entries.map((entry) => entry.key)
  for (const state of states) {
    const keys = state.entries.map((entry) => entry.key)
    assert.equal(new Set(keys).size, keys.length, 'no duplicate entries in a progressive frame')
    assert.deepEqual(keys, finalKeys.slice(0, keys.length), 'each frame is a contiguous prefix')
  }
})

test('long to short to long switches leave no stale rows and stay width-bounded during resize', async () => {
  const historyLong = buildHistory(12, 'alpha')
  const historyShort = buildHistory(1, 'beta')
  const h = await renderHarness(
    {
      'session-a': historyLong,
      'session-b': historyShort,
    },
    { columns: 120, rows: 30, chunkSize: 12 },
  )
  await h.app.start('session-a')
  await tick()
  h.tui.renderNow(true)
  assert.match(h.screen(), /alpha answer 11/u)
  assertCleanScreen(h, 120)

  await h.switchTo('session-b')
  await tick()
  h.tui.renderNow(true)
  assert.match(h.screen(), /beta answer 0/u)
  assert.doesNotMatch(h.screen(), /alpha answer/u)
  assertCleanScreen(h, 120)

  h.hold()
  const switching = h.switchTo('session-a')
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  assert.match(h.screen(), /beta answer 0/u, 'the old page stays until the final page is ready')
  assert.doesNotMatch(h.screen(), /alpha/u, 'no intermediate page of the new history is painted')
  assertCleanScreen(h, 120)

  h.terminal.resize(80, 24)
  h.tui.renderNow(true)
  assert.match(h.screen(), /beta answer 0/u)
  assert.doesNotMatch(h.screen(), /alpha/u)
  assertCleanScreen(h, 80)

  h.terminal.resize(120, 30)
  h.tui.renderNow(true)
  assertCleanScreen(h, 120)

  h.releaseAll()
  await switching
  await tick()
  h.tui.renderNow(true)
  assert.match(h.screen(), /alpha answer 11/u)
  assert.doesNotMatch(h.screen(), /alpha answer 0/u, 'only the final page is painted')
  assert.doesNotMatch(h.screen(), /beta answer/u)
  assertCleanScreen(h, 120)
  assert.match(h.screen(), /project/u, 'the dock still shows the workspace')
  await h.app.quit(0)
})

test('hydration paints only the final page and never scrolls through intermediate pages', async () => {
  const history = buildHistory(30, 'scroll')
  const h = await renderHarness(
    {
      'session-a': buildHistory(1, 'old'),
      'session-b': history,
    },
    { columns: 100, rows: 20, chunkSize: 36 },
  )
  await h.app.start('session-a')
  h.hold()
  const switching = h.switchTo('session-b')
  await waitFor(() => h.waiters.length > 0)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old answer 0/u)
  assert.doesNotMatch(h.screen(), /scroll answer/u)
  assert.doesNotMatch(h.screen(), /scroll user/u)

  h.terminal.resize(80, 20)
  h.tui.renderNow(true)
  assert.match(h.screen(), /old answer 0/u)
  assert.doesNotMatch(h.screen(), /scroll answer/u)
  assertCleanScreen(h, 80)
  h.terminal.resize(100, 20)
  h.tui.renderNow(true)
  assertCleanScreen(h, 100)

  h.releaseAll()
  await switching
  await tick()
  h.tui.renderNow(true)
  assert.equal(h.scroll().isFollowingEnd, true, 'the final page opens at the latest content')
  assert.match(h.screen(), /scroll answer 29/u)
  assert.doesNotMatch(h.screen(), /scroll answer 0/u)
  assert.doesNotMatch(h.screen(), /scroll user 0/u)
  assertCleanScreen(h, 100)

  const scroll = h.scroll()
  scroll.scrollBy(-15)
  assert.ok(scroll.scrollTop > 0)
  assert.equal(scroll.isFollowingEnd, false)
  h.tui.renderNow(true)
  assert.doesNotMatch(h.screen(), /scroll answer 29/u)
  assertCleanScreen(h, 100)

  scroll.scrollTo(100_000)
  h.tui.renderNow(true)
  assert.match(h.screen(), /scroll answer 29/u)
  assertCleanScreen(h, 100)
  await h.app.quit(0)
})
