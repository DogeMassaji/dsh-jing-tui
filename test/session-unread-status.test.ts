import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { EXIT_CONFIRM_MS } from '../src/app/tui-app.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeScheduler } from './fake-scheduler.js'
import { resetFixtureSeq, turnEnd, turnStart } from './fixtures/events.js'
import {
  createAppHarness,
  fakeCache,
  fakeWorkspaceRegistry,
  sessionRecord,
  tick,
  type AppHarness,
} from './harness/app-harness.js'

const theme = createTheme('256color')

interface UnreadHarness extends AppHarness {
  status: SessionStatusStore
  listCalls(): number
  raw(): string
}

async function makeHarness(
  options: {
    events?: Record<string, readonly unknown[]>
    scheduler?: FakeScheduler
    onExit?: (code: number) => void
  } = {},
): Promise<UnreadHarness> {
  resetFixtureSeq()
  const status = new SessionStatusStore()
  const records = [sessionRecord('session-test', '/tmp/project', 2), sessionRecord('older', '/tmp/project', 1)]
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ['session-test', 'older'] }],
  })
  let listCalls = 0
  const events = options.events ?? {}
  const query = {
    observeSession: async (id: string) => ({
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events: [...(events[id] ?? [])],
      cursor: (events[id]?.length ?? 0) - 1,
      retain() {
        return this
      },
      [Symbol.dispose]: () => {},
    }),
    readSession: async () => {
      throw new Error('unused')
    },
    listSessions: async () => {
      listCalls += 1
      return records
    },
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
  const h = createAppHarness({
    columns: 120,
    rows: 40,
    query,
    services: {
      sessionStatus: status,
      workspaceRegistry: workspaces.registry,
      sessionProjectionCache: fakeCache({ 'session-test': 'Current', older: 'Older' }),
    },
    app: { startupHintMs: 0, ...(options.scheduler === undefined ? {} : { scheduler: options.scheduler }) },
    ...(options.onExit === undefined ? {} : { onExit: options.onExit }),
    tempDir: true,
  })
  await h.start()
  await h.settle()
  h.render()
  return { ...h, status, listCalls: () => listCalls, raw: () => h.tui.getScreenLines().join('\n') }
}

function lineIndex(lines: string[], needle: string): number {
  const index = lines.findIndex((line) => line.includes(needle))
  assert.ok(index >= 0, `missing row ${JSON.stringify(needle)}:\n${lines.join('\n')}`)
  return index
}

function dotFor(state: 'completed' | 'failed' | 'running'): string {
  if (state === 'completed') return theme.success('●')
  if (state === 'failed') return theme.error('●')
  return theme.warning('●')
}

function assertRowDot(
  h: UnreadHarness,
  needle: string,
  state: 'completed' | 'failed' | 'running',
  message: string,
): void {
  const plainLines = h.screen().split('\n')
  const rawLines = h.raw().split('\n')
  const index = lineIndex(plainLines, needle)
  assert.match(plainLines[index]!, /●/u, `${message}: ${JSON.stringify(plainLines[index])}`)
  assert.ok(
    rawLines[index]!.includes(dotFor(state)),
    `${message}: expected ${state} dot in ${JSON.stringify(rawLines[index])}`,
  )
}

function dockLine(h: UnreadHarness): { raw: string; plain: string } | undefined {
  const plainLines = h.screen().split('\n')
  const rawLines = h.raw().split('\n')
  const index = plainLines.findIndex((line) => line.includes('sessions('))
  if (index < 0) return undefined
  return { raw: rawLines[index]!, plain: plainLines[index]! }
}

function assertDockState(h: UnreadHarness, state: 'completed' | 'failed' | 'running'): void {
  const dock = dockLine(h)
  assert.ok(dock !== undefined, `dock sessions group missing:\n${h.screen()}`)
  assert.match(dock.plain, /sessions\(●:1\)/u, `unexpected dock line: ${dock.plain}`)
  assert.ok(dock.raw.includes(dotFor(state)), `dock expected ${state} dot: ${JSON.stringify(dock.raw)}`)
  for (const other of ['completed', 'failed', 'running'] as const) {
    if (other === state) continue
    assert.equal(
      dock.raw.includes(dotFor(other)),
      false,
      `dock must not also show ${other}: ${JSON.stringify(dock.raw)}`,
    )
  }
}

async function openDock(h: UnreadHarness, command: string): Promise<void> {
  h.input(command)
  h.input('\r')
  await h.settle()
  h.render()
}

async function closeDock(h: UnreadHarness): Promise<void> {
  h.input('\u001b')
  await h.settle()
  h.render()
}

