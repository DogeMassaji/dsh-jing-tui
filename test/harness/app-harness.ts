import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { SessionQueryEngine, SessionRecord } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import type { AgentRegistryLike } from '../../src/adapters/dsh/session-host.js'
import { DshRuntime } from '../../src/adapters/dsh/session-host.js'
import { App, type AppOptions } from '../../src/app/tui-app.js'
import type { AgentPresetsLike, WorkspaceEntityLike, WorkspaceRegistryLike } from '../../src/core/ports/services.js'
import { en } from '../../src/i18n/en.js'
import { I18n } from '../../src/i18n/index.js'
import { createTheme } from '../../src/ui/theme.js'
import { FakeAgent } from '../fake-dsh.js'
import { FakeTerminal } from '../fake-terminal.js'

export const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** Drive the draft through its first message, then keep the inbox clean. */
export async function startLive(
  terminal: FakeTerminal,
  registry: { agent: FakeAgent | undefined },
): Promise<FakeAgent> {
  terminal.input('seed')
  terminal.input('\r')
  for (let step = 0; step < 4; step += 1) await tick()
  const agent = registry.agent
  assert.ok(agent !== undefined)
  agent.followups.length = 0
  return agent
}

export class Registry implements AgentRegistryLike {
  agent: FakeAgent | undefined
  readonly metas: Array<{ cwd?: string }> = []

