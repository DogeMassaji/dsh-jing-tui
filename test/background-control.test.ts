import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import type { BackgroundData, BackgroundTab, SubagentSummary } from '../src/adapters/dsh/background.js'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import type {
  JobEventLike,
  JobLike,
  JobsLike,
  SubagentDescendantLike,
  SubagentsLike,
} from '../src/core/ports/services.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { en } from '../src/i18n/en.js'
import { I18n, type MessageKey } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import {
  type BackgroundJobActions,
  BackgroundModal,
  type BackgroundSubagentActions,
} from '../src/app/background-modal.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { event, toolResult } from './fixtures/events.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function settle(): Promise<void> {
  for (let step = 0; step < 8; step += 1) await tick()
}

// ---- modal harness ---------------------------------------------------------

interface JobModalHarness {
  modal: BackgroundModal
  calls: BackgroundTab[]
  signals: Array<AbortSignal | undefined>
  jobActions: Array<{ kind: 'kill' | 'killAll'; ids: string[] }>
  notices: MessageKey[]
  color: boolean
}

function jobsData(items: ReadonlyArray<{ id: string; label?: string; status: string }>): BackgroundData {
  return {
    kind: 'jobs',
    items: items.map((item) => ({
      id: item.id,
      label: item.label ?? item.id,
      status: item.status,
    })),
  }
}

function jobModalHarness(
  options: {
    data?: BackgroundData
    load?: (tab: BackgroundTab, signal?: AbortSignal) => Promise<BackgroundData>
    jobActions?: BackgroundJobActions | null
    color?: boolean
    maxRows?: () => number
    maxVisible?: number
  } = {},
): JobModalHarness {
  const calls: BackgroundTab[] = []
  const signals: Array<AbortSignal | undefined> = []
  const actionCalls: Array<{ kind: 'kill' | 'killAll'; ids: string[] }> = []
  const notices: MessageKey[] = []
  const data =
    options.data ??
    jobsData([
      { id: 'j1', status: 'running' },
      { id: 'j2', status: 'completed' },
    ])
  const defaultActions: BackgroundJobActions = {
    killJob: (row) => {
      actionCalls.push({ kind: 'kill', ids: [row.id] })
      return true
    },
    killAllJobs: (rows) => {
      actionCalls.push({ kind: 'killAll', ids: rows.map((row) => row.id) })
      return true
    },
  }
  const jobActions = options.jobActions === null ? undefined : (options.jobActions ?? defaultActions)
  const harness: JobModalHarness = {
    modal: undefined as never,
    calls,
    signals,
    jobActions: actionCalls,
    notices,
    color: options.color !== false,
  }
  harness.modal = new BackgroundModal({
    tab: 'jobs',
    i18n,
    theme: options.color === false ? createTheme('256color', false) : theme,
    now: () => 3_000,
    ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
    ...(options.maxVisible === undefined ? {} : { maxVisible: options.maxVisible }),
    load: async (tab, signal) => {
      calls.push(tab)
      signals.push(signal)
      if (options.load !== undefined) return options.load(tab, signal)
      return tab === 'jobs' ? data : { kind: 'subagents', items: [] }
    },
    notify: (key) => {
      notices.push(key)
    },
    ...(jobActions === undefined ? {} : { jobActions }),
    onCancel: () => {},
  })
  return harness
}

function modalScreen(modal: BackgroundModal, width = 120): string {
  return stripTerminalSequences(modal.render(width).join('\n'))
}

function selectedLine(modal: BackgroundModal, width = 120): string | undefined {
  return modalScreen(modal, width)
    .split('\n')
    .find((line) => line.includes('❯'))
}

// ---- subagent modal harness ------------------------------------------------

interface SubagentModalHarness {
  modal: BackgroundModal
  calls: BackgroundTab[]
  signals: Array<AbortSignal | undefined>
  subagentActions: Array<{ kind: 'kill' | 'killAll'; ids: string[] }>
  opened: Array<{ id: string; rows: string[] }>
  notices: MessageKey[]
  color: boolean
}

function child(
  id: string,
  activity: 'running' | 'inactive' | undefined,
  extra: Partial<SubagentSummary> = {},
): SubagentSummary {
  return {
    kind: 'child',
    id,
    path: id,
    mode: 'continuable',
    ...(activity === undefined ? {} : { activity }),
    ...extra,
  }
}

function diagnostic(id: string): SubagentSummary {
  return { kind: 'diagnostic', id, reason: 'corrupt' }
}

function subagentsData(items: readonly SubagentSummary[]): BackgroundData {
  return { kind: 'subagents', items }
}

function subagentModalHarness(
  options: {
    data?: BackgroundData
    load?: (tab: BackgroundTab, signal?: AbortSignal) => Promise<BackgroundData>
    subagentActions?: BackgroundSubagentActions | null
    withOpen?: boolean
    color?: boolean
    maxRows?: () => number
    maxVisible?: number
  } = {},
): SubagentModalHarness {
  const calls: BackgroundTab[] = []
  const signals: Array<AbortSignal | undefined> = []
  const actionCalls: Array<{ kind: 'kill' | 'killAll'; ids: string[] }> = []
  const opened: Array<{ id: string; rows: string[] }> = []
  const notices: MessageKey[] = []
  const data =
    options.data ?? subagentsData([child('c1', 'running'), child('c2', 'inactive', { outcome: 'completed' })])
  const defaultActions: BackgroundSubagentActions = {
    killSubagent: (row) => {
      actionCalls.push({ kind: 'kill', ids: [row.id] })
      return true
    },
    killAllSubagents: (rows) => {
      actionCalls.push({ kind: 'killAll', ids: rows.map((row) => row.id) })
      return true
    },
  }
  const subagentActions = options.subagentActions === null ? undefined : (options.subagentActions ?? defaultActions)
  const harness: SubagentModalHarness = {
    modal: undefined as never,
    calls,
    signals,
    subagentActions: actionCalls,
    opened,
    notices,
    color: options.color !== false,
  }
  harness.modal = new BackgroundModal({
    tab: 'subagents',
    i18n,
    theme: options.color === false ? createTheme('256color', false) : theme,
    now: () => 3_000,
    ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
    ...(options.maxVisible === undefined ? {} : { maxVisible: options.maxVisible }),
    load: async (tab, signal) => {
      calls.push(tab)
      signals.push(signal)
      if (options.load !== undefined) return options.load(tab, signal)
      return tab === 'subagents' ? data : { kind: 'jobs', items: [] }
    },
    notify: (key) => {
      notices.push(key)
    },
    ...(subagentActions === undefined ? {} : { subagentActions }),
    ...(options.withOpen === true
      ? {
          subagentOpenActions: {
            openSubagent: (row, rows) => {
              opened.push({ id: row.id, rows: rows.map((item) => item.id) })
            },
          },
        }
      : {}),
    onCancel: () => {},
  })
  return harness
}