test('opening a cold old session never seeds a dot in any view (A1)', async () => {
  for (const ending of ['completed', 'error'] as const) {
    const h = await makeHarness({ events: { 'session-test': [turnStart(), turnEnd(ending)] } })
    assert.equal(h.status.get('session-test'), undefined, `${ending}: opening a cold session seeds no status`)
    assert.deepEqual(h.status.topLevelSessions(), [])

    await openDock(h, '/resume')
    assert.doesNotMatch(h.screen(), /●/u, `${ending}: no dot in resume for a cold session`)
    await closeDock(h)

    await h.app.switchSession('older')
    await h.settle()
    h.render()
    assert.equal(h.status.get('session-test'), undefined, `${ending}: switching away creates no dot`)
    assert.doesNotMatch(h.screen(), /sessions\(/u, `${ending}: dock sessions group stays hidden`)

    await openDock(h, '/resume')
    assert.doesNotMatch(h.screen(), /●/u, `${ending}: no dot in resume after leaving the old session`)
    await closeDock(h)

    await openDock(h, '/bg')
    assert.doesNotMatch(h.screen(), /●/u, `${ending}: no dot in workspace rows or aggregate`)
    await closeDock(h)
    await h.dispose()
  }
})

test('a background completion is unread green in resume, workspace, aggregate and dock (A2)', async () => {
  const h = await makeHarness()
  assert.equal(h.app.currentSessionId, 'session-test')
  h.status.set('session-test', 'running')
  await h.app.switchSession('older')
  await h.settle()
  h.render()
  h.status.applySessionEvent('session-test', turnEnd('completed'))
  await h.settle()
  h.render()

  assert.equal(h.status.get('session-test'), 'completed')
  assert.deepEqual(h.status.topLevelSessions(), [{ id: 'session-test', state: 'completed' }])
  assertDockState(h, 'completed')

  await openDock(h, '/bg')
  assertRowDot(h, 'Current', 'completed', 'workspace session row')
  assertRowDot(h, 'Project A', 'completed', 'workspace aggregate')
  await closeDock(h)

  await openDock(h, '/resume')
  assertRowDot(h, 'Current', 'completed', 'resume row')
  await closeDock(h)
  await h.dispose()
})

test('a background failure is unread red in resume, workspace, aggregate and dock (A3)', async () => {
  const h = await makeHarness()
  assert.equal(h.app.currentSessionId, 'session-test')
  h.status.set('session-test', 'running')
  await h.app.switchSession('older')
  await h.settle()
  h.render()
  h.status.applySessionEvent('session-test', turnEnd('error'))
  await h.settle()
  h.render()

  assert.equal(h.status.get('session-test'), 'failed')
  assert.deepEqual(h.status.topLevelSessions(), [{ id: 'session-test', state: 'failed' }])
  assertDockState(h, 'failed')

  await openDock(h, '/bg')
  assertRowDot(h, 'Current', 'failed', 'workspace session row')
  assertRowDot(h, 'Project A', 'failed', 'workspace aggregate')
  await closeDock(h)

  await openDock(h, '/resume')
  assertRowDot(h, 'Current', 'failed', 'resume row')
  await closeDock(h)
  await h.dispose()
})

test('switching to an unread session clears its dot immediately and permanently (A4)', async () => {
  const h = await makeHarness()
  await h.app.switchSession('older')
  await h.settle()
  h.render()
  h.status.applySessionEvent('session-test', turnEnd('error'))
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), 'failed')
  assertDockState(h, 'failed')

  await h.app.switchSession('session-test')
  await h.settle()
  h.render()
  assert.equal(h.app.currentSessionId, 'session-test')
  assert.equal(h.status.get('session-test'), undefined, 'unread clears immediately on switch')
  assert.deepEqual(h.status.topLevelSessions(), [])
  assert.doesNotMatch(h.screen(), /sessions\(/u)

  await openDock(h, '/resume')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)
  await openDock(h, '/bg')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)

  await h.app.switchSession('older')
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), undefined, 'leaving a read session does not restore a dot')
  assert.doesNotMatch(h.screen(), /sessions\(/u)
  await openDock(h, '/resume')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)
  await openDock(h, '/bg')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)
  await h.dispose()
})

test('a failed switch to an unread session keeps it unread and leaves the current session unchanged', async () => {
  const h = await makeHarness()
  await h.app.switchSession('older')
  await h.app.switchSession('session-test')
  await h.settle()
  h.render()
  h.status.applySessionEvent('older', turnEnd('error'))
  await h.settle()
  h.render()
  assert.equal(h.app.currentSessionId, 'session-test')
  assert.equal(h.status.get('older'), 'failed')
  assertDockState(h, 'failed')

  h.registry.resume = async () => {
    throw new Error('workspace offline')
  }
  await h.app.switchSession('older')
  await h.settle()
  h.render()
  assert.equal(h.app.currentSessionId, 'session-test', 'a failed switch keeps the current session')
  assert.equal(h.status.get('older'), 'failed', 'a failed switch does not clear the unread result')
  assertDockState(h, 'failed')
  await openDock(h, '/resume')
  assertRowDot(h, 'Older', 'failed', 'resume row after failed switch')
  await closeDock(h)
  await h.dispose()
})

