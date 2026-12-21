import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import {
  compactCheckpoint,
  compactionEnd,
  compactionStart,
  compactionSummary,
  resetFixtureSeq,
} from './fixtures/events.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function settle(): Promise<void> {
  await tick()
  await tick()
}

class Registry implements AgentRegistryLike {
  agent: FakeAgent | undefined

  async create(): Promise<AgentHandle> {
    const agent = new FakeAgent()
    this.agent = agent
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(): Promise<AgentHandle> {
    return this.create()
  }

  get(): Agent | undefined {
    return this.agent?.asAgent()
  }
}

function fakeQuery(): SessionQueryEngine {
  return {
    observeSession: async (id: string) => ({
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events: [],
      cursor: -1,
      retain() {
        return this
      },
      [Symbol.dispose]: () => {},
    }),
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
}

/**
 * A `/compact` fake that behaves like DSH: the compaction events land in the
 * session log while the command runs, and only the resolved result carries the
 * human-readable summary text.
 */
function fakeCommands(registry: Registry, attempts: { error?: string }[]): CommandRuntime {
  let index = 0
  return {
    list: () => [{ name: 'compact', description: 'Compact the current session' }],
    execute: async () => {
      index += 1
      const agent = registry.agent
      assert.ok(agent !== undefined)
      const id = `compaction-${index}`
      const attempt = attempts[index - 1] ?? {}
      agent.emitSession(compactionStart(id))
      if (attempt.error === undefined) {
        agent.emitSession(compactionSummary(id))
        agent.emitSession(compactCheckpoint('condensed history', id))
      }
      agent.emitSession(compactionEnd(id, attempt.error))
      return {
        commandId: 'cmd-1',
        result:
          attempt.error === undefined
            ? { kind: 'success' as const, text: `Compacted ${index} history items.` }
            : { kind: 'error' as const, text: 'Compaction could not produce a useful summary.' },
      }
    },
  } as unknown as CommandRuntime
}

interface Harness {
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: Registry
  screen(): string
}

async function harness(attempts: { error?: string }[]): Promise<Harness> {
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    commands: fakeCommands(registry, attempts),
    cwd: join(tmpdir(), 'dsh-jing-tui'),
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
  // /compact needs a live session; enter it through the draft's first message.
  terminal.input('seed')
  terminal.input('\r')
  await settle()
  if (registry.agent !== undefined) registry.agent.followups.length = 0
  tui.renderNow(true)
  return {
    app,
    tui,
    terminal,
    registry,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
  }
}

test('each /compact result stays next to its own compaction notice', async () => {
  resetFixtureSeq()
  const app = await harness([{}, {}])

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    app.terminal.input('/compact')
    app.terminal.input('\r')
    await settle()
    app.tui.renderNow(true)
  }

  const screen = app.screen()
  assert.equal(screen.match(/Session compacted\./g)?.length, 2)
  // The second compaction notice must come after the first command's output:
  // a tail-appended output would push both notices above both results.
  assert.match(
    screen,
    /Session compacted\.[\s\S]*Compacted 1 history items\.[\s\S]*Session compacted\.[\s\S]*Compacted 2 history items\./,
  )
  await app.app.quit(0)
})

test('a failed /compact reports only the command failure, where the attempt happened', async () => {
  resetFixtureSeq()
  const app = await harness([{}, { error: 'summary is not smaller than the shadowed content' }])

  app.terminal.input('/compact')
  app.terminal.input('\r')
  await settle()
  app.tui.renderNow(true)
  app.terminal.input('/compact')
  app.terminal.input('\r')
  await settle()
  app.tui.renderNow(true)

  const screen = app.screen()
  // Only the successful attempt announces itself; the failed one speaks once,
  // through the generic command failure, and never claims "Session compacted."
  assert.equal(screen.match(/Session compacted\./g)?.length, 1)
  assert.equal(screen.includes('Compaction failed:'), false)
  assert.match(
    screen,
    /Compacted 1 history items\.[\s\S]*Could not run the command: Compaction could not produce a useful summary\./,
  )
  await app.app.quit(0)
})
