import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { type AgentRegistryLike, DshRuntime, type RuntimeServices } from '../src/adapters/dsh/session-host.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { DefaultsStore } from '../src/adapters/platform/preferences.js'
import {
  ImageAttachmentsUnavailableError,
  ImageRejectedError,
  ImageUnsupportedError,
  type OutgoingImage,
} from '../src/core/attachment/types.js'
import type {
  AgentPresetsLike,
  JobLike,
  JobsLike,
  PermissionPresetsLike,
  SubagentDescendantLike,
  SubagentsLike,
  WorkspaceEntityLike,
  WorkspaceRegistryLike,
} from '../src/core/ports/services.js'
import type { SessionFeed } from '../src/core/ports/session.js'
import type { ModelSelectionChoice } from '../src/core/provider/model-catalog.js'
import { FakeAgent, FakeSessionQuery } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { event, userMessage } from './fixtures/events.js'

const IANA_AREA_LOCATION = /^[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+$/

/** Test-local oracle mirroring DSH's strict `canonicalizeTimeZone` boundary. */
function canonicalTimeZone(value: string): string | undefined {
  if (value.length === 0 || value.trim() !== value) return undefined
  if (value !== 'UTC' && !IANA_AREA_LOCATION.test(value)) return undefined
  let canonical: string
  try {
    canonical = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    return undefined
  }
  if (canonical !== 'UTC' && !IANA_AREA_LOCATION.test(canonical)) return undefined
  return canonical
}

function expectedLocalTimeZone(): string | undefined {
  try {
    return canonicalTimeZone(new Intl.DateTimeFormat().resolvedOptions().timeZone)
  } catch {
    return undefined
  }
}

type SubagentPromptContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mediaType: string; readonly data: string; readonly name?: string }

type SubagentPromptRequestWithZone = {
  requestId: string
  childSessionId: string
  delivery: 'queue' | 'steer'
  content: readonly SubagentPromptContentPart[]
  clientTimeZone?: string
}

type ModelSelectByUserRequest = {
  readonly childSessionId: string
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

type ExtendedSubagents = Omit<SubagentsLike, 'prompt'> & {
  prompt(request: SubagentPromptRequestWithZone, signal?: AbortSignal): Promise<{ messageId?: string }>
  selectModelByUser?(request: ModelSelectByUserRequest, signal?: AbortSignal): Promise<{ selected?: unknown }>
}

function sessionModelSelector(feed: SessionFeed): (selection: ModelSelectionChoice) => Promise<boolean> {
  const target = feed as unknown as { selectModel?: (selection: ModelSelectionChoice) => Promise<boolean> }
  assert.equal(typeof target.selectModel, 'function', 'SessionFeed exposes selectModel')
  if (target.selectModel === undefined) throw new Error('unreachable')
  const method = target.selectModel
  return (selection) => method.call(target, selection)
}

async function selectSessionModel(feed: SessionFeed, selection: ModelSelectionChoice): Promise<boolean> {
  return sessionModelSelector(feed)(selection)
}

async function sendWithoutError(send: Promise<void>, label: string): Promise<void> {
  const failures: unknown[] = []
  try {
    await send
  } catch (error) {
    failures.push(error)
  }
  assert.deepEqual(failures, [], label)
}

function assertSubagentClientTimeZone(request: { clientTimeZone?: string }, label: string): void {
  const expectedZone = expectedLocalTimeZone()
  if (expectedZone === undefined) {
    assert.equal(
      request.clientTimeZone,
      undefined,
      `${label}: request omits clientTimeZone when the local zone is unusable`,
    )
    return
  }
  assert.equal(typeof request.clientTimeZone, 'string', `${label}: clientTimeZone is a string`)
  if (typeof request.clientTimeZone !== 'string') throw new Error('unreachable')
  assert.equal(request.clientTimeZone, expectedZone, `${label}: clientTimeZone equals the canonical local zone`)
  assert.equal(
    canonicalTimeZone(request.clientTimeZone),
    request.clientTimeZone,
    `${label}: clientTimeZone is canonical`,
  )
}

function fakeAgent(
  id: string,
  overrides: {
    status?: 'idle' | 'running'
    inbox?: { nextTurn?: unknown[]; nextStep?: unknown[] }
    preset?: string
    events?: readonly SessionEvent[]
  } = {},
): Agent {
  const events = overrides.events ?? []
  return {
    id,
    status: overrides.status ?? 'idle',
    session: {
      id,
      seq: events.length,
      header: { agentPreset: overrides.preset, cwd: '/tmp/project' },
      snapshotEvents: () => events,
    },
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
  failCreate: Error | undefined
  turnBoundary: ((session: Agent['session']) => { openTurnStartSeq: number | null; lastTurn: number }) | undefined

  get turnBoundaryOf(): typeof this.turnBoundary {
    return this.turnBoundary
  }

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    if (this.failCreate !== undefined) throw this.failCreate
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

interface FakeSubagents extends SubagentsLike {
  readonly drained: string[][]
}

function fakeSubagents(
  rows: readonly SubagentDescendantLike[] = [],
  onDrain?: (parents: readonly { readonly id?: unknown }[]) => Promise<void> | void,
): FakeSubagents {
  const service: FakeSubagents = {
    drained: [],
    listDescendants: async () => rows,
    drainDescendants: async (parents) => {
      service.drained.push(parents.map((parent) => String(parent.id)))
      await onDrain?.(parents)
    },
  }
  return service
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
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'fake', model: 'fake-model' }),
      saveSelection: async () => {},
    },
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
  terminal.start(
    (data) => {
      input += data
    },
    () => {
      resized += 1
    },
  )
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
  assert.deepEqual(
    agents.resumed.map((options) => options.resumeSessionId),
    ['a', 'b'],
  )

  await runtime.open('a')
  // The parked handle came back: no second resume for "a".
  assert.deepEqual(
    agents.resumed.map((options) => options.resumeSessionId),
    ['a', 'b'],
  )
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

test('shouldPark mirrors running turns, open turns and queued input', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  const idle = fakeAgent('idle')
  assert.equal(await runtime.shouldPark(idle), false)

  assert.equal(await runtime.shouldPark(fakeAgent('running', { status: 'running' })), true)

  agents.turnBoundary = () => ({ openTurnStartSeq: 7, lastTurn: 1 })
  assert.equal(await runtime.shouldPark(idle), true)
  agents.turnBoundary = () => ({ openTurnStartSeq: null, lastTurn: 1 })
  assert.equal(await runtime.shouldPark(idle), false)

  assert.equal(await runtime.shouldPark(fakeAgent('queued', { inbox: { nextTurn: [{}] } })), true)
  assert.equal(await runtime.shouldPark(fakeAgent('steering', { inbox: { nextStep: [{}] } })), true)

  // A broken turn-boundary projection is uncertain and conservatively parks.
  agents.turnBoundary = () => {
    throw new Error('broken')
  }
  assert.equal(await runtime.shouldPark(idle), true)
})

test('shouldPark keeps a session whose owned job is still live', async () => {
  const agents = new FakeRegistry()
  const rows = new Map<string, JobLike[]>()
  const calls: Array<string | undefined> = []
  const jobs: JobsLike = {
    list: (caller) => {
      calls.push(caller)
      return rows.get(caller ?? '') ?? []
    },
  }
  const runtime = new DshRuntime({ agents, jobs })
  const idle = fakeAgent('s1')
  const job = (status: string, owner: string | undefined = 's1'): JobLike => ({
    id: `job-${status}`,
    label: 'background task',
    status,
    ...(owner === undefined ? {} : { owner }),
  })

  rows.set('s1', [job('running')])
  assert.equal(await runtime.shouldPark(idle), true)
  rows.set('s1', [job('stopping')])
  assert.equal(await runtime.shouldPark(idle), true, 'stopping still holds producer resources')

  for (const status of ['completed', 'killed', 'failed', 'interrupted']) {
    rows.set('s1', [job(status)])
    assert.equal(await runtime.shouldPark(idle), false, `${status} does not keep the session alive`)
  }

  rows.set('s1', [job('running', 'other')])
  assert.equal(await runtime.shouldPark(idle), false, 'another owner does not park this session')
  rows.set('s1', [{ id: 'unowned', label: 'service-wide', status: 'running' }])
  assert.equal(await runtime.shouldPark(idle), false, 'unowned work is not tied to this session')
  rows.set('s1', [])
  assert.equal(await runtime.shouldPark(idle), false)

  // The existing conditions still win even when the roster has nothing live.
  assert.equal(await runtime.shouldPark(fakeAgent('busy', { status: 'running' })), true)
  assert.equal(await runtime.shouldPark(fakeAgent('queued', { inbox: { nextTurn: [{}] } })), true)
  assert.ok(calls.includes('s1'), 'the roster is read for the agent session id')
})

