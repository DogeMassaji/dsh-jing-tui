import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { DefaultsStore } from '../src/adapters/platform/preferences.js'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import type {
  SessionProjectionCacheLike,
  SessionTitleLike,
  WorkspaceEntityLike,
  WorkspaceFilesLike,
  WorkspaceRegistryLike,
} from '../src/core/ports/services.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { fakeWorkspaceRegistry } from './harness/app-harness.js'
import { FakeTerminal } from './fake-terminal.js'
import { turnEnd, turnStart, userMessage } from './fixtures/events.js'

const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

class Registry implements AgentRegistryLike {
  agent = new FakeAgent()
  readonly created: string[] = []
  readonly resumed: string[] = []
  readonly disposed: string[] = []

  async create(): Promise<AgentHandle> {
    const agent = new FakeAgent()
    this.agent = agent
    this.created.push(agent.id)
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(agent.id)
      },
    }
  }

  async resume(options: { resumeSessionId: string }): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.resumeSessionId))
    this.agent = agent
    this.resumed.push(String(options.resumeSessionId))
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(agent.id)
      },
    }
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

class FakeQuery {
  readonly reads: string[] = []
  readonly titleReads: string[] = []
  readonly inspections: string[] = []
  readonly observations: string[] = []
  readonly events = new Map<string, unknown[]>()
  listCalls = 0

  constructor(private readonly records: SessionHeaderShape[] = []) {}

  async listSessions(): Promise<unknown[]> {
    this.listCalls += 1
    return this.records.map((header) => ({ header, live: false, persisted: true }))
  }

  async observeSession(id: string): Promise<unknown> {
    this.observations.push(id)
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

  async readSession(id: string): Promise<never> {
    this.reads.push(id)
    throw new Error('the adapter must not read the log')
  }

  async readTitleSnapshots(ids: readonly string[]): Promise<unknown[]> {
    this.titleReads.push(...ids)
    return []
  }

  async inspectSession(id: string): Promise<undefined> {
    this.inspections.push(id)
    return undefined
  }

  asQuery(): SessionQueryEngine {
    return this as unknown as SessionQueryEngine
  }
}

/**
 * Every listed session has a cached title. The cached row carries only keys
 * the jing profile actually registers, mirroring the real `session_projcache`
 * records on this machine.
 */
class FakeCache implements SessionProjectionCacheLike {
  cachedSnapshot(header: { id: string }): { asOfSeq: number; values: Record<string, unknown> } {
    return { asOfSeq: 1, values: { title: `title ${header.id}` } }
  }

  cachedPredecessorTitle(): undefined {
    return undefined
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
  query: FakeQuery
  runtime: DshRuntime
  status: SessionStatusStore
  renamed: Array<{ session: unknown; title: string }>
  screen: () => string
}

function workspaceRegistryOf(entries: ReadonlyArray<{ path: string; title: string }>): WorkspaceRegistryLike {
  const entities: WorkspaceEntityLike[] = entries.map((entry, index) => ({
    id: `workspace-${index}`,
    path: entry.path,
    title: entry.title,
    sessionIds: [],
    setTitle: async () => {},
    attachSession: async () => {},
    detachSession: async () => {},
  }))
  return {
    list: () => entities,
    create: async () => {
      throw new Error('create is not used in this fake')
    },
    delete: async () => false,
    resolveByPath: async (path) => entities.find((entity) => entity.path === path),
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    archivedSessionIds: [],
    pinSession: async () => {},
    unpinSession: async () => {},
    pinnedSessionIds: [],
  }
}

async function harness(
  columns: number,
  rows: number,
  extraSessions = 0,
  events: Record<string, unknown[]> = {},
  options: {
    titleService?: SessionTitleLike | null
    startupHintMs?: number
    mountOnly?: boolean
    sessions?: SessionHeaderShape[]
    defaults?: DefaultsStore
    clock?: () => number
    workspaceRegistry?: WorkspaceRegistryLike
    reclaim?: (sessionId: string) => Promise<{ status: 'removed' | 'kept' | 'failed'; reason?: string }>
  } = {},
): Promise<Harness> {
  const terminal = new FakeTerminal()
  terminal.columns = columns
  terminal.rows = rows
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const query = new FakeQuery(
    options.sessions ?? [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ...Array.from({ length: extraSessions }, (_, index) => ({
        id: `extra-${index}`,
        createdAt: 100 + index,
        cwd: '/tmp/project',
      })),
    ],
  )
  for (const [id, list] of Object.entries(events)) query.events.set(id, list)
  const renamed: Array<{ session: unknown; title: string }> = []
  const titleService =
    options.titleService === null
      ? undefined
      : (options.titleService ?? {
          rename: (session: unknown, title: string) => {
            renamed.push({ session, title })
            return { title }
          },
        })
  const status = new SessionStatusStore()
  const runtime = new DshRuntime(
    {
      agents: registry,
      sessionStatus: status,
      sessionQuery: query.asQuery(),
      sessionProjectionCache: new FakeCache(),
      workspaceFiles: new FakeFiles(),
      llm: {
        listProviders: () => [{ id: 'p', name: 'Provider' }],
        listModels: async () => [{ provider: 'p', id: 'm1', name: 'Model one' }],
        resolveModelInfo: async () => ({
          provider: 'p',
          id: 'm1',
          name: 'Model one',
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
      ...(titleService === undefined ? {} : { sessionTitle: titleService }),
      ...(options.defaults === undefined ? {} : { defaults: options.defaults }),
      ...(options.workspaceRegistry === undefined ? {} : { workspaceRegistry: options.workspaceRegistry }),
      cwd: '/tmp/project',
    },
    options.reclaim === undefined ? {} : { reclaim: options.reclaim },
  )
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    ...(options.startupHintMs === undefined ? {} : { startupHintMs: options.startupHintMs }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  })
  if (options.mountOnly === true) await app.mount()
  else await app.start()
  // Most cases exercise the live surface. Drive the production draft path once
  // and drop the seed message, so the transcript and inbox start clean.
  if (options.mountOnly !== true) {
    terminal.input('seed')
    terminal.input('\r')
    await tick(20)
    await tick(20)
    if (registry.agent !== undefined) registry.agent.followups.length = 0
  }
  tui.renderNow(true)
  await tick(20)
  tui.renderNow(true)
  return {
    app,
    tui,
    terminal,
    registry,
    query,
    runtime,
    status,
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
  const { app, tui, terminal, registry, renamed, query, screen } = await harness(120, 40)

  terminal.input('/model')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/)
  assert.match(screen(), /p\/m1/)
  // The picker lives in the dock: it replaces the whole composer chrome
  // (editor and status bar), so the hidden status bar marks the modal.
  assert.doesNotMatch(screen(), /ctx (?:--|\d+%)/)
  const modelLines = tui.getScreenLines().map((line) => stripTerminalSequences(line))
  const modelTitleLine = modelLines.findIndex((line) => line.includes('Model and reasoning'))
  assert.ok(modelTitleLine >= 0 && modelTitleLine < modelLines.length - 1)
  assert.match(modelLines.at(-1) ?? '', /esc cancel/)
  // Enter opens the effort step; the model's default effort is preselected.
  terminal.input('\r')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Reasoning effort/)
  terminal.input('\r')
  await tick(20)
  assert.match(screen(), /ctx (?:--|\d+%)/)
  assert.deepEqual(registry.agent?.selections, [{ provider: 'p', model: 'm1', reasoningEffort: 'low' }])

  terminal.input('/rename New title')
  terminal.input('\r')
  await tick(20)
  assert.equal(renamed.length, 1)
  assert.equal(renamed[0]?.title, 'New title')

  // Build a two-entry visit history: older, then back to the startup session.
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')

  // Only the picker is under test here: the startup hydration may already have
  // observed the attached session.
  const readsBefore = {
    reads: query.reads.length,
    titles: query.titleReads.length,
    inspections: query.inspections.length,
    observations: query.observations.length,
  }

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Resume session/)
  assert.match(screen(), /title older/)
  // Opening the picker must not touch any log: rows come from the cache only.
  assert.equal(query.reads.length, readsBefore.reads)
  assert.equal(query.titleReads.length, readsBefore.titles)
  assert.equal(query.inspections.length, readsBefore.inspections)
  assert.equal(query.observations.length, readsBefore.observations)
  terminal.input('\r') // fixed order starts on the older session in this workspace
  await tick(50)
  assert.deepEqual(registry.resumed, ['older', 'session-test', 'older'])
  await app.quit(0)
})

test('resume lists only visited sessions across workspaces in fixed order', async () => {
  const { app, terminal, tui, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'other-ws', createdAt: 2, cwd: '/tmp/other' },
        { id: 'never', createdAt: 3, cwd: '/tmp/project' },
      ],
    },
  )
  await switchTo(app, 'other-ws')
  await switchTo(app, 'session-test')

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  const lines = screen().split('\n')
  const currentLine = lines.findIndex((line) => line.includes('[current]'))
  const otherLine = lines.findIndex((line) => line.includes('title other-ws'))
  assert.ok(currentLine >= 0, 'the current session is listed')
  assert.ok(otherLine < currentLine, `fixed order puts the other workspace first: ${lines.join('|')}`)
  assert.match(lines[currentLine] ?? '', /title session-test.*\[current\]/u)
  const otherHeading = lines.findIndex((line) => line.includes('/tmp/other'))
  assert.ok(otherHeading >= 0 && otherHeading < otherLine, `workspace heading precedes its session: ${lines.join('|')}`)
  assert.match(lines[otherHeading] ?? '', /other · \/tmp\/other/u)
  assert.doesNotMatch(lines[otherLine] ?? '', /\/tmp\/other/u, 'the session row does not repeat the path')
  assert.doesNotMatch(screen(), /title never/, 'unvisited sessions stay out of resume')

  for (const char of '/tmp/other') terminal.input(char)
  await tick(10)
  tui.renderNow(true)
  assert.match(screen(), /title other-ws/)
  assert.match(screen(), /title session-test/, 'typed text does not filter the picker')

  terminal.input('\u001b')
  await app.quit(0)
})

