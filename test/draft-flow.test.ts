import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { DefaultsStore } from '../src/dsh/defaults.js'
import { DshRuntime, type AgentRegistryLike } from '../src/dsh/runtime.js'
import type {
  AgentPresetsLike,
  PermissionPresetsLike,
  SessionTitleLike,
} from '../src/dsh/services.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { App } from '../src/ui/app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

class Registry implements AgentRegistryLike {
  readonly created: Array<{ setup?: (agentCtx: unknown, agent: Agent) => Promise<void> }> = []
  readonly resumed: string[] = []
  readonly disposed: string[] = []
  agents: FakeAgent[] = []
  failCreate: Error | undefined
  /** Make releasing a live handle throw, to test draft fallback. */
  failDispose: Error | undefined
  /** Held open to test a quit racing session creation. */
  deferNext: Promise<void> | undefined

  get latest(): FakeAgent | undefined {
    return this.agents.at(-1)
  }

  async create(options: {
    sessionId: string
    setup?: (agentCtx: unknown, agent: Agent) => Promise<void>
  }): Promise<AgentHandle> {
    if (this.failCreate !== undefined) {
      const error = this.failCreate
      this.failCreate = undefined
      throw error
    }
    if (this.deferNext !== undefined) {
      const gate = this.deferNext
      this.deferNext = undefined
      await gate
    }
    const agent = new FakeAgent(String(options.sessionId))
    this.agents.push(agent)
    this.created.push(options)
    await options.setup?.(agent.ctx, agent.asAgent())
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        if (this.failDispose !== undefined) throw this.failDispose
        this.disposed.push(agent.id)
      },
    }
  }

  async resume(options: { resumeSessionId: string }): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.resumeSessionId))
    this.agents.push(agent)
    this.resumed.push(String(options.resumeSessionId))
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        if (this.failDispose !== undefined) throw this.failDispose
        this.disposed.push(agent.id)
      },
    }
  }

  get(id: string): Agent | undefined {
    return this.agents.find((agent) => agent.id === id)?.asAgent()
  }
}

class Query implements SessionQueryEngine {
  readonly events = new Map<string, unknown[]>()

  async listSessions(): Promise<unknown[]> {
    return []
  }

  async observeSession(id: string): Promise<unknown> {
    return {
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events: this.events.get(id) ?? [],
      cursor: -1,
      retain() {
        return this
      },
      [Symbol.dispose]: () => {},
    }
  }

  async readSession(): Promise<never> {
    throw new Error('the adapter must not read the log')
  }

  async readTitleSnapshots(): Promise<unknown[]> {
    return []
  }

  async inspectSession(): Promise<undefined> {
    return undefined
  }
}

interface HarnessOptions {
  sessionId?: string
  /** Make the permission service reject the pinned draft choice. */
  permissionFailure?: Error
}

interface Harness {
  app: App
  terminal: FakeTerminal
  tui: TuiAltScreen
  registry: Registry
  query: Query
  mounted: string[]
  permissions: string[]
  renamed: Array<{ session: unknown; title: string }>
  screen: () => string
  dispose: () => void
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'jing-draft-'))
  const defaults = new DefaultsStore({ path: join(dir, 'defaults.json') })
  defaults.setPreset('standard')
  defaults.setPermission('workspace-write')

  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const query = new Query()
  const mounted: string[] = []
  const permissions: string[] = []
  const renamed: Array<{ session: unknown; title: string }> = []

  const presets: AgentPresetsLike = {
    available: true,
    list: async () => [{ id: 'standard' }, { id: 'ptc' }],
    resolve: async (id?: string) => ({ id: id ?? 'standard' }),
    select: async () => 'standard',
    mount: async (_agentCtx: unknown, id?: string) => {
      mounted.push(String(id))
      return undefined
    },
    defaultId: async () => 'standard',
    diagnostics: async () => [],
  }
  const permissionPresets: PermissionPresetsLike = {
    current: () => 'workspace-write',
    catalog: () => ({
      options: [
        { value: 'workspace-write', name: 'Workspace write' },
        { value: 'danger-full-access', name: 'Full access' },
      ],
    }),
    set: (_session, name) => {
      if (options.permissionFailure !== undefined) throw options.permissionFailure
      permissions.push(name)
    },
  }
  const sessionTitle: SessionTitleLike = {
    rename: (session: unknown, title: string) => {
      renamed.push({ session, title })
      const id = (session as { id?: string }).id
      if (id !== undefined) {
        const events = query.events.get(id) ?? []
        events.push({ type: 'session/title', seq: events.length + 1, time: 1, data: { title } })
        query.events.set(id, events)
      }
      return { title }
    },
  }

  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query,
    sessionTitle,
    agentPresets: presets,
    permissionPresets,
    defaults,
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'fake', model: 'fake-model', reasoningEffort: 'low' }),
      saveSelection: async () => {},
    },
    llm: {
      listProviders: () => [{ id: 'fake', name: 'Fake' }],
      listModels: async () => [{ provider: 'fake', id: 'fake-model', name: 'Fake model' }],
      resolveModelInfo: async () => ({
        provider: 'fake',
        id: 'fake-model',
        name: 'Fake model',
        context: { contextWindow: 32_000 },
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' },
      }),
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
  if (options.sessionId === undefined) await app.start()
  else await app.start(options.sessionId)
  tui.renderNow(true)
  await tick()
  tui.renderNow(true)

  return {
    app,
    terminal,
    tui,
    registry,
    query,
    mounted,
    permissions,
    renamed,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  }
}