test('a missing job roster falls back while a broken one conservatively parks', async (t) => {
  const warn = t.mock.method(console, 'warn')
  const agents = new FakeRegistry()
  const missing = new DshRuntime({ agents })
  assert.equal(await missing.shouldPark(fakeAgent('s1')), false)

  const broken = new DshRuntime({
    agents,
    jobs: {
      list: () => {
        throw new Error('roster offline')
      },
    },
  })
  assert.equal(await broken.shouldPark(fakeAgent('s1')), true)
  assert.match(String(warn.mock.calls.at(-1)?.arguments[0]), /could not list jobs.*roster offline/u)
  assert.equal(await broken.shouldPark(fakeAgent('busy', { status: 'running' })), true)
  assert.equal(await broken.shouldPark(fakeAgent('queued', { inbox: { nextStep: [{}] } })), true)
})

test('shouldPark keeps a session whose subagent descendant is still live', async (t) => {
  const warn = t.mock.method(console, 'warn')
  const agents = new FakeRegistry()
  const status = new SessionStatusStore()
  let rows: readonly SubagentDescendantLike[] = []
  const subagents: SubagentsLike = {
    listDescendants: async () => rows,
  }
  const runtime = new DshRuntime({ agents, subagents, sessionStatus: status })
  const idle = fakeAgent('s1')

  rows = [{ kind: 'child', id: 'child', activity: 'inactive' }]
  status.set('child', 'running')
  assert.equal(await runtime.shouldPark(idle), true, 'a running turn parks even when the session is resident')

  status.set('child', 'completed')
  assert.equal(await runtime.shouldPark(idle), false, 'a settled child does not park')

  status.set('child', undefined)
  rows = [{ kind: 'child', id: 'child', activity: 'running' }]
  assert.equal(await runtime.shouldPark(idle), true, 'a starting resident child parks')

  rows = [{ kind: 'child', id: 'child', activity: 'inactive' }]
  assert.equal(await runtime.shouldPark(idle), false, 'an inactive unknown child does not park')

  rows = [{ kind: 'diagnostic', id: 'broken', reason: 'unreadable' }]
  assert.equal(await runtime.shouldPark(idle), true, 'an unreadable branch conservatively parks')
  assert.equal(warn.mock.callCount(), 1)
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /unreadable subagent branch/u)
})

test('a broken subagent catalog conservatively parks and logs', async (t) => {
  const warn = t.mock.method(console, 'warn')
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({
    agents,
    subagents: {
      listDescendants: async () => {
        throw new Error('catalog offline')
      },
    },
  })
  assert.equal(await runtime.shouldPark(fakeAgent('s1')), true)
  assert.equal(warn.mock.callCount(), 1)
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /catalog offline/u)
})

test('a missing subagent service falls back to the other park conditions', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  assert.equal(await runtime.shouldPark(fakeAgent('s1')), false)
  assert.equal(await runtime.shouldPark(fakeAgent('busy', { status: 'running' })), true)
})

test('a non-park switch drains subagents before disposing the old handle', async () => {
  const agents = new FakeRegistry()
  let disposedAtDrain: number | undefined
  const subagents = fakeSubagents([], () => {
    disposedAtDrain = agents.disposed
  })
  const runtime = new DshRuntime({ agents, subagents })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'))

  assert.deepEqual(subagents.drained, [['a']], 'the previous root is drained once')
  assert.equal(disposedAtDrain, 0, 'drain runs before dispose')
  assert.equal(agents.disposed, 1)
  assert.equal(runtime.agent?.id, 'b')
})

test('parking leaves the subagent tree running', async () => {
  const agents = new FakeRegistry()
  const subagents = fakeSubagents()
  const runtime = new DshRuntime({ agents, subagents })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'), { park: true })

  assert.deepEqual(subagents.drained, [])
  assert.equal(agents.disposed, 0)
  assert.equal((runtime as unknown as { parked: Map<string, unknown> }).parked.has('a'), true)
})

test('a failed subagent drain does not block the switch', async (t) => {
  const warn = t.mock.method(console, 'warn')
  const agents = new FakeRegistry()
  const subagents = fakeSubagents([], () => {
    throw new Error('drain failed')
  })
  const runtime = new DshRuntime({ agents, subagents })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'))

  assert.equal(runtime.agent?.id, 'b', 'the new session is current')
  assert.equal(agents.disposed, 1, 'the old handle is still disposed')
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /drain failed/u)
})

test('releaseCurrent logs a drain failure and still disposes', async (t) => {
  const warn = t.mock.method(console, 'warn')
  const agents = new FakeRegistry()
  const subagents = fakeSubagents([], () => {
    throw new Error('drain failed')
  })
  const runtime = new DshRuntime({ agents, subagents })
  await runtime.open('a')

  await runtime.releaseCurrent()
  assert.equal(agents.disposed, 1)
  assert.equal(warn.mock.callCount(), 1)
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /drain failed/u)
})

test('dispose logs a parked drain failure and still releases the handle', async (t) => {
  const warn = t.mock.method(console, 'warn')
  const agents = new FakeRegistry()
  const subagents = fakeSubagents([], () => {
    throw new Error('drain failed')
  })
  const runtime = new DshRuntime({ agents, subagents })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'), { park: true })

  await runtime.dispose()
  assert.equal(agents.disposed, 2, 'both the current and parked handles are released')
  assert.ok(warn.mock.callCount() >= 2, 'each failed drain is reported')
  assert.match(warn.mock.calls.map((call) => String(call.arguments[0])).join('\n'), /drain failed/u)
})

test('dispose drains every parked session before releasing it', async () => {
  const agents = new FakeRegistry()
  const subagents = fakeSubagents()
  const runtime = new DshRuntime({ agents, subagents })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'), { park: true })
  await runtime.commit(await runtime.prepare('c'), { park: true })

  await runtime.dispose()
  assert.deepEqual(subagents.drained, [['c'], ['a'], ['b']])
  assert.equal(agents.disposed, 3)
})

test('a borrowed session is never drained or disposed', async () => {
  const agents = new FakeRegistry()
  agents.live.set('borrowed', fakeAgent('borrowed'))
  const subagents = fakeSubagents()
  const runtime = new DshRuntime({ agents, subagents })
  await runtime.open('borrowed')

  await runtime.releaseCurrent()
  assert.deepEqual(subagents.drained, [])
  assert.equal(agents.disposed, 0)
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
  assert.deepEqual(
    agents.resumed.map((options) => options.resumeSessionId),
    ['a', 'b'],
  )
  assert.equal(agents.disposed, 1)
})

test('opening the current session again does not dispose it', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  await runtime.open('a')
  await runtime.open('a')
  assert.deepEqual(
    agents.resumed.map((options) => options.resumeSessionId),
    ['a'],
  )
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
  assert.deepEqual(
    agents.resumed.map((options) => options.resumeSessionId),
    ['a'],
  )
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
  assert.deepEqual(prepared.warnings, [{ kind: 'permission', reason: 'preset unavailable' }])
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
  assert.equal(await runtime.flushPendingAttachments(), undefined)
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
  entity.attachSession = async () => {
    throw new Error('workspace write failed')
  }
  const runtime = new DshRuntime({
    agents,
    workspaceRegistry: workspaces.registry,
    cwd: '/tmp/project',
  })
  const prepared = await runtime.prepare()
  assert.equal(prepared.attachWarning, undefined)
  assert.deepEqual(prepared.warnings, [])
  assert.equal(await runtime.flushPendingAttachments(), 'workspace write failed')
  assert.equal(agents.created.length, 1)
  await runtime.commit(prepared)
})

test('a late workspace service still receives the pending created session', async () => {
  const agents = new FakeRegistry()
  const workspaces = fakeWorkspace()
  let registry: WorkspaceRegistryLike | undefined
  const runtime = new DshRuntime({
    agents,
    get workspaceRegistry() {
      return registry
    },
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
  assert.equal(await runtime.flushPendingAttachments(), undefined)
  await runtime.closeCurrent()
  assert.deepEqual(workspaces.attached, [String(session.agent.id)])
  assert.deepEqual(workspaces.detached, [String(session.agent.id)])
})

test('a created session marked used skips the reclaim scan on exit', async () => {
  const reclaimed: string[] = []
  const agents = new FakeRegistry()
  const workspaces = fakeWorkspace()
  const runtime = new DshRuntime(
    { agents, workspaceRegistry: workspaces.registry, cwd: '/tmp/project' },
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'removed' }
      },
    },
  )

  const session = await runtime.open()
  assert.equal(await runtime.flushPendingAttachments(), undefined)
  runtime.markUsed(String(session.agent.id))
  await runtime.dispose()

  assert.deepEqual(reclaimed, [])
  assert.deepEqual(workspaces.attached, [String(session.agent.id)])
  assert.deepEqual(workspaces.detached, [])
})

