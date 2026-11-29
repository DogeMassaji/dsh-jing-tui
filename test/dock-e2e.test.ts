import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { WorkspaceFilesLike } from '../src/dsh/services.js'
import { DshRuntime, type AgentRegistryLike } from '../src/dsh/runtime.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { App } from '../src/ui/app.js'
import { MemoryPreferencesStore } from '../src/ui/dock-preferences.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

class Registry implements AgentRegistryLike {
  agent = new FakeAgent()
  readonly created: FakeAgent[] = []
  readonly resumed: string[] = []

  async create(): Promise<AgentHandle> {
    const agent = new FakeAgent()
    this.agent = agent
    this.created.push(agent)
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(options: { resumeSessionId: string }): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.resumeSessionId))
    this.agent = agent
    this.resumed.push(String(options.resumeSessionId))
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  get(id: string): Agent | undefined {
    return this.agent?.id === id ? this.agent.asAgent() : undefined
  }
}

interface SessionHeaderShape {
  id: string
  createdAt: number
  cwd: string
  origin?: 'subagent'
}

class FakeQuery implements SessionQueryEngine {
  /** Reads of non-current sessions, i.e. workbench enrichment. */
  reads = 0

  constructor(private readonly records: SessionHeaderShape[] = []) {}

  async listSessions(): Promise<unknown[]> {
    return this.records.map((header) => ({ header, live: false, persisted: true }))
  }

  async readTitleSnapshots(ids: readonly string[]): Promise<unknown[]> {
    return ids.map((id) => ({ sessionId: id, status: 'fulfilled', value: { title: { title: `title ${id}` } } }))
  }

  async readSession(id?: string): Promise<{ events: unknown[] }> {
    if (id !== undefined && id !== 'session-test') this.reads += 1
    return { events: [] }
  }
}

class FakeFiles implements WorkspaceFilesLike {
  async list(): Promise<{ path: string; entries: { name: string; type: 'file' | 'directory' }[]; truncated: boolean }> {
    return {
      path: '',
      entries: [
        { name: 'README.md', type: 'file' },
        { name: 'my docs', type: 'directory' },
        { name: 'src', type: 'directory' },
      ],
      truncated: false,
    }
  }

  async search(_scope: unknown, request: { query: string }): Promise<{
    matches: { path: string; type: 'file' | 'directory' }[]
    truncated: boolean
    incomplete: boolean
  }> {
    const query = request.query.toLocaleLowerCase()
    return {
      matches: [
        { path: 'README.md', type: 'file' as const },
        { path: 'my docs', type: 'directory' as const },
        { path: 'my docs/note.md', type: 'file' as const },
        { path: 'src/main.ts', type: 'file' as const },
      ].filter((match) => match.path.toLocaleLowerCase().includes(query)),
      truncated: false,
      incomplete: false,
    }
  }
}

interface Harness {
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: Registry
  query: FakeQuery
  renamed: Array<{ session: unknown; title: string }>
  screen: () => string
}

async function harness(columns: number, rows: number): Promise<Harness> {
  const terminal = new FakeTerminal()
  terminal.columns = columns
  terminal.rows = rows
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const query = new FakeQuery([{ id: 'session-test', createdAt: 1, cwd: '/tmp/project' }, { id: 'older', createdAt: 2, cwd: '/tmp/project' }])
  const renamed: Array<{ session: unknown; title: string }> = []
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query,
    workspaceFiles: new FakeFiles(),
    llm: {
      listProviders: () => [{ id: 'p', name: 'Provider' }],
      listModels: async () => [{ provider: 'p', id: 'm1', name: 'Model one' }],
      resolveModelInfo: async () => ({
        provider: 'p',
        id: 'm1',
        name: 'Model one',
        context: { contextWindow: 32_000 },
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' },
      }),
    },
    sessionTitle: {
      rename: (session: unknown, title: string) => {
        renamed.push({ session, title })
        return { title }
      },
    },
    subagents: { listDescendants: async () => [] },
    jobs: { list: () => [] },
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    preferences: new MemoryPreferencesStore({ expanded: false, width: 32, panel: 'workspace' }),
    onExit: () => {},
  })
  await app.start()
  tui.renderNow(true)
  await tick(20)
  tui.renderNow(true)
  return {
    app,
    tui,
    terminal,
    registry,
    query,
    renamed,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
  }
}

