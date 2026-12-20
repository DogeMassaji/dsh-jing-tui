import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import type { ProviderAdminHost } from '../src/core/provider/admin.js'
import { type AgentRegistryLike, DshRuntime, type RuntimeServices } from '../src/adapters/dsh/session-host.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const settle = async (): Promise<void> => {
  for (let step = 0; step < 5; step += 1) await tick()
}

class Registry implements AgentRegistryLike {
  agent: FakeAgent | undefined
  readonly created: string[] = []

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.sessionId))
    this.agent = agent
    this.created.push(agent.id)
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.resumeSessionId))
    this.agent = agent
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  get(id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return this.agent !== undefined && String(this.agent.id) === String(id) ? this.agent.asAgent() : undefined
  }
}

function optionalServices(): Omit<RuntimeServices, 'agents' | 'cwd'> {
  return {
    sessionQuery: {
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
      readSession: async () => {
        throw new Error('unused')
      },
      inspectSession: async () => undefined,
    },
    sessionProjectionCache: {
      cachedSnapshot: () => undefined,
      cachedPredecessorTitle: () => undefined,
    },
    commands: {
      list: () => [],
      execute: async () => undefined,
    },
    tools: { get: () => undefined },
    tokenMeter: { contextPressure: () => ({}) },
    agentDefaultModel: { currentSelection: () => ({}), saveSelection: async () => {} },
    workspaceFiles: {
      search: async () => ({ matches: [], truncated: false, incomplete: false }),
      list: async () => ({ path: '', entries: [], truncated: false }),
    },
    sessionTitle: { available: () => true, rename: (_session: unknown, title: string) => ({ title }) },
    llm: {
      listProviders: () => [],
      listModels: async () => [],
      resolveModelInfo: async (provider: string, model: string) => ({ provider, id: model, name: model }),
    },
    attachments: {
      readImage: async () => {
        throw new Error('unused')
      },
      admitPromptContent: async (
        content: Parameters<NonNullable<RuntimeServices['attachments']>['admitPromptContent']>[0],
      ) => content,
    },
    jobs: { list: () => [] },
    subagents: { listDescendants: async () => [] },
    agentTeams: { listTasks: () => [] },
    sessionPersistence: { list: async () => [], stat: async () => undefined },
    workspaceRegistry: {
      list: () => [],
      create: async () => {
        throw new Error('unused')
      },
      delete: async () => false,
      resolveByPath: async () => undefined,
      archiveSession: async () => {},
      unarchiveSession: async () => {},
      archivedSessionIds: [],
      pinSession: async () => {},
      unpinSession: async () => {},
      pinnedSessionIds: [],
    },
    permissionPresets: { current: () => undefined, catalog: () => ({ options: [] }), set: () => {} },
    agentPresets: {
      available: true,
      list: async () => [],
      resolve: async () => ({ id: 'standard' }),
      select: async (_agent: unknown, id: string) => id,
      mount: async () => ({}),
      defaultId: async () => 'standard',
      diagnostics: async () => [],
    },
    providerAdmin: {} as ProviderAdminHost,
    sessionStatus: new SessionStatusStore(),
  } as unknown as Omit<RuntimeServices, 'agents' | 'cwd'>
}

interface Harness {
  app: App
  terminal: FakeTerminal
  tui: TuiAltScreen
  registry: Registry
  screen: () => string
}

async function harness(overrides: Partial<Omit<RuntimeServices, 'agents' | 'cwd'>> = {}): Promise<Harness> {
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    ...optionalServices(),
    ...overrides,
    agents: registry,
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
  await app.start()
  tui.renderNow(true)
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  return { app, terminal, tui, registry, screen }
}

async function sendMessage(h: Harness, text = 'ping'): Promise<void> {
  h.terminal.input(text)
  h.terminal.input('\r')
  await settle()
}

async function command(h: Harness, line: string): Promise<string> {
  h.terminal.input(line)
  h.terminal.input('\r')
  await settle()
  h.tui.renderNow(true)
  return h.screen()
}

test('removing any single optional service still starts a usable session', { timeout: 30_000 }, async () => {
  const serviceKeys = Object.keys(optionalServices()) as Array<keyof ReturnType<typeof optionalServices>>
  for (const key of serviceKeys) {
    const services = optionalServices()
    delete services[key]
    const h = await harness({ ...services })
    await sendMessage(h, `hello-${String(key)}`)
    assert.equal(h.registry.agent?.followups.length, 1, `${String(key)} missing still accepts messages`)
    assert.match(JSON.stringify(h.registry.agent?.followups[0]), new RegExp(`hello-${String(key)}`, 'u'))
    h.tui.renderNow(true)
    assert.ok(h.screen().length > 0)
    await h.app.quit(0)
  }
})

test('missing optional services show the documented degradation messages', async () => {
  const noSessionQuery = await harness({ sessionQuery: undefined })
  assert.match(noSessionQuery.screen(), /Session history is unavailable; only live events are shown\./u)
  await sendMessage(noSessionQuery)
  assert.equal(noSessionQuery.registry.agent?.followups.length, 1)
  await noSessionQuery.app.quit(0)

  const noCommands = await harness({ commands: undefined })
  assert.match(noCommands.screen(), /DSH commands are unavailable; only local commands work\./u)
  await noCommands.app.quit(0)

  const noTitle = await harness({ sessionTitle: undefined })
  assert.match(await command(noTitle, '/rename New name'), /Session titles are unavailable; rename is disabled\./u)
  await noTitle.app.quit(0)

  const noLlm = await harness({ llm: undefined })
  assert.match(await command(noLlm, '/effort'), /The model catalog is unavailable\./u)
  await noLlm.app.quit(0)

  const noPresets = await harness({ agentPresets: undefined })
  assert.match(await command(noPresets, '/preset'), /Agent presets are unavailable in this composition\./u)
  await noPresets.app.quit(0)

  const noMeter = await harness({ tokenMeter: undefined })
  assert.match(noMeter.screen(), /ctx --/u)
  await noMeter.app.quit(0)

  const noFiles = await harness({ workspaceFiles: undefined })
  noFiles.terminal.input('@')
  await tick(150)
  noFiles.tui.renderNow(true)
  assert.match(noFiles.screen(), /Workspace file search is unavailable; type the path manually\./u)
  await noFiles.app.quit(0)
})

test('background and provider views degrade when their services are missing', async () => {
  const noWorkspace = await harness({ workspaceRegistry: undefined })
  assert.match(await command(noWorkspace, '/bg'), /Read-only · the workspace service is unavailable/u)
  await noWorkspace.app.quit(0)

  const noJobs = await harness({ jobs: undefined })
  assert.match(await command(noJobs, '/jobs'), /The background job service is not available\./u)
  await noJobs.app.quit(0)

  const noSubagents = await harness({ subagents: undefined })
  assert.match(await command(noSubagents, '/subagents'), /The subagent service is not available\./u)
  await noSubagents.app.quit(0)

  const noTeam = await harness({ agentTeams: undefined })
  assert.match(await command(noTeam, '/team'), /The Team service is not available\./u)
  await noTeam.app.quit(0)

  const noProvider = await harness({ providerAdmin: undefined })
  assert.match(await command(noProvider, '/login'), /Provider management is unavailable\./u)
  // Legacy /provider still lists models from the LLM catalog when available.
  assert.match(await command(noProvider, '/provider'), /No providers are registered\./u)
  await noProvider.app.quit(0)
})