test('markUsed ignores sessions this process did not create', async () => {
  const reclaimed: string[] = []
  const agents = new FakeRegistry()
  const runtime = new DshRuntime(
    { agents },
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'kept' }
      },
    },
  )

  runtime.markUsed('saved-session')
  await runtime.open('saved-session')
  await runtime.dispose()
  assert.deepEqual(reclaimed, [])
})

test('a kept session keeps its workspace membership', async () => {
  const agents = new FakeRegistry()
  const workspaces = fakeWorkspace()
  const runtime = new DshRuntime(
    { agents, workspaceRegistry: workspaces.registry, cwd: '/tmp/project' },
    { reclaim: async () => ({ status: 'kept' }) },
  )
  await runtime.open()
  assert.equal(await runtime.flushPendingAttachments(), undefined)
  await runtime.closeCurrent()
  assert.deepEqual(workspaces.detached, [])
})

test('reclaims only sessions this process created, after their handle is disposed', async () => {
  const reclaimed: string[] = []
  const agents = new FakeRegistry()
  const runtime = new DshRuntime(
    { agents },
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'removed' }
      },
    },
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
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'kept' }
      },
    },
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
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'removed' }
      },
    },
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
    {
      reclaim: async () => {
        throw new Error('boom')
      },
    },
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
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'kept' }
      },
    },
  )

  const session = await runtime.open()
  await runtime.dispose()

  assert.deepEqual(reclaimed, [String(session.agent.id)])
  assert.ok(
    warn.mock.calls.some((call) => String(call.arguments[0]).includes('close failed')),
    'the dispose failure must leave a diagnostic',
  )
})

function genericEvents(count: number): SessionEvent[] {
  return Array.from(
    { length: count },
    (_, seq) =>
      ({
        type: 'custom/event',
        seq,
        time: 1_000 + seq,
        data: {},
      }) as unknown as SessionEvent,
  )
}

async function liveRuntime(
  events: readonly SessionEvent[],
  preset?: string,
): Promise<{ runtime: DshRuntime; registry: FakeRegistry; agent: Agent }> {
  const registry = new FakeRegistry()
  const agent = fakeAgent('parent', { events, ...(preset === undefined ? {} : { preset }) })
  registry.live.set('parent', agent)
  const runtime = new DshRuntime({ agents: registry, cwd: '/tmp/project' })
  await runtime.open('parent')
  return { runtime, registry, agent }
}

test('forks at an inclusive boundary with lineage and the parent preset', async () => {
  const events = genericEvents(5)
  const { runtime, registry } = await liveRuntime(events, 'ptc')
  const prepared = await runtime.prepareFork(2)

  assert.equal(registry.created.length, 1)
  const options = registry.created[0] as {
    meta: Record<string, unknown>
    seed: SessionEvent[]
    inheritedEventCount: number
    parentSource?: unknown
  }
  assert.equal(options.seed.length, 4, 'three inherited events plus the seed marker')
  assert.equal(options.seed[2]?.seq, 2)
  assert.equal(options.seed[3]?.type, 'session/end-seed')
  assert.equal(options.inheritedEventCount, 3)
  assert.deepEqual(options.parentSource, { sessionId: 'parent', endSeq: 3 })
  assert.equal(options.meta.parentSession, 'parent')
  assert.equal(options.meta.isSeeded, true)
  assert.equal(options.meta.agentPreset, 'ptc')
  assert.equal(options.meta.cwd, '/tmp/project')
  assert.deepEqual(
    events.map((event) => event.seq),
    [0, 1, 2, 3, 4],
    'the parent log is untouched',
  )
  await runtime.rollback(prepared)
})

test('an empty-history fork keeps lineage without a seed', async () => {
  const { runtime, registry } = await liveRuntime(genericEvents(3), 'standard')
  const prepared = await runtime.prepareFork(null)

  const options = registry.created[0] as Record<string, unknown>
  assert.equal('seed' in options, false)
  assert.equal('inheritedEventCount' in options, false)
  assert.equal('parentSource' in options, false)
  const meta = options.meta as Record<string, unknown>
  assert.equal(meta.parentSession, 'parent')
  assert.equal('isSeeded' in meta, false)
  assert.equal(meta.agentPreset, 'standard')
  await runtime.rollback(prepared)
})

test('fork seed closes an open turn with a forked ending', async () => {
  const events = [
    { type: 'turn/start', seq: 0, time: 1_000, data: { turn: 1 } },
    {
      type: 'assistant/message',
      seq: 1,
      time: 1_100,
      data: { turn: 1, step: 1, message: { content: [] }, stream: [] },
    },
  ] as unknown as SessionEvent[]
  const { runtime, registry } = await liveRuntime(events)
  const prepared = await runtime.prepareFork(1)

  const options = registry.created[0] as { seed: SessionEvent[] }
  const last = options.seed.at(-1)
  assert.equal(last?.type, 'turn/end')
  const lastData = last?.data as { reason?: { kind?: string } } | undefined
  assert.deepEqual(lastData?.reason, { kind: 'forked' })
  await runtime.rollback(prepared)
})

test('invalid fork boundaries are rejected before creating an agent', async () => {
  const { runtime, registry } = await liveRuntime(genericEvents(3))
  for (const boundary of [-1, 3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(runtime.prepareFork(boundary), /invalid fork boundary/u)
  }
  assert.equal(registry.created.length, 0)

  ;(registry.live.get('parent') as unknown as { session: Agent['session'] }).session = {
    id: 'parent',
    seq: 2,
    header: { cwd: '/tmp/project' },
    snapshotEvents: () => [
      { type: 'custom/event', seq: 0, time: 1, data: {} },
      { type: 'custom/event', seq: 5, time: 2, data: {} },
    ],
  } as unknown as Agent['session']
  await assert.rejects(runtime.prepareFork(1), /invalid fork boundary/u)
  assert.equal(registry.created.length, 0)
})

test('prepareFork needs a live session and a create failure leaves the parent bound', async () => {
  const empty = new DshRuntime({ agents: new FakeRegistry(), cwd: '/tmp/project' })
  await assert.rejects(empty.prepareFork(0), /no live session/u)

  const { runtime, registry, agent } = await liveRuntime(genericEvents(3))
  registry.failCreate = new Error('agent factory offline')
  await assert.rejects(runtime.prepareFork(1), /agent factory offline/u)
  assert.equal((runtime as unknown as { handle?: { agent: Agent } }).handle?.agent, agent)
  assert.equal(registry.created.length, 0)
})

test('fork boundaries must form a contiguous prefix from seq zero', async () => {
  const gapped = [
    { type: 'custom/event', seq: 0, time: 1, data: {} },
    { type: 'custom/event', seq: 2, time: 2, data: {} },
    { type: 'custom/event', seq: 2, time: 3, data: {} },
  ] as unknown as SessionEvent[]
  const gappedRun = await liveRuntime(gapped)
  await assert.rejects(gappedRun.runtime.prepareFork(2), /invalid fork boundary/u)
  assert.equal(gappedRun.registry.created.length, 0)

  const emptyRun = await liveRuntime([])
  await assert.rejects(emptyRun.runtime.prepareFork(0), /invalid fork boundary/u)
  assert.equal(emptyRun.registry.created.length, 0)

  const zeroRun = await liveRuntime(genericEvents(1))
  const prepared = await zeroRun.runtime.prepareFork(0)
  assert.equal(zeroRun.registry.created.length, 1)
  assert.equal((zeroRun.registry.created[0] as { inheritedEventCount: number }).inheritedEventCount, 1)
  assert.deepEqual((zeroRun.registry.created[0] as { parentSource?: unknown }).parentSource, {
    sessionId: 'parent',
    endSeq: 1,
  })
  await zeroRun.runtime.rollback(prepared)
})

test('an attach failure warns but keeps the forked child usable', async () => {
  const registry = new FakeRegistry()
  const agent = fakeAgent('parent', { events: genericEvents(3), preset: 'standard' })
  registry.live.set('parent', agent)
  const workspace = fakeWorkspace()
  workspace.entity.attachSession = async () => {
    throw new Error('workspace offline')
  }
  const runtime = new DshRuntime({
    agents: registry,
    workspaceRegistry: workspace.registry,
    cwd: '/tmp/project',
  })
  await runtime.open('parent')
  const prepared = await runtime.prepareFork(1)
  assert.equal(prepared.attachWarning, undefined)
  assert.equal(await runtime.flushPendingAttachments(), 'workspace offline')
  assert.equal(registry.created.length, 1)
  await runtime.rollback(prepared)
})

class AdapterRegistry implements AgentRegistryLike {
  readonly agents: FakeAgent[] = []
  readonly disposed: string[] = []

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.sessionId))
    this.agents.push(agent)
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(agent.id)
      },
    }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    return this.create({ sessionId: options.resumeSessionId })
  }

  get(): Agent | undefined {
    return undefined
  }
}