test('resume hides archived sessions and restores them after unarchive', async () => {
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ['older', 'session-test'] }],
  })
  const { app, terminal, tui, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      workspaceRegistry: workspaces.registry,
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ],
    },
  )
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')
  await workspaces.registry.archiveSession('older')

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /title session-test/u)
  assert.doesNotMatch(screen(), /title older/u, 'archived sessions stay out of resume')
  terminal.input('\u001b')
  await tick(20)

  await workspaces.registry.unarchiveSession('older')
  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /title session-test/u)
  assert.match(screen(), /title older/u, 'unarchiving restores the visited session')
  terminal.input('\u001b')
  await app.quit(0)
})

test('resume keeps the current session visible even when it is archived', async () => {
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ['older', 'session-test'] }],
    archived: ['session-test', 'older'],
  })
  const { app, terminal, tui, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      workspaceRegistry: workspaces.registry,
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ],
    },
  )
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  const currentLine = screen()
    .split('\n')
    .find((line) => line.includes('[current]'))
  assert.match(currentLine ?? '', /title session-test/u)
  assert.doesNotMatch(screen(), /title older/u, 'other archived sessions stay hidden')

  terminal.input('\r')
  await tick(20)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Resume session/u, 'Enter on the current session closes the picker')
  await app.quit(0)
})

test('resume survives an unreadable archived session set', async () => {
  const registry = workspaceRegistryOf([{ path: '/tmp/project', title: 'Project A' }])
  Object.defineProperty(registry, 'archivedSessionIds', {
    get() {
      throw new Error('archive state unavailable')
    },
  })
  const { app, terminal, tui, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      workspaceRegistry: registry,
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ],
    },
  )
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Resume session/u)
  assert.match(screen(), /title session-test/u)
  assert.match(screen(), /title older/u, 'a broken archive read degrades to showing the list')
  terminal.input('\u001b')
  await app.quit(0)
})

test('an open resume picker re-reads archived ids on a browser refresh', async () => {
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ['older', 'session-test'] }],
  })
  const { app, terminal, tui, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      workspaceRegistry: workspaces.registry,
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ],
    },
  )
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /title older/u)

  const browser = (
    app as unknown as {
      sessionBrowser?: { applyTitle(id: string, title: string): void }
    }
  ).sessionBrowser
  assert.ok(browser !== undefined)
  await workspaces.registry.archiveSession('older')
  browser.applyTitle('older', 'archived title')
  await tick(10)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /archived title/u, 'a title refresh drops a newly archived row')

  await workspaces.registry.unarchiveSession('older')
  browser.applyTitle('older', 'restored title')
  await tick(10)
  tui.renderNow(true)
  assert.match(screen(), /restored title/u, 'a title refresh restores an unarchived row')
  terminal.input('\u001b')
  await app.quit(0)
})

test('quick switch skips archived sessions', async () => {
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ['older', 'session-test'] }],
    archived: ['older'],
  })
  const { app, terminal, tui, registry } = await harness(
    120,
    40,
    0,
    {},
    {
      workspaceRegistry: workspaces.registry,
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
        { id: 'other-ws', createdAt: 3, cwd: '/tmp/other' },
      ],
    },
  )
  await switchTo(app, 'other-ws')
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')
  registry.resumed.length = 0

  terminal.input('\u001b[Z')
  await tick(60)
  tui.renderNow(true)
  assert.equal(app.currentSessionId, 'other-ws', 'quick switch skips the archived session')
  assert.deepEqual(registry.resumed, ['other-ws'])
  await app.quit(0)
})

test('empty prompt tab and shift+tab cycle sessions in fixed resume order', async () => {
  const { app, terminal, tui, registry } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
        { id: 'other-ws', createdAt: 3, cwd: '/tmp/other' },
      ],
    },
  )
  await switchTo(app, 'other-ws')
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')
  assert.equal(app.editorText, '')
  registry.resumed.length = 0
  const press = async (key: string): Promise<string> => {
    terminal.input(key)
    await tick(60)
    tui.renderNow(true)
    return app.currentSessionId ?? ''
  }
  // Fixed order: other-ws, then older, then session-test (current).
  assert.equal(await press('\t'), 'other-ws', 'tab wraps past the current session')
  assert.equal(await press('\t'), 'older')
  assert.equal(await press('\u001b[Z'), 'other-ws', 'shift+tab moves backwards')
  assert.equal(await press('\u001b[Z'), 'session-test', 'shift+tab wraps past the current session')
  assert.equal(await press('\u001b[Z'), 'older')
  assert.deepEqual(registry.resumed, ['other-ws', 'older', 'other-ws', 'session-test', 'older'])
  await app.quit(0)
})