// ---- App harness -----------------------------------------------------------

class FakeRegistry implements AgentRegistryLike {
  agent: FakeAgent | undefined

  async create(options?: { sessionId?: unknown }): Promise<AgentHandle> {
    const id = options?.sessionId === undefined ? 'session-test' : String(options.sessionId)
    const agent = new FakeAgent(id)
    this.agent = agent
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(options?: { resumeSessionId?: unknown }): Promise<AgentHandle> {
    return this.create(options?.resumeSessionId === undefined ? undefined : { sessionId: options.resumeSessionId })
  }

  get(id?: unknown): Agent | undefined {
    if (this.agent === undefined) return undefined
    if (id !== undefined && String(this.agent.id) !== String(id)) return undefined
    return this.agent.asAgent()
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
    readSession: async () => {
      throw new Error('unused')
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
}

interface FakeJobs extends JobsLike {
  items: JobLike[]
  listCalls: Array<string | undefined>
  killCalls: unknown[][]
  killImpl: (id: string, caller?: string, reason?: string) => unknown
  emit(owner: string, type: string): void
}

function fakeJobs(withKill = true): FakeJobs {
  const listeners = new Map<string, Set<(event: JobEventLike) => void>>()
  const service: FakeJobs = {
    items: [],
    listCalls: [],
    killCalls: [],
    killImpl: () => 'requested',
    list: (caller) => {
      service.listCalls.push(caller)
      return service.items
    },
    events: {
      subscribe: (filter, listener) => {
        const set = listeners.get(filter.owner) ?? new Set()
        set.add(listener)
        listeners.set(filter.owner, set)
        return () => set.delete(listener)
      },
    },
    emit: (owner, type) => {
      for (const listener of [...(listeners.get(owner) ?? [])]) listener({ type })
    },
    ...(withKill
      ? {
          kill: (...args: unknown[]) => {
            service.killCalls.push(args)
            return service.killImpl(String(args[0]), args[1] as string | undefined, args[2] as string | undefined)
          },
        }
      : {}),
  }
  return service
}

interface FakeSubagents extends SubagentsLike {
  rows: SubagentDescendantLike[]
  listCalls: string[]
  interruptCalls: unknown[][]
  interruptImpl: (id: string, authority: { readonly kind: 'user' }) => void
  drained: string[][]
}

function fakeSubagents(withInterrupt = true): FakeSubagents {
  const service: FakeSubagents = {
    rows: [],
    listCalls: [],
    interruptCalls: [],
    interruptImpl: () => {},
    drained: [],
    listDescendants: async (root) => {
      service.listCalls.push(root)
      return service.rows
    },
    drainDescendants: async (parents) => {
      service.drained.push(parents.map((parent) => String(parent.id)))
    },
    ...(withInterrupt
      ? {
          interrupt: (...args: unknown[]) => {
            service.interruptCalls.push(args)
            service.interruptImpl(String(args[0]), args[1] as { readonly kind: 'user' })
          },
        }
      : {}),
  }
  return service
}

function makeJobsApp(options: { jobs?: JobsLike; subagents?: SubagentsLike; columns?: number; rows?: number } = {}): {
  app: App
  tui: TuiAltScreen
  terminal: FakeTerminal
  registry: FakeRegistry
  runtime: DshRuntime
} {
  const terminal = new FakeTerminal()
  terminal.columns = options.columns ?? 120
  terminal.rows = options.rows ?? 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new FakeRegistry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    sessionStatus: new SessionStatusStore(),
    ...(options.jobs === undefined ? {} : { jobs: options.jobs }),
    ...(options.subagents === undefined ? {} : { subagents: options.subagents }),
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
  return { app, tui, terminal, registry, runtime }
}

async function startLive(terminal: FakeTerminal, registry: FakeRegistry): Promise<FakeAgent> {
  terminal.input('seed')
  terminal.input('\r')
  for (let step = 0; step < 4; step += 1) await tick()
  const agent = registry.agent
  assert.ok(agent !== undefined)
  agent.followups.length = 0
  return agent
}

function appScreen(tui: TuiAltScreen): string {
  tui.renderNow(true)
  return stripTerminalSequences(tui.getScreenLines().join('\n'))
}

function assertFits(tui: TuiAltScreen, columns: number): void {
  for (const line of tui.getScreenLines()) {
    assert.ok(
      visibleWidth(stripTerminalSequences(line)) <= columns,
      `line exceeds ${columns} columns: ${stripTerminalSequences(line)}`,
    )
  }
}

function assertModalHeight(tui: TuiAltScreen, rows: number): void {
  const lines = tui.getScreenLines().map((line) => stripTerminalSequences(line))
  const rule = lines.findLastIndex((line) => /^─+$/u.test(line.trim()))
  assert.ok(rule >= 0, 'the dock modal is visible')
  assert.ok(
    lines.length - rule <= Math.floor(rows / 2),
    `modal height ${lines.length - rule} exceeds half of ${rows} rows`,
  )
}

async function openJobs(terminal: FakeTerminal): Promise<void> {
  terminal.input('/jobs')
  terminal.input('\r')
  await settle()
}

async function openSubagents(terminal: FakeTerminal): Promise<void> {
  terminal.input('/subagents')
  terminal.input('\r')
  await settle()
}

// ---- T1 modal tests --------------------------------------------------------

test('jobs modal k stops only live selected rows and notifies non-live ones', async () => {
  const h = jobModalHarness({
    data: jobsData([
      { id: 'j-run', label: 'run', status: 'running' },
      { id: 'j-stop', label: 'stop', status: 'stopping' },
      { id: 'j-done', label: 'done', status: 'completed' },
      { id: 'j-fail', label: 'fail', status: 'failed' },
      { id: 'j-kill', label: 'kill', status: 'killed' },
      { id: 'j-int', label: 'int', status: 'interrupted' },
    ]),
  })
  await tick()
  assert.match(selectedLine(h.modal) ?? '', /j-run/u)

  h.modal.handleInput('\u000b') // the old Ctrl+K binding is inert
  await settle()
  assert.deepEqual(h.jobActions, [])
  assert.equal(h.calls.length, 1)

  h.modal.handleInput('k') // k
  await settle()
  assert.deepEqual(h.jobActions, [{ kind: 'kill', ids: ['j-run'] }])
  assert.equal(h.calls.length, 2, 'the jobs tab reloads after the request')

  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('k')
  await settle()
  assert.deepEqual(h.jobActions.at(-1), { kind: 'kill', ids: ['j-stop'] })
  assert.equal(h.calls.length, 3)

  for (const id of ['j-done', 'j-fail', 'j-kill', 'j-int']) {
    h.modal.handleInput('\u001b[B')
    assert.match(selectedLine(h.modal) ?? '', new RegExp(id, 'u'))
    h.modal.handleInput('k')
    await settle()
  }
  assert.equal(h.jobActions.length, 2, 'non-live rows never reach the service')
  assert.equal(h.calls.length, 3, 'non-live no-ops do not reload')
  assert.equal(h.notices.length, 4)
  for (const key of h.notices) {
    assert.equal(i18n.t(key), 'Only running jobs can be stopped.')
  }
})

test('jobs modal Ctrl+X kills every live row in loaded order without a search filter', async () => {
  const h = jobModalHarness({
    data: jobsData([
      { id: 'j1', label: 'alpha', status: 'running' },
      { id: 'j2', label: 'beta', status: 'completed' },
      { id: 'j3', label: 'gamma', status: 'running' },
      { id: 'j4', label: 'delta', status: 'stopping' },
      { id: 'j5', label: 'omega', status: 'failed' },
    ]),
  })
  await tick()
  h.modal.handleInput('\u0018') // Ctrl+X
  await settle()
  assert.deepEqual(h.jobActions, [{ kind: 'killAll', ids: ['j1', 'j3', 'j4'] }])
  assert.equal(h.calls.length, 2)
})

test('jobs modal full kill an empty roster only notifies and false callbacks do not reload', async () => {
  const empty = jobModalHarness({
    data: jobsData([
      { id: 'j1', status: 'completed' },
      { id: 'j2', status: 'failed' },
    ]),
  })
  await tick()
  empty.modal.handleInput('\u0018')
  await settle()
  assert.deepEqual(empty.jobActions, [])
  assert.equal(empty.calls.length, 1, 'an empty full kill does not reload')
  assert.equal(empty.notices.length, 1)
  assert.equal(i18n.t(empty.notices[0] ?? 'notice.attempt'), 'No running jobs to stop.')

  const cancelled = jobModalHarness({
    data: jobsData([{ id: 'j1', status: 'running' }]),
    jobActions: {
      killJob: () => false,
      killAllJobs: () => false,
    },
  })
  await tick()
  cancelled.modal.handleInput('k')
  cancelled.modal.handleInput('\u0018')
  await settle()
  assert.equal(cancelled.calls.length, 1, 'cancelled actions never trigger a reload')
})

test('jobs modal hides kill keys and explains the read-only degradation without actions', async () => {
  const h = jobModalHarness({
    data: { kind: 'unavailable', reason: 'service' },
    jobActions: null,
  })
  await tick()
  const text = modalScreen(h.modal, 120)
  assert.match(text, /The background job service is not available\./u)
  assert.match(text, /Read-only · job stop unavailable/u)
  assert.match(text, /tab\/shift\+tab switch/u)
  assert.doesNotMatch(text, /type to filter/u)
  assert.doesNotMatch(text, /Search this view/u)
  assert.match(text, /esc close/u)
  assert.doesNotMatch(text, / k kill/u)
  assert.doesNotMatch(text, /ctrl\+x/u)
  h.modal.handleInput('k')
  h.modal.handleInput('\u0018')
  await settle()
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.notices, [])
})

test('jobs hints fit 80 and 120 columns and stay ANSI-free without color', async () => {
  const h = jobModalHarness({
    data: jobsData([{ id: 'j1', label: 'alpha', status: 'running' }]),
  })
  await tick()
  for (const width of [80, 120]) {
    const text = modalScreen(h.modal, width)
    assert.match(text, /tab\/shift\+tab switch/u, `shared keys at ${width}`)
    assert.doesNotMatch(text, /type to filter/u, `no filter key at ${width}`)
    assert.doesNotMatch(text, /Search this view/u, `no search box at ${width}`)
    assert.match(text, / k kill/u, `single kill key at ${width}`)
    assert.match(text, /ctrl\+x kill all/u, `kill-all key at ${width}`)
    assert.match(text, /esc close/u, `close key at ${width}`)
    for (const line of h.modal.render(width)) {
      assert.ok(
        visibleWidth(stripTerminalSequences(line)) <= width,
        `line exceeds ${width}: ${stripTerminalSequences(line)}`,
      )
    }
  }

  for (const jobActions of [undefined, null] as const) {
    const colorless = jobModalHarness({
      data: jobsData([{ id: 'j1', label: 'alpha', status: 'running' }]),
      color: false,
      ...(jobActions === undefined ? {} : { jobActions }),
    })
    assert.equal(colorless.color, false)
    await tick()
    for (const width of [80, 120]) {
      const lines = colorless.modal.render(width)
      const hintStart = lines.findIndex((line) => line.includes('tab/shift+tab switch'))
      assert.ok(hintStart >= 0, `hint visible at ${width}`)
      for (const line of lines.slice(hintStart)) {
        assert.ok(!line.includes('\u001b'), `ANSI leaked at ${width}: ${JSON.stringify(line)}`)
      }
    }
  }
})

test('jobs refresh keeps the cursor on the killed job and stale refresh responses are ignored', async () => {
  let reorderLoads = 0
  const h = jobModalHarness({
    load: async () => {
      reorderLoads += 1
      if (reorderLoads === 1) {
        return jobsData([
          { id: 'j1', label: 'one', status: 'running' },
          { id: 'j2', label: 'two', status: 'running' },
          { id: 'j3', label: 'three', status: 'running' },
        ])
      }
      if (reorderLoads === 2) {
        return jobsData([
          { id: 'j3', label: 'three', status: 'running' },
          { id: 'j2', label: 'two', status: 'stopping' },
          { id: 'j1', label: 'one', status: 'running' },
        ])
      }
      return { kind: 'subagents', items: [] }
    },
    data: jobsData([{ id: 'j1', status: 'running' }]),
  })
  await tick()
  h.modal.handleInput('\u001b[B')
  assert.match(selectedLine(h.modal) ?? '', /j2/u)
  h.modal.handleInput('k')
  await settle()
  assert.equal(h.calls.length, 2)
  const kept = selectedLine(h.modal) ?? ''
  assert.match(kept, /j2/u, 'the cursor follows the job id across the reload')
  assert.match(kept, /stopping/u, 'the refreshed status is rendered')

  let releaseStale: ((data: BackgroundData) => void) | undefined
  let loads = 0
  const stale = jobModalHarness({
    load: async () => {
      loads += 1
      if (loads === 1) {
        return jobsData([
          { id: 'j1', label: 'one', status: 'running' },
          { id: 'j2', label: 'two', status: 'running' },
        ])
      }
      if (loads === 2) {
        return new Promise<BackgroundData>((resolve) => {
          releaseStale = resolve
        })
      }
      return jobsData([{ id: 'j2', label: 'fresh', status: 'completed' }])
    },
  })
  await tick()
  stale.modal.handleInput('k')
  await tick()
  await tick()
  assert.equal(stale.calls.length, 2, 'the first action reload is in flight')

  stale.modal.handleInput('k')
  await settle()
  assert.equal(stale.calls.length, 3, 'the second action supersedes the first reload')
  assert.equal(stale.signals[1]?.aborted, true, 'the stale reload is aborted')
  releaseStale?.(jobsData([{ id: 'j-stale', label: 'stale', status: 'running' }]))
  await settle()
  const text = modalScreen(stale.modal)
  assert.match(text, /j2\s+·\s+completed\s+·\s+fresh/u)
  assert.doesNotMatch(text, /j-stale/u, 'the old response cannot overwrite the new list')
})

// ---- T1 App end-to-end tests ----------------------------------------------

test('App jobs k calls kill once with the current session id and keeps the cursor', async () => {
  const jobs = fakeJobs()
  const { app, tui, terminal, registry } = makeJobsApp({ jobs })
  await app.start()
  const agent = await startLive(terminal, registry)
  const sessionId = String(agent.id)
  jobs.items = [
    { id: 'j1', label: 'alpha', status: 'running', owner: sessionId },
    { id: 'j2', label: 'beta', status: 'running', owner: sessionId },
  ]
  jobs.killImpl = (id) => {
    const row = jobs.items.find((item) => item.id === id)
    if (row !== undefined)
      jobs.items = jobs.items.map((item) => (item.id === id ? { ...item, status: 'stopping' } : item))
    return 'requested'
  }
  await openJobs(terminal)
  tui.renderNow(true)
  assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /j1\s+·\s+running\s+·\s+alpha/u)

  terminal.input('\u001b[B')
  terminal.input('k')
  await settle()
  tui.renderNow(true)
  const text = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(text, /❯\s+●\s+j2\s+·\s+stopping\s+·\s+beta/u)
  assert.equal(jobs.killCalls.length, 1)
  assert.deepEqual(jobs.killCalls[0], ['j2', sessionId], 'kill gets the caller and no custom reason')
  assert.equal(jobs.listCalls.length >= 2, true, 'the roster is re-read after the kill request')
  await app.quit(0)
})

test('App jobs rejects non-live single kill and empty full kill with notices only', async () => {
  const jobs = fakeJobs()
  const first = makeJobsApp({ jobs })
  await first.app.start()
  await startLive(first.terminal, first.registry)
  jobs.items = [
    { id: 'j-run', label: 'run', status: 'running' },
    { id: 'j-done', label: 'done', status: 'completed' },
  ]
  await openJobs(first.terminal)
  first.terminal.input('\u001b[B')
  first.terminal.input('k')
  await settle()
  assert.deepEqual(jobs.killCalls, [])
  first.terminal.input('\u001b')
  await settle()
  assert.match(appScreen(first.tui), /Only running jobs can be stopped\./u)
  await first.app.quit(0)

  const emptyJobs = fakeJobs()
  const second = makeJobsApp({ jobs: emptyJobs })
  await second.app.start()
  await startLive(second.terminal, second.registry)
  emptyJobs.items = [
    { id: 'j-done', label: 'done', status: 'completed' },
    { id: 'j-fail', label: 'bad', status: 'failed' },
  ]
  await openJobs(second.terminal)
  const listCallsBefore = emptyJobs.listCalls.length
  second.terminal.input('\u0018')
  await settle()
  assert.doesNotMatch(appScreen(second.tui), /Stop all background jobs\?/u)
  assert.equal(emptyJobs.killCalls.length, 0)
  assert.equal(emptyJobs.listCalls.length, listCallsBefore, 'no refresh without a request')
  second.terminal.input('\u001b')
  await settle()
  assert.match(appScreen(second.tui), /No running jobs to stop\./u)
  await second.app.quit(0)
})

test('App jobs Ctrl+X confirms, cancels without calls, then kills all live rows in order', async () => {
  const jobs = fakeJobs()
  const { app, tui, terminal, registry } = makeJobsApp({ jobs })
  await app.start()
  const agent = await startLive(terminal, registry)
  const sessionId = String(agent.id)
  jobs.items = [
    { id: 'bash-fg', label: 'echo hi', status: 'running', owner: sessionId },
    { id: 'j1', label: 'alpha', status: 'running', owner: sessionId },
    { id: 'j2', label: 'beta', status: 'running', owner: sessionId },
    { id: 'j3', label: 'gamma', status: 'stopping' },
    { id: 'j4', label: 'done', status: 'completed', owner: sessionId },
    { id: 'j5', label: 'bad', status: 'failed' },
  ]
  agent.emitSession(
    event('job/registered', {
      jobId: 'bash-fg',
      owner: sessionId,
      kind: 'bash',
      label: 'echo hi',
      startedAt: 100,
      toolCall: { callId: 'call-fg', rootCallId: 'call-fg' },
    }),
  )
  agent.emitSession(toolResult('call-fg', 'hi'))
  await settle()

  await openJobs(terminal)
  tui.renderNow(true)
  const initial = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(initial, /j1\s+·\s+running\s+·\s+alpha/u)
  assert.match(initial, /j3\s+·\s+stopping\s+·\s+gamma/u)
  assert.match(initial, /j5\s+·\s+failed\s+·\s+bad/u)
  assert.doesNotMatch(initial, /bash-fg/u, 'foreground bash stays out of the roster')

  jobs.killImpl = (id) => {
    if (id === 'j2') throw new Error('boom')
    if (id === 'j1') {
      jobs.items = jobs.items.map((item) => (item.id === id ? { ...item, status: 'stopping' } : item))
      return 'requested'
    }
    if (id === 'j3') return 'already-finished'
    return 'requested'
  }
  const listCallsBeforeConfirm = jobs.listCalls.length
  terminal.input('\u0018')
  await settle()
  tui.renderNow(true)
  const confirmText = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(confirmText, /Stop all background jobs\?/u)
  assert.match(confirmText, /Stops all running jobs in this tab\./u)
  assert.match(confirmText, /Cancel/u)
  assert.match(confirmText, /Confirm/u)
  assert.equal(jobs.killCalls.length, 0)

  terminal.input('\u001b')
  await settle()
  assert.equal(jobs.killCalls.length, 0, 'cancelling the confirmation sends no kill')
  assert.equal(jobs.listCalls.length, listCallsBeforeConfirm, 'cancelling the confirmation does not reload')
  tui.renderNow(true)
  assert.doesNotMatch(stripTerminalSequences(tui.getScreenLines().join('\n')), /Stop all background jobs\?/u)

  terminal.input('\u0018')
  await settle()
  terminal.input('\u001b[B')
  terminal.input('\r')
  await settle()
  assert.deepEqual(
    jobs.killCalls,
    [
      ['j1', sessionId],
      ['j2', sessionId],
      ['j3', sessionId],
    ],
    'every live visible job is stopped once, in list order, without foreground rows',
  )
  assert.equal(jobs.listCalls.length > listCallsBeforeConfirm, true, 'the jobs tab reloads afterwards')

  terminal.input('\u001b')
  await settle()
  const finalScreen = appScreen(tui)
  assert.match(finalScreen, /Stopped 2 of 3 background jobs \(1 failed\)\./u)
  assert.doesNotMatch(finalScreen, /Could not stop job/u, 'batch failures only produce one summary notice')
  await app.quit(0)
})

test('App jobs degrades when the kill control surface is missing or disappears at call time', async () => {
  const noKill = fakeJobs(false)
  const first = makeJobsApp({ jobs: noKill })
  await first.app.start()
  await startLive(first.terminal, first.registry)
  noKill.items = [{ id: 'j1', label: 'alpha', status: 'running' }]
  await openJobs(first.terminal)
  const degraded = appScreen(first.tui)
  assert.match(degraded, /Read-only · job stop unavailable/u)
  assert.match(degraded, /tab\/shift\+tab switch/u)
  assert.doesNotMatch(degraded, / k kill/u)
  assert.doesNotMatch(degraded, /ctrl\+x kill all/u)
  const listCalls = noKill.listCalls.length
  first.terminal.input('k')
  first.terminal.input('\u0018')
  await settle()
  assert.doesNotMatch(appScreen(first.tui), /Stop all background jobs\?/u)
  assert.equal(noKill.listCalls.length, listCalls, 'missing control keys never fake a reload')
  await first.app.quit(0)

  const noService = makeJobsApp()
  await noService.app.start()
  await startLive(noService.terminal, noService.registry)
  await openJobs(noService.terminal)
  const missing = appScreen(noService.tui)
  assert.match(missing, /The background job service is not available\./u)
  assert.match(missing, /Read-only · job stop unavailable/u)
  assert.doesNotMatch(missing, / k kill/u)
  noService.terminal.input('k')
  noService.terminal.input('\u0018')
  await settle()
  assert.doesNotMatch(appScreen(noService.tui), /Stop all background jobs\?/u)
  await noService.app.quit(0)

  const disappearing = fakeJobs()
  const third = makeJobsApp({ jobs: disappearing })
  await third.app.start()
  await startLive(third.terminal, third.registry)
  disappearing.items = [{ id: 'j1', label: 'alpha', status: 'running' }]
  await openJobs(third.terminal)
  assert.match(appScreen(third.tui), / k kill/u)
  delete (disappearing as unknown as { kill?: unknown }).kill
  const callsBefore = disappearing.listCalls.length
  third.terminal.input('k')
  await settle()
  assert.equal(disappearing.killCalls.length, 0)
  assert.equal(disappearing.listCalls.length, callsBefore, 'a degraded action does not reload')
  third.terminal.input('\u0018')
  await settle()
  assert.doesNotMatch(appScreen(third.tui), /Stop all background jobs\?/u)
  assert.equal(disappearing.killCalls.length, 0)
  third.terminal.input('\u001b')
  await settle()
  assert.match(appScreen(third.tui), /Stopping background jobs is unavailable in this profile\./u)
  await third.app.quit(0)
})

test('App jobs shows kill hints and fits the dock at 80x24 and 120x40', async () => {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    const jobs = fakeJobs()
    const { app, tui, terminal, registry } = makeJobsApp({ jobs, columns, rows })
    await app.start()
    await startLive(terminal, registry)
    jobs.items = [
      { id: 'j1', label: 'alpha', status: 'running', owner: 'session-test' },
      { id: 'j2', label: 'beta', status: 'completed', owner: 'session-test' },
    ]
    await openJobs(terminal)
    tui.renderNow(true)
    const text = stripTerminalSequences(tui.getScreenLines().join('\n'))
    assert.match(text, /tab\/shift\+tab switch/u, `${columns}x${rows} shared hints`)
    assert.match(text, / k kill/u, `${columns}x${rows} single kill hint`)
    assert.match(text, /ctrl\+x kill all/u, `${columns}x${rows} kill-all hint`)
    assert.match(text, /esc close/u, `${columns}x${rows} close hint`)
    assertFits(tui, columns)
    assertModalHeight(tui, rows)

    terminal.input('\u0018')
    await settle()
    tui.renderNow(true)
    assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /Stop all background jobs\?/u)
    assertFits(tui, columns)
    assertModalHeight(tui, rows)
    terminal.input('\u001b')
    await settle()
    await app.quit(0)
  }
})