function adapterCallbacks(): {
  clock: () => number
  onState: () => void
  onDraft: () => void
  onStatus: () => void
} {
  return { clock: () => 0, onState: () => {}, onDraft: () => {}, onStatus: () => {} }
}

function seq(event: ReturnType<typeof userMessage>, value: number): SessionEvent {
  return { ...event, seq: value } as SessionEvent
}

test('committed adapter content marks the created session used and skips reclaim', async () => {
  const reclaimed: string[] = []
  const agents = new AdapterRegistry()
  const query = new FakeSessionQuery()
  const runtime = new DshRuntime(
    { agents, sessionQuery: query.asQuery(), cwd: '/tmp/project' },
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'removed' }
      },
    },
  )
  const prepared = await runtime.prepare()
  const id = String(prepared.agent.id)
  const adapter = runtime.createSessionAdapter(prepared, adapterCallbacks())
  const loading = adapter.load()
  query.pending.get(id)?.([])
  await loading
  assert.equal(adapter.hasContent, false)
  await runtime.commit(prepared)
  agents.agents[0]?.emitSession(seq(userMessage('hello'), 1))
  assert.equal(adapter.hasContent, true)

  await runtime.dispose()
  assert.deepEqual(reclaimed, [])
})

test('content folded while staging marks used only after a successful commit', async () => {
  const reclaimed: string[] = []
  const agents = new AdapterRegistry()
  const query = new FakeSessionQuery()
  const runtime = new DshRuntime(
    { agents, sessionQuery: query.asQuery(), cwd: '/tmp/project' },
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'removed' }
      },
    },
  )
  const prepared = await runtime.prepare()
  const id = String(prepared.agent.id)
  const adapter = runtime.createSessionAdapter(prepared, adapterCallbacks())
  const loading = adapter.load()
  query.pending.get(id)?.([seq(userMessage('seed content'), 1)])
  await loading
  assert.equal(adapter.hasContent, true, 'staging content is visible to the adapter')
  await runtime.commit(prepared)
  await runtime.dispose()
  assert.deepEqual(reclaimed, [], 'committed content skips the reclaim scan')
})

test('rolled-back staged content is not marked used and still reclaims', async () => {
  const reclaimed: string[] = []
  const agents = new AdapterRegistry()
  const query = new FakeSessionQuery()
  const runtime = new DshRuntime(
    { agents, sessionQuery: query.asQuery(), cwd: '/tmp/project' },
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'removed' }
      },
    },
  )
  const prepared = await runtime.prepare()
  const id = String(prepared.agent.id)
  const adapter = runtime.createSessionAdapter(prepared, adapterCallbacks())
  const loading = adapter.load()
  query.pending.get(id)?.([seq(userMessage('failed fork seed'), 1)])
  await loading
  assert.equal(adapter.hasContent, true)
  assert.equal(reclaimed.includes(id), false, 'staging content never marks used')
  await runtime.rollback(prepared)
  assert.deepEqual(reclaimed, [id], 'a rolled-back candidate still goes through reclaim')
})

test('dispose releases an outstanding prepared handle and ignores its late rollback', async () => {
  const disposed: string[] = []
  const reclaimed: string[] = []
  const registry: AgentRegistryLike = {
    create: async (options: { sessionId: string }) => {
      const id = String(options.sessionId)
      return {
        agent: fakeAgent(id),
        dispose: async () => {
          disposed.push(id)
        },
      }
    },
    resume: async () => {
      throw new Error('unexpected resume')
    },
    get: () => undefined,
  }
  const runtime = new DshRuntime(
    { agents: registry },
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'removed' }
      },
    },
  )
  const prepared = await runtime.prepare()
  const id = String(prepared.agent.id)
  await runtime.dispose()
  await runtime.rollback(prepared)
  assert.deepEqual(disposed, [id], 'the outstanding handle is disposed exactly once')
  assert.deepEqual(reclaimed, [id], 'the empty session is reclaimed before late rollback')
  assert.equal((runtime as unknown as { parked: Set<string> }).parked.size, 0)
  await assert.rejects(runtime.prepare(), /disposed/u)
})

test('dispose during a late create releases the handle and reclaims it once', async () => {
  const disposed: string[] = []
  const reclaimed: string[] = []
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let startedCreate!: () => void
  const createStarted = new Promise<void>((resolve) => {
    startedCreate = resolve
  })
  const registry: AgentRegistryLike = {
    create: async (options: { sessionId: string }) => {
      const id = String(options.sessionId)
      startedCreate()
      await gate
      return {
        agent: fakeAgent(id),
        dispose: async () => {
          disposed.push(id)
        },
      }
    },
    resume: async () => {
      throw new Error('unexpected resume')
    },
    get: () => undefined,
  }
  const runtime = new DshRuntime(
    { agents: registry },
    {
      reclaim: async (id) => {
        reclaimed.push(id)
        return { status: 'removed' }
      },
    },
  )
  const preparing = runtime.prepare()
  await createStarted
  await runtime.dispose()
  release()
  await assert.rejects(preparing, /disposed/u)
  assert.equal(disposed.length, 1)
  assert.deepEqual(reclaimed, disposed)
  await runtime.dispose()
  assert.equal(disposed.length, 1, 'repeated dispose is idempotent')
})

test('a claimed parked handle is released by dispose instead of being re-parked', async () => {
  const agents = new FakeRegistry()
  const runtime = new DshRuntime({ agents })
  await runtime.open('a')
  await runtime.commit(await runtime.prepare('b'), { park: true })
  const claimed = await runtime.prepare('a')
  assert.equal(claimed.parked, true)
  await runtime.dispose()
  await runtime.rollback(claimed)
  assert.equal(agents.disposed, 2)
  assert.equal((runtime as unknown as { parked: Map<string, unknown> }).parked.size, 0)
})

test('a hanging workspace resolve never blocks prepare, commit or dispose', async () => {
  const agents = new FakeRegistry()
  let resolvePath!: (value: undefined) => void
  const hanging = new Promise<undefined>((resolve) => {
    resolvePath = resolve
  })
  const registry: WorkspaceRegistryLike = {
    list: () => [],
    create: async () => {
      throw new Error('unused')
    },
    delete: async () => true,
    resolveByPath: () => hanging,
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    archivedSessionIds: [],
    pinSession: async () => {},
    unpinSession: async () => {},
    pinnedSessionIds: [],
  }
  const runtime = new DshRuntime({ agents, workspaceRegistry: registry, cwd: '/tmp/project' })
  const started = Date.now()
  const prepared = await runtime.prepare()
  await runtime.commit(prepared)
  await runtime.dispose()
  assert.ok(Date.now() - started < 1_000, 'prepare/commit/dispose returned before the hanging resolve')
  resolvePath(undefined)
  await new Promise((resolve) => setTimeout(resolve, 0))
})

test('a late workspace resolve after dispose is ignored', async () => {
  const agents = new FakeRegistry()
  let resolvePath!: (value: WorkspaceEntityLike | undefined) => void
  const pending = new Promise<WorkspaceEntityLike | undefined>((resolve) => {
    resolvePath = resolve
  })
  let attachCalls = 0
  const entity: WorkspaceEntityLike = {
    id: 'w1',
    path: '/tmp/project',
    title: 'project',
    sessionIds: [],
    setTitle: async () => {},
    attachSession: async () => {
      attachCalls += 1
    },
    detachSession: async () => {},
  }
  const registry: WorkspaceRegistryLike = {
    list: () => [entity],
    create: async () => entity,
    delete: async () => true,
    resolveByPath: () => pending,
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    archivedSessionIds: [],
    pinSession: async () => {},
    unpinSession: async () => {},
    pinnedSessionIds: [],
  }
  const runtime = new DshRuntime(
    {
      agents,
      workspaceRegistry: registry,
      cwd: '/tmp/project',
      // short bound for the test
    },
    { attachTimeoutMs: 5 },
  )
  const prepared = await runtime.prepare()
  await runtime.dispose()
  resolvePath(entity)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(attachCalls, 0, 'a disposed host never attaches a late result')
  await runtime.rollback(prepared)
})

