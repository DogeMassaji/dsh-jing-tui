import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { DialogHost } from '../src/app/dialog-host.js'
import { NoticeService } from '../src/app/notice-service.js'
import type { BackgroundData } from '../src/adapters/dsh/background.js'
import type { WorkspaceEntityLike, WorkspaceRegistryLike } from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { PromptService } from '../src/app/prompt-service.js'
import { createTheme } from '../src/ui/theme.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { BackgroundController } from '../src/app/background-controller.js'
import { FakeScheduler } from './fake-scheduler.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function jobs(items: Array<{ id: string; status: string }>): BackgroundData {
  return {
    kind: 'jobs',
    items: items.map((item) => ({ id: item.id, label: item.id, status: item.status })),
  }
}

function workspace(sessionId: string): BackgroundData {
  return {
    kind: 'workspace',
    board: {
      workspaces: [{ id: 'w1', path: '/a', title: 'project', sessionCount: 1, current: true, synthetic: false }],
      sessions: new Map([
        ['id:w1', [{ id: sessionId, title: 'Live', createdAt: 1, current: true, archived: false, pinned: false }]],
      ]),
      managed: true,
    },
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('controller loads the active tab and notifies subscribers before onChange', async () => {
  const scheduler = new FakeScheduler()
  const calls: string[] = []
  const gate = deferred<BackgroundData>()
  const controller = new BackgroundController({
    tab: 'jobs',
    load: () => {
      calls.push('load')
      return gate.promise
    },
    scheduler,
    onChange: () => calls.push('change'),
  })
  const events: string[] = []
  controller.subscribe(() => {
    events.push(`listener:${controller.state('jobs')?.phase ?? 'none'}`)
  })
  assert.equal(controller.state('jobs')?.phase, 'loading')
  gate.resolve(jobs([{ id: 'j1', status: 'completed' }]))
  await tick()
  assert.deepEqual(events, ['listener:ready'])
  assert.equal(controller.state('jobs')?.data?.kind, 'jobs')
  assert.deepEqual(calls, ['change', 'load', 'change'])
})

test('activating another tab aborts the previous read and ignores stale responses', async () => {
  const scheduler = new FakeScheduler()
  const first = deferred<BackgroundData>()
  const second = deferred<BackgroundData>()
  const signals: Array<AbortSignal | undefined> = []
  let count = 0
  const controller = new BackgroundController({
    tab: 'workspace',
    load: (_tab, signal) => {
      signals.push(signal)
      count += 1
      return count === 1 ? first.promise : second.promise
    },
    scheduler,
  })
  controller.activateTab('jobs')
  assert.equal(signals[0]?.aborted, true)
  second.resolve(jobs([{ id: 'j2', status: 'completed' }]))
  await tick()
  assert.equal(controller.state('jobs')?.phase, 'ready')
  first.resolve(workspace('s1'))
  await tick()
  assert.equal(controller.state('jobs')?.data?.kind, 'jobs')
  assert.notEqual(controller.state('jobs')?.data, undefined)
})

test('failed reads surface an error state and a later reload recovers', async () => {
  const scheduler = new FakeScheduler()
  let fail = true
  const controller = new BackgroundController({
    tab: 'jobs',
    load: async () => {
      if (fail) throw new Error('offline')
      return jobs([])
    },
    scheduler,
  })
  await tick()
  assert.equal(controller.state('jobs')?.phase, 'failed')
  assert.equal(controller.state('jobs')?.error, 'offline')
  fail = false
  controller.reload('jobs')
  await tick()
  assert.equal(controller.state('jobs')?.phase, 'ready')
  assert.equal(controller.state('jobs')?.error, undefined)
})

test('running jobs drive the scheduler interval until they settle', async () => {
  const scheduler = new FakeScheduler()
  let current: BackgroundData = jobs([{ id: 'j1', status: 'running' }])
  let loads = 0
  const controller = new BackgroundController({
    tab: 'jobs',
    load: async () => {
      loads += 1
      return current
    },
    scheduler,
    refreshIntervalMs: 50,
  })
  await tick()
  assert.equal(loads, 1)
  assert.equal(controller.state('jobs')?.phase, 'ready')
  assert.equal(scheduler.activeCount, 1)
  assert.deepEqual(scheduler.delays, [50])

  current = jobs([{ id: 'j1', status: 'completed' }])
  scheduler.advance(50)
  await tick()
  await tick()
  assert.equal(loads, 2)
  assert.equal(scheduler.activeCount, 0)
})

test('workspace refreshes repaint through onChange without reloading the board', async () => {
  const scheduler = new FakeScheduler()
  const status = new SessionStatusStore()
  status.set('s1', 'running')
  let loads = 0
  let changes = 0
  const controller = new BackgroundController({
    tab: 'workspace',
    load: async () => {
      loads += 1
      return workspace('s1')
    },
    scheduler,
    status,
    refreshIntervalMs: 50,
    onChange: () => {
      changes += 1
    },
  })
  await tick()
  assert.equal(loads, 1)
  assert.equal(controller.state('workspace')?.phase, 'ready')
  assert.equal(scheduler.activeCount, 1)
  const before = changes
  scheduler.advance(50)
  await tick()
  assert.equal(loads, 1, 'workspace refresh never re-reads the board')
  assert.ok(changes > before, 'workspace refresh repaints through onChange')

  status.set('s1', 'completed')
  await tick()
  assert.equal(scheduler.activeCount, 0, 'timer stops once nothing runs')
})

test('the view running check pauses and resumes the refresh timer', async () => {
  const scheduler = new FakeScheduler()
  let visible = false
  const controller = new BackgroundController({
    tab: 'jobs',
    load: async () => jobs([{ id: 'j1', status: 'running' }]),
    scheduler,
    refreshIntervalMs: 50,
  })
  controller.setRunningCheck(() => visible)
  await tick()
  assert.equal(scheduler.activeCount, 0)
  visible = true
  controller.syncRefreshTimer()
  assert.equal(scheduler.activeCount, 1)
  visible = false
  controller.syncRefreshTimer()
  assert.equal(scheduler.activeCount, 0)
})

test('close aborts, unsubscribes, stops timers and invokes onCancel once', async () => {
  const scheduler = new FakeScheduler()
  const status = new SessionStatusStore()
  status.set('s1', 'running')
  const gate = deferred<BackgroundData>()
  let signal: AbortSignal | undefined
  let cancels = 0
  const controller = new BackgroundController({
    tab: 'jobs',
    load: (_tab, nextSignal) => {
      signal = nextSignal
      return gate.promise
    },
    scheduler,
    status,
    refreshIntervalMs: 50,
    onCancel: () => {
      cancels += 1
    },
  })
  controller.close()
  assert.equal(signal?.aborted, true)
  assert.equal(cancels, 1)
  assert.equal(scheduler.activeCount, 0)
  controller.close()
  assert.equal(cancels, 1)
  gate.resolve(jobs([]))
  await tick()
  assert.equal(controller.state('jobs')?.phase, 'loading')
})

test('controller does not start refresh timers after close while its read settles', async () => {
  const scheduler = new FakeScheduler()
  const gate = deferred<BackgroundData>()
  const controller = new BackgroundController({
    tab: 'jobs',
    load: () => gate.promise,
    scheduler,
    refreshIntervalMs: 50,
  })
  controller.dispose()
  gate.resolve(jobs([{ id: 'j1', status: 'running' }]))
  await tick()
  assert.equal(scheduler.activeCount, 0)
})

function actionHarness(): {
  controller: BackgroundController
  host: DialogHost
  notices: Array<{ level: string; key: string; params?: Readonly<Record<string, string | number>> }>
  actions: Record<string, unknown[]>
  entities: Array<{ id: string; path: string; title?: string; setTitle: (value: string) => Promise<void> }>
} {
  const host = new DialogHost()
  const notices: Array<{ level: string; key: string; params?: Readonly<Record<string, string | number>> }> = []
  const actions: Record<string, unknown[]> = {
    switched: [],
    renamed: [],
    archived: [],
    archiveCalls: [],
    unarchived: [],
    pinned: [],
    unpinned: [],
    deleted: [],
    killed: [],
  }
  let nextId = 1
  const entities: Array<{ id: string; path: string; title?: string; setTitle: (value: string) => Promise<void> }> = []
  const registry: WorkspaceRegistryLike = {
    list: () =>
      entities.map(
        (entity) =>
          ({
            id: entity.id,
            path: entity.path,
            title: entity.title,
            sessionIds: [],
            setTitle: entity.setTitle,
            attachSession: async () => {},
            detachSession: async () => {},
          }) as unknown as WorkspaceEntityLike,
      ),
    create: async (path: string, title?: string) => {
      const entity = {
        id: `w${nextId++}`,
        path,
        title,
        sessionIds: [],
        setTitle: async (value: string) => {
          entity.title = value
        },
        attachSession: async () => {},
        detachSession: async () => {},
      }
      entities.push(entity)
      return entity as unknown as WorkspaceEntityLike
    },
    delete: async (id) => {
      actions.deleted?.push(id)
      return true
    },
    resolveByPath: async () => undefined,
    archiveSession: async (id, options) => {
      actions.archived?.push(id)
      actions.archiveCalls?.push({ id, options })
    },
    unarchiveSession: async (id) => {
      actions.unarchived?.push(id)
    },
    archivedSessionIds: [],
    pinSession: async (id) => {
      actions.pinned?.push(id)
    },
    unpinSession: async (id) => {
      actions.unpinned?.push(id)
    },
    pinnedSessionIds: [],
  }
  const prompts = new PromptService({
    dialogs: host,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    modalMaxRows: () => 20,
    dockWindowSize: () => 8,
  })
  const controller = new BackgroundController({
    tab: 'workspace',
    autoStart: false,
    scheduler: new FakeScheduler(),
    dialogs: host,
    prompts,
    notices: new NoticeService({
      notice: (level, key, params) => notices.push({ level, key, ...(params === undefined ? {} : { params }) }),
      output: () => {},
    }),
    i18n: new I18n(en),
    theme: createTheme('256color'),
    workspaceRegistry: () => registry,
    jobsService: () => ({
      list: () => [],
      kill: async (id: string) => {
        actions.killed?.push(id)
      },
    }),
    session: {
      switchSession: (sessionId, cwd) => {
        actions.switched?.push([sessionId, cwd])
      },
      renameSession: (title) => {
        actions.renamed?.push(title)
      },
    },
  })
  return { controller, host, notices, actions, entities }
}

function topText(host: DialogHost): string {
  const view = host.top?.view
  return view === undefined ? '' : stripTerminalSequences(view.render(80).join('\n'))
}

test('workspace actions prompt for rename and confirmation before mutating the registry', async () => {
  const h = actionHarness()
  const actions = h.controller.workspaceActions()
  assert.ok(actions !== undefined)

  const rename = actions.renameWorkspace({
    id: 'w0',
    path: '/a',
    title: 'Old',
    current: false,
    synthetic: true,
    sessionCount: 0,
  })
  await tick()
  assert.match(topText(h.host), /Rename workspace/u)
  for (let index = 0; index < 3; index += 1) h.host.top?.view.handleInput('\u007f')
  h.host.top?.view.handleInput('N')
  h.host.top?.view.handleInput('e')
  h.host.top?.view.handleInput('w')
  h.host.top?.view.handleInput('\r')
  await rename
  // The synthetic row registers/titles a new workspace and reports success.
  assert.equal(h.entities.at(-1)?.title, 'New')
  assert.equal(
    h.notices.some((notice) => notice.key === 'notice.workspace.renamed' && notice.params?.title === 'New'),
    true,
  )

  const del = actions.deleteWorkspace({
    id: 'w0',
    path: '/a',
    title: 'New',
    current: false,
    synthetic: false,
    sessionCount: 0,
  })
  await tick()
  assert.match(topText(h.host), /Remove this workspace/u)
  h.host.top?.view.handleInput('\u001b[B')
  h.host.top?.view.handleInput('\r')
  await del
  assert.deepEqual(h.actions.deleted, ['w0'])
  const deletedNotice = h.notices.find((notice) => notice.key === 'notice.workspace.deleted')
  assert.ok(deletedNotice !== undefined, 'confirming a workspace removal emits the deleted notice')
  assert.equal(deletedNotice.level, 'info')
  assert.equal(deletedNotice.params?.title, 'New')

  // Cancelling the confirmation leaves the registry untouched.
  const cancelled = actions.deleteWorkspace({
    id: 'w0',
    path: '/a',
    title: 'New',
    current: false,
    synthetic: false,
    sessionCount: 0,
  })
  await tick()
  h.host.top?.view.handleInput('\u001b')
  await cancelled
  assert.deepEqual(h.actions.deleted, ['w0'])
  assert.equal(
    h.notices.filter((notice) => notice.key === 'notice.workspace.deleted').length,
    1,
    'cancelling a workspace removal emits no deleted notice',
  )
})

test('archiving a non-current session runs without confirmation and stops its activity', async () => {
  const h = actionHarness()
  const actions = h.controller.workspaceActions()
  assert.ok(actions !== undefined)

  const pending = actions.archiveSession({
    id: 's2',
    title: 'Other',
    createdAt: 0,
    current: false,
    archived: false,
    pinned: false,
  })
  await tick()

  assert.equal(h.host.hasOpen, false, 'archiving a non-current session opens no confirmation dialog')
  assert.equal(h.host.top?.view, undefined)
  assert.doesNotMatch(topText(h.host), /Archive this session\?/u)
  await pending

  assert.deepEqual(h.actions.archived, ['s2'])
  assert.deepEqual(h.actions.archiveCalls, [{ id: 's2', options: { stopActivity: true } }])
  const notice = h.notices.find((entry) => entry.key === 'notice.session.archived')
  assert.ok(notice !== undefined, 'archiving emits the archived notice')
  assert.equal(notice.level, 'info')
})

test('archiving the current session is refused without calling the registry', async () => {
  const h = actionHarness()
  const actions = h.controller.workspaceActions()
  assert.ok(actions !== undefined)

  await actions.archiveSession({
    id: 's1',
    title: 'Current',
    createdAt: 0,
    current: true,
    archived: false,
    pinned: false,
  })

  assert.deepEqual(h.actions.archived, [])
  assert.deepEqual(h.actions.archiveCalls, [])
  assert.equal(h.host.hasOpen, false, 'the current-session guard opens no dialog')
  const warning = h.notices.find((notice) => notice.key === 'command.bg.currentSession')
  assert.ok(warning !== undefined, 'refusing the current session emits the guard notice')
  assert.equal(warning.level, 'warn')
  assert.equal(
    h.notices.some((notice) => notice.key === 'notice.session.archived'),
    false,
  )
})

test('session and job actions delegate to injected callbacks and report failures', async () => {
  const h = actionHarness()
  const actions = h.controller.workspaceActions()
  assert.ok(actions !== undefined)
  await actions.openSession({ id: 's1', createdAt: 0, current: false, archived: false, pinned: false })
  await actions.newSession('/work')
  assert.deepEqual(h.actions.switched, [
    ['s1', undefined],
    [undefined, '/work'],
  ])
  const renaming = Promise.resolve(
    actions.renameSession({
      id: 's1',
      title: 'Old',
      createdAt: 0,
      current: true,
      archived: false,
      pinned: false,
    }),
  )
  await tick()
  h.host.top?.view.handleInput('\u0005')
  h.host.top?.view.handleInput('!')
  h.host.top?.view.handleInput('\r')
  await renaming
  assert.deepEqual(h.actions.renamed, ['Old!'])

  const jobActions = h.controller.jobActions()
  assert.ok(jobActions !== undefined)
  assert.equal(
    await jobActions.killJob({
      id: 'j1',
      label: 'job',
      status: 'running',
      startedAt: 0,
    }),
    true,
  )
  assert.deepEqual(h.actions.killed, ['j1'])
})

test('async state changes request a repaint through the injected renderer', async () => {
  const scheduler = new FakeScheduler()
  const gate = deferred<BackgroundData>()
  let renders = 0
  const controller = new BackgroundController({
    tab: 'workspace',
    load: () => gate.promise,
    scheduler,
    requestRender: () => {
      renders += 1
    },
  })
  const initial = renders
  gate.resolve(workspace('s1'))
  await tick()
  assert.equal(controller.state('workspace')?.phase, 'ready')
  assert.ok(renders > initial, 'a completed read repaints the dock without another input')

  const beforeReload = renders
  controller.reload('workspace')
  assert.ok(renders > beforeReload, 'a reload repaints the dock')
})