// ---- T2 modal tests --------------------------------------------------------

test('subagents modal k interrupts only running children and notifies inactive or diagnostic rows', async () => {
  const h = subagentModalHarness({
    data: subagentsData([
      child('c-run', 'running'),
      child('c-idle', 'inactive', { outcome: 'completed' }),
      diagnostic('d-bad'),
      child('c-unknown', undefined),
    ]),
  })
  await tick()
  assert.match(selectedLine(h.modal) ?? '', /c-run/u)

  h.modal.handleInput('\u000b') // the old Ctrl+K binding is inert
  await settle()
  assert.deepEqual(h.subagentActions, [])
  assert.equal(h.calls.length, 1)

  h.modal.handleInput('k')
  await settle()
  assert.deepEqual(h.subagentActions, [{ kind: 'kill', ids: ['c-run'] }])
  assert.equal(h.calls.length, 2, 'the subagents tab reloads after the interrupt request')

  for (const id of ['c-idle', 'd-bad', 'c-unknown']) {
    h.modal.handleInput('\u001b[B')
    assert.match(selectedLine(h.modal) ?? '', new RegExp(id, 'u'))
    h.modal.handleInput('k')
    await settle()
  }
  assert.equal(h.subagentActions.length, 1, 'inactive, diagnostic and unknown rows are never sent')
  assert.equal(h.calls.length, 2, 'no-op rows do not trigger a reload')
  assert.equal(h.notices.length, 3)
  for (const key of h.notices) {
    assert.equal(i18n.t(key), 'Only running subagents can be stopped.')
  }
})

