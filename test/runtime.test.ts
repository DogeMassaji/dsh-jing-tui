import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { DefaultsStore } from '../src/dsh/defaults.js'
import { DshRuntime, type AgentRegistryLike, type RuntimeServices } from '../src/dsh/runtime.js'
import type {
  AgentPresetsLike,
  PermissionPresetsLike,
  WorkspaceEntityLike,
  WorkspaceRegistryLike,
} from '../src/dsh/services.js'
import { FakeTerminal } from './fake-terminal.js'

function fakeAgent(
  id: string,
  overrides: { status?: 'idle' | 'running'; inbox?: { nextTurn?: unknown[]; nextStep?: unknown[] } } = {},
): Agent {
  return {
    id,
    status: overrides.status ?? 'idle',
    session: { id, seq: 0 },
    inbox: {
      nextTurn: overrides.inbox?.nextTurn ?? [],
      nextStep: overrides.inbox?.nextStep ?? [],
    },
    model: { current: () => undefined },
    ctx: { on: () => () => true },
    followup: () => {},
    steer: () => {},
    cancel: () => {},
  } as unknown as Agent
}

class FakeRegistry implements AgentRegistryLike {
  readonly created: Array<Record<string, unknown>> = []
  readonly resumed: Array<Record<string, unknown>> = []
  readonly live = new Map<string, Agent>()
  disposed = 0
  failDispose: Error | undefined
  turnBoundary: ((session: Agent['session']) => { openTurnStartSeq: number | null; lastTurn: number }) | undefined

  get turnBoundaryOf(): typeof this.turnBoundary {
    return this.turnBoundary
  }

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    this.created.push(options as unknown as Record<string, unknown>)
    const agent = fakeAgent(String(options.sessionId))
    return { agent, dispose: async () => this.disposeHandle() }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    this.resumed.push(options as unknown as Record<string, unknown>)
    const agent = fakeAgent(String(options.resumeSessionId))
    return { agent, dispose: async () => this.disposeHandle() }
  }

  get(id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return this.live.get(String(id))
  }

  private disposeHandle(): void {
    if (this.failDispose !== undefined) throw this.failDispose
    this.disposed += 1
  }
}


function fakeWorkspace(path = '/tmp/project'): {
  registry: WorkspaceRegistryLike
  entity: WorkspaceEntityLike & { sessionIds: string[] }
  attached: string[]
  detached: string[]
} {
  const attached: string[] = []
  const detached: string[] = []
  const entity = {
    id: 'w1',
    path,
    title: 'project',
    sessionIds: [] as string[],
    async setTitle() {},
    async attachSession(sessionId: string) {
      attached.push(sessionId)
      if (!entity.sessionIds.includes(sessionId)) entity.sessionIds = [sessionId, ...entity.sessionIds]
    },
    async detachSession(sessionId: string) {
      detached.push(sessionId)
      entity.sessionIds = entity.sessionIds.filter((value) => value !== sessionId)
    },
  }
  const registry: WorkspaceRegistryLike = {
    list: () => [entity],
    create: async () => entity,
    delete: async () => true,
    resolveByPath: async (candidate) => (candidate === path ? entity : undefined),
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    archivedSessionIds: [],
    pinSession: async () => {},
    unpinSession: async () => {},
    pinnedSessionIds: [],
  }
  return { registry, entity, attached, detached }
}

test('creates a session with cwd and the default model', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({
    agents,
    cwd: '/tmp/project',
    agentDefaultModel: { currentSelection: () => ({ provider: 'fake', model: 'fake-model' }) },
  })
  const session = await runtime.open()
  assert.equal(session.owned, true)
  assert.equal(agents.created.length, 1)
  assert.equal(agents.created[0]?.meta && (agents.created[0].meta as { cwd: string }).cwd, '/tmp/project')
  assert.match(String(agents.created[0]?.sessionId), /^session-/)
  assert.deepEqual(agents.created[0]?.agentOptions, { provider: 'fake', model: 'fake-model' })
})