test('a hanging workspace attach is cancelled and a late completion detaches', async () => {
  const agents = new FakeRegistry()
  let releaseAttach!: () => void
  const attaching = new Promise<void>((resolve) => {
    releaseAttach = resolve
  })
  let detachCalls = 0
  const entity: WorkspaceEntityLike = {
    id: 'w1',
    path: '/tmp/project',
    title: 'project',
    sessionIds: [],
    setTitle: async () => {},
    attachSession: () => attaching,
    detachSession: async () => {
      detachCalls += 1
    },
  }
  const registry: WorkspaceRegistryLike = {
    list: () => [entity],
    create: async () => entity,
    delete: async () => true,
    resolveByPath: async () => entity,
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    archivedSessionIds: [],
    pinSession: async () => {},
    unpinSession: async () => {},
    pinnedSessionIds: [],
  }
  const runtime = new DshRuntime({ agents, workspaceRegistry: registry, cwd: '/tmp/project' }, { attachTimeoutMs: 25 })
  await runtime.open()
  await setTimeoutPromise(10)
  const started = Date.now()
  await runtime.dispose()
  assert.ok(Date.now() - started < 1_000, 'dispose aborts the waiting attach')
  releaseAttach()
  await setTimeoutPromise(0)
  assert.ok(detachCalls >= 1, 'late attach completion is detached')
})

function subagentHistoryQuery(options: {
  id: string
  header?: Record<string, unknown>
  events?: readonly SessionEvent[]
  fail?: Error
}): {
  query: NonNullable<RuntimeServices['sessionQuery']>
  observe: Array<{ id: string; projectionMode?: string }>
  disposed: string[]
} {
  const observe: Array<{ id: string; projectionMode?: string }> = []
  const disposed: string[] = []
  const query = {
    observeSession: async (id: string, request?: { projectionMode?: 'none' | 'all' }) => {
      observe.push({ id, ...(request?.projectionMode === undefined ? {} : { projectionMode: request.projectionMode }) })
      if (options.fail !== undefined) throw options.fail
      return {
        source: 'prepared',
        header: {
          id,
          createdAt: 100,
          cwd: '/tmp/child',
          origin: 'subagent',
          parentSession: 'root',
          agentPreset: 'standard',
          ...(options.header ?? {}),
        },
        inheritedEventCount: 0,
        events: [...(options.events ?? [])],
        cursor: -1,
        retain() {
          return this
        },
        [Symbol.dispose]: () => {
          disposed.push(id)
        },
      }
    },
  } as unknown as NonNullable<RuntimeServices['sessionQuery']>
  return { query, observe, disposed }
}

test('prepareSubagent borrows a live child without resuming or creating', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('child-live')
  ;(live.session as unknown as { header: { origin?: string; parentSession?: string; cwd?: string } }).header.origin =
    'subagent'
  ;(
    live.session as unknown as { header: { origin?: string; parentSession?: string; cwd?: string } }
  ).header.parentSession = 'root'
  agents.live.set('child-live', live)
  const runtime = new DshRuntime({ agents })

  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
    path: 'reviewer',
  })
  assert.equal(prepared.owned, false)
  assert.equal(prepared.agent, live)
  assert.equal(prepared.snapshot, undefined)
  assert.deepEqual(prepared.subagent, {
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
    path: 'reviewer',
    live: true,
    readOnly: false,
  })
  assert.equal(agents.resumed.length, 0)
  assert.equal(agents.created.length, 0)
})

test('prepareSubagent reads a cold child from a disposed observation snapshot without activating an agent', async () => {
  const agents = new FakeRegistry()
  const events = [userMessage('hello child')]
  const { query, observe, disposed } = subagentHistoryQuery({ id: 'child-cold', events })
  const runtime = new DshRuntime({ agents, sessionQuery: query })

  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-cold',
    parentId: 'root',
    mode: 'one-shot',
    path: 'reviewer/checker',
    name: 'checker',
  })
  assert.equal(prepared.owned, false)
  assert.equal(prepared.subagent?.live, false)
  assert.equal(prepared.subagent?.readOnly, true)
  assert.equal(prepared.subagent?.path, 'reviewer/checker')
  assert.equal(prepared.snapshot?.header.origin, 'subagent')
  assert.equal(prepared.snapshot?.header.parentSession, 'root')
  assert.deepEqual(prepared.snapshot?.events, events)
  assert.deepEqual(observe, [{ id: 'child-cold', projectionMode: 'none' }])
  assert.deepEqual(disposed, ['child-cold'], 'the observation lease is released after copying')
  assert.equal(agents.resumed.length, 0)
  assert.equal(agents.created.length, 0)
  assert.equal(agents.get('child-cold' as never), undefined)
})

test('prepareSubagent rejects non-subagent snapshots, missing query and read failures', async () => {
  const agents = new FakeRegistry()
  const wrong = subagentHistoryQuery({ id: 'ordinary', header: { origin: 'root', parentSession: undefined } })
  const wrongRuntime = new DshRuntime({ agents, sessionQuery: wrong.query })
  await assert.rejects(
    wrongRuntime.prepareSubagent({ sessionId: 'ordinary', mode: 'continuable' }),
    /not a subagent child/u,
  )
  assert.deepEqual(wrong.disposed, ['ordinary'])

  const missing = new DshRuntime({ agents })
  await assert.rejects(missing.prepareSubagent({ sessionId: 'cold', mode: 'continuable' }), /session query/u)

  const failing = subagentHistoryQuery({ id: 'cold', fail: new Error('log corrupt') })
  const failingRuntime = new DshRuntime({ agents, sessionQuery: failing.query })
  await assert.rejects(failingRuntime.prepareSubagent({ sessionId: 'cold' }), /log corrupt/u)

  const ordinary = fakeAgent('live-ordinary')
  ;(ordinary.session as unknown as { header: { origin?: string } }).header.origin = 'root'
  agents.live.set('live-ordinary', ordinary)
  const liveRuntime = new DshRuntime({ agents })
  await assert.rejects(
    liveRuntime.prepareSubagent({ sessionId: 'live-ordinary', mode: 'continuable' }),
    /not a subagent child/u,
  )
})

test('ordinary prepare refuses subagent-origin live and persisted sessions', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('live-child')
  ;(live.session as unknown as { header: { origin?: string } }).header.origin = 'subagent'
  agents.live.set('live-child', live)
  const runtime = new DshRuntime({
    agents,
    sessionPersistence: {
      stat: async (id: unknown) =>
        String(id) === 'saved-child'
          ? {
              header: { id: String(id), origin: 'subagent', createdAt: 1 },
              revision: 1,
            }
          : undefined,
    },
  })

  await assert.rejects(runtime.prepare('live-child'), /subagent navigation/u)
  await assert.rejects(runtime.prepare('saved-child'), /subagent navigation/u)
  assert.equal(agents.resumed.length, 0)
})

test('cold subagent adapters fold snapshots and rebuild live after a prompt is accepted', async () => {
  const agents = new FakeRegistry()
  const { query } = subagentHistoryQuery({ id: 'child-cold', events: [userMessage('from cold history')] })
  const promptCalls: SubagentPromptRequestWithZone[] = []
  const subagents: SubagentsLike = {
    listDescendants: async () => [],
    prompt: async (request) => {
      promptCalls.push(request)
      return {}
    },
  }
  const runtime = new DshRuntime({ agents, sessionQuery: query, subagents })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-cold',
    parentId: 'root',
    mode: 'continuable',
  })
  let continued = 0
  const adapter = runtime.createSessionAdapter(prepared, {
    ...adapterCallbacks(),
    onSubagentContinued: () => {
      continued += 1
    },
  })
  await adapter.load()
  assert.equal(adapter.isHydrated, true)
  assert.equal(adapter.state.entries.length, 1)
  assert.equal(adapter.currentStatus.phase, 'idle')

  await adapter.send('resume with a follow-up')
  assert.equal(promptCalls.length, 1)
  const coldRequest = promptCalls[0]
  assert.ok(coldRequest !== undefined)
  assert.equal(coldRequest.childSessionId, 'child-cold')
  assert.deepEqual(coldRequest.content, [{ type: 'text', text: 'resume with a follow-up' }])
  assertSubagentClientTimeZone(coldRequest, 'cold subagent continuation')
  assert.equal(continued, 1)
  assert.equal(agents.resumed.length, 0)
  assert.equal(agents.created.length, 0)

  const readOnlyPrepared = await runtime.prepareSubagent({
    sessionId: 'child-one-shot',
    parentId: 'root',
    mode: 'one-shot',
  })
  const readOnlyAdapter = runtime.createSessionAdapter(readOnlyPrepared, adapterCallbacks())
  await readOnlyAdapter.load()
  await assert.rejects(readOnlyAdapter.send('nope'), /read-only/u)
  assert.equal(promptCalls.length, 1)
})