  async create(options?: { meta?: { cwd?: string } }, id = 'session-test'): Promise<AgentHandle> {
    this.metas.push(options?.meta ?? {})
    const agent = new FakeAgent(id)
    this.agent = agent
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(options?: { resumeSessionId?: string }): Promise<AgentHandle> {
    return this.create(undefined, options?.resumeSessionId)
  }

  get(id?: unknown): Agent | undefined {
    if (this.agent === undefined) return undefined
    if (id !== undefined && String(this.agent.id) !== String(id)) return undefined
    return this.agent.asAgent()
  }
}

export function liveObservation(id: string, events: readonly unknown[] = []): unknown {
  return {
    source: 'live',
    header: { id },
    inheritedEventCount: 0,
    events: [...events],
    cursor: -1,
    retain() {
      return this
    },
    [Symbol.dispose]: () => {},
  }
}

export function fakeQuery(): SessionQueryEngine {
  return {
    observeSession: async (id: string) => liveObservation(id),
    readSession: async () => {
      throw new Error('the adapter must not read the log')
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
}

export function fakePresets(): AgentPresetsLike {
  return {
    available: true,
    list: async () => [{ id: 'standard' }],
    resolve: async () => ({ id: 'standard' }),
    select: async () => 'standard',
    mount: async () => undefined,
    defaultId: async () => 'standard',
    composedPreset: () => 'standard',
    diagnostics: async () => [],
  }
}

/** Minimal `/permission <preset>` runtime that applies the switch synchronously. */
export function fakePermissionCommands(state: { preset: string }): CommandRuntime {
  return {
    list: () => [{ name: 'permission', description: 'Switch the permission preset', input: { hint: '<preset>' } }],
    execute: async (_agent: unknown, line: string) => {
      const name = line.trim().split(/\s+/u)[1] ?? ''
      if (name === '') return { commandId: 'c', result: { kind: 'success', text: `current preset ${state.preset}` } }
      state.preset = name
      return { commandId: 'c', result: { kind: 'success', text: `preset ${name}` } }
    },
  } as unknown as CommandRuntime
}

/** Two providers with distinct models; every model advertises low/high. */
export function fakeLlm(options: { efforts?: boolean; providers?: boolean } = {}) {
  const efforts = options.efforts !== false
  return {
    listProviders: () =>
      options.providers === false
        ? []
        : [
            { id: 'p1', name: 'P1' },
            { id: 'p2', name: 'P2' },
          ],
    listModels: async (provider: string) => {
      if (provider === 'p1') return [{ provider: 'p1', id: 'm1', name: 'Model one' }]
      if (provider === 'p2') return [{ provider: 'p2', id: 'm2', name: 'Model two' }]
      return []
    },
    resolveModelInfo: async (provider: string, model: string) => ({
      provider,
      id: model,
      name: model,
      ...(efforts
        ? {
            reasoning: {
              efforts: [
                { id: 'low', name: 'Low' },
                { id: 'high', name: 'High' },
              ],
              defaultEffort: 'high',
            },
          }
        : {}),
    }),
  }
}

export function assertFits(tui: TuiAltScreen, columns: number): void {
  for (const line of tui.getScreenLines()) {
    assert.ok(
      visibleWidth(stripTerminalSequences(line)) <= columns,
      `line exceeds ${columns} columns: ${stripTerminalSequences(line)}`,
    )
  }
}

/**
 * The dock modal must fit the half-screen budget. The last full rule line is
 * its top edge; the footer is repainted below it, so the distance to the end of
 * the screen is the modal height.
 */
export function assertModalHeight(tui: TuiAltScreen, rows: number): void {
  const lines = tui.getScreenLines().map((line) => stripTerminalSequences(line))
  const rule = lines.findLastIndex((line) => /^─+$/u.test(line.trim()))
  assert.ok(rule >= 0, 'the dock modal is visible')
  assert.ok(
    lines.length - rule <= Math.floor(rows / 2),
    `modal height ${lines.length - rule} exceeds half of ${rows} rows`,
  )
}

/** One session-corpus row for the workspace aggregation. */
export function sessionRecord(id: string, cwd: string, createdAt: number, origin = 'root'): SessionRecord {
  return {
    header: { id, cwd, createdAt, origin },
    live: false,
    persisted: true,
  } as unknown as SessionRecord
}

export function fakeCache(titles: Readonly<Record<string, string>>) {
  return {
    cachedSnapshot: (header: { id: unknown }) => {
      const title = titles[String(header.id)]
      return title === undefined ? undefined : { asOfSeq: 0, values: { title } }
    },
    cachedPredecessorTitle: () => undefined,
  }
}

/** One in-memory workspace registry with recorded mutations. */
export function fakeWorkspaceRegistry(
  options: {
    workspaces?: Array<{ id: string; path: string; title: string; sessionIds: readonly string[] }>
    archived?: readonly string[]
    pinned?: readonly string[]
  } = {},
) {
  let archived = [...(options.archived ?? [])]
  let pinned = [...(options.pinned ?? [])]
  const state = {
    creates: [] as Array<{ path: string; title?: string }>,
    deletes: [] as string[],
    titles: [] as Array<{ id: string; title: string }>,
    archivedCalls: [] as string[],
    unarchivedCalls: [] as string[],
    pins: [] as string[],
    unpins: [] as string[],
    attached: [] as string[],
    detached: [] as string[],
    get archived() {
      return archived
    },
    get pinned() {
      return pinned
    },
  }
  const entities: WorkspaceEntityLike[] = (options.workspaces ?? []).map((input) => {
    const entity = {
      id: input.id,
      path: input.path,
      title: input.title,
      sessionIds: [...input.sessionIds],
      async setTitle(title: string) {
        state.titles.push({ id: input.id, title })
        entity.title = title
      },
      async attachSession(sessionId: string) {
        state.attached.push(sessionId)
        if (!entity.sessionIds.includes(sessionId)) {
          entity.sessionIds = [sessionId, ...entity.sessionIds]
        }
      },
      async detachSession(sessionId: string) {
        state.detached.push(sessionId)
        entity.sessionIds = entity.sessionIds.filter((value) => value !== sessionId)
      },
    }
    return entity
  })
  const registry: WorkspaceRegistryLike = {
    list: () => entities,
    create: async (path, title) => {
      state.creates.push({ path, ...(title === undefined ? {} : { title }) })
      if (path === '/nope') throw new Error('invalid path')
      const existing = entities.find((entity) => entity.path === path)
      if (existing !== undefined) return existing
      const created = {
        id: `w${entities.length + 1}`,
        path,
        title:
          title ??
          path
            .split('/')
            .filter((part) => part !== '')
            .at(-1) ??
          path,
        sessionIds: [] as string[],
        async setTitle(next: string) {
          state.titles.push({ id: `w${entities.length + 1}`, title: next })
          created.title = next
        },
        async attachSession(sessionId: string) {
          state.attached.push(sessionId)
          if (!created.sessionIds.includes(sessionId)) {
            created.sessionIds = [sessionId, ...created.sessionIds]
          }
        },
        async detachSession(sessionId: string) {
          state.detached.push(sessionId)
          created.sessionIds = created.sessionIds.filter((value) => value !== sessionId)
        },
      }
      entities.unshift(created)
      return created
    },
    delete: async (id) => {
      state.deletes.push(id)
      const index = entities.findIndex((entity) => entity.id === id)
      if (index >= 0) entities.splice(index, 1)
      return index >= 0
    },
    resolveByPath: async (path) => entities.find((entity) => entity.path === path),
    archiveSession: async (id) => {
      state.archivedCalls.push(id)
      if (!archived.includes(id)) archived.push(id)
      // The real registry drops the pin in the same durable write.
      pinned = pinned.filter((value) => value !== id)
    },
    unarchiveSession: async (id) => {
      state.unarchivedCalls.push(id)
      archived = archived.filter((value) => value !== id)
    },
    get archivedSessionIds() {
      return archived
    },
    pinSession: async (id) => {
      state.pins.push(id)
      if (!pinned.includes(id)) pinned = [id, ...pinned]
    },
    unpinSession: async (id) => {
      state.unpins.push(id)
      pinned = pinned.filter((value) => value !== id)
    },
    get pinnedSessionIds() {
      return pinned
    },
  }
  return { registry, state, entities }
}

type RuntimeOptions = ConstructorParameters<typeof DshRuntime>[0]

export interface AppHarnessOptions {
  cwd?: string
  columns?: number
  rows?: number
  registry?: Registry
  query?: SessionQueryEngine
  runtime?: DshRuntime
  services?: Omit<Partial<RuntimeOptions>, 'agents' | 'sessionQuery' | 'cwd'>
  app?: Omit<Partial<AppOptions>, 'tui' | 'terminal' | 'runtime' | 'i18n' | 'theme'>
  onExit?: (code: number) => void
  /** Create an isolated temporary home/cwd directory and remove it on dispose(). */
  tempDir?: boolean
}

export interface AppHarness {
  readonly terminal: FakeTerminal
  readonly tui: TuiAltScreen
  readonly registry: Registry
  readonly runtime: DshRuntime
  readonly app: App
  readonly dir: string | undefined
  screen(): string
  render(): void
  settle(steps?: number): Promise<void>
  start(sessionId?: string): Promise<void>
  quit(code?: number): Promise<void>
  live(): Promise<FakeAgent>
  input(data: string): void
  dispose(): Promise<void>
}

/** Shared headless end-to-end harness: fake DSH services, terminal, TUI and App. */
export function createAppHarness(options: AppHarnessOptions = {}): AppHarness {
  const terminal = new FakeTerminal()
  terminal.columns = options.columns ?? 80
  terminal.rows = options.rows ?? 24
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = options.registry ?? new Registry()
  const query = options.query ?? fakeQuery()
  const dir = options.tempDir === true ? mkdtempSync(join(tmpdir(), 'jing-harness-')) : undefined
  const cwd = options.cwd ?? dir ?? '/tmp/project'
  const runtime =
    options.runtime ??
    new DshRuntime({
      ...(options.services ?? {}),
      agents: registry,
      sessionQuery: query,
      cwd,
    })
  const app = new App({
    ...(options.app ?? {}),
    ...(options.app?.home === undefined && dir !== undefined ? { home: dir } : {}),
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: options.onExit ?? options.app?.onExit ?? (() => {}),
  })
  const settle = async (steps = 4): Promise<void> => {
    for (let step = 0; step < steps; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  return {
    terminal,
    tui,
    registry,
    runtime,
    app,
    screen,
    render: () => tui.renderNow(true),
    settle,
    start: async (sessionId?: string) => {
      await app.start(sessionId)
    },
    quit: async (code = 0) => {
      await app.quit(code)
    },
    live: () => startLive(terminal, registry),
    dir,
    input: (data: string) => {
      terminal.input(data)
    },
    dispose: async () => {
      try {
        await app.dispose()
      } finally {
        if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
      }
    },
  }
}