test('tab with prompt text keeps completion behaviour and does not switch sessions', async () => {
  const { app, terminal, tui, registry } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ],
    },
  )
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')
  registry.resumed.length = 0
  terminal.input('draft')
  terminal.input('\t')
  await tick(60)
  tui.renderNow(true)
  assert.equal(app.currentSessionId, 'session-test')
  assert.equal(app.editorText, 'draft')
  assert.deepEqual(registry.resumed, [])
  await app.quit(0)
})

test('tab inside an open modal never quick-switches sessions', async () => {
  const { app, terminal, tui, registry, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ],
    },
  )
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')
  registry.resumed.length = 0
  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  terminal.input('\t')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Resume session/)
  assert.equal(app.currentSessionId, 'session-test')
  assert.deepEqual(registry.resumed, [])
  await app.quit(0)
})

test('quick switch failure keeps the current session and a typed draft aborts the cycle', async () => {
  const { app, terminal, tui, registry, query, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ],
    },
  )
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')
  registry.resumed.length = 0
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const listSessions = query.listSessions.bind(query)
  query.listSessions = async () => {
    await gate
    return listSessions()
  }
  terminal.input('\t')
  await tick(20)
  terminal.input('typing')
  release?.()
  await tick(60)
  tui.renderNow(true)
  assert.equal(app.currentSessionId, 'session-test', 'typing during the corpus load aborts the switch')
  assert.equal(app.editorText, 'typing')
  assert.deepEqual(registry.resumed, [])

  terminal.input('\u0003') // clear the draft
  await tick(20)
  query.listSessions = listSessions
  registry.resume = async () => {
    throw new Error('resume offline')
  }
  terminal.input('\t')
  await tick(60)
  tui.renderNow(true)
  assert.equal(app.currentSessionId, 'session-test')
  assert.equal(app.editorText, '')
  assert.match(screen(), /Could not resume session: resume offline/)
  await app.quit(0)
})

test('a superseded quick-switch load never prunes visit history while /resume loads', async () => {
  const { app, terminal, tui, registry, query, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ],
    },
  )
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')
  registry.resumed.length = 0
  let calls = 0
  let releaseFirst: (() => void) | undefined
  let releaseSecond: (() => void) | undefined
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve
  })
  const listSessions = query.listSessions.bind(query)
  query.listSessions = async () => {
    calls += 1
    if (calls === 1) await firstGate
    else if (calls === 2) await secondGate
    return listSessions()
  }

  terminal.input('\t')
  while (calls < 1) await tick(5)
  terminal.input('/resume')
  terminal.input('\r')
  while (calls < 2) await tick(5)
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Resume session/)

  releaseFirst?.()
  await tick(60)
  tui.renderNow(true)
  assert.equal(app.currentSessionId, 'session-test', 'the open picker cancels the quick switch')
  assert.match(screen(), /Resume session/)
  assert.deepEqual(registry.resumed, [])

  releaseSecond?.()
  await tick(80)
  tui.renderNow(true)
  assert.match(screen(), /title older/u)
  assert.match(screen(), /title session-test \[current\]/u)
  terminal.input('\u001b')
  await tick(20)
  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /title older/u, 'visit history survived the superseded load')
  await app.quit(0)
})

test('quick switch is a safe no-op with only the current session or a failing corpus', async () => {
  const single = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [{ id: 'session-test', createdAt: 1, cwd: '/tmp/project' }],
    },
  )
  single.terminal.input('\t')
  await tick(60)
  single.tui.renderNow(true)
  assert.equal(single.app.currentSessionId, 'session-test')
  assert.equal(single.app.editorText, '')
  await single.app.quit(0)

  const broken = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
      ],
    },
  )
  broken.query.listSessions = async () => {
    throw new Error('corpus offline')
  }
  broken.terminal.input('\t')
  await tick(60)
  broken.tui.renderNow(true)
  assert.equal(broken.app.currentSessionId, 'session-test')
  assert.equal(broken.app.editorText, '')
  await broken.app.quit(0)
})

test('resume headings prefer the registry title, fall back to the path tail, and skip headings on navigation', async () => {
  const registry = workspaceRegistryOf([
    { path: '/tmp/project', title: 'Project Alpha' },
    { path: '/tmp/blank', title: '   ' },
  ])
  const { app, terminal, tui, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      workspaceRegistry: registry,
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
        { id: 'blank-ws', createdAt: 3, cwd: '/tmp/blank' },
        { id: 'other-ws', createdAt: 4, cwd: '/tmp/other' },
      ],
    },
  )
  await switchTo(app, 'other-ws')
  await switchTo(app, 'blank-ws')
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  const lines = screen().split('\n')
  const projectHeading = lines.findIndex((line) => line.includes('Project Alpha · /tmp/project'))
  const blankHeading = lines.findIndex((line) => line.includes('blank · /tmp/blank'))
  const otherHeading = lines.findIndex((line) => line.includes('other · /tmp/other'))
  assert.ok(projectHeading >= 0, lines.join('|'))
  assert.ok(blankHeading >= 0 && otherHeading > blankHeading && projectHeading > otherHeading, lines.join('|'))
  const currentLine = lines.findIndex((line) => line.includes('title session-test'))
  const olderLine = lines.findIndex((line) => line.includes('title older'))
  const blankLine = lines.findIndex((line) => line.includes('title blank-ws'))
  const otherLine = lines.findIndex((line) => line.includes('title other-ws'))
  assert.ok(blankHeading < blankLine && blankLine < otherHeading && otherHeading < otherLine)
  assert.ok(otherLine < projectHeading && projectHeading < olderLine && olderLine < currentLine)

  let selected = screen()
    .split('\n')
    .find((line) => line.includes('❯'))
  assert.match(selected ?? '', /title blank-ws/u)

  terminal.input('\u001b[B') // blank-ws -> other-ws, skipping the workspace heading
  await tick(10)
  tui.renderNow(true)
  selected = screen()
    .split('\n')
    .find((line) => line.includes('❯'))
  assert.match(selected ?? '', /title other-ws/u)

  terminal.input('\u001b[A') // other-ws -> blank-ws, back across the heading
  await tick(10)
  tui.renderNow(true)
  selected = screen()
    .split('\n')
    .find((line) => line.includes('❯'))
  assert.match(selected ?? '', /title blank-ws/u)

  terminal.input('\u0004') // Ctrl+D
  await tick(10)
  tui.renderNow(true)
  selected = screen()
    .split('\n')
    .find((line) => line.includes('❯'))
  assert.match(selected ?? '', /title other-ws/u, 'the cursor moves to the next session across the regroup')
  assert.doesNotMatch(screen(), /blank · \/tmp\/blank/)
  assert.doesNotMatch(screen(), /title blank-ws/)
  await app.quit(0)
})