async function sendLine(h: Harness, text: string): Promise<void> {
  h.terminal.input(text)
  h.terminal.input('\r')
  await tick(30)
  h.tui.renderNow(true)
}

function textOf(message: { content: readonly { type: string; text?: string }[] } | undefined): string {
  if (message === undefined) return ''
  return message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('')
}

test('startup lands in a draft: no session file and defaults in the status bar', async () => {
  const h = await harness()
  try {
    assert.equal(h.registry.created.length, 0)
    const screen = h.screen()
    assert.match(screen, /workspace-write/)
    assert.match(screen, /fake-model/)
    assert.match(screen, /standard/)
  } finally {
    h.dispose()
  }
})

test('a skill slash line reaches the agent as a prompt, in the draft and live', async () => {
  const h = await harness()
  try {
    // Draft: `/dev` is not a command, so it opens the session like any other
    // first message and keeps the raw line for dsh-tool-skill's gesture.
    await sendLine(h, '/dev fix the bug')
    assert.equal(h.registry.created.length, 1)
    const agent = h.registry.latest
    assert.ok(agent !== undefined)
    assert.equal(textOf(agent.followups[0]), '/dev fix the bug')

    // Live: the same pass-through holds once the command plane is available
    // and does not list the skill name.
    await sendLine(h, '/rush now')
    assert.equal(textOf(agent.followups[1]), '/rush now')
  } finally {
    h.dispose()
  }
})

test('the first message creates the session once and sends the text', async () => {
  const h = await harness()
  try {
    await sendLine(h, 'hello')
    assert.equal(h.registry.created.length, 1)
    assert.deepEqual(h.mounted, ['standard'])
    const agent = h.registry.latest
    assert.ok(agent !== undefined)
    const message = agent.followups[0]
    assert.equal(message?.content[0]?.type === 'text' ? message.content[0].text : '', 'hello')
  } finally {
    h.dispose()
  }
})

test('draft preset, permission and model choices are applied when the session is created', async () => {
  const h = await harness()
  try {
    await sendLine(h, '/preset ptc')
    await sendLine(h, '/permission danger-full-access')
    await sendLine(h, '/model')
    await tick(80)
    // Model -> effort: the first Enter picks the model, the second applies the
    // effort. Move to "high" so the choice differs from the global default and
    // is recorded on the new session.
    h.terminal.input('\r')
    await tick(20)
    h.tui.renderNow(true)
    h.terminal.input('\u001b[B')
    h.terminal.input('\r')
    await tick(20)

    assert.equal(h.registry.created.length, 0)
    assert.match(h.screen(), /danger-full-access/)
    assert.match(h.screen(), /ptc/)
    assert.match(h.screen(), /fake-model/)

    await sendLine(h, 'go')
    assert.equal(h.registry.created.length, 1)
    assert.deepEqual(h.mounted, ['ptc'])
    assert.deepEqual(h.permissions, ['danger-full-access'])
    const agent = h.registry.latest
    assert.ok(agent !== undefined)
    assert.deepEqual(agent.selections, [{ provider: 'fake', model: 'fake-model', reasoningEffort: 'high' }])
  } finally {
    h.dispose()
  }
})

test('/new in the draft resets the choices to the global defaults', async () => {
  const h = await harness()
  try {
    await sendLine(h, '/preset ptc')
    await sendLine(h, '/new')
    assert.equal(h.registry.created.length, 0)
    await sendLine(h, 'go')
    assert.equal(h.registry.created.length, 1)
    assert.deepEqual(h.mounted, ['standard'])
  } finally {
    h.dispose()
  }
})

