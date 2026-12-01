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
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

class Registry implements AgentRegistryLike {
  agent = new FakeAgent()
  readonly resumed: string[] = []

  async create(): Promise<AgentHandle> {
    this.agent = new FakeAgent()
    return { agent: this.agent.asAgent(), dispose: async () => {} }
  }

  async resume(options: { resumeSessionId: string }): Promise<AgentHandle> {
    this.agent = new FakeAgent(String(options.resumeSessionId))
    this.resumed.push(String(options.resumeSessionId))
    return { agent: this.agent.asAgent(), dispose: async () => {} }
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
  constructor(private readonly records: SessionHeaderShape[] = []) {}

  async listSessions(): Promise<unknown[]> {
    return this.records.map((header) => ({ header, live: false, persisted: true }))
  }

  async readTitleSnapshots(ids: readonly string[]): Promise<unknown[]> {
    return ids.map((id) => ({ sessionId: id, status: 'fulfilled', value: { title: { title: `title ${id}` } } }))
  }

  async readSession(): Promise<{ events: unknown[] }> {
    return { events: [] }
  }
}

class FakeFiles implements WorkspaceFilesLike {
  async list(): Promise<{ path: string; entries: { name: string; type: 'file' | 'directory' }[]; truncated: boolean }> {
    return {
      path: '',
      entries: [
        { name: 'README.md', type: 'file' },
        { name: 'src', type: 'directory' },
      ],
      truncated: false,
    }
  }

  async search(): Promise<{
    matches: { path: string; type: 'file' | 'directory' }[]
    truncated: boolean
    incomplete: boolean
  }> {
    return {
      matches: [{ path: 'README.md', type: 'file' }],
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
  renamed: Array<{ session: unknown; title: string }>
  screen: () => string
}

async function harness(columns: number, rows: number): Promise<Harness> {
  const terminal = new FakeTerminal()
  terminal.columns = columns
  terminal.rows = rows
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const query = new FakeQuery([
    { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
    { id: 'older', createdAt: 2, cwd: '/tmp/project' },
  ])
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
  await app.start()
  tui.renderNow(true)
  await tick(20)
  tui.renderNow(true)
  return {
    app,
    tui,
    terminal,
    registry,
    renamed,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
  }
}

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

test('resize keeps every frame bounded and leaves the composer usable', async () => {
  const { app, tui, terminal, registry } = await harness(120, 40)

  for (let index = 0; index < 20; index += 1) {
    terminal.resize(index % 2 === 0 ? 80 : 120, index % 2 === 0 ? 24 : 40)
    tui.renderNow(true)
    for (const line of tui.getScreenLines()) {
      assert.ok(stripTerminalSequences(line).length <= terminal.columns)
    }
  }

  terminal.resize(120, 40)
  tui.renderNow(true)
  terminal.input('after resize')
  terminal.input('\r')
  await tick(20)
  const message = registry.agent?.followups.at(-1)
  const text = message?.content.find((block) => block.type === 'text')
  assert.equal(text?.type === 'text' ? text.text : '', 'after resize')
  await app.quit(0)
})

test('switching sessions while running asks for confirmation and keeps the current one on cancel', async () => {
  const { app, tui, terminal, registry, screen } = await harness(80, 24)
  registry.agent.status = 'running'

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  terminal.input('\r')
  await tick(30)
  tui.renderNow(true)
  assert.match(screen(), /Session is running/)
  assert.deepEqual(registry.resumed, [])

  terminal.input('\u001b')
  await tick(20)
  assert.deepEqual(registry.resumed, [])

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  terminal.input('\r')
  await tick(30)
  tui.renderNow(true)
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
