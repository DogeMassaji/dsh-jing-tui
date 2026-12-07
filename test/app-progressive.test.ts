import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { DshRuntime, type AgentRegistryLike } from '../src/dsh/runtime.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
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