test('subagents modal Ctrl+X interrupts all running children in loaded order', async () => {
  const h = subagentModalHarness({
    data: subagentsData([
      child('c1', 'running'),
      child('c2', 'inactive', { outcome: 'failed' }),
      diagnostic('d1'),
      child('c3', 'running'),
    ]),
  })
  await tick()
  h.modal.handleInput('\u0018')
  await settle()
  assert.deepEqual(h.subagentActions, [{ kind: 'killAll', ids: ['c1', 'c3'] }])
  assert.equal(h.calls.length, 2)
})

test('subagents modal full kill handles empty rosters and cancelled callbacks without reloading', async () => {
  const empty = subagentModalHarness({
    data: subagentsData([child('c-idle', 'inactive', { outcome: 'completed' }), diagnostic('d-bad')]),
  })
  await tick()
  empty.modal.handleInput('\u0018')
  await settle()
  assert.deepEqual(empty.subagentActions, [])
  assert.equal(empty.calls.length, 1)
  assert.equal(empty.notices.length, 1)
  assert.equal(i18n.t(empty.notices[0] ?? 'notice.attempt'), 'No running subagents to stop.')

  const cancelled = subagentModalHarness({
    data: subagentsData([child('c1', 'running')]),
    subagentActions: {
      killSubagent: () => false,
      killAllSubagents: () => false,
    },
  })
  await tick()
  cancelled.modal.handleInput('k')
  cancelled.modal.handleInput('\u0018')
  await settle()
  assert.equal(cancelled.calls.length, 1, 'cancelled callbacks never trigger a reload')
})