test('attaches a live agent without owning it, and resumes a persisted one', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('live-session')
  agents.live.set('live-session', live)
  const runtime = new DshRuntime({ agents })

  const attached = await runtime.open('live-session')
  assert.equal(attached.owned, false)
  assert.equal(attached.agent, live)
  assert.equal(agents.resumed.length, 0)

  const resumed = await runtime.open('saved-session')
  assert.equal(resumed.owned, true)
  assert.equal(agents.resumed.length, 1)
  assert.equal(agents.resumed[0]?.resumeSessionId, 'saved-session')

  await runtime.dispose()
  assert.equal(agents.disposed, 1)
})

test('switching sessions disposes only owned handles', async () => {
  const agents = new FakeRegistry()
  agents.live.set('borrowed', fakeAgent('borrowed'))
  const runtime = new DshRuntime({ agents })

  await runtime.open('borrowed')
  await runtime.open()
  assert.equal(agents.disposed, 0)
  await runtime.closeCurrent()
  assert.equal(agents.disposed, 1)
})

test('missing default model leaves agent options undefined', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  await runtime.open()
  assert.equal(agents.created[0]?.agentOptions, undefined)
})

test('fake terminal exposes input, resize and writes for integration tests', () => {
  const terminal = new FakeTerminal()
  let input = ''
  let resized = 0
  terminal.start((data) => { input += data }, () => { resized += 1 })
  terminal.input('x')
  terminal.resize(120, 40)
  terminal.write('hello')
  assert.equal(input, 'x')
  assert.equal(resized, 1)
  assert.equal(terminal.columns, 120)
  assert.equal(terminal.output, 'hello')
})

test('prepare does not disturb the live session until commit', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  await runtime.open()
  assert.equal(agents.created.length, 1)

  const prepared = await runtime.prepare()
  assert.equal(agents.created.length, 2)
  assert.equal(agents.disposed, 0)
  await runtime.commit(prepared)
  assert.equal(agents.disposed, 1)

  const rolled = await runtime.prepare()
  await runtime.rollback(rolled)
  assert.equal(agents.disposed, 2)
})

test('commit with park keeps the previous session live for a zero-resume return', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'), { park: true })
  assert.equal(agents.disposed, 0)
  assert.deepEqual(agents.resumed.map((options) => options.resumeSessionId), ['a', 'b'])

  await runtime.open('a')
  // The parked handle came back: no second resume for "a".
  assert.deepEqual(agents.resumed.map((options) => options.resumeSessionId), ['a', 'b'])
  assert.equal(agents.disposed, 1)
})

test('dispose releases the current session and every parked one', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'), { park: true })
  await runtime.commit(await runtime.prepare('c'), { park: true })
  await runtime.dispose()
  assert.equal(agents.disposed, 3)
  await runtime.dispose()
  assert.equal(agents.disposed, 3)
})

test('shouldPark mirrors running turns, open turns and queued input', () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  const idle = fakeAgent('idle')
  assert.equal(runtime.shouldPark(idle), false)

  assert.equal(runtime.shouldPark(fakeAgent('running', { status: 'running' })), true)

  agents.turnBoundary = () => ({ openTurnStartSeq: 7, lastTurn: 1 })
  assert.equal(runtime.shouldPark(idle), true)
  agents.turnBoundary = () => ({ openTurnStartSeq: null, lastTurn: 1 })
  assert.equal(runtime.shouldPark(idle), false)

  assert.equal(runtime.shouldPark(fakeAgent('queued', { inbox: { nextTurn: [{}] } })), true)
  assert.equal(runtime.shouldPark(fakeAgent('steering', { inbox: { nextStep: [{}] } })), true)

  // A broken turn-boundary projection must not keep a dead session alive.
  agents.turnBoundary = () => {
    throw new Error('broken')
  }
  assert.equal(runtime.shouldPark(idle), false)
})