test('resume falls back to the path tail when the workspace registry listing throws', async () => {
  const registry = workspaceRegistryOf([])
  registry.list = () => {
    throw new Error('registry offline')
  }
  const { app, terminal, tui, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      workspaceRegistry: registry,
    },
  )
  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /project · \/tmp\/project/u)
  await app.quit(0)
})

test('resume visit history survives a restart and keeps the fixed display order', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-resume-'))
  try {
    const path = join(dir, 'defaults.json')
    const sessions = [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'other-ws', createdAt: 2, cwd: '/tmp/other' },
    ]
    const first = await harness(
      120,
      40,
      0,
      {},
      {
        sessions,
        defaults: new DefaultsStore({ path }),
      },
    )
    await switchTo(first.app, 'other-ws')
    await first.app.quit(0)
    assert.deepEqual(new DefaultsStore({ path }).resumeHistory(), ['other-ws', 'session-test'])

    const second = await harness(
      120,
      40,
      0,
      {},
      {
        sessions,
        defaults: new DefaultsStore({ path }),
      },
    )
    second.terminal.input('/resume')
    second.terminal.input('\r')
    await tick(50)
    second.tui.renderNow(true)
    const lines = second.screen().split('\n')
    const current = lines.findIndex((line) => line.includes('[current]'))
    const other = lines.findIndex((line) => line.includes('title other-ws'))
    assert.ok(current >= 0, 'the startup session is listed')
    assert.ok(other < current, `fixed order puts the other workspace first: ${lines.join('|')}`)
    assert.match(lines[current] ?? '', /title session-test.*\[current\]/u)
    await second.app.quit(0)
    assert.deepEqual(
      new DefaultsStore({ path }).resumeHistory(),
      ['session-test', 'other-ws'],
      'opening the current session records it first',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('d and Delete no longer remove resume entries and Ctrl+D does not quit the picker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-resume-'))
  try {
    const path = join(dir, 'defaults.json')
    const sessions = [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'other-ws', createdAt: 2, cwd: '/tmp/other' },
    ]
    const { app, terminal, tui, screen } = await harness(
      120,
      40,
      0,
      {},
      {
        sessions,
        defaults: new DefaultsStore({ path }),
      },
    )
    await switchTo(app, 'other-ws')
    await switchTo(app, 'session-test')
    terminal.input('/resume')
    terminal.input('\r')
    await tick(50)
    tui.renderNow(true)
    assert.match(screen(), /Resume session/)
    assert.match(screen(), /title other-ws/)

    terminal.input('d')
    await tick(10)
    tui.renderNow(true)
    assert.match(screen(), /Resume session/, 'the picker stays open after d')
    assert.match(screen(), /title other-ws/, 'd no longer removes the selected resume entry')
    assert.deepEqual(
      new DefaultsStore({ path }).resumeHistory(),
      ['session-test', 'other-ws'],
      'd leaves persisted history untouched',
    )

    terminal.input('\u001b[3~') // Delete
    await tick(10)
    tui.renderNow(true)
    assert.match(screen(), /title other-ws/, 'Delete no longer removes the selected resume entry')
    assert.deepEqual(
      new DefaultsStore({ path }).resumeHistory(),
      ['session-test', 'other-ws'],
      'Delete leaves persisted history untouched',
    )

    terminal.input('\u0004') // Ctrl+D
    await tick(10)
    tui.renderNow(true)
    assert.match(screen(), /Resume session/, 'Ctrl+D does not quit the app while the picker is focused')
    assert.doesNotMatch(screen(), /title other-ws/, 'Ctrl+D removes the selected resume entry')
    assert.deepEqual(new DefaultsStore({ path }).resumeHistory(), ['session-test'])

    terminal.input('\u001b')
    await tick(20)
    tui.renderNow(true)
    assert.doesNotMatch(screen(), /Resume session/)
    await app.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Ctrl+D removes one entry from disk and a later visit records it again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-resume-'))
  try {
    const path = join(dir, 'defaults.json')
    const sessions = [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'other-ws', createdAt: 2, cwd: '/tmp/other' },
    ]
    const first = await harness(
      120,
      40,
      0,
      {},
      {
        sessions,
        defaults: new DefaultsStore({ path }),
      },
    )
    await switchTo(first.app, 'other-ws')
    await switchTo(first.app, 'session-test')
    first.terminal.input('/resume')
    first.terminal.input('\r')
    await tick(50)
    first.tui.renderNow(true)
    first.terminal.input('\u0004') // Ctrl+D; fixed order starts on other-ws

    await tick(10)
    first.tui.renderNow(true)
    assert.doesNotMatch(first.screen(), /title other-ws/)
    // A live title emission must not resurrect the row the user just removed:
    // resumeRows projects the browser rows through the updated visit order.
    const browser = (
      first.app as unknown as {
        sessionBrowser?: { applyTitle(id: string, title: string): void }
      }
    ).sessionBrowser
    browser?.applyTitle('other-ws', 'resurrected title')
    await tick(10)
    first.tui.renderNow(true)
    assert.doesNotMatch(first.screen(), /resurrected title/)
    first.terminal.input('\u001b')
    await tick(20)
    assert.deepEqual(new DefaultsStore({ path }).resumeHistory(), ['session-test'])
    await first.app.quit(0)

    const second = await harness(
      120,
      40,
      0,
      {},
      {
        sessions,
        defaults: new DefaultsStore({ path }),
      },
    )
    second.terminal.input('/resume')
    second.terminal.input('\r')
    await tick(50)
    second.tui.renderNow(true)
    assert.doesNotMatch(second.screen(), /title other-ws/, 'the removal survives a restart')
    second.terminal.input('\u001b')
    await tick(20)
    await switchTo(second.app, 'other-ws')
    await second.app.quit(0)
    assert.deepEqual(
      new DefaultsStore({ path }).resumeHistory(),
      ['other-ws', 'session-test'],
      'visiting a cleared session records it again',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('current-row Ctrl+D is inert and Ctrl+X keeps only the current session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-resume-'))
  try {
    const path = join(dir, 'defaults.json')
    const sessions = [
      { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
      { id: 'other-ws', createdAt: 2, cwd: '/tmp/other' },
    ]
    const first = await harness(
      120,
      40,
      0,
      {},
      {
        sessions,
        defaults: new DefaultsStore({ path }),
      },
    )
    await switchTo(first.app, 'other-ws')
    await switchTo(first.app, 'session-test')
    first.terminal.input('/resume')
    first.terminal.input('\r')
    await tick(50)
    first.tui.renderNow(true)
    first.terminal.input('\u001b[B') // other-ws -> current project session
    first.terminal.input('\u0004') // Ctrl+D on the current row
    await tick(10)
    first.tui.renderNow(true)
    assert.match(first.screen(), /The current session stays in the list/)
    assert.deepEqual(new DefaultsStore({ path }).resumeHistory(), ['session-test', 'other-ws'])
    assert.match(first.screen(), /title other-ws/, 'the current row stays protected')

    first.terminal.input('\u0018') // Ctrl+X
    await tick(10)
    first.tui.renderNow(true)
    assert.match(first.screen(), /title session-test/)
    assert.doesNotMatch(first.screen(), /title other-ws/)
    first.terminal.input('\u001b')
    await tick(20)
    assert.deepEqual(new DefaultsStore({ path }).resumeHistory(), ['session-test'])
    await first.app.quit(0)

    const second = await harness(
      120,
      40,
      0,
      {},
      {
        sessions,
        defaults: new DefaultsStore({ path }),
      },
    )
    second.terminal.input('/resume')
    second.terminal.input('\r')
    await tick(50)
    second.tui.renderNow(true)
    assert.match(second.screen(), /title session-test/)
    assert.doesNotMatch(second.screen(), /title other-ws/, 'the clear survives a restart')
    await second.app.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a session missing from the corpus is pruned from persisted history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-resume-'))
  try {
    const path = join(dir, 'defaults.json')
    writeFileSync(
      path,
      JSON.stringify({
        preset: 'standard',
        permission: 'workspace-write',
        resumeHistory: ['ghost', 'session-test'],
      }),
      'utf8',
    )
    const { app, terminal, tui } = await harness(
      120,
      40,
      0,
      {},
      {
        sessions: [{ id: 'session-test', createdAt: 1, cwd: '/tmp/project' }],
        defaults: new DefaultsStore({ path }),
      },
    )
    terminal.input('/resume')
    terminal.input('\r')
    await tick(50)
    tui.renderNow(true)
    assert.deepEqual(new DefaultsStore({ path }).resumeHistory(), ['session-test'])
    await app.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('removing a resume entry clears its dock session status', async () => {
  const { app, terminal, tui, status, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'other-ws', createdAt: 2, cwd: '/tmp/other' },
      ],
    },
  )
  await switchTo(app, 'other-ws')
  await switchTo(app, 'session-test')
  status.observe('other-ws', {})
  status.set('other-ws', 'completed')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /sessions\(●:1\)/)

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  terminal.input('\u0004') // Ctrl+D; fixed order starts on other-ws

  await tick(10)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /title other-ws/)
  assert.equal(status.get('other-ws'), undefined)
  terminal.input('\u001b')
  await tick(20)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /sessions\(/)
  await app.quit(0)
})