test('the current session shows yellow while running and no unread result after settling (A5)', async () => {
  const h = await makeHarness()
  h.status.applySessionEvent('session-test', turnStart())
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), 'running')
  assert.deepEqual(h.status.topLevelSessions(), [{ id: 'session-test', state: 'running' }])
  assert.doesNotMatch(h.screen(), /sessions\(/u, 'the current session is not counted by the dock')

  await openDock(h, '/resume')
  assertRowDot(h, 'Current', 'running', 'resume current row')
  await closeDock(h)
  await openDock(h, '/bg')
  assertRowDot(h, 'Current', 'running', 'workspace current row')
  assertRowDot(h, 'Project A', 'running', 'workspace aggregate')
  await closeDock(h)

  h.status.applySessionEvent('session-test', turnEnd('completed'))
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), undefined, 'a current-session completion is read')
  assert.deepEqual(h.status.topLevelSessions(), [])
  assert.doesNotMatch(h.screen(), /sessions\(/u)
  await openDock(h, '/resume')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)
  await openDock(h, '/bg')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)

  h.status.applySessionEvent('session-test', turnStart())
  h.status.applySessionEvent('session-test', turnEnd('error'))
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), undefined, 'a current-session failure is read')
  assert.deepEqual(h.status.topLevelSessions(), [])
  await openDock(h, '/resume')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)
  await openDock(h, '/bg')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)

  await h.app.switchSession('older')
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), undefined, 'leaving later creates no unread dot')
  assert.doesNotMatch(h.screen(), /sessions\(/u)
  await openDock(h, '/resume')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)
  await openDock(h, '/bg')
  assert.doesNotMatch(h.screen(), /●/u)
  await closeDock(h)
  await h.dispose()
})

test('an unread session that runs again shows yellow and re-marks unread on the newest settle (A6)', async () => {
  const h = await makeHarness()
  await h.app.switchSession('older')
  await h.settle()
  h.render()
  h.status.applySessionEvent('session-test', turnEnd('completed'))
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), 'completed')
  assertDockState(h, 'completed')

  h.status.applySessionEvent('session-test', turnStart())
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), 'running')
  assertDockState(h, 'running')

  await openDock(h, '/bg')
  const listCalls = h.listCalls()
  assertRowDot(h, 'Current', 'running', 'workspace session row while re-running')
  assertRowDot(h, 'Project A', 'running', 'workspace aggregate while re-running')

  h.status.applySessionEvent('session-test', turnEnd('error'))
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), 'failed')
  assertRowDot(h, 'Current', 'failed', 'workspace session row after background failure')
  assertRowDot(h, 'Project A', 'failed', 'workspace aggregate after background failure')
  assert.equal(h.listCalls(), listCalls, 'a status change repaints without reloading the board')
  await closeDock(h)
  assertDockState(h, 'failed')

  h.status.applySessionEvent('session-test', turnStart())
  h.status.applySessionEvent('session-test', turnEnd('completed'))
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), 'completed')
  assertDockState(h, 'completed')
  await openDock(h, '/resume')
  assertRowDot(h, 'Current', 'completed', 'resume row after newest settle')
  await closeDock(h)
  await h.dispose()
})

test('one status sequence agrees across resume, workspace, dock and exit confirmation (A7)', async () => {
  const scheduler = new FakeScheduler(10_000)
  let exitCode: number | undefined
  const h = await makeHarness({
    scheduler,
    onExit: (code) => {
      exitCode = code
    },
  })
  await h.app.switchSession('older')
  await h.settle()
  h.render()
  h.status.applySessionEvent('session-test', turnStart())
  await h.settle()
  h.render()

  assert.equal(h.status.get('session-test'), 'running')
  assertDockState(h, 'running')
  await openDock(h, '/bg')
  assertRowDot(h, 'Current', 'running', 'workspace session row')
  assertRowDot(h, 'Project A', 'running', 'workspace aggregate')
  await closeDock(h)
  await openDock(h, '/resume')
  assertRowDot(h, 'Current', 'running', 'resume row')
  await closeDock(h)

  h.input('\u0004')
  await tick()
  h.render()
  assert.equal(exitCode, undefined, 'a running other session arms the exit confirmation')
  assert.match(h.screen(), /agent working · press ctrl\+d again to quit/u)
  scheduler.advance(EXIT_CONFIRM_MS)
  await tick()
  h.render()
  assert.equal(exitCode, undefined)
  assert.doesNotMatch(h.screen(), /agent working/u)

  h.status.applySessionEvent('session-test', turnEnd('error'))
  await h.settle()
  h.render()
  assert.equal(h.status.get('session-test'), 'failed')
  assertDockState(h, 'failed')
  await openDock(h, '/bg')
  assertRowDot(h, 'Current', 'failed', 'workspace session row')
  assertRowDot(h, 'Project A', 'failed', 'workspace aggregate')
  await closeDock(h)
  await openDock(h, '/resume')
  assertRowDot(h, 'Current', 'failed', 'resume row')
  await closeDock(h)

  h.input('\u0004')
  await tick()
  await tick()
  assert.equal(exitCode, 0, 'an unread red result never arms the exit confirmation')
  assert.doesNotMatch(h.screen(), /agent working/u)
  await h.dispose()
})