test('a failed commit restores the previous live handle', async () => {
  const handles: Array<{ id: string; dispose: () => Promise<void> }> = []
  let failDispose = false
  const registry: AgentRegistryLike = {
    create: async (options: { sessionId: string }) => {
      const id = String(options.sessionId)
      const handle = {
        agent: fakeAgent(id),
        dispose: async () => {
          if (failDispose) throw new Error('dispose failed')
        },
      }
      handles.push({ id, dispose: handle.dispose })
      return handle
    },
    resume: async (options: { resumeSessionId: string }) => {
      const id = String(options.resumeSessionId)
      return {
        agent: fakeAgent(id),
        dispose: async () => {
          throw new Error('unexpected resume')
        },
      }
    },
    get: () => undefined,
  }
  const runtime = new DshRuntime({ agents: registry })
  const first = await runtime.open()
  const prepared = await runtime.prepare()
  failDispose = true
  await assert.rejects(runtime.commit(prepared), /dispose failed/)
  assert.equal(runtime.agent, first.agent)
  failDispose = false
  await runtime.rollback(prepared)
})

test('a rollback returns a claimed parked session to the map', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'), { park: true })

  const claimed = await runtime.prepare('a')
  assert.equal(claimed.parked, true)
  await runtime.rollback(claimed)

  await runtime.open('a')
  assert.deepEqual(agents.resumed.map((options) => options.resumeSessionId), ['a', 'b'])
  assert.equal(agents.disposed, 1)
})

test('opening the current session again does not dispose it', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  await runtime.open('a')
  await runtime.open('a')
  assert.deepEqual(agents.resumed.map((options) => options.resumeSessionId), ['a'])
  assert.equal(agents.disposed, 0)
})

test('dispose keeps releasing parked sessions after one handle fails', async () => {
  const disposed: string[] = []
  const registry: AgentRegistryLike = {
    create: async (options: { sessionId: string }) => ({
      agent: fakeAgent(String(options.sessionId)),
      dispose: async () => {
        const id = String(options.sessionId)
        disposed.push(id)
        throw new Error('dispose failed')
      },
    }),
    resume: async (options: { resumeSessionId: string }) => {
      const id = String(options.resumeSessionId)
      return {
        agent: fakeAgent(id),
        dispose: async () => {
          disposed.push(id)
          if (id === 'a') throw new Error('dispose failed')
        },
      }
    },
    get: () => undefined,
  }
  const runtime = new DshRuntime({ agents: registry })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'), { park: true })

  await runtime.dispose()
  assert.deepEqual(disposed.sort(), ['a', 'b'])
})

test('services that arrive after construction stay visible through the runtime', () => {
  const agents = new FakeRegistry()
  let sessionQuery: RuntimeServices['sessionQuery']
  let llm: RuntimeServices['llm']
  const runtime = new DshRuntime({
    get agents() {
      return agents
    },
    get sessionQuery() {
      return sessionQuery
    },
    get llm() {
      return llm
    },
    cwd: '/tmp/project',
  })

  assert.equal(runtime.sessionQuery, undefined)
  assert.equal(runtime.llm, undefined)

  const query = {} as NonNullable<RuntimeServices['sessionQuery']>
  const model = {} as NonNullable<RuntimeServices['llm']>
  sessionQuery = query
  llm = model

  assert.equal(runtime.sessionQuery, query)
  assert.equal(runtime.llm, model)
})