test('/rename in the draft creates a titled session without a message', async () => {
  const h = await harness()
  try {
    await sendLine(h, '/rename Draft title')
    assert.equal(h.registry.created.length, 1)
    assert.equal(h.renamed.length, 1)
    assert.equal(h.renamed[0]?.title, 'Draft title')
    const agent = h.registry.latest
    assert.equal(agent?.followups.length ?? 0, 0)
    assert.match(h.screen(), /Draft title/)
  } finally {
    h.dispose()
  }
})

test('a failed creation keeps the draft and restores the editor text', async () => {
  const h = await harness()
  try {
    h.registry.failCreate = new Error('agents unavailable')
    await sendLine(h, 'retry me')
    assert.equal(h.registry.created.length, 0)
    assert.match(h.screen(), /Could not create the session/)
    assert.match(h.screen(), /retry me/)

    await sendLine(h, '')
    h.terminal.input('\r')
    await tick(30)
    assert.equal(h.registry.created.length, 1)
  } finally {
    h.dispose()
  }
})

test('/compact in the draft explains that a session is needed and creates nothing', async () => {
  const h = await harness()
  try {
    await sendLine(h, '/compact')
    assert.equal(h.registry.created.length, 0)
    assert.match(h.screen(), /send a message first/)
  } finally {
    h.dispose()
  }
})

test('an explicit sessionId still resumes instead of entering the draft', async () => {
  const h = await harness({ sessionId: 'saved-session' })
  try {
    assert.deepEqual(h.registry.resumed, ['saved-session'])
    assert.equal(h.registry.created.length, 0)
  } finally {
    h.dispose()
  }
})

test('a quit during session creation releases the handle without sending', async () => {
  const h = await harness()
  try {
    let release!: () => void
    h.registry.deferNext = new Promise<void>((resolve) => {
      release = resolve
    })

    h.terminal.input('hello')
    h.terminal.input('\r')
    await tick(10)
    await h.app.quit(0)
    release()
    await tick(40)

    assert.equal(h.registry.agents.length, 1)
    assert.deepEqual(h.registry.disposed, [h.registry.agents[0]?.id])
    assert.equal(h.registry.agents[0]?.followups.length ?? 0, 0)
  } finally {
    h.dispose()
  }
})

test('a permission that cannot be pinned is surfaced after the session is created', async () => {
  const h = await harness({ permissionFailure: new Error('preset unavailable') })
  try {
    await sendLine(h, '/permission danger-full-access')
    await sendLine(h, 'go')
    assert.equal(h.registry.created.length, 1)
    assert.match(h.screen(), /Could not switch permission preset: preset unavailable/)
    const agent = h.registry.latest
    assert.ok(agent !== undefined)
    assert.equal(agent.followups.length, 1)
  } finally {
    h.dispose()
  }
})

test('a failing release still lands in a usable draft with a notice', async () => {
  const h = await harness({ sessionId: 'saved-session' })
  try {
    h.registry.failDispose = new Error('release failed')
    await sendLine(h, '/new')
    assert.match(h.screen(), /Could not open session: release failed/)

    h.registry.failDispose = undefined
    await sendLine(h, 'go')
    assert.equal(h.registry.created.length, 1)
    assert.equal(h.registry.latest?.followups.length, 1)
  } finally {
    h.dispose()
  }
})

test('three /new calls in a row still create nothing', async () => {
  const h = await harness()
  try {
    await sendLine(h, '/new')
    await sendLine(h, '/new')
    await sendLine(h, '/new')
    assert.equal(h.registry.created.length, 0)

    await sendLine(h, 'after resets')
    assert.equal(h.registry.created.length, 1)
    assert.equal(h.registry.latest?.followups.length, 1)
  } finally {
    h.dispose()
  }
})

test('/rename then the first message keeps the same titled session', async () => {
  const h = await harness()
  try {
    await sendLine(h, '/rename Kept title')
    assert.equal(h.registry.created.length, 1)
    const session = h.registry.latest

    await sendLine(h, 'into the titled session')
    assert.equal(h.registry.created.length, 1)
    assert.equal(h.registry.latest, session)
    assert.equal(session?.followups.length, 1)
    assert.match(h.screen(), /Kept title/)
  } finally {
    h.dispose()
  }
})

test('a failed draft /rename keeps the draft and can be retried', async () => {
  const h = await harness()
  try {
    h.registry.failCreate = new Error('no factory')
    await sendLine(h, '/rename Retry title')
    assert.equal(h.registry.created.length, 0)
    assert.match(h.screen(), /Could not create the session: no factory/)

    await sendLine(h, 'go')
    assert.equal(h.registry.created.length, 1)
    assert.equal(h.registry.latest?.followups.length, 1)
  } finally {
    h.dispose()
  }
})