test('live subagent adapters route prompts and interrupts through the subagent service', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('child-live')
  ;(live.session as unknown as { header: { origin?: string } }).header.origin = 'subagent'
  agents.live.set('child-live', live)
  const promptCalls: Array<{
    request: {
      requestId: string
      childSessionId: string
      delivery: string
      content: readonly { type: string; text?: string }[]
    }
    signalAborted: boolean
  }> = []
  const interruptCalls: unknown[][] = []
  const subagents: SubagentsLike = {
    listDescendants: async () => [],
    prompt: async (request, signal) => {
      promptCalls.push({ request, signalAborted: signal?.aborted === true })
      return {}
    },
    interrupt: (...args) => {
      interruptCalls.push(args)
    },
  }
  const runtime = new DshRuntime({ agents, subagents })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
  })
  const adapter = runtime.createSessionAdapter(prepared, {
    ...adapterCallbacks(),
    submissionMode: () => 'queue',
  })
  await adapter.send('continue please')
  assert.equal(promptCalls.length, 1)
  assert.equal(promptCalls[0]?.request.childSessionId, 'child-live')
  assert.equal(promptCalls[0]?.request.delivery, 'queue')
  assert.deepEqual(promptCalls[0]?.request.content, [{ type: 'text', text: 'continue please' }])
  assert.equal(promptCalls[0]?.request.requestId.length > 0, true)
  assert.equal(promptCalls[0]?.signalAborted, false)
  assert.equal((live as unknown as { followups?: unknown[] }).followups, undefined)

  adapter.cancel()
  assert.deepEqual(interruptCalls, [['child-live', { kind: 'user' }]])
})

test('live subagent continuations report the canonical local time zone', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('child-live')
  ;(live.session as unknown as { header: { origin?: string } }).header.origin = 'subagent'
  agents.live.set('child-live', live)
  const promptCalls: SubagentPromptRequestWithZone[] = []
  const subagents: SubagentsLike = {
    listDescendants: async () => [],
    prompt: async (request) => {
      promptCalls.push(request)
      return {}
    },
  }
  const runtime = new DshRuntime({ agents, subagents })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
  })
  const adapter = runtime.createSessionAdapter(prepared, {
    ...adapterCallbacks(),
    submissionMode: () => 'queue',
  })
  await adapter.send('continue please')

  assert.equal(promptCalls.length, 1)
  const request = promptCalls[0]
  assert.ok(request !== undefined)
  assert.equal(request.childSessionId, 'child-live')
  assert.equal(request.delivery, 'queue')
  assert.deepEqual(request.content, [{ type: 'text', text: 'continue please' }])
  assert.equal(typeof request.requestId, 'string')
  assert.ok(request.requestId.length > 0)
  assertSubagentClientTimeZone(request, 'live subagent continuation')
})

test('subagent continuations omit clientTimeZone when the runtime local time zone is unusable', async () => {
  const originalTimeZone = process.env.TZ
  process.env.TZ = 'EST5EDT'
  try {
    assert.equal(expectedLocalTimeZone(), undefined, 'EST5EDT is rejected by the local-zone oracle')
    const agents = new FakeRegistry()
    const live = fakeAgent('child-live')
    ;(live.session as unknown as { header: { origin?: string } }).header.origin = 'subagent'
    agents.live.set('child-live', live)
    const promptCalls: SubagentPromptRequestWithZone[] = []
    const subagents: SubagentsLike = {
      listDescendants: async () => [],
      prompt: async (request) => {
        promptCalls.push(request)
        return {}
      },
    }
    const runtime = new DshRuntime({ agents, subagents })
    const prepared = await runtime.prepareSubagent({
      sessionId: 'child-live',
      parentId: 'root',
      mode: 'continuable',
    })
    const adapter = runtime.createSessionAdapter(prepared, {
      ...adapterCallbacks(),
      submissionMode: () => 'queue',
    })
    await adapter.send('continue without a zone')

    assert.equal(promptCalls.length, 1)
    const request = promptCalls[0]
    assert.ok(request !== undefined)
    assert.equal(request.childSessionId, 'child-live')
    assert.equal(request.delivery, 'queue')
    assert.deepEqual(request.content, [{ type: 'text', text: 'continue without a zone' }])
    assert.equal(typeof request.requestId, 'string')
    assert.ok(request.requestId.length > 0)
    assert.equal(request.clientTimeZone, undefined, 'request omits clientTimeZone when the local zone is unusable')
    assertSubagentClientTimeZone(request, 'unusable local zone')
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }
})

test('read-only live subagent adapter exposes no prompt or interrupt route', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('child-one-shot')
  ;(live.session as unknown as { header: { origin?: string } }).header.origin = 'subagent'
  agents.live.set('child-one-shot', live)
  const promptCalls: unknown[] = []
  const interruptCalls: unknown[] = []
  const subagents: SubagentsLike = {
    listDescendants: async () => [],
    prompt: async (...args) => {
      promptCalls.push(args)
      return {}
    },
    interrupt: (...args) => {
      interruptCalls.push(args)
    },
  }
  const runtime = new DshRuntime({ agents, subagents })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-one-shot',
    parentId: 'root',
    mode: 'one-shot',
  })
  const adapter = runtime.createSessionAdapter(prepared, adapterCallbacks())
  await assert.rejects(adapter.send('nope'), /read-only/u)
  await assert.rejects(adapter.send('', [{ data: new Uint8Array([1]), mediaType: 'image/png' }]), /read-only/u)
  adapter.cancel()
  assert.deepEqual(promptCalls, [])
  assert.deepEqual(interruptCalls, [])
  assert.equal((live as unknown as { cancels?: unknown[] }).cancels, undefined)
})

test('a committed cold snapshot keeps the parent parked and leaves no owned handle', async () => {
  const agents = new FakeRegistry()
  const { query } = subagentHistoryQuery({ id: 'child-cold' })
  const runtime = new DshRuntime({ agents, sessionQuery: query })
  await runtime.open('root')
  const snapshot = await runtime.prepareSubagent({ sessionId: 'child-cold', parentId: 'root', mode: 'continuable' })
  await runtime.commit(snapshot, { park: true })
  assert.equal(await runtime.shouldParkCurrent(), false)
  assert.equal(agents.resumed.length, 1)
  assert.equal(agents.disposed, 0)
  const createdBefore = agents.created.length
  await assert.rejects(runtime.prepareFork(null), /cannot fork a read-only subagent snapshot/u)
  assert.equal(agents.created.length, createdBefore, 'snapshot fork rejection creates no session')

  const back = await runtime.prepare('root')
  assert.equal(back.parked, true)
  assert.equal(agents.resumed.length, 1)
  await runtime.rollback(back)
  await runtime.dispose()
  assert.equal(agents.disposed, 1)
})