test('every optional capability follows the live source object', () => {
  const agents = new FakeRegistry()
  let commands: RuntimeServices['commands']
  let tools: RuntimeServices['tools']
  let tokenMeter: RuntimeServices['tokenMeter']
  let agentDefaultModel: RuntimeServices['agentDefaultModel']
  let workspaceFiles: RuntimeServices['workspaceFiles']
  let jobs: RuntimeServices['jobs']
  let agentPresets: RuntimeServices['agentPresets']
  const runtime = new DshRuntime({
    get agents() {
      return agents
    },
    get commands() {
      return commands
    },
    get tools() {
      return tools
    },
    get tokenMeter() {
      return tokenMeter
    },
    get agentDefaultModel() {
      return agentDefaultModel
    },
    get workspaceFiles() {
      return workspaceFiles
    },
    get jobs() {
      return jobs
    },
    get agentPresets() {
      return agentPresets
    },
    cwd: '/tmp/project',
  })

  assert.equal(runtime.commands, undefined)
  assert.equal(runtime.tools, undefined)
  assert.equal(runtime.tokenMeter, undefined)
  assert.equal(runtime.agentDefaultModel, undefined)
  assert.equal(runtime.workspaceFiles, undefined)
  assert.equal(runtime.jobs, undefined)
  assert.equal(runtime.agentPresets, undefined)

  commands = {} as NonNullable<RuntimeServices['commands']>
  tools = {} as NonNullable<RuntimeServices['tools']>
  tokenMeter = {} as NonNullable<RuntimeServices['tokenMeter']>
  agentDefaultModel = {} as NonNullable<RuntimeServices['agentDefaultModel']>
  workspaceFiles = {} as NonNullable<RuntimeServices['workspaceFiles']>
  jobs = {} as NonNullable<RuntimeServices['jobs']>
  agentPresets = {} as NonNullable<RuntimeServices['agentPresets']>

  assert.equal(runtime.commands, commands)
  assert.equal(runtime.tools, tools)
  assert.equal(runtime.tokenMeter, tokenMeter)
  assert.equal(runtime.agentDefaultModel, agentDefaultModel)
  assert.equal(runtime.workspaceFiles, workspaceFiles)
  assert.equal(runtime.jobs, jobs)
  assert.equal(runtime.agentPresets, agentPresets)
})