test('wide terminal: Ctrl+B opens, focuses and only then closes the Dock', async () => {
  const { app, tui, terminal, registry, query, screen } = await harness(120, 40)
  assert.doesNotMatch(screen(), /\bagents\b/)
  assert.equal(query.reads, 0)

  terminal.input('\x02')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /\bagents\b/)
  assert.match(screen(), /Esc back/)
  assert.ok(query.reads > 0)

  // Esc returns to the composer without closing the Dock.
  terminal.input('\u001b')
  tui.renderNow(true)
  assert.match(screen(), /Ctrl\+J newline/)
  assert.match(screen(), /\bagents\b/)

  // Ctrl+B with the Dock already visible but unfocused must focus it, not close it.
  terminal.input('\x02')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /\bagents\b/)
  assert.match(screen(), /Esc back/)

  // A second Ctrl+B, now from the Dock, closes it.
  terminal.input('\x02')
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /\bagents\b/)

  // Reopen for the remaining interactions.
  terminal.input('\x02')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Esc back/)
  terminal.input('x')
  terminal.input('\r')
  await tick()
  assert.equal(registry.agent?.followups.length, 0)
  // Enter toggled the selected workspace group; expand it again before leaving.
  terminal.input('\u001b[C')

  terminal.input('\t')
  tui.renderNow(true)
  assert.match(screen(), /No subagents for this session/)
  terminal.input('\u001b[Z')
  tui.renderNow(true)
  assert.match(screen(), /title session-test/)

  terminal.input('\u001b')
  tui.renderNow(true)
  assert.match(screen(), /Ctrl\+J newline/)
  terminal.input('hello')
  terminal.input('\r')
  await tick()
  assert.equal(registry.agent?.followups.length, 1)
  await app.quit(0)
})

test('narrow terminal: the Dock starts collapsed, opens as an overlay and keeps Dock state across Esc', async () => {
  const { app, tui, terminal, registry, query, screen } = await harness(80, 24)
  assert.doesNotMatch(screen(), /\bagents\b/)
  assert.equal(query.reads, 0)

  terminal.input('\x02')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /\bagents\b/)
  assert.match(screen(), /Esc back/)
  assert.ok(query.reads > 0)

  terminal.input('\t')
  tui.renderNow(true)
  assert.match(screen(), /No subagents for this session/)

  terminal.input('\u001b')
  tui.renderNow(true)
  assert.match(screen(), /\bagents\b/)
  assert.match(screen(), /Ctrl\+J newline/)
  terminal.input('hello')
  terminal.input('\r')
  await tick(20)
  assert.equal(registry.agent?.followups.length, 1)
  assert.match(screen(), /\bagents\b/)

  // The overlay is still open; the first Ctrl+B focuses it, the second closes it.
  terminal.input('\x02')
  tui.renderNow(true)
  assert.match(screen(), /Esc back/)
  terminal.input('\x02')
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /\bagents\b/)
  await app.quit(0)
})

test('@ completion inserts a path and sends it without reading the file', async () => {
  const { app, terminal, registry, tui } = await harness(120, 40)
  terminal.input('@REA')
  await tick(150)
  tui.renderNow(true)
  assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /README\.md/)
  terminal.input('\t')
  terminal.input('\r')
  await tick(20)
  const message = registry.agent?.followups[0]
  assert.ok(message !== undefined)
  const text = message.content.find((block) => block.type === 'text')
  assert.equal(text?.type === 'text' ? text.text : '', '@README.md')
  await app.quit(0)
})

test('/model applies a selection, /rename calls the title service, /resume switches through the failure-safe path', async () => {
  const { app, tui, terminal, registry, renamed, screen } = await harness(120, 40)

  terminal.input('/model')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/)
  assert.match(screen(), /p\/m1/)
  terminal.input('\r')
  await tick(20)
  assert.deepEqual(registry.agent?.selections, [{ provider: 'p', model: 'm1', reasoningEffort: 'low' }])

  terminal.input('/rename New title')
  terminal.input('\r')
  await tick(20)
  assert.equal(renamed.length, 1)
  assert.equal(renamed[0]?.title, 'New title')

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Resume session/)
  assert.match(screen(), /title older/)
  terminal.input('\r')
  await tick(50)
  assert.deepEqual(registry.resumed, ['older'])
  await app.quit(0)
})