test('live continuable subagent prompt forwards ordered text and base64 images', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('child-live')
  ;(live.session as unknown as { header: { origin?: string; parentSession?: string } }).header.origin = 'subagent'
  ;(live.session as unknown as { header: { parentSession?: string } }).header.parentSession = 'root'
  agents.live.set('child-live', live)
  const promptCalls: SubagentPromptRequestWithZone[] = []
  let admissionCalls = 0
  const subagents: ExtendedSubagents = {
    listDescendants: async () => [],
    prompt: async (request) => {
      promptCalls.push(request)
      return {}
    },
  }
  const runtime = new DshRuntime({
    agents,
    subagents: subagents as unknown as SubagentsLike,
    attachments: {
      readImage: async (ref) => ({ ref, data: new Uint8Array([1]) }),
      admitPromptContent: async () => {
        admissionCalls += 1
        return []
      },
    },
  })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
  })
  let mode: 'interject' | 'queue' = 'interject'
  const adapter = runtime.createSessionAdapter(prepared, {
    ...adapterCallbacks(),
    submissionMode: () => mode,
  })
  const image1: OutgoingImage = { data: new Uint8Array([1, 2, 3]), mediaType: 'image/png', name: 'a.png' }
  const image2: OutgoingImage = { data: new Uint8Array([4, 5]), mediaType: 'image/jpeg' }
  await sendWithoutError(adapter.send('look', [image1, image2]), 'live subagent image prompt succeeds')
  mode = 'queue'
  await sendWithoutError(adapter.send('', [image1]), 'live subagent image-only prompt succeeds')

  assert.equal(promptCalls.length, 2)
  const [first, second] = promptCalls
  assert.ok(first !== undefined && second !== undefined)
  assert.equal(first.childSessionId, 'child-live')
  assert.equal(first.delivery, 'steer')
  assert.equal(second.delivery, 'queue')
  assert.equal(typeof first.requestId, 'string')
  assert.ok(first.requestId.length > 0)
  assert.notEqual(first.requestId, second.requestId)
  assert.deepEqual(first.content, [
    { type: 'text', text: 'look' },
    { type: 'image', mediaType: 'image/png', data: Buffer.from([1, 2, 3]).toString('base64'), name: 'a.png' },
    { type: 'image', mediaType: 'image/jpeg', data: Buffer.from([4, 5]).toString('base64') },
  ])
  assert.deepEqual(second.content, [
    { type: 'image', mediaType: 'image/png', data: Buffer.from([1, 2, 3]).toString('base64'), name: 'a.png' },
  ])
  assert.equal(admissionCalls, 0, 'subagent images are admitted by the host, not the local store')
  assertSubagentClientTimeZone(first, 'live image continuation')
  assertSubagentClientTimeZone(second, 'live image-only continuation')
})

test('cold continuable subagent prompt forwards images through the same host route', async () => {
  const agents = new FakeRegistry()
  const { query } = subagentHistoryQuery({
    id: 'child-cold',
    events: [userMessage('from cold history')],
  })
  const promptCalls: SubagentPromptRequestWithZone[] = []
  let admissionCalls = 0
  const subagents: ExtendedSubagents = {
    listDescendants: async () => [],
    prompt: async (request) => {
      promptCalls.push(request)
      return {}
    },
  }
  const runtime = new DshRuntime({
    agents,
    sessionQuery: query,
    subagents: subagents as unknown as SubagentsLike,
    attachments: {
      readImage: async (ref) => ({ ref, data: new Uint8Array([1]) }),
      admitPromptContent: async () => {
        admissionCalls += 1
        return []
      },
    },
  })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-cold',
    parentId: 'root',
    mode: 'continuable',
  })
  let continued = 0
  const adapter = runtime.createSessionAdapter(prepared, {
    ...adapterCallbacks(),
    onSubagentContinued: () => {
      continued += 1
    },
    submissionMode: () => 'queue',
  })
  await adapter.load()
  const image: OutgoingImage = { data: new Uint8Array([9, 8, 7]), mediaType: 'image/png', name: 'c.png' }
  await sendWithoutError(adapter.send('cold look', [image]), 'cold subagent image prompt succeeds')

  assert.equal(promptCalls.length, 1)
  const request = promptCalls[0]
  assert.ok(request !== undefined)
  assert.equal(request.childSessionId, 'child-cold')
  assert.equal(request.delivery, 'queue')
  assert.equal(typeof request.requestId, 'string')
  assert.ok(request.requestId.length > 0)
  assert.deepEqual(request.content, [
    { type: 'text', text: 'cold look' },
    { type: 'image', mediaType: 'image/png', data: Buffer.from([9, 8, 7]).toString('base64'), name: 'c.png' },
  ])
  assert.equal(admissionCalls, 0, 'subagent images are admitted by the host, not the local store')
  assertSubagentClientTimeZone(request, 'cold image continuation')
  assert.equal(continued, 1)
  assert.equal(agents.resumed.length, 0)
  assert.equal(agents.created.length, 0)
})

test('cold subagent snapshots reflect the latest durable model selection and ignore malformed records', async () => {
  const agents = new FakeRegistry()
  const { query } = subagentHistoryQuery({
    id: 'child-modeled',
    events: [
      userMessage('modeled child'),
      event('model/selection', { provider: 'p2', model: 'm2', reasoningEffort: 'low' }),
    ],
  })
  const runtime = new DshRuntime({ agents, sessionQuery: query })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-modeled',
    parentId: 'root',
    mode: 'continuable',
  })
  assert.deepEqual(prepared.agent.model.current(), { provider: 'p2', model: 'm2', reasoningEffort: 'low' })
  const adapter = runtime.createSessionAdapter(prepared, adapterCallbacks())
  await adapter.load()
  assert.equal(adapter.currentStatus.model, 'm2')

  const malformed = subagentHistoryQuery({
    id: 'child-malformed',
    events: [
      userMessage('modeled child'),
      event('model/selection', { provider: 'p1', model: 'm1' }),
      event('model/selection', { provider: 'p3' }),
    ],
  })
  const malformedRuntime = new DshRuntime({ agents, sessionQuery: malformed.query })
  const malformedPrepared = await malformedRuntime.prepareSubagent({
    sessionId: 'child-malformed',
    parentId: 'root',
    mode: 'continuable',
  })
  assert.deepEqual(malformedPrepared.agent.model.current(), { provider: 'p1', model: 'm1' })
})

test('cold snapshot model selection delegates to selectModelByUser and updates the snapshot selection', async () => {
  const agents = new FakeRegistry()
  const { query } = subagentHistoryQuery({
    id: 'child-cold',
    events: [userMessage('cold'), event('model/selection', { provider: 'p1', model: 'm1', reasoningEffort: 'high' })],
  })
  const selections: ModelSelectByUserRequest[] = []
  const subagents: ExtendedSubagents = {
    listDescendants: async () => [],
    prompt: async () => ({}),
    selectModelByUser: async (request) => {
      selections.push(request)
      return {
        selected: {
          provider: request.provider,
          model: request.model,
          ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
        },
      }
    },
  }
  const runtime = new DshRuntime({ agents, sessionQuery: query, subagents: subagents as unknown as SubagentsLike })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-cold',
    parentId: 'root',
    mode: 'continuable',
  })
  const adapter = runtime.createSessionAdapter(prepared, adapterCallbacks())
  await adapter.load()
  const selection: ModelSelectionChoice = { provider: 'p2', model: 'm2', reasoningEffort: 'low' }
  const persist = await selectSessionModel(adapter, selection)
  assert.equal(persist, false)
  assert.equal(selections.length, 1)
  const request = selections[0]
  assert.ok(request !== undefined)
  assert.equal(request.childSessionId, 'child-cold')
  assert.equal(request.provider, 'p2')
  assert.equal(request.model, 'm2')
  assert.equal(request.reasoningEffort, 'low')
  assert.deepEqual(prepared.agent.model.current(), selection)
})

test('live subagent model selection delegates to selectModelByUser without mutating the borrowed Agent', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('child-live')
  ;(live.session as unknown as { header: { origin?: string; parentSession?: string } }).header.origin = 'subagent'
  ;(live.session as unknown as { header: { parentSession?: string } }).header.parentSession = 'root'
  const directSelections: unknown[] = []
  const model = live.model as unknown as {
    current: () => { provider: string; model: string; reasoningEffort?: string } | undefined
    select?: (selection: unknown) => void
  }
  model.current = () => ({ provider: 'p1', model: 'm1' })
  model.select = (selection) => {
    directSelections.push(selection)
  }
  agents.live.set('child-live', live)
  const selections: ModelSelectByUserRequest[] = []
  const subagents: ExtendedSubagents = {
    listDescendants: async () => [],
    prompt: async () => ({}),
    selectModelByUser: async (request) => {
      selections.push(request)
      return { selected: request }
    },
  }
  const runtime = new DshRuntime({ agents, subagents: subagents as unknown as SubagentsLike })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
  })
  const adapter = runtime.createSessionAdapter(prepared, adapterCallbacks())
  await adapter.load()
  const persist = await selectSessionModel(adapter, { provider: 'p2', model: 'm2' })
  assert.equal(persist, false)
  assert.equal(selections.length, 1)
  const request = selections[0]
  assert.ok(request !== undefined)
  assert.equal(request.childSessionId, 'child-live')
  assert.equal(request.provider, 'p2')
  assert.equal(request.model, 'm2')
  assert.equal(request.reasoningEffort, undefined)
  assert.deepEqual(directSelections, [], 'the TUI never calls the child Agent model.select directly')
  assert.deepEqual(model.current(), { provider: 'p1', model: 'm1' })
})