test('new sessions use the stored agent preset and permission defaults', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-runtime-defaults-'))
  try {
    const agents = new FakeRegistry()
    const defaults = new DefaultsStore({ path: join(dir, 'defaults.json') })
    defaults.setPreset('ptc')
    defaults.setPermission('read-only')
    const mounted: string[] = []
    const permissions: string[] = []
    const runtime = new DshRuntime({
      agents,
      cwd: '/tmp/project',
      defaults,
      agentPresets: {
        available: true,
        list: async () => [],
        resolve: async (id) => ({ id: id ?? 'standard' }),
        select: async () => 'standard',
        mount: async (_ctx, id) => {
          mounted.push(id ?? 'standard')
          return { id }
        },
        defaultId: async () => 'standard',
        diagnostics: async () => [],
      },
      permissionPresets: {
        current: () => 'workspace-write',
        catalog: () => ({ options: [] }),
        set: (_session, name) => {
          permissions.push(name)
        },
      },
    })

    await runtime.open()
    const setup = agents.created[0]?.setup as ((ctx: unknown) => Promise<void>) | undefined
    await setup?.({})

    assert.deepEqual(mounted, ['ptc'])
    assert.deepEqual(permissions, ['read-only'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resumed sessions keep their recorded permission instead of the stored default', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-runtime-defaults-'))
  try {
    const agents = new FakeRegistry()
    const defaults = new DefaultsStore({ path: join(dir, 'defaults.json') })
    defaults.setPermission('read-only')
    const permissions: string[] = []
    const runtime = new DshRuntime({
      agents,
      defaults,
      permissionPresets: {
        current: () => 'workspace-write',
        catalog: () => ({ options: [] }),
        set: (_session, name) => {
          permissions.push(name)
        },
      },
    })

    await runtime.open('saved-session')

    assert.equal(agents.resumed.length, 1)
    assert.deepEqual(permissions, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function fakePresets(mounted: string[]): AgentPresetsLike {
  return {
    available: true,
    list: async () => [{ id: 'ptc' }, { id: 'standard' }],
    resolve: async (id?: string) => ({ id: id ?? 'standard' }),
    select: async () => 'ptc',
    mount: async (_agentCtx: unknown, id?: string) => {
      mounted.push(String(id))
      return undefined
    },
    defaultId: async () => 'standard',
    diagnostics: async () => [],
  }
}

test('creating a session applies its preset and permission overrides', async () => {
  const mounted: string[] = []
  const permissions: string[] = []
  const agents = new FakeRegistry()
  const permissionPresets: PermissionPresetsLike = {
    current: () => 'workspace-write',
    catalog: () => ({ options: [] }),
    set: (_session, name) => {
      permissions.push(name)
    },
  }
  const runtime = new DshRuntime({
    agents,
    agentPresets: fakePresets(mounted),
    permissionPresets,
  })

  const prepared = await runtime.prepare(undefined, {
    presetId: 'ptc',
    permission: 'danger-full-access',
  })
  const createOptions = agents.created[0] as {
    setup?: (agentCtx: unknown, agent: Agent) => Promise<void>
  }
  assert.equal(typeof createOptions.setup, 'function')
  await createOptions.setup?.({}, prepared.agent)

  assert.deepEqual(mounted, ['ptc'])
  assert.deepEqual(permissions, ['danger-full-access'])
  await runtime.dispose()
})

test('releaseCurrent parks unfinished work and disposes an idle session', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  await runtime.open('a')
  await runtime.releaseCurrent({ park: true })
  assert.equal(runtime.agent, undefined)

  const prepared = await runtime.prepare('a')
  assert.equal(prepared.parked, true)
  assert.deepEqual(agents.resumed.map((options) => options.resumeSessionId), ['a'])
  await runtime.commit(prepared)

  await runtime.releaseCurrent()
  assert.equal(agents.disposed, 1)
})

test('a failed permission pin leaves a one-shot warning instead of silence', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({
    agents,
    permissionPresets: {
      current: () => 'workspace-write',
      catalog: () => ({ options: [] }),
      set: () => {
        throw new Error('preset unavailable')
      },
    },
  })

  const prepared = await runtime.prepare(undefined, { permission: 'danger-full-access' })
  assert.equal(prepared.agent.id.length > 0, true)
  assert.equal(runtime.takePermissionWarning(), 'preset unavailable')
  assert.equal(runtime.takePermissionWarning(), undefined)
  await runtime.dispose()
})

test('a created session is attached to the workspace at its cwd', async () => {
  const agents = new FakeRegistry()
  const workspaces = fakeWorkspace()
  const runtime = new DshRuntime({
    agents,
    workspaceRegistry: workspaces.registry,
    cwd: '/tmp/project',
  })
  const session = await runtime.open()
  assert.deepEqual(workspaces.attached, [String(session.agent.id)])
  assert.deepEqual(workspaces.entity.sessionIds, [String(session.agent.id)])
  await runtime.dispose()
  assert.deepEqual(workspaces.detached, [])
})

test('a resumed session is never attached as a new workspace member', async () => {
  const agents = new FakeRegistry()
  const workspaces = fakeWorkspace()
  const runtime = new DshRuntime({
    agents,
    workspaceRegistry: workspaces.registry,
    cwd: '/tmp/project',
  })
  await runtime.open('saved-session')
  assert.deepEqual(workspaces.attached, [])
})

test('an attach failure keeps the created session usable and reports a warning', async () => {
  const agents = new FakeRegistry()
  const workspaces = fakeWorkspace()
  const entity = workspaces.entity as unknown as { attachSession: (id: string) => Promise<void> }
  entity.attachSession = async () => { throw new Error('workspace write failed') }
  const runtime = new DshRuntime({
    agents,
    workspaceRegistry: workspaces.registry,
    cwd: '/tmp/project',
  })
  const prepared = await runtime.prepare()
  assert.equal(prepared.attachWarning, 'workspace write failed')
  assert.equal(agents.created.length, 1)
  await runtime.commit(prepared)
})

test('a late workspace service still receives the pending created session', async () => {
  const agents = new FakeRegistry()
  const workspaces = fakeWorkspace()
  let registry: WorkspaceRegistryLike | undefined
  const runtime = new DshRuntime({
    agents,
    get workspaceRegistry() { return registry },
    cwd: '/tmp/project',
  })
  const session = await runtime.open()
  assert.deepEqual(workspaces.attached, [])
  registry = workspaces.registry
  assert.equal(await runtime.flushPendingAttachments(), undefined)
  assert.deepEqual(workspaces.attached, [String(session.agent.id)])
})

test('a reclaimed unused session is detached from its workspace', async () => {
  const agents = new FakeRegistry()
  const workspaces = fakeWorkspace()
  const runtime = new DshRuntime(
    { agents, workspaceRegistry: workspaces.registry, cwd: '/tmp/project' },
    { reclaim: async () => ({ status: 'removed' }) },
  )
  const session = await runtime.open()
  await runtime.closeCurrent()
  assert.deepEqual(workspaces.attached, [String(session.agent.id)])
  assert.deepEqual(workspaces.detached, [String(session.agent.id)])
})

test('a kept session keeps its workspace membership', async () => {
  const agents = new FakeRegistry()
  const workspaces = fakeWorkspace()
  const runtime = new DshRuntime(
    { agents, workspaceRegistry: workspaces.registry, cwd: '/tmp/project' },
    { reclaim: async () => ({ status: 'kept' }) },
  )
  await runtime.open()
  await runtime.closeCurrent()
  assert.deepEqual(workspaces.detached, [])
})

test('reclaims only sessions this process created, after their handle is disposed', async () => {
  const reclaimed: string[] = []
  const agents = new FakeRegistry()
  const runtime = new DshRuntime(
    { agents },
    { reclaim: async (id) => { reclaimed.push(id); return { status: 'removed' } } },
  )

  const first = await runtime.open()
  const firstId = String(first.agent.id)
  const second = await runtime.open()
  // The commit disposed the first handle before reclaim ran.
  assert.deepEqual(reclaimed, [firstId])
  assert.equal(agents.disposed, 1)

  await runtime.dispose()
  assert.deepEqual(reclaimed, [firstId, String(second.agent.id)])
})

test('resumed and borrowed sessions are never reclaimed', async () => {
  const reclaimed: string[] = []
  const agents = new FakeRegistry()
  agents.live.set('borrowed', fakeAgent('borrowed'))
  const runtime = new DshRuntime(
    { agents },
    { reclaim: async (id) => { reclaimed.push(id); return { status: 'kept' } } },
  )

  await runtime.open('borrowed')
  await runtime.open('saved-session')
  await runtime.dispose()
  assert.deepEqual(reclaimed, [])
})

test('an aborted creation is reclaimed by rollback', async () => {
  const reclaimed: string[] = []
  const agents = new FakeRegistry()
  const runtime = new DshRuntime(
    { agents },
    { reclaim: async (id) => { reclaimed.push(id); return { status: 'removed' } } },
  )

  const prepared = await runtime.prepare()
  await runtime.rollback(prepared)
  assert.equal(reclaimed.length, 1)
  assert.equal(reclaimed[0], String(prepared.agent.id))
  assert.equal(agents.disposed, 1)
})

test('a failing reclaim is logged and never fails commit, rollback or dispose', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const agents = new FakeRegistry()
  const runtime = new DshRuntime(
    { agents },
    { reclaim: async () => { throw new Error('boom') } },
  )

  await runtime.open()
  await runtime.open()
  await runtime.rollback(await runtime.prepare())
  await runtime.dispose()

  assert.ok(warn.mock.callCount() >= 3)
})

test('a failing handle release is logged and still attempts reclaim', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const reclaimed: string[] = []
  const agents = new FakeRegistry()
  agents.failDispose = new Error('close failed')
  const runtime = new DshRuntime(
    { agents },
    { reclaim: async (id) => { reclaimed.push(id); return { status: 'kept' } } },
  )

  const session = await runtime.open()
  await runtime.dispose()

  assert.deepEqual(reclaimed, [String(session.agent.id)])
  assert.ok(
    warn.mock.calls.some((call) => String(call.arguments[0]).includes('close failed')),
    'the dispose failure must leave a diagnostic',
  )
})