test('subagents modal hides kill keys and explains the read-only degradation without actions', async () => {
  const h = subagentModalHarness({
    data: subagentsData([child('c1', 'running')]),
    subagentActions: null,
  })
  await tick()
  const text = modalScreen(h.modal, 120)
  assert.match(text, /c1\s+·\s+continuable\s+·\s+running/u)
  assert.match(text, /Read-only · subagent stop unavailable/u)
  assert.match(text, /tab\/shift\+tab switch/u)
  assert.doesNotMatch(text, /type to filter/u)
  assert.doesNotMatch(text, /Search this view/u)
  assert.match(text, /esc close/u)
  assert.doesNotMatch(text, / k kill/u)
  assert.doesNotMatch(text, /ctrl\+x/u)
  h.modal.handleInput('k')
  h.modal.handleInput('\u0018')
  await settle()
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.notices, [])
})

test('subagent hints fit 80 and 120 columns and stay ANSI-free without color', async () => {
  const h = subagentModalHarness({
    data: subagentsData([child('c1', 'running')]),
  })
  await tick()
  for (const width of [80, 120]) {
    const text = modalScreen(h.modal, width)
    assert.match(text, /tab\/shift\+tab switch/u, `shared keys at ${width}`)
    assert.doesNotMatch(text, /type to filter/u, `no filter key at ${width}`)
    assert.doesNotMatch(text, /Search this view/u, `no search box at ${width}`)
    assert.match(text, / k kill/u, `single kill key at ${width}`)
    assert.match(text, /ctrl\+x kill all/u, `kill-all key at ${width}`)
    assert.match(text, /esc close/u, `close key at ${width}`)
    for (const line of h.modal.render(width)) {
      assert.ok(
        visibleWidth(stripTerminalSequences(line)) <= width,
        `line exceeds ${width}: ${stripTerminalSequences(line)}`,
      )
    }
  }

  for (const subagentActions of [undefined, null] as const) {
    const colorless = subagentModalHarness({
      data: subagentsData([child('c1', 'running')]),
      color: false,
      ...(subagentActions === undefined ? {} : { subagentActions }),
    })
    assert.equal(colorless.color, false)
    await tick()
    for (const width of [80, 120]) {
      const lines = colorless.modal.render(width)
      const hintStart = lines.findIndex((line) => line.includes('tab/shift+tab switch'))
      assert.ok(hintStart >= 0, `hint visible at ${width}`)
      for (const line of lines.slice(hintStart)) {
        assert.ok(!line.includes('\u001b'), `ANSI leaked at ${width}: ${JSON.stringify(line)}`)
      }
    }
  }
})

