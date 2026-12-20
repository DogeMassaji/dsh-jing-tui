import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { DefaultsStore } from '../src/adapters/platform/preferences.js'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import type { AgentPresetsLike, PermissionPresetsLike, SessionTitleLike } from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

class Registry implements AgentRegistryLike {
  readonly created: Array<Parameters<AgentRegistryLike['create']>[0]> = []
  readonly resumed: string[] = []
  readonly disposed: string[] = []
  agents: FakeAgent[] = []
  /** Service bag installed on every FakeAgent's ctx. */
  services: ReadonlyMap<string, unknown> = new Map()
  failCreate: Error | undefined
  /** Make releasing a live handle throw, to test a failed switch. */
  failDispose: Error | undefined
  /** Held open to test a quit racing session creation. */
  deferNext: Promise<void> | undefined

  get latest(): FakeAgent | undefined {
    return this.agents.at(-1)
  }

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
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
    for (const [name, service] of this.services) agent.services.set(name, service)
    this.agents.push(agent)
    this.created.push(options)
    await options.setup?.(agent.ctx as never, agent.asAgent())
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        if (this.failDispose !== undefined) throw this.failDispose
        this.disposed.push(agent.id)
      },
    }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.resumeSessionId))
    for (const [name, service] of this.services) agent.services.set(name, service)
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

class Query {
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

  asQuery(): SessionQueryEngine {
    return this as unknown as SessionQueryEngine
  }
}

interface HarnessOptions {
  sessionId?: string
  /** Make the permission service reject the pinned choice. */
  permissionFailure?: Error
  /** Start without opening the initial surface. */
  mountOnly?: boolean
  /** Extra ctx services installed on every fake agent. */
  services?: ReadonlyMap<string, unknown>
  reclaim?: (sessionId: string) => Promise<{ status: 'removed' | 'kept' | 'failed'; reason?: string }>
}

interface Harness {
  app: App
  terminal: FakeTerminal
  tui: TuiAltScreen
  registry: Registry
  query: Query
  mounted: string[]
  selected: string[]
  permissions: string[]
  reclaimed: string[]
  renamed: Array<{ session: unknown; title: string }>
  screen: () => string
  dispose: () => void
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'jing-session-'))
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
  const selected: string[] = []
  const permissions: string[] = []
  const reclaimed: string[] = []
  const renamed: Array<{ session: unknown; title: string }> = []
  registry.services = options.services ?? new Map()
  let composed = 'standard'

  const presets: AgentPresetsLike = {
    available: true,
    list: async () => [{ id: 'standard' }, { id: 'ptc' }],
    resolve: async (id?: string) => ({ id: id ?? 'standard' }),
    select: async (_agent, id: string) => {
      selected.push(id)
      composed = id
      return id
    },
    mount: async (_agentCtx: unknown, id?: string) => {
      mounted.push(String(id))
      composed = String(id)
      return undefined
    },
    composedPreset: () => composed,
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

  const runtime = new DshRuntime(
    {
      agents: registry,
      sessionQuery: query.asQuery(),
      sessionTitle,
      agentPresets: presets,
      permissionPresets,
      defaults,
      agentDefaultModel: {
        currentSelection: () => ({
          provider: 'fake',
          model: 'fake-model',
          reasoningEffort: 'low' as ReasoningEffortId,
        }),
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
          reasoning: {
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High' },
            ],
            defaultEffort: 'low',
          },
        }),
      },
      cwd: '/tmp/project',
    },
    {
      reclaim:
        options.reclaim ??
        (async (sessionId) => {
          reclaimed.push(sessionId)
          return { status: 'removed' }
        }),
    },
  )

  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  if (options.mountOnly === true) await app.mount()
  else if (options.sessionId === undefined) await app.start()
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
    selected,
    permissions,
    reclaimed,
    renamed,
    screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')),
    dispose: async () => {
      await app.dispose()
      rmSync(dir, { recursive: true, force: true })
    },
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

test('startup opens a real session with the configured defaults', async () => {
  const h = await harness()
  try {
    assert.equal(h.registry.created.length, 1)
    assert.deepEqual(h.mounted, ['standard'])
    const screen = h.screen()
    assert.match(screen, /workspace-write/)
    assert.match(screen, /standard/)
    // Nothing was sent: the session exists, but it has no user message.
    assert.equal(h.registry.latest?.followups.length ?? 0, 0)
  } finally {
    await h.dispose()
  }
})

test('the first message goes to the session opened at startup', async () => {
  const h = await harness()
  try {
    await sendLine(h, 'hello')
    assert.equal(h.registry.created.length, 1)
    assert.equal(h.registry.latest?.followups.length, 1)
    assert.equal(textOf(h.registry.latest?.followups[0]), 'hello')
  } finally {
    await h.dispose()
  }
})

test('a skill slash line reaches the live agent as a prompt', async () => {
  const h = await harness()
  try {
    await sendLine(h, '/dev fix the bug')
    assert.equal(h.registry.created.length, 1)
    assert.equal(textOf(h.registry.latest?.followups[0]), '/dev fix the bug')
  } finally {
    await h.dispose()
  }
})