test('clearing resume history clears every removed session status', async () => {
  const { app, terminal, tui, status, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'older', createdAt: 2, cwd: '/tmp/project' },
        { id: 'other-ws', createdAt: 3, cwd: '/tmp/other' },
      ],
    },
  )
  await switchTo(app, 'older')
  await switchTo(app, 'other-ws')
  await switchTo(app, 'session-test')
  status.set('older', 'completed')
  status.set('other-ws', 'running')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /sessions\(●:1\|●:1\)/)

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  terminal.input('\u0018') // Ctrl+X
  await tick(10)
  tui.renderNow(true)
  assert.equal(status.get('older'), undefined)
  assert.equal(status.get('other-ws'), undefined)
  terminal.input('\u001b')
  await tick(20)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /sessions\(/)
  await app.quit(0)
})

test('a failed corpus read neither prunes nor clears persisted history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-resume-'))
  try {
    const path = join(dir, 'defaults.json')
    writeFileSync(
      path,
      JSON.stringify({
        preset: 'standard',
        permission: 'workspace-write',
        resumeHistory: ['session-test', 'other-ws'],
      }),
      'utf8',
    )
    const { app, terminal, tui, query, screen } = await harness(
      120,
      40,
      0,
      {},
      {
        sessions: [
          { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
          { id: 'other-ws', createdAt: 2, cwd: '/tmp/other' },
        ],
        defaults: new DefaultsStore({ path }),
      },
    )
    query.listSessions = async () => {
      throw new Error('session service offline')
    }
    terminal.input('/resume')
    terminal.input('\r')
    await tick(50)
    tui.renderNow(true)
    assert.match(screen(), /Could not load sessions: session service offline/)
    assert.deepEqual(
      new DefaultsStore({ path }).resumeHistory(),
      ['session-test', 'other-ws'],
      'a failed load keeps every persisted id',
    )

    terminal.input('\u0018') // Ctrl+X
    await tick(10)
    tui.renderNow(true)
    assert.deepEqual(
      new DefaultsStore({ path }).resumeHistory(),
      ['session-test', 'other-ws'],
      'a failed load must not let Ctrl+X clear unseen entries',
    )
    terminal.input('\u001b')
    await tick(20)
    await app.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the persisted visit order caps at 20 entries including the current session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-resume-'))
  try {
    const path = join(dir, 'defaults.json')
    const { app } = await harness(
      120,
      40,
      20,
      {},
      {
        defaults: new DefaultsStore({ path }),
      },
    )
    for (let index = 0; index < 20; index += 1) await switchTo(app, `extra-${index}`)
    const history = new DefaultsStore({ path }).resumeHistory()
    assert.equal(history.length, 20)
    assert.equal(history[0], 'extra-19', 'the newest visit is first')
    assert.equal(history.includes('session-test'), false, 'the oldest entry was evicted')
    assert.equal(history.includes('extra-0'), true)
    await app.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed switch is not written to persisted history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-resume-'))
  try {
    const path = join(dir, 'defaults.json')
    const { app, registry } = await harness(
      120,
      40,
      0,
      {},
      {
        sessions: [
          { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
          { id: 'older', createdAt: 2, cwd: '/tmp/project' },
        ],
        defaults: new DefaultsStore({ path }),
      },
    )
    registry.resume = async () => {
      throw new Error('workspace offline')
    }
    await switchTo(app, 'older')
    assert.deepEqual(new DefaultsStore({ path }).resumeHistory(), ['session-test'])
    await app.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a history write failure never blocks switching or quitting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-resume-'))
  try {
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'not a directory', 'utf8')
    const store = new DefaultsStore({ path: join(blocker, 'defaults.json') })
    const { app, registry } = await harness(120, 40, 0, {}, { defaults: store })
    await switchTo(app, 'older')
    assert.deepEqual(registry.resumed, ['older'])
    await app.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed switch does not enter the visit list', async () => {
  const { app, registry, terminal, tui, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'other-ws', createdAt: 2, cwd: '/tmp/other' },
      ],
    },
  )
  registry.resume = async () => {
    throw new Error('workspace offline')
  }
  await switchTo(app, 'other-ws')

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /title session-test/)
  assert.doesNotMatch(screen(), /title other-ws/)
  await app.quit(0)
})

test('opening a session does not seed its last transcript outcome', async () => {
  const { app, terminal, tui, status, screen } = await harness(120, 40, 0, {
    'session-test': [turnStart(), turnEnd('error')],
  })
  assert.equal(status.get('session-test'), undefined)
  assert.deepEqual(status.topLevelSessions(), [])
  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /●/u)
  await app.quit(0)
})

test('an open resume picker repaints on a live status change', async () => {
  const { app, terminal, tui, status, query, screen } = await harness(120, 40)
  await switchTo(app, 'older')
  await switchTo(app, 'session-test')
  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /●/u, 'a fresh session has no observed status yet')
  const observations = query.observations.length

  status.set('older', 'failed')
  await tick(10)
  tui.renderNow(true)
  assert.match(screen(), /●\s+title older/u)
  const currentLine = screen()
    .split('\n')
    .find((line) => line.includes('title session-test'))
  assert.ok(currentLine !== undefined)
  assert.doesNotMatch(currentLine, /●/u, 'a current-session row has no unread marker')
  assert.equal(query.observations.length, observations, 'a status change never reloads the corpus')
  await app.quit(0)
})