test('subagent refresh keeps the cursor and stale refresh responses are ignored', async () => {
  let reorderLoads = 0
  const h = subagentModalHarness({
    load: async () => {
      reorderLoads += 1
      if (reorderLoads === 1) {
        return subagentsData([child('c1', 'running'), child('c2', 'running'), child('c3', 'running')])
      }
      if (reorderLoads === 2) {
        return subagentsData([
          child('c3', 'running'),
          child('c2', 'inactive', { outcome: 'completed' }),
          child('c1', 'running'),
        ])
      }
      return { kind: 'jobs', items: [] }
    },
  })
  await tick()
  h.modal.handleInput('\u001b[B')
  assert.match(selectedLine(h.modal) ?? '', /c2/u)
  h.modal.handleInput('k')
  await settle()
  assert.equal(h.calls.length, 2)
  const kept = selectedLine(h.modal) ?? ''
  assert.match(kept, /c2/u, 'the cursor follows the interrupted child id')
  assert.match(kept, /inactive/u, 'the refreshed host activity is rendered')

  let releaseStale: ((data: BackgroundData) => void) | undefined
  let loads = 0
  const stale = subagentModalHarness({
    load: async () => {
      loads += 1
      if (loads === 1) {
        return subagentsData([child('c1', 'running'), child('c2', 'running')])
      }
      if (loads === 2) {
        return new Promise<BackgroundData>((resolve) => {
          releaseStale = resolve
        })
      }
      return subagentsData([child('c2', 'inactive', { outcome: 'completed' })])
    },
  })
  await tick()
  stale.modal.handleInput('k')
  await tick()
  await tick()
  assert.equal(stale.calls.length, 2, 'the first action reload is in flight')

  stale.modal.handleInput('k')
  await settle()
  assert.equal(stale.calls.length, 3, 'the second action supersedes the first reload')
  assert.equal(stale.signals[1]?.aborted, true, 'the stale reload is aborted')
  releaseStale?.(subagentsData([child('c-stale', 'running')]))
  await settle()
  const text = modalScreen(stale.modal)
  assert.match(text, /c2\s+·\s+continuable\s+·\s+inactive/u)
  assert.doesNotMatch(text, /c-stale/u, 'the old response cannot overwrite the new list')
})

// ---- T2 App end-to-end tests ----------------------------------------------

test('App subagents k interrupts with user authority and leaves state to the host', async () => {
  const subagents = fakeSubagents()
  const { app, tui, terminal, registry } = makeJobsApp({ subagents })
  await app.start()
  const agent = await startLive(terminal, registry)
  const sessionId = String(agent.id)
  subagents.rows = [
    { kind: 'child', id: 'c1', path: 'c1', mode: 'continuable', activity: 'running' },
    { kind: 'child', id: 'c2', path: 'c2', mode: 'continuable', activity: 'inactive' },
    { kind: 'diagnostic', id: 'd1', reason: 'corrupt' },
  ]
  subagents.interruptImpl = () => {
    subagents.rows = [...subagents.rows].reverse()
  }
  await openSubagents(terminal)
  tui.renderNow(true)
  assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /c1\s+·\s+continuable\s+·\s+running/u)

  terminal.input('k')
  await settle()
  tui.renderNow(true)
  const text = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(text, /❯.*c1\s+·\s+continuable\s+·\s+running/u, 'cursor and host running state stay visible')
  assert.deepEqual(subagents.interruptCalls, [['c1', { kind: 'user' }]])
  assert.equal(subagents.listCalls.length >= 2, true, 'the catalog is re-read after the interrupt')
  assert.ok(
    subagents.listCalls.every((root) => root === sessionId),
    'catalog walks use the live session id',
  )
  const hostRow = subagents.rows.find((row) => row.id === 'c1')
  assert.equal(hostRow?.activity, 'running', 'the app never rewrites activity optimistically')
  assert.equal(
    (hostRow as { outcome?: unknown } | undefined)?.outcome,
    undefined,
    'the app never rewrites outcome optimistically',
  )

  terminal.input('\u001b')
  await settle()
  subagents.rows = subagents.rows.map((row) =>
    row.id === 'c1' ? { ...row, activity: 'inactive' as const, outcome: 'completed' as const } : row,
  )
  await openSubagents(terminal)
  tui.renderNow(true)
  assert.match(
    stripTerminalSequences(tui.getScreenLines().join('\n')),
    /c1\s+·\s+continuable\s+·\s+inactive/u,
    'a later host list wins over any previous running snapshot',
  )
  await app.quit(0)
})