test('preset, permission and model commands apply to the live session immediately', async () => {
  const h = await harness()
  try {
    await sendLine(h, '/preset ptc')
    assert.deepEqual(h.selected, ['ptc'])
    assert.equal(h.registry.created.length, 1)

    await sendLine(h, '/permission danger-full-access')
    assert.deepEqual(h.permissions, ['danger-full-access'])
    assert.match(h.screen(), /danger-full-access/)

    await sendLine(h, '/model')
    await tick(80)
    // Model -> effort: the first Enter picks the model, the second applies
    // the effort; move to "high" so the choice differs from the default.
    h.terminal.input('\r')
    await tick(20)
    h.tui.renderNow(true)
    h.terminal.input('\u001b[B')
    h.terminal.input('\r')
    await tick(20)

    assert.equal(h.registry.created.length, 1)
    assert.deepEqual(h.registry.latest?.selections, [
      { provider: 'fake', model: 'fake-model', reasoningEffort: 'high' },
    ])
    assert.deepEqual(h.reclaimed, [])
  } finally {
    await h.dispose()
  }
})

test('/rename names the live session without creating another one', async () => {
  const h = await harness()
  try {
    await sendLine(h, '/rename Kept title')
    assert.equal(h.registry.created.length, 1)
    assert.equal(h.renamed.length, 1)
    assert.equal(h.renamed[0]?.title, 'Kept title')
    assert.match(h.screen(), /Kept title/)

    await sendLine(h, 'into the titled session')
    assert.equal(h.registry.created.length, 1)
    assert.equal(textOf(h.registry.latest?.followups[0]), 'into the titled session')
  } finally {
    await h.dispose()
  }
})

test('/new opens a replacement immediately and reclaims the unused one', async () => {
  const h = await harness()
  try {
    const first = h.registry.latest
    await sendLine(h, '/new')
    assert.equal(h.registry.created.length, 2)
    assert.notEqual(h.registry.latest, first)
    assert.deepEqual(h.reclaimed, [first?.id])
  } finally {
    await h.dispose()
  }
})

test('three /new calls reclaim every previous unused session', async () => {
  const h = await harness()
  try {
    const ids: Array<string | undefined> = [h.registry.latest?.id]
    await sendLine(h, '/new')
    ids.push(h.registry.latest?.id)
    await sendLine(h, '/new')
    ids.push(h.registry.latest?.id)
    await sendLine(h, '/new')

    assert.equal(h.registry.created.length, 4)
    assert.deepEqual(h.reclaimed, ids.slice(0, 3))

    await sendLine(h, 'after resets')
    assert.equal(h.registry.latest?.followups.length, 1)
  } finally {
    await h.dispose()
  }
})

test('a quit during session creation releases the handle without sending', async () => {
  const h = await harness({ mountOnly: true })
  try {
    let release!: () => void
    h.registry.deferNext = new Promise<void>((resolve) => {
      release = resolve
    })

    const begin = h.app.begin()
    await tick(10)
    await h.app.quit(0)
    release()
    await assert.rejects(begin, /quitting/u)
    await tick(20)

    assert.equal(h.registry.agents.length, 1)
    assert.deepEqual(h.registry.disposed, [h.registry.agents[0]?.id])
    assert.equal(h.registry.agents[0]?.followups.length ?? 0, 0)
  } finally {
    await h.dispose()
  }
})

test('a permission that cannot be pinned is surfaced on the live session', async () => {
  const h = await harness({ permissionFailure: new Error('preset unavailable') })
  try {
    await sendLine(h, '/permission danger-full-access')
    assert.equal(h.registry.created.length, 1)
    assert.match(h.screen(), /Could not switch permission preset: preset unavailable/)
  } finally {
    await h.dispose()
  }
})

test('a failed /new keeps the current session and can be retried', async () => {
  const h = await harness()
  try {
    h.registry.failCreate = new Error('agents unavailable')
    await sendLine(h, '/new')
    assert.equal(h.registry.created.length, 1)
    assert.match(h.screen(), /Could not resume session: agents unavailable/)

    await sendLine(h, 'retry me')
    assert.equal(h.registry.created.length, 1)
    assert.equal(textOf(h.registry.latest?.followups[0]), 'retry me')
  } finally {
    await h.dispose()
  }
})

test('a failing release reports the error and keeps the old session bound', async () => {
  const h = await harness({ sessionId: 'saved-session' })
  try {
    h.registry.failDispose = new Error('release failed')
    await sendLine(h, '/new')
    assert.match(h.screen(), /Could not resume session: release failed/)

    h.registry.failDispose = undefined
    await sendLine(h, 'go')
    // The aborted replacement was rolled back; the resumed session stays bound.
    const bound = h.registry.agents.find((agent) => agent.id === 'saved-session')
    assert.equal(bound?.followups.length, 1)
    assert.equal(textOf(bound?.followups[0]), 'go')
  } finally {
    await h.dispose()
  }
})

test('the slash menu offers user-invocable skills once the session exists', async () => {
  const h = await harness({
    services: new Map([
      [
        'skills',
        {
          list: async () => [
            { name: 'dev', description: 'Engineering workflow', invocation: { userInvocable: true } },
            { name: 'internal', description: 'Model only', invocation: { userInvocable: false } },
          ],
        },
      ],
    ]),
  })
  try {
    assert.equal(h.registry.created.length, 1)
    h.terminal.input('/d')
    await tick(60)
    h.tui.renderNow(true)
    const screen = h.screen()
    assert.match(screen, /\/dev/u)
    assert.doesNotMatch(screen, /\/internal/u)
  } finally {
    await h.dispose()
  }
})