test('resume shows the stored activity time and refreshes it on live events without reloading', async () => {
  const now = 1_000_000
  const { app, terminal, tui, status, query, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      clock: () => now,
    },
  )
  status.applySessionEvent('session-test', turnEnd('completed', now - 5 * 60_000))

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /title session-test \[current\][^\n]*· 5m ago/u)
  const listCalls = query.listCalls

  status.applySessionEvent('session-test', turnStart(now - 60_000))
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /title session-test \[current\][^\n]*· 1m ago/u)
  assert.equal(query.listCalls, listCalls, 'a status change never reloads the corpus')

  status.applySessionEvent('session-test', turnEnd('completed', now - 30_000))
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /title session-test \[current\][^\n]*· just now/u)
  assert.equal(query.listCalls, listCalls)
  await app.quit(0)
})

test('startup keeps input closed and hints starting until begin opens the dock', async () => {
  const { app, tui, terminal, registry, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      mountOnly: true,
      startupHintMs: 30,
    },
  )
  tui.renderNow(true)

  assert.match(screen(), /DSH starting…/)
  assert.doesNotMatch(screen(), /DSH started\./)

  terminal.input('hello')
  terminal.input('\r')
  await tick(30)
  assert.equal(registry.agent?.followups.length ?? 0, 0)

  await app.begin()
  tui.renderNow(true)
  assert.match(screen(), /DSH started\./)

  // The pre-input stayed in the editor and is sent on the first post-ready Enter.
  terminal.input('\r')
  await tick(30)
  assert.equal(registry.agent?.followups.length, 1)
  assert.match(JSON.stringify(registry.agent?.followups[0]), /hello/u)

  await tick(60)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /DSH started\./)
  await app.quit(0)
})

test('quit during startup prevents begin from opening a session', async () => {
  const { app, registry } = await harness(120, 40, 0, {}, { mountOnly: true })

  await app.quit(0)
  await app.begin()

  assert.deepEqual(registry.created, [])
})

test('a failed begin shows the failure hint and a retry restarts the starting hint', async () => {
  const { app, tui, registry, runtime, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      mountOnly: true,
      startupHintMs: 30,
    },
  )
  const original = runtime.prepare.bind(runtime)
  let failOnce = true
  let release!: () => void
  const retryGate = new Promise<void>((resolve) => {
    release = resolve
  })
  runtime.prepare = async (...args) => {
    if (failOnce) {
      failOnce = false
      throw new Error('boom')
    }
    await retryGate
    return original(...args)
  }

  await assert.rejects(app.begin(), /boom/u)
  tui.renderNow(true)
  assert.match(screen(), /DSH failed to start/u)
  assert.doesNotMatch(screen(), /DSH starting…/u)
  assert.doesNotMatch(screen(), /ctrl\+c clear · ctrl\+d quit/u)
  assert.deepEqual(registry.created, [])

  const retry = app.begin()
  tui.renderNow(true)
  assert.match(screen(), /DSH starting…/u)
  assert.doesNotMatch(screen(), /DSH failed to start/u)
  release()
  await retry
  tui.renderNow(true)
  assert.match(screen(), /DSH started\./u)
  // The retry opens the real session; there is no draft in between.
  assert.equal(registry.created.length, 1)
  await app.quit(0)
})

test('concurrent begin calls settle on a single session', async () => {
  const { app, registry } = await harness(120, 40, 0, {}, { mountOnly: true })

  await Promise.all([app.begin(), app.begin()])

  assert.equal(registry.created.length, 1)
  await app.quit(0)
})

test('rename degrades to the unavailable notice while the title service is missing or not ready', async () => {
  const variants: Array<SessionTitleLike | null> = [
    null,
    { available: () => false, rename: () => ({ title: 'should not be used' }) },
  ]
  for (const titleService of variants) {
    const { app, terminal, screen } = await harness(120, 40, 0, {}, { titleService })

    terminal.input('/rename New title')
    terminal.input('\r')
    await tick(50)

    // The lazy probe keeps the documented degradation: a warn notice instead
    // of a rename failure with an internal error string.
    assert.match(screen(), /Session titles are unavailable; rename is disabled\./)
    await app.quit(0)
  }
})

test('switching repaints incrementally and leaves no stale transcript rows', async () => {
  const { app, tui, terminal, query, screen } = await harness(120, 40, 0, {
    'session-test': [userMessage('alpha-only line')],
  })
  tui.renderNow(true)
  assert.match(screen(), /alpha-only line/)
  assert.deepEqual(query.observations, ['session-test'])

  const forced: Array<boolean | undefined> = []
  const render = tui.requestRender.bind(tui)
  tui.requestRender = ((force?: boolean) => {
    forced.push(force)
    render(force)
  }) as typeof tui.requestRender

  const writesBefore = terminal.writes.length
  // Switch without the picker: a dock transition forces its own repaint, so it
  // cannot prove the switch's normal frames clean up after themselves.
  await app.switchSession('older')
  tui.renderNow()
  const frame = terminal.writes.slice(writesBefore).join('')

  assert.doesNotMatch(screen(), /alpha-only line/)
  assert.equal(
    forced.some((force) => force === true),
    false,
  )
  assert.doesNotMatch(frame, /\u001b\[2J/u)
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

test('an approval dock modal returns focus to the picker that was open', async () => {
  const { app, tui, terminal, registry, screen } = await harness(120, 40)

  terminal.input('/model')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/)

  const agent = registry.agent
  assert.ok(agent !== undefined)
  const approval = agent.emitApproval({
    agent: agent.asAgent(),
    toolName: 'bash',
    reason: 'run tests',
  } as never)
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Confirmation needed/)
  assert.doesNotMatch(screen(), /Model and reasoning/)
  assert.doesNotMatch(screen(), /ctx (?:--|\d+%)/)

  terminal.input('\r')
  assert.equal(await approval, 'allowed-once')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/)
  assert.doesNotMatch(screen(), /Confirmation needed/)

  terminal.input('\u001b')
  await tick(20)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Model and reasoning/)
  assert.match(screen(), /ctx (?:--|\d+%)/)
  await app.quit(0)
})

test('approval and question modals stack above the picker and reveal each other in order', async () => {
  const { app, tui, terminal, registry, screen } = await harness(120, 40)

  terminal.input('/model')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/)

  const agent = registry.agent
  assert.ok(agent !== undefined)
  const question = agent.emitQuestion({
    agent: agent.asAgent(),
    questions: [{ id: 'q1', question: 'Pick a color', options: [{ label: 'Red' }, { label: 'Blue' }] }],
  } as never)
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Question/)
  assert.doesNotMatch(screen(), /Model and reasoning/)

  const approval = agent.emitApproval({
    agent: agent.asAgent(),
    toolName: 'bash',
    reason: 'run tests',
  } as never)
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Confirmation needed/)
  assert.doesNotMatch(screen(), /Question/)

  terminal.input('\r')
  assert.equal(await approval, 'allowed-once')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Question/)
  assert.doesNotMatch(screen(), /Confirmation needed/)

  terminal.input('\r')
  assert.deepEqual(await question, { answers: [{ id: 'q1', selected: ['Red'] }] })
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/)
  assert.doesNotMatch(screen(), /Question/)
  await app.quit(0)
})