test('App subagents no-op rows only notify and never call interrupt', async () => {
  const subagents = fakeSubagents()
  const { app, tui, terminal, registry } = makeJobsApp({ subagents })
  await app.start()
  await startLive(terminal, registry)
  subagents.rows = [
    { kind: 'child', id: 'c-run', path: 'run', mode: 'continuable', activity: 'running' },
    { kind: 'child', id: 'c-idle', path: 'idle', mode: 'continuable', activity: 'inactive' },
    { kind: 'diagnostic', id: 'd-bad', reason: 'corrupt' },
  ]
  await openSubagents(terminal)
  const listCalls = subagents.listCalls.length
  terminal.input('\u001b[B')
  terminal.input('k')
  await settle()
  terminal.input('\u001b[B')
  terminal.input('k')
  await settle()
  assert.deepEqual(subagents.interruptCalls, [])
  assert.equal(subagents.listCalls.length, listCalls, 'no-op rows do not reload the catalog')
  terminal.input('\u001b')
  await settle()
  assert.match(appScreen(tui), /Only running subagents can be stopped\./u)
  await app.quit(0)
})

test('App subagents Ctrl+X confirms, cancels, interrupts all running children and summarizes failures', async () => {
  const subagents = fakeSubagents()
  const { app, tui, terminal, registry } = makeJobsApp({ subagents })
  await app.start()
  await startLive(terminal, registry)
  subagents.rows = [
    { kind: 'child', id: 'c1', path: 'alpha', mode: 'continuable', activity: 'running' },
    { kind: 'child', id: 'c2', path: 'beta', mode: 'continuable', activity: 'inactive', outcome: 'completed' } as never,
    { kind: 'diagnostic', id: 'd1', reason: 'corrupt' },
    { kind: 'child', id: 'c3', path: 'gamma', mode: 'continuable', activity: 'running' },
  ]
  subagents.interruptImpl = (id) => {
    if (id === 'c3') throw new Error('down')
  }
  await openSubagents(terminal)
  const listCallsBeforeConfirm = subagents.listCalls.length
  terminal.input('\u0018')
  await settle()
  tui.renderNow(true)
  const confirmText = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(confirmText, /Stop all running subagents\?/u)
  assert.match(confirmText, /Stops all running subagents in this tab\./u)
  assert.match(confirmText, /Cancel/u)
  assert.match(confirmText, /Confirm/u)
  assert.equal(subagents.interruptCalls.length, 0)

  terminal.input('\u001b')
  await settle()
  assert.equal(subagents.interruptCalls.length, 0, 'cancelling sends no interrupt')
  assert.equal(subagents.listCalls.length, listCallsBeforeConfirm, 'cancelling does not reload the catalog')

  terminal.input('\u0018')
  await settle()
  terminal.input('\u001b[B')
  terminal.input('\r')
  await settle()
  assert.deepEqual(
    subagents.interruptCalls,
    [
      ['c1', { kind: 'user' }],
      ['c3', { kind: 'user' }],
    ],
    'running children are interrupted once in order; inactive and diagnostic rows are skipped',
  )
  assert.equal(subagents.listCalls.length > listCallsBeforeConfirm, true, 'the list reloads afterwards')
  assert.deepEqual(subagents.drained, [], 'single interrupts do not use the drain control')
  assert.equal(
    subagents.rows.find((row) => row.id === 'c1')?.activity,
    'running',
    'the local roster keeps the host state until the next authoritative read',
  )

  tui.renderNow(true)
  assert.match(
    stripTerminalSequences(tui.getScreenLines().join('\n')),
    /alpha\s+·\s+continuable\s+·\s+running/u,
    'the refreshed row is not optimistically rewritten to inactive',
  )
  terminal.input('\u001b')
  await settle()
  const finalScreen = appScreen(tui)
  assert.match(finalScreen, /Stop requested for 1 of 2 subagents \(1 failed\)\./u)
  assert.doesNotMatch(finalScreen, /Could not stop subagent/u, 'batch failures only produce the summary')
  await app.quit(0)
})

test('App subagents degrade when interrupt is missing, the service is absent or the control disappears', async () => {
  const noInterrupt = fakeSubagents(false)
  const first = makeJobsApp({ subagents: noInterrupt })
  await first.app.start()
  await startLive(first.terminal, first.registry)
  noInterrupt.rows = [{ kind: 'child', id: 'c1', path: 'alpha', mode: 'continuable', activity: 'running' }]
  await openSubagents(first.terminal)
  const degraded = appScreen(first.tui)
  assert.match(degraded, /alpha\s+·\s+continuable\s+·\s+running/u)
  assert.match(degraded, /Read-only · subagent stop unavailable/u)
  assert.match(degraded, /tab\/shift\+tab switch/u)
  assert.doesNotMatch(degraded, / k kill/u)
  assert.doesNotMatch(degraded, /ctrl\+x kill all/u)
  const listCalls = noInterrupt.listCalls.length
  first.terminal.input('k')
  first.terminal.input('\u0018')
  await settle()
  assert.doesNotMatch(appScreen(first.tui), /Stop all running subagents\?/u)
  assert.equal(noInterrupt.interruptCalls.length, 0)
  assert.equal(noInterrupt.listCalls.length, listCalls, 'missing interrupt never fakes a reload')
  assert.deepEqual(noInterrupt.drained, [], 'the drain control is not used as a kill substitute')
  await first.app.quit(0)

  const noService = makeJobsApp()
  await noService.app.start()
  await startLive(noService.terminal, noService.registry)
  await openSubagents(noService.terminal)
  const missing = appScreen(noService.tui)
  assert.match(missing, /The subagent service is not available\./u)
  assert.match(missing, /Read-only · subagent stop unavailable/u)
  assert.doesNotMatch(missing, / k kill/u)
  noService.terminal.input('k')
  noService.terminal.input('\u0018')
  await settle()
  assert.doesNotMatch(appScreen(noService.tui), /Stop all running subagents\?/u)
  await noService.app.quit(0)

  const disappearing = fakeSubagents()
  const third = makeJobsApp({ subagents: disappearing })
  await third.app.start()
  await startLive(third.terminal, third.registry)
  disappearing.rows = [{ kind: 'child', id: 'c1', path: 'alpha', mode: 'continuable', activity: 'running' }]
  await openSubagents(third.terminal)
  assert.match(appScreen(third.tui), / k kill/u)
  delete (disappearing as unknown as { interrupt?: unknown }).interrupt
  const callsBefore = disappearing.listCalls.length
  third.terminal.input('k')
  await settle()
  assert.equal(disappearing.interruptCalls.length, 0)
  assert.equal(disappearing.listCalls.length, callsBefore, 'a degraded interrupt does not reload')
  third.terminal.input('\u0018')
  await settle()
  assert.doesNotMatch(appScreen(third.tui), /Stop all running subagents\?/u)
  assert.equal(disappearing.interruptCalls.length, 0)
  third.terminal.input('\u001b')
  await settle()
  assert.match(appScreen(third.tui), /Stopping subagents is unavailable in this profile\./u)
  await third.app.quit(0)
})