test('subagent model selection fails when selectModelByUser is missing or rejects, and read-only rejects before host calls', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('child-live')
  ;(live.session as unknown as { header: { origin?: string; parentSession?: string } }).header.origin = 'subagent'
  ;(live.session as unknown as { header: { parentSession?: string } }).header.parentSession = 'root'
  agents.live.set('child-live', live)
  const missingRuntime = new DshRuntime({
    agents,
    subagents: { listDescendants: async () => [] } as SubagentsLike,
  })
  const missingPrepared = await missingRuntime.prepareSubagent({
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
  })
  const missingAdapter = missingRuntime.createSessionAdapter(missingPrepared, adapterCallbacks())
  await missingAdapter.load()
  const missingSelectModel = sessionModelSelector(missingAdapter)
  await assert.rejects(missingSelectModel({ provider: 'p2', model: 'm2' }))

  const failure = Object.assign(new Error('model unavailable'), { code: 'subagent/model-unavailable' })
  const rejectingSubagents: ExtendedSubagents = {
    listDescendants: async () => [],
    prompt: async () => ({}),
    selectModelByUser: async () => {
      throw failure
    },
  }
  const rejectingRuntime = new DshRuntime({
    agents,
    subagents: rejectingSubagents as unknown as SubagentsLike,
  })
  const rejectingPrepared = await rejectingRuntime.prepareSubagent({
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
  })
  const rejectingAdapter = rejectingRuntime.createSessionAdapter(rejectingPrepared, adapterCallbacks())
  await rejectingAdapter.load()
  const rejectingSelectModel = sessionModelSelector(rejectingAdapter)
  await assert.rejects(rejectingSelectModel({ provider: 'p2', model: 'm2' }), /model unavailable/u)

  const readOnlyLive = fakeAgent('child-one-shot')
  ;(readOnlyLive.session as unknown as { header: { origin?: string; parentSession?: string } }).header.origin =
    'subagent'
  ;(readOnlyLive.session as unknown as { header: { parentSession?: string } }).header.parentSession = 'root'
  agents.live.set('child-one-shot', readOnlyLive)
  const calls: ModelSelectByUserRequest[] = []
  const readOnlySubagents: ExtendedSubagents = {
    listDescendants: async () => [],
    prompt: async () => ({}),
    selectModelByUser: async (request) => {
      calls.push(request)
      return { selected: request }
    },
  }
  const readOnlyRuntime = new DshRuntime({
    agents,
    subagents: readOnlySubagents as unknown as SubagentsLike,
  })
  const readOnlyPrepared = await readOnlyRuntime.prepareSubagent({
    sessionId: 'child-one-shot',
    parentId: 'root',
    mode: 'one-shot',
  })
  const readOnlyAdapter = readOnlyRuntime.createSessionAdapter(readOnlyPrepared, adapterCallbacks())
  await readOnlyAdapter.load()
  const readOnlySelectModel = sessionModelSelector(readOnlyAdapter)
  await assert.rejects(readOnlySelectModel({ provider: 'p2', model: 'm2', reasoningEffort: 'low' }), /read-only/u)
  assert.deepEqual(calls, [])
  assert.deepEqual((readOnlyLive as unknown as { model: { current: () => unknown } }).model.current(), undefined)
})

test('subagent image prompt errors map to image domain errors and other host errors propagate', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('child-live')
  ;(live.session as unknown as { header: { origin?: string; parentSession?: string } }).header.origin = 'subagent'
  ;(live.session as unknown as { header: { parentSession?: string } }).header.parentSession = 'root'
  agents.live.set('child-live', live)
  let failure: unknown
  let promptCalls = 0
  let admissionCalls = 0
  const subagents: ExtendedSubagents = {
    listDescendants: async () => [],
    prompt: async () => {
      promptCalls += 1
      throw failure
    },
  }
  const runtime = new DshRuntime({
    agents,
    subagents: subagents as unknown as SubagentsLike,
    attachments: {
      readImage: async (ref) => ({ ref, data: new Uint8Array([1]) }),
      admitPromptContent: async () => {
        admissionCalls += 1
        return []
      },
    },
  })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
  })
  const adapter = runtime.createSessionAdapter(prepared, adapterCallbacks())
  const image = { data: new Uint8Array([1]), mediaType: 'image/png' as const }

  failure = Object.assign(new Error('does not support images'), {
    code: 'subagent/attachment-invalid',
    details: { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' },
  })
  await assert.rejects(adapter.send('look', [image]), (error: unknown) => error instanceof ImageUnsupportedError)

  failure = Object.assign(new Error('too many images'), {
    code: 'subagent/attachment-invalid',
    details: { reason: 'TOO_MANY_IMAGES' },
  })
  await assert.rejects(
    adapter.send('look', [image]),
    (error: unknown) => error instanceof ImageRejectedError && error.reason === 'too many images',
  )

  const other = Object.assign(new Error('not resumable'), { code: 'subagent/not-resumable' })
  failure = other
  let caught: unknown
  try {
    await adapter.send('look', [image])
  } catch (error) {
    caught = error
  }
  assert.equal(caught, other)
  assert.equal(promptCalls, 3)
  assert.equal(admissionCalls, 0, 'subagent images are admitted by the host, not the local store')
})

test('cold subagent image prompt errors map to the same image domain errors', async () => {
  const agents = new FakeRegistry()
  const { query } = subagentHistoryQuery({ id: 'child-cold', events: [userMessage('cold')] })
  let failure: unknown
  let promptCalls = 0
  const subagents: ExtendedSubagents = {
    listDescendants: async () => [],
    prompt: async () => {
      promptCalls += 1
      throw failure
    },
  }
  const runtime = new DshRuntime({
    agents,
    sessionQuery: query,
    subagents: subagents as unknown as SubagentsLike,
    attachments: {
      readImage: async (ref) => ({ ref, data: new Uint8Array([1]) }),
      admitPromptContent: async (parts) => parts as unknown as never,
    },
  })
  const prepared = await runtime.prepareSubagent({
    sessionId: 'child-cold',
    parentId: 'root',
    mode: 'continuable',
  })
  const adapter = runtime.createSessionAdapter(prepared, adapterCallbacks())
  await adapter.load()
  const image = { data: new Uint8Array([1]), mediaType: 'image/png' as const }

  failure = Object.assign(new Error('does not support images'), {
    code: 'subagent/attachment-invalid',
    details: { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' },
  })
  await assert.rejects(adapter.send('look', [image]), (error: unknown) => error instanceof ImageUnsupportedError)

  failure = Object.assign(new Error('unsupported image type'), {
    code: 'subagent/attachment-invalid',
    details: { reason: 'UNSUPPORTED_IMAGE_TYPE' },
  })
  await assert.rejects(
    adapter.send('look', [image]),
    (error: unknown) => error instanceof ImageRejectedError && error.reason === 'unsupported image type',
  )
  assert.equal(promptCalls, 2)
})

test('subagent image sends without an attachments service fail before calling host prompt', async () => {
  const agents = new FakeRegistry()
  const live = fakeAgent('child-live')
  ;(live.session as unknown as { header: { origin?: string; parentSession?: string } }).header.origin = 'subagent'
  ;(live.session as unknown as { header: { parentSession?: string } }).header.parentSession = 'root'
  agents.live.set('child-live', live)
  let promptCalls = 0
  const subagents: ExtendedSubagents = {
    listDescendants: async () => [],
    prompt: async () => {
      promptCalls += 1
      return {}
    },
  }
  const { query } = subagentHistoryQuery({ id: 'child-cold', events: [userMessage('cold')] })
  const runtime = new DshRuntime({
    agents,
    sessionQuery: query,
    subagents: subagents as unknown as SubagentsLike,
  })
  const livePrepared = await runtime.prepareSubagent({
    sessionId: 'child-live',
    parentId: 'root',
    mode: 'continuable',
  })
  const liveAdapter = runtime.createSessionAdapter(livePrepared, adapterCallbacks())
  const coldPrepared = await runtime.prepareSubagent({
    sessionId: 'child-cold',
    parentId: 'root',
    mode: 'continuable',
  })
  const coldAdapter = runtime.createSessionAdapter(coldPrepared, adapterCallbacks())
  await coldAdapter.load()
  const image = { data: new Uint8Array([1]), mediaType: 'image/png' as const }
  await assert.rejects(
    liveAdapter.send('look', [image]),
    (error: unknown) => error instanceof ImageAttachmentsUnavailableError,
  )
  await assert.rejects(
    coldAdapter.send('', [image]),
    (error: unknown) => error instanceof ImageAttachmentsUnavailableError,
  )
  assert.equal(promptCalls, 0)
})

function setTimeoutPromise(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