test('Ctrl+C cancels only the top modal and reveals the ones below', async () => {
  const { app, tui, terminal, registry, screen } = await harness(120, 40)

  terminal.input('/model')
  terminal.input('\r')
  await tick(50)
  const agent = registry.agent
  assert.ok(agent !== undefined)
  const question = agent.emitQuestion({
    agent: agent.asAgent(),
    questions: [{ id: 'q1', question: 'Pick a color', options: [{ label: 'Red' }] }],
  } as never)
  await tick(20)
  const approval = agent.emitApproval({
    agent: agent.asAgent(),
    toolName: 'bash',
  } as never)
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Confirmation needed/)

  terminal.input('\u0003')
  assert.equal(await approval, 'cancelled')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Question/)
  assert.doesNotMatch(screen(), /Confirmation needed/)

  terminal.input('\u0003')
  await assert.rejects(
    question as Promise<unknown>,
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  )
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/)
  assert.doesNotMatch(screen(), /Question/)
  await app.quit(0)
})

test('/model and /resume dock modals close with Esc and Ctrl+C and restore input', async () => {
  const { app, tui, terminal, registry, screen } = await harness(80, 24)

  terminal.input('/model')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/)
  assert.doesNotMatch(screen(), /ctx (?:--|\d+%)/)
  terminal.input('\u001b')
  await tick(20)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Model and reasoning/)
  assert.match(screen(), /ctx (?:--|\d+%)/)

  terminal.input('/resume')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)
  assert.match(screen(), /Resume session/)
  assert.doesNotMatch(screen(), /ctx (?:--|\d+%)/)
  terminal.input('\u0003')
  await tick(20)
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Resume session/)
  assert.match(screen(), /ctx (?:--|\d+%)/)

  terminal.input('still here')
  terminal.input('\r')
  await tick(20)
  const message = registry.agent?.followups.at(-1)
  const text = message?.content.find((block) => block.type === 'text')
  assert.equal(text?.type === 'text' ? text.text : '', 'still here')
  await app.quit(0)
})

test('switching sessions while running parks the old turn without a confirmation dialog', async () => {
  const { app, registry } = await harness(80, 24)
  registry.agent.status = 'running'
  const previous = registry.agent

  await switchTo(app, 'older')
  await switchTo(app, 'session-test')
  assert.deepEqual(registry.resumed, ['older'], 'the running session came back from the parked map')
  assert.equal(previous.cancels.length, 0)
  assert.deepEqual(registry.disposed, ['older'], 'returning disposes the idle session we left')
  await app.quit(0)
  assert.deepEqual(registry.disposed.sort(), ['older', 'session-test'])
})

test('a dock modal reflows after a resize instead of dropping its last rows', async () => {
  const { app, tui, terminal, screen } = await harness(120, 40, 10)
  terminal.input('/resume')
  terminal.input('\r')
  await tick(80)
  tui.renderNow(true)
  assert.match(screen(), /Resume session/)
  assert.match(screen(), /esc cancel/)

  terminal.resize(80, 24)
  tui.renderNow(true)
  const lines = tui.getScreenLines()
  assert.match(screen(), /Resume session/)
  assert.match(screen(), /esc cancel/)
  assert.match(stripTerminalSequences(lines.at(-1) ?? ''), /esc cancel/)
  for (const line of lines) assert.ok(stripTerminalSequences(line).length <= 80)
  await app.quit(0)
})

test('dock pickers cap their height so the transcript keeps the screen', async () => {
  // Half the terminal is the hard cap for a dock modal (floor 9 on short ones,
  // and the picker caps its item window at 12 even on very tall terminals).
  for (const [columns, rows, maxFrame] of [
    [80, 24, 12],
    [120, 40, 20],
    [120, 60, 20],
    [80, 16, 9],
  ] as const) {
    const { app, tui, terminal } = await harness(columns, rows, 20)
    terminal.input('/resume')
    terminal.input('\r')
    await tick(80)
    tui.renderNow(true)

    const lines = tui.getScreenLines().map((line) => stripTerminalSequences(line))
    const top = lines.findIndex((line) => line.startsWith(' Resume session'))
    const bottom = lines.findLastIndex((line) => line.includes(en['modal.resume.hint']))
    assert.ok(top >= 0 && bottom > top, `${columns}x${rows} should render the picker`)
    assert.ok(bottom - top + 1 <= maxFrame, `${columns}x${rows} modal is ${bottom - top + 1} rows`)
    assert.ok(top >= 2, `${columns}x${rows} should keep transcript rows above the picker`)
    assert.match(lines.at(-1) ?? '', new RegExp(en['modal.resume.hint'].replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')))
    await app.quit(0)
  }

  // The model picker obeys the same cap.
  for (const [columns, rows, maxFrame] of [
    [80, 24, 12],
    [120, 40, 20],
  ] as const) {
    const { app, tui, terminal } = await harness(columns, rows)
    terminal.input('/model')
    terminal.input('\r')
    await tick(80)
    tui.renderNow(true)
    const lines = tui.getScreenLines().map((line) => stripTerminalSequences(line))
    const top = lines.findIndex((line) => line.startsWith(' Model and reasoning'))
    const bottom = lines.findLastIndex((line) => line.includes(en['modal.model.hint']))
    assert.ok(top >= 0 && bottom > top, `${columns}x${rows} should render the model picker`)
    assert.ok(bottom - top + 1 <= maxFrame, `${columns}x${rows} model modal is ${bottom - top + 1} rows`)
    await app.quit(0)
  }
})

test('running /new opens the next session and parks the running turn', async () => {
  const { app, tui, terminal, registry, screen } = await harness(80, 24)
  registry.agent.status = 'running'
  const previous = registry.agent

  terminal.input('/new')
  terminal.input('\r')
  await tick(100)
  tui.renderNow(true)
  // The running session keeps its turn: /new parks it instead of cancelling,
  // and the replacement session already exists.
  assert.equal(registry.created.length, 2)
  assert.notEqual(registry.agent, previous)
  assert.equal(previous.cancels.length, 0)
  assert.doesNotMatch(screen(), /Session is running/)

  terminal.input('after new')
  terminal.input('\r')
  await tick(20)
  const message = registry.agent?.followups.at(-1)
  const text = message?.content.find((block) => block.type === 'text')
  assert.equal(text?.type === 'text' ? text.text : '', 'after new')
  await app.quit(0)
})

test('a model switch during a running turn is marked as next-request and empty rename is rejected', async () => {
  const { app, tui, terminal, registry, renamed, screen } = await harness(120, 40)
  registry.agent.status = 'running'

  terminal.input('/model')
  terminal.input('\r')
  await tick(50)
  terminal.input('\r')
  await tick(20)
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

test('quitting settles stacked approval and question modals', async () => {
  const { app, registry } = await harness(80, 24)
  const agent = registry.agent
  assert.ok(agent !== undefined)

  const question = agent.emitQuestion({
    agent: agent.asAgent(),
    questions: [{ id: 'q1', question: 'Pick a color', options: [{ label: 'Red' }] }],
  } as never)
  await tick(10)
  const approval = agent.emitApproval({
    agent: agent.asAgent(),
    toolName: 'bash',
  } as never)
  await tick(10)

  await app.quit(0)
  assert.equal(await approval, 'cancelled')
  await assert.rejects(
    question as Promise<unknown>,
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  )
})

function switchTo(app: App, id: string): Promise<void> {
  return app.switchSession(id)
}

test('a running session is parked on switch and returns without a resume', async () => {
  const { app, tui, registry, query, screen } = await harness(120, 40)
  const first = registry.agent
  assert.ok(first !== undefined)
  first.status = 'running'

  await switchTo(app, 'older')
  assert.deepEqual(first.cancels, [])
  assert.deepEqual(registry.disposed, [])

  // The parked turn keeps producing; the fake live cut mirrors the append.
  const background = userMessage('background line')
  first.emitSession(background)
  query.events.set('session-test', [background])

  await switchTo(app, 'session-test')
  tui.renderNow()
  assert.match(screen(), /background line/)
  assert.deepEqual(registry.resumed, ['older'])
  assert.deepEqual(registry.disposed, ['older'])

  await app.quit(0)
  assert.deepEqual(registry.disposed.sort(), ['older', 'session-test'])
})

test('an idle session is still disposed on switch', async () => {
  const { app, registry } = await harness(120, 40)
  await switchTo(app, 'older')
  assert.deepEqual(registry.disposed, ['session-test'])
  await app.quit(0)
})

test('/new after resuming a session in another workspace uses that workspace', async () => {
  const { app, registry, terminal, tui } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'other-ws', createdAt: 2, cwd: '/tmp/other' },
      ],
    },
  )
  const createdCwds: Array<string | undefined> = []
  const originalCreate = registry.create.bind(registry)
  registry.create = async (options?: { meta?: { cwd?: string } }) => {
    createdCwds.push(options?.meta?.cwd)
    return originalCreate()
  }
  registry.resume = async (options: { resumeSessionId: string }) => {
    const agent = new FakeAgent(String(options.resumeSessionId))
    // Real resumed sessions carry their recorded workspace in the header.
    agent.session.header.cwd = '/tmp/other'
    registry.agent = agent
    registry.resumed.push(String(options.resumeSessionId))
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        registry.disposed.push(agent.id)
      },
    }
  }

  await switchTo(app, 'other-ws')
  terminal.input('/new')
  terminal.input('\r')
  await tick(50)
  tui.renderNow(true)

  assert.equal(createdCwds.at(-1), '/tmp/other')
  await app.quit(0)
})