test('resize collapses the inline Dock, reopens it as an overlay and restores it on a wide terminal', async () => {
  const { app, tui, terminal, screen } = await harness(120, 40)
  assert.doesNotMatch(screen(), /\bagents\b/)

  terminal.resize(80, 24)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /\bagents\b/)

  terminal.input('\x02')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /\bagents\b/)

  for (let index = 0; index < 20; index += 1) {
    terminal.resize(index % 2 === 0 ? 120 : 80, index % 2 === 0 ? 40 : 24)
    tui.renderNow(true)
    for (const line of tui.getScreenLines()) {
      assert.ok(stripTerminalSequences(line).length <= terminal.columns)
    }
  }

  terminal.resize(120, 40)
  tui.renderNow(true)
  assert.match(screen(), /\bagents\b/)

  // The resize leaves focus in the composer; focus first, then close.
  terminal.input('\x02')
  tui.renderNow(true)
  assert.match(screen(), /Esc back/)
  terminal.input('\x02')
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /\bagents\b/)
  await app.quit(0)
})

test('switching sessions while running asks for confirmation and keeps the current one on cancel', async () => {
  const { app, tui, terminal, registry, screen } = await harness(80, 24)
  registry.agent.status = 'running'
  terminal.input('\x02')
  await tick(20)
  tui.renderNow(true)
  terminal.input('\u001b[B')
  terminal.input('\r')
  await tick(30)
  tui.renderNow(true)
  assert.match(screen(), /Session is running/)
  assert.deepEqual(registry.resumed, [])

  terminal.input('\u001b')
  await tick(20)
  assert.match(screen(), /\bagents\b/)
  assert.deepEqual(registry.resumed, [])

  terminal.input('\r')
  await tick(20)
  assert.match(screen(), /Session is running/)
  terminal.input('\r')
  await tick(80)
  assert.deepEqual(registry.resumed, ['older'])
  await app.quit(0)
})

test('a model switch during a running turn is marked as next-request and empty rename is rejected', async () => {
  const { app, tui, terminal, registry, renamed, screen } = await harness(120, 40)
  registry.agent.status = 'running'
  terminal.input('/model')
  terminal.input('\r')
  await tick(50)
  terminal.input('\r')
  await tick(30)
  assert.deepEqual(registry.agent?.selections, [{ provider: 'p', model: 'm1', reasoningEffort: 'low' }])
  tui.renderNow(true)
  assert.match(screen(), /next request/)

  terminal.input('/rename   ')
  terminal.input('\r')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /A title is required/)
  assert.deepEqual(renamed, [])
  await app.quit(0)
})

test('an overlay opened in a narrow terminal becomes the visible inline Dock when widened', async () => {
  const { app, tui, terminal, registry, screen } = await harness(120, 40)
  terminal.resize(80, 24)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /\bagents\b/)

  terminal.input('\x02')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /\bagents\b/)

  terminal.resize(120, 40)
  tui.renderNow(true)
  assert.match(screen(), /\bagents\b/)

  terminal.input('\u001b')
  terminal.input('hello')
  terminal.input('\r')
  await tick(20)
  assert.equal(registry.agent?.followups.length, 1)
  await app.quit(0)
})


test('accepting a directory with spaces keeps the quoted @ token completable', async () => {
  const { app, terminal, registry, tui } = await harness(120, 40)
  terminal.input('@my')
  await tick(150)
  tui.renderNow(true)
  assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /my docs\//)
  terminal.input('\t')
  await tick(30)
  terminal.input('note')
  await tick(150)
  tui.renderNow(true)
  assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /my docs\/note\.md/)
  terminal.input('\t')
  terminal.input('\r')
  await tick(20)
  const message = registry.agent?.followups[0]
  const text = message?.content.find((block) => block.type === 'text')
  assert.equal(text?.type === 'text' ? text.text : '', '@"my docs/note.md"')
  await app.quit(0)
})

test('focus moving to the editor from a mouse-style setFocus resynchronizes Dock state', async () => {
  const { app, tui, terminal, registry, screen } = await harness(120, 40)
  registry.agent.emitSession({
    type: 'assistant/message',
    seq: 1,
    time: 1,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: 'assistant-1',
        role: 'assistant',
        content: [{ type: 'reasoning', text: 'consider this' }, { type: 'text', text: 'answer' }],
        source: { kind: 'model' },
      },
      stream: [],
    },
  } as never)
  tui.renderNow(true)
  terminal.input('\x02')
  tui.renderNow(true)
  assert.match(screen(), /Esc back/)
  assert.match(screen(), /\bagents\b/)

  const editor = (app as unknown as { editor: { editor: unknown } }).editor.editor
  tui.setFocus(editor as never)
  tui.renderNow(true)
  assert.match(screen(), /Ctrl\+J newline/)
  assert.match(screen(), /\bagents\b/)
  terminal.input('\x14')
  tui.renderNow(true)
  assert.match(screen(), /consider this/)
  await app.quit(0)
})