test('App subagents show kill hints and fit the dock at 80x24 and 120x40', async () => {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    const subagents = fakeSubagents()
    const { app, tui, terminal, registry } = makeJobsApp({ subagents, columns, rows })
    await app.start()
    await startLive(terminal, registry)
    subagents.rows = [
      { kind: 'child', id: 'c1', path: 'alpha', mode: 'continuable', activity: 'running' },
      { kind: 'child', id: 'c2', path: 'beta', mode: 'continuable', activity: 'inactive' },
    ]
    await openSubagents(terminal)
    tui.renderNow(true)
    const text = stripTerminalSequences(tui.getScreenLines().join('\n'))
    assert.match(text, /tab\/shift\+tab switch/u, `${columns}x${rows} shared hints`)
    assert.match(text, / k kill/u, `${columns}x${rows} single kill hint`)
    assert.match(text, /ctrl\+x kill all/u, `${columns}x${rows} kill-all hint`)
    assert.match(text, /esc close/u, `${columns}x${rows} close hint`)
    assertFits(tui, columns)
    assertModalHeight(tui, rows)

    terminal.input('\u0018')
    await settle()
    tui.renderNow(true)
    assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /Stop all running subagents\?/u)
    assertFits(tui, columns)
    assertModalHeight(tui, rows)
    terminal.input('\u001b')
    await settle()
    await app.quit(0)
  }
})

test('App single-kill failures report sanitized notices for jobs and subagents and still refresh', async () => {
  const jobs = fakeJobs()
  const jobApp = makeJobsApp({ jobs })
  await jobApp.app.start()
  await startLive(jobApp.terminal, jobApp.registry)
  jobs.items = [{ id: 'j1', label: 'alpha', status: 'running' }]
  jobs.killImpl = () => {
    throw new Error('boom\nsecond line \u001b[2J cleared')
  }
  await openJobs(jobApp.terminal)
  const jobLists = jobs.listCalls.length
  jobApp.terminal.input('k')
  await settle()
  assert.equal(jobs.killCalls.length, 1)
  assert.equal(jobs.listCalls.length > jobLists, true, 'a failed single kill still reloads')
  jobApp.terminal.input('\u001b')
  await settle()
  assert.match(appScreen(jobApp.tui), /Could not stop job: boom second line\s+cleared/u)
  for (const line of jobApp.tui.getScreenLines()) {
    assert.ok(!line.includes('\n'), 'one physical row per rendered line')
    assert.ok(!line.includes('\u001b[2J'), 'erase sequences are stripped from errors')
  }
  await jobApp.app.quit(0)

  const subagents = fakeSubagents()
  const subagentApp = makeJobsApp({ subagents })
  await subagentApp.app.start()
  await startLive(subagentApp.terminal, subagentApp.registry)
  subagents.rows = [{ kind: 'child', id: 'c1', path: 'alpha', mode: 'continuable', activity: 'running' }]
  subagents.interruptImpl = () => {
    throw new Error('down')
  }
  await openSubagents(subagentApp.terminal)
  const subagentLists = subagents.listCalls.length
  subagentApp.terminal.input('k')
  await settle()
  assert.equal(subagents.interruptCalls.length, 1)
  assert.equal(subagents.listCalls.length > subagentLists, true, 'a failed interrupt still reloads')
  subagentApp.terminal.input('\u001b')
  await settle()
  assert.match(appScreen(subagentApp.tui), /Could not stop subagent: down/u)
  await subagentApp.app.quit(0)
})

test('subagents modal Enter opens the selected child with the loaded rows and refuses diagnostics', async () => {
  const h = subagentModalHarness({
    withOpen: true,
    data: subagentsData([
      child('c1', 'inactive', { parentId: 'root', path: 'reviewer' }),
      child('c2', 'inactive', { parentId: 'c1', path: 'reviewer/checker' }),
      diagnostic('d-bad'),
    ]),
  })
  await tick()
  h.modal.handleInput('\r')
  await settle()
  assert.deepEqual(h.opened, [{ id: 'c1', rows: ['c1', 'c2', 'd-bad'] }])
  assert.equal(h.calls.length, 1, 'opening does not reload the modal tab')

  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\r')
  await settle()
  assert.deepEqual(h.opened.at(-1), { id: 'c2', rows: ['c1', 'c2', 'd-bad'] })

  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\r')
  await settle()
  assert.equal(h.opened.length, 2, 'diagnostic rows are never opened')
  assert.deepEqual(h.notices, ['command.bg.cannotEnterSubagent'])
})

test('subagent open hints stay available without stop controls and fit narrow widths', async () => {
  const h = subagentModalHarness({
    withOpen: true,
    subagentActions: null,
    data: subagentsData([child('c1', 'running', { parentId: 'root', path: 'reviewer' })]),
  })
  await tick()
  for (const width of [80, 120]) {
    const text = modalScreen(h.modal, width)
    assert.match(text, /enter open/u)
    assert.match(text, /subagent stop unavailable/u)
    assert.doesNotMatch(text, / k kill/u)
    assert.doesNotMatch(text, /ctrl\+x/u)
    for (const line of h.modal.render(width)) {
      assert.ok(visibleWidth(stripTerminalSequences(line)) <= width, `line exceeds ${width}`)
    }
  }
  h.modal.handleInput('\r')
  await settle()
  assert.deepEqual(h.opened, [{ id: 'c1', rows: ['c1'] }])
})

test('subagent open hints include enter and stop keys when both controls exist', async () => {
  const h = subagentModalHarness({
    withOpen: true,
    data: subagentsData([child('c1', 'running', { parentId: 'root', path: 'reviewer' })]),
  })
  await tick()
  for (const width of [80, 120]) {
    const text = modalScreen(h.modal, width)
    assert.match(text, /enter open/u)
    assert.match(text, / k kill/u)
    assert.match(text, /ctrl\+x kill all/u)
    assert.match(text, /tab\/shift\+tab switch/u)
    assert.match(text, /esc close/u)
    for (const line of h.modal.render(width)) {
      assert.ok(visibleWidth(stripTerminalSequences(line)) <= width, `line exceeds ${width}`)
    }
  }
})