test('a failed workspace switch rolls back, detaches the new session and keeps the current cwd', async () => {
  const attached: string[] = []
  const detached: string[] = []
  const entity: WorkspaceEntityLike = {
    id: 'w-other',
    path: '/tmp/other',
    title: 'Other',
    sessionIds: [],
    setTitle: async () => {},
    attachSession: async (sessionId) => {
      attached.push(sessionId)
    },
    detachSession: async (sessionId) => {
      detached.push(sessionId)
    },
  }
  const workspaceRegistry: WorkspaceRegistryLike = {
    list: () => [entity],
    create: async () => entity,
    delete: async () => false,
    resolveByPath: async (path) => (path === '/tmp/other' ? entity : undefined),
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    archivedSessionIds: [],
    pinSession: async () => {},
    unpinSession: async () => {},
    pinnedSessionIds: [],
  }
  const { app, runtime, terminal, tui, screen } = await harness(
    120,
    40,
    0,
    {},
    {
      sessions: [
        { id: 'session-test', createdAt: 1, cwd: '/tmp/project' },
        { id: 'other-session', createdAt: 2, cwd: '/tmp/other' },
      ],
      workspaceRegistry,
      reclaim: async () => ({ status: 'removed' }),
    },
  )
  runtime.commit = async () => {
    throw new Error('commit failed')
  }
  terminal.input('/bg')
  terminal.input('\r')
  await tick(40)
  for (const char of 'other') terminal.input(char)
  await tick(20)
  terminal.input('\u000e') // Ctrl+N on the filtered Other workspace
  await tick(60)
  tui.renderNow(true)
  assert.equal(attached.length, 1)
  assert.deepEqual(detached, attached, 'rollback detaches the failed session from its workspace')
  assert.match(screen(), /project ·/u, 'the current workspace stays the project workspace')
  assert.doesNotMatch(screen(), /Other ·/u)
  terminal.input('x')
  await tick(30)
  await app.quit(0)
})

test('startup shortcuts do not clear pre-input or quit before the session is ready', async () => {
  const { app, tui, terminal, registry, screen } = await harness(120, 40, 0, {}, { mountOnly: true })
  tui.renderNow(true)

  terminal.input('draft text')
  terminal.input('\u0003') // Ctrl+C must not clear the draft during startup
  terminal.input('\u0004') // Ctrl+D must not quit during startup
  terminal.input('\u0014') // Ctrl+T must not persist settings before ready
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /draft text/u)

  await app.begin()
  tui.renderNow(true)
  terminal.input('\r')
  await tick(30)
  assert.equal(registry.agent?.followups.length, 1)
  assert.match(JSON.stringify(registry.agent?.followups[0]), /draft text/u)
  await app.quit(0)
})

test('pre-input is preserved and not sent while begin is still opening the session', async () => {
  const { app, tui, terminal, registry, screen } = await harness(120, 40, 0, {}, { mountOnly: true })
  let entered: (() => void) | undefined
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve
  })
  let release: (() => void) | undefined
  const originalCreate = registry.create.bind(registry)
  registry.create = async () => {
    entered?.()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return originalCreate()
  }
  const beginning = app.begin()
  await enteredPromise
  terminal.input('during begin')
  terminal.input('\r')
  await tick(20)
  tui.renderNow(true)
  assert.match(screen(), /during begin/u)

  release?.()
  await beginning
  tui.renderNow(true)
  terminal.input('\r')
  await tick(30)
  assert.equal(registry.agent?.followups.length, 1)
  assert.match(JSON.stringify(registry.agent?.followups[0]), /during begin/u)
  await app.quit(0)
})

test('pre-input is preserved and not sent while a /new switch is in flight', async () => {
  const { app, tui, terminal, registry, screen } = await harness(120, 40)
  const firstAgent = registry.agent
  let entered: (() => void) | undefined
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve
  })
  let release: (() => void) | undefined
  const originalCreate = registry.create.bind(registry)
  registry.create = async () => {
    entered?.()
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return originalCreate()
  }
  terminal.input('/new')
  terminal.input('\r')
  await enteredPromise
  await tick(10)
  terminal.input('during switch')
  terminal.input('\r')
  await tick(20)
  assert.equal(registry.created.length, 1, 'no second session is created while the switch is pending')
  tui.renderNow(true)
  assert.match(screen(), /during switch/u)

  release?.()
  await tick(60)
  tui.renderNow(true)
  assert.equal(registry.created.length, 2)
  assert.equal(firstAgent?.followups.length ?? 0, 0, 'the old session receives nothing')
  terminal.input('\r')
  await tick(30)
  const nextAgent = registry.agent
  assert.equal(nextAgent?.followups.length, 1)
  assert.match(JSON.stringify(nextAgent?.followups[0]), /during switch/u)
  await app.quit(0)
})
