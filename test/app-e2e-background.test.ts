import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import { DshRuntime } from '../src/adapters/dsh/session-host.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { App } from '../src/app/tui-app.js'
import type { SubagentDescendantLike } from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeTerminal } from './fake-terminal.js'
import { event, resetFixtureSeq, userMessage } from './fixtures/events.js'
import {
  assertFits,
  assertModalHeight,
  createAppHarness,
  fakeCache,
  fakeQuery,
  fakeWorkspaceRegistry,
  liveObservation,
  Registry,
  sessionRecord,
  startLive,
  tick,
} from './harness/app-harness.js'

function assertFullscreenHeight(tui: TuiAltScreen, columns: number, rows: number): void {
  assertFits(tui, columns)
  const lines = tui.getScreenLines().map((line) => stripTerminalSequences(line))
  assert.equal(lines.length, rows, `the alt screen keeps ${rows} rows`)
  assert.match(lines[0]?.trim() ?? '', /^─+$/u, 'the fullscreen modal starts on the first row')
}

test('/bg lists workspaces, jobs, team tasks and subagents and reloads each tab', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const records = [
    sessionRecord('s1', '/tmp/project', 2),
    sessionRecord('s2', '/tmp/project', 1),
    sessionRecord('s3', '/tmp/other', 3),
    // A subagent session is not top-level history and must not join the count.
    sessionRecord('s4', '/tmp/project', 4, 'subagent'),
  ]
  let listings = 0
  const listingSignals: Array<AbortSignal | undefined> = []
  const rosterSignals: Array<AbortSignal | undefined> = []
  const jobCalls: string[] = []
  const teamCalls: string[] = []
  const rosterCalls: string[] = []
  const roster: SubagentDescendantLike[] = [
    { kind: 'child', id: 'c1', path: 'reviewer/checker', mode: 'continuable', activity: 'running' },
    { kind: 'diagnostic', id: 'c2', reason: 'corrupt' },
  ]
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: {
      ...fakeQuery(),
      listSessions: async (signal?: AbortSignal) => {
        listings += 1
        listingSignals.push(signal)
        return records
      },
    } as unknown as SessionQueryEngine,
    sessionProjectionCache: fakeCache({ s1: 'Fix login', s3: 'Other work' }),
    jobs: {
      list: (caller?: string) => {
        jobCalls.push(caller ?? '(all)')
        return [
          { id: 'bash-1', label: 'npm test', status: 'running', progress: '3/10' },
          { id: 'bash-2', label: 'build', status: 'completed' },
        ]
      },
    },
    agentTeams: {
      listTasks: (caller: Agent) => {
        teamCalls.push(caller.id)
        return [
          { id: 'T1', subject: 'Fix the flaky test', status: 'in_progress' },
          { id: 'T2', subject: 'Write docs', status: 'pending' },
        ]
      },
    },
    subagents: {
      listDescendants: async (root: string, signal?: AbortSignal) => {
        rosterCalls.push(root)
        rosterSignals.push(signal)
        return roster
      },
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)

  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Background/u)
  assert.match(screen(), /Background │ Workspace\s+Jobs\s+Subagents\s+Team/u)
  assert.match(screen(), /project.*2 sessions/u)
  assert.match(screen(), /other.*1 session/u)
  assertFits(tui, 120)
  assertModalHeight(tui, 40)
  assert.equal(listings, 1)

  // Tab → jobs: this session's background jobs, not the Team board.
  terminal.input('\t')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /bash-1\s+·\s+running\s+·\s+npm test/u)
  assert.match(screen(), /bash-2\s+·\s+completed\s+·\s+build/u)
  assert.ok(jobCalls.length >= 1)
  assert.ok(jobCalls.every((id) => id === 'session-test'))
  assertFits(tui, 120)

  // Tab → subagents: the catalog walk starts at the live session.
  terminal.input('\t')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /reviewer\/checker\s+·\s+continuable\s+·\s+running/u)
  assert.match(screen(), /corrupt/u)
  assert.ok(rosterCalls.length >= 1)
  assert.ok(rosterCalls.every((id) => id === 'session-test'))
  assertFits(tui, 120)

  // Tab → team: the Team board is read for the live agent.
  terminal.input('\t')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /T1\s+·\s+in progress\s+·\s+Fix the flaky test/u)
  assert.deepEqual(teamCalls, ['session-test'])
  assertFits(tui, 120)

  // Tab → workspace: switching back reloads the corpus.
  terminal.input('\t')
  await settle()
  tui.renderNow(true)
  assert.equal(listings, 2)
  assert.match(screen(), /Background/u)

  terminal.input('\u001b')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Background/u)
  // Closing (and leaving the subagents tab) cancels the in-flight reads.
  assert.equal(listingSignals.at(-1)?.aborted, true, 'closing aborts the corpus read')
  assert.equal(rosterSignals.at(-1)?.aborted, true, 'leaving the tab aborts its walk')

  // 80×24: the same view stays inside the width and the half-screen budget.
  terminal.resize(80, 24)
  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Background/u)
  assertFits(tui, 80)
  assertModalHeight(tui, 24)
  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})

test('/bg repaints when an async tab read settles without another input', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 100
  terminal.rows = 30
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: {
      ...fakeQuery(),
      listSessions: async () => {
        await gate
        return [sessionRecord('s1', '/tmp/project', 1)]
      },
    } as unknown as SessionQueryEngine,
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  let renders = 0
  const requestRender = tui.requestRender.bind(tui)
  tui.requestRender = (force?: boolean) => {
    renders += 1
    requestRender(force)
  }

  await app.start()
  await startLive(terminal, registry)
  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Loading/u)

  renders = 0
  release?.()
  await settle()
  assert.ok(renders > 0, 'a completed background read requests a repaint')
  tui.renderNow(true)
  assert.match(screen(), /project/u)

  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})

test('/jobs, /team and /subagents query the live session and show their empty states', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const jobCalls: string[] = []
  const teamCalls: string[] = []
  const rosterCalls: string[] = []
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    jobs: {
      list: (caller?: string) => {
        jobCalls.push(caller ?? '(all)')
        return []
      },
    },
    agentTeams: {
      listTasks: (caller: Agent) => {
        teamCalls.push(caller.id)
        return []
      },
    },
    subagents: {
      listDescendants: async (root: string) => {
        rosterCalls.push(root)
        return []
      },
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()

  terminal.input('/jobs')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /No background jobs in this session\./u)

  terminal.input('\u001b')
  await settle()
  terminal.input('/team')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /No Team tasks in this session\./u)

  terminal.input('\u001b')
  await settle()
  terminal.input('/subagents')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /No subagents in this session\./u)

  const liveId = String(registry.agent?.id)
  assert.ok(jobCalls.every((id) => id === liveId))
  assert.ok(jobCalls.includes(liveId))
  assert.deepEqual(teamCalls, [liveId])
  assert.ok(rosterCalls.every((id) => id === liveId))
  assert.ok(rosterCalls.includes(liveId))
  await app.quit(0)
})

test('/bg degrades every tab when the host services are missing', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)

  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /No workspaces match\./u)

  terminal.input('\t')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /The background job service is not available\./u)

  terminal.input('\t')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /The subagent service is not available\./u)

  terminal.input('\t')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /The Team service is not available\./u)

  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})

test('/jobs shows a job read error while the other tabs stay usable', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    jobs: {
      list: () => {
        throw new Error('jobs offline')
      },
    },
    agentTeams: {
      listTasks: () => [],
    },
    subagents: {
      listDescendants: async () => [],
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)

  terminal.input('/jobs')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Could not read this view: jobs offline/u)

  terminal.input('\t')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /No subagents in this session\./u)

  terminal.input('\t')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /No Team tasks in this session\./u)

  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})

test('restart replays job history, marks an unsettled run interrupted and hides fork parents', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const events = [
    event(
      'job/registered',
      { jobId: 'bash-exit', owner: 's1', kind: 'bash', label: 'exit run', startedAt: 1_000 },
      { seq: 1 },
    ),
    event(
      'job/settled',
      {
        jobId: 'bash-exit',
        owner: 's1',
        kind: 'bash',
        label: 'exit run',
        startedAt: 1_000,
        finishedAt: 2_000,
        status: 'killed',
        cause: 'teardown',
        producerReported: true,
        detail: 'cancelled by the user',
      },
      { seq: 2 },
    ),
    event(
      'job/registered',
      { jobId: 'bash-crash', owner: 's1', kind: 'bash', label: 'crashed', startedAt: 3_000 },
      { seq: 3 },
    ),
    event(
      'job/registered',
      { jobId: 'parent-job', owner: 'parent', kind: 'bash', label: 'parent work', startedAt: 4_000 },
      { seq: 4 },
    ),
    event(
      'job/settled',
      {
        jobId: 'parent-job',
        owner: 'parent',
        kind: 'bash',
        label: 'parent work',
        startedAt: 4_000,
        finishedAt: 5_000,
        status: 'completed',
        cause: 'producer',
        producerReported: true,
      },
      { seq: 5 },
    ),
  ]
  const query = {
    observeSession: async (id: string) => liveObservation(id, events),
    readSession: async () => {
      throw new Error('unused')
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query,
    jobs: { list: () => [] },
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start('s1')
  terminal.input('/jobs')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  const rendered = screen()
  assert.match(rendered, /bash-exit\s+·\s+cancelled\s+·\s+exit run/u, 'exit teardown is durable')
  assert.match(rendered, /bash-crash\s+·\s+interrupted\s+·\s+crashed/u, 'an unsettled row is interrupted')
  assert.doesNotMatch(rendered, /parent-job/u, 'fork-inherited parent jobs stay hidden')
  assert.doesNotMatch(rendered, /jobs\(●/u, 'history never lights the dock count')

  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})

test('a cold start hides subagent history from the dock but keeps it in /bg', async () => {
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const query = {
    observeSession: async (id: string) => {
      const observation = liveObservation(id) as Record<string, unknown>
      if (id !== 'child-ok' && id !== 'child-bad') return observation
      return {
        ...observation,
        projections: {
          values: { subagentTiming: { lastTurnCompleted: id === 'child-ok' } },
        },
      }
    },
    readSession: async () => {
      throw new Error('unused')
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query,
    jobs: { list: () => [] },
    subagents: {
      listDescendants: async () => [
        { kind: 'child', id: 'child-ok', mode: 'one-shot', label: 'helper-ok', activity: 'inactive' },
        { kind: 'child', id: 'child-bad', mode: 'one-shot', label: 'helper-bad', activity: 'inactive' },
      ],
    },
    cwd: '/tmp/project',
  })
  const theme = createTheme('256color')
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme,
    onExit: () => {},
  })
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start('s1')
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /subagents\(/u, 'a cold child never lights the dock')

  terminal.input('/subagents')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /helper-ok/u, 'the durable history stays in /bg')
  assert.match(screen(), /helper-bad/u)
  const okLine = tui.getScreenLines().find((line) => stripTerminalSequences(line).includes('helper-ok'))
  const badLine = tui.getScreenLines().find((line) => stripTerminalSequences(line).includes('helper-bad'))
  assert.ok(okLine?.includes('\u001b[1m'), 'the selected completed child uses selected bold')
  assert.ok(okLine?.includes(theme.success('●')) ?? false, 'the selected dot keeps its green outcome')
  assert.ok(badLine?.includes(theme.error('●')), 'a failed unselected child keeps its red outcome')
  terminal.input('\u001b[B')
  await settle()
  tui.renderNow(true)
  const movedOkLine = tui.getScreenLines().find((line) => stripTerminalSequences(line).includes('helper-ok'))
  assert.ok(movedOkLine?.includes(theme.success('●')), 'the completed child keeps its green outcome when unselected')

  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})

test('a thousand durable job rows open in /jobs and scroll to the end', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const events: Array<ReturnType<typeof event>> = []
  let seq = 1
  for (let index = 0; index < 1_000; index += 1) {
    const startedAt = 1_700_000_000_000 + index * 1_000
    const id = `bash-${String(index).padStart(4, '0')}`
    events.push(
      event(
        'job/registered',
        { jobId: id, owner: 's1', kind: 'bash', label: `task ${index}`, startedAt },
        { seq: seq++ },
      ),
    )
    events.push(
      event(
        'job/settled',
        {
          jobId: id,
          owner: 's1',
          kind: 'bash',
          label: `task ${index}`,
          startedAt,
          finishedAt: startedAt + 500,
          status: 'completed',
          cause: 'producer',
          producerReported: true,
        },
        { seq: seq++ },
      ),
    )
  }
  const query = {
    observeSession: async (id: string) => liveObservation(id, events),
    readSession: async () => {
      throw new Error('unused')
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query,
    jobs: { list: () => [] },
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start('s1')
  terminal.input('/jobs')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /\(1\/1000\)/u, 'the newest settled job leads')
  assert.match(screen(), /bash-0999/u)
  // PgDn must page the focused dock list, not the transcript behind it.
  for (let page = 0; page < 200; page += 1) terminal.input('\u001b[6~')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /\(1000\/1000\)/u)
  assert.match(screen(), /bash-0000/u, 'the oldest row is reachable')

  terminal.input('\u001b[5~')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /\(1000\/1000\)/u, 'PgUp pages back')
  assert.match(screen(), /bash-/u, 'the list stays visible after paging back')

  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})

/** One in-memory workspace registry with recorded mutations. */
test('workspace tab renames, creates and removes registrations', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const records = [sessionRecord('s1', '/tmp/project', 2), sessionRecord('s2', '/tmp/project', 1)]
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ['s1', 's2'] }],
  })
  const status = new SessionStatusStore()
  status.set('s1', 'failed')
  status.set('s2', 'running')
  const runtime = new DshRuntime({
    agents: registry,
    sessionStatus: status,
    sessionQuery: { ...fakeQuery(), listSessions: async () => records } as unknown as SessionQueryEngine,
    sessionProjectionCache: fakeCache({ s1: 'Fix login', s2: 'Write docs' }),
    workspaceRegistry: workspaces.registry,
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)
  assert.ok(workspaces.state.attached.includes('session-test'), 'the boot session joins its workspace')

  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /▾\s+●\s+Project A \[current\].*2 sessions/u)
  assert.match(screen(), /Fix login/u)
  assert.match(screen(), /Write docs/u)

  // The live rows are marked without reopening the view.
  status.set('s1', 'completed')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /●\s+Fix login/u)

  // Rename the workspace; the prompt is prefilled with the current title.
  terminal.input('\u001b[D')
  await settle()
  terminal.input('\u0012')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Rename workspace/u)
  terminal.input(' renamed')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.deepEqual(workspaces.state.titles, [{ id: 'w1', title: 'Project A renamed' }])
  assert.match(screen(), /Project A renamed/u)

  // Register a new directory.
  terminal.input('\u001bn')
  await settle()
  terminal.input('/tmp/newdir')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.deepEqual(workspaces.state.creates, [{ path: '/tmp/newdir' }])
  const selected = screen()
    .split('\n')
    .find((line) => line.includes('❯'))
  assert.ok(selected?.includes('newdir') ?? false, `new workspace selected: ${selected}`)

  // Removing a registration still asks for confirmation; cancelling keeps it.
  terminal.input('\u001bd')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Remove this workspace\?/u)
  terminal.input('\u001b')
  await settle()
  tui.renderNow(true)
  assert.deepEqual(workspaces.state.deletes, [])

  // Confirming removes the new registration.
  terminal.input('\u001bd')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Remove this workspace\?/u)
  terminal.input('\u001b[B')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.deepEqual(workspaces.state.deletes, ['w2'])
  assert.doesNotMatch(screen(), /newdir\s+·\s+0/u)

  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})

test('a workspace attach failure is a warning and the session still opens', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: [] }],
  })
  const entity = workspaces.entities[0] as unknown as {
    attachSession: (sessionId: string) => Promise<void>
  }
  entity.attachSession = async () => {
    throw new Error('workspace write failed')
  }
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    workspaceRegistry: workspaces.registry,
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)
  tui.renderNow(true)
  assert.match(screen(), /Could not add this session to its workspace: workspace write failed/u)
  await settle()
  await app.quit(0)
})

test('workspace sessions archive, pin and open, and new sessions use the workspace cwd', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const records = [
    sessionRecord('s1', '/tmp/project', 2),
    sessionRecord('s2', '/tmp/project', 1),
    sessionRecord('s3', '/tmp/other', 3),
  ]
  const observes: string[] = []
  const query = {
    ...fakeQuery(),
    // Include the session this process created so the board sees the same
    // live row a real corpus read would return.
    listSessions: async () => {
      const agent = registry.agent
      if (agent === undefined || records.some((row) => String(row.header.id) === String(agent.id))) {
        return records
      }
      return [...records, sessionRecord(String(agent.id), registry.metas.at(-1)?.cwd ?? '/tmp/project', 99)]
    },
    observeSession: async (id: string) => {
      observes.push(id)
      return liveObservation(id)
    },
  } as unknown as SessionQueryEngine
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [
      { id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ['s1', 's2'] },
      { id: 'w2', path: '/tmp/other', title: 'Other', sessionIds: ['s3'] },
    ],
  })
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: query,
    sessionProjectionCache: fakeCache({ s1: 'Fix login', s2: 'Write docs', s3: 'Other work' }),
    workspaceRegistry: workspaces.registry,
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)

  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  // The attached boot session is first; move down to the second recorded session.
  terminal.input('\u001b[B')
  await settle()
  terminal.input('\u001b[B')
  await settle()
  terminal.input('\u0010')
  await settle()
  tui.renderNow(true)
  assert.deepEqual(workspaces.state.pins, ['s2'])
  assert.match(screen(), /★ Write docs/u)

  // Ctrl+D archives the selected non-current session immediately: no
  // confirmation modal opens and the row disappears from the list.
  terminal.input('\u0004')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Archive this session\?/u, 'archiving opens no confirmation modal')
  assert.deepEqual(workspaces.state.archivedCalls, ['s2'])
  assert.doesNotMatch(screen(), /Write docs\s+·\s+just now/u)

  // Show archived rows and restore it.
  terminal.input('\u001ba')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /\[archived\]/u)
  const selectArchivedRow = async (): Promise<void> => {
    for (let step = 0; step < 10; step += 1) {
      tui.renderNow(true)
      const selected =
        screen()
          .split('\n')
          .find((line) => line.includes('❯')) ?? ''
      if (selected.includes('[archived]')) return
      terminal.input('\u001b[B')
      await settle()
    }
    assert.fail('archived row was not reachable')
  }
  await selectArchivedRow()
  terminal.input('\u0004')
  await settle()
  assert.deepEqual(workspaces.state.unarchivedCalls, ['s2'])

  // Open the other workspace's session: the App resumes it.
  terminal.input('\u001b[D')
  await settle()
  terminal.input('\u001b[D')
  await settle()
  terminal.input('\u001b[B')
  await settle()
  terminal.input('\u001b[C')
  await settle()
  terminal.input('\u001b[C')
  await settle()
  terminal.input('\r')
  await settle()
  assert.ok(observes.includes('s3'))

  // Ctrl+N creates the next session in the selected workspace.
  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  terminal.input('\u000e')
  await settle()
  terminal.input('seed')
  terminal.input('\r')
  await settle()
  assert.equal(registry.metas.at(-1)?.cwd, '/tmp/other')
  assert.equal(workspaces.state.attached.at(-1), String(registry.agent?.id))

  // Reopening the workspace lands on the new session's workspace and row.
  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /▾\s+Other \[current\].*2 sessions/u)
  assert.match(screen(), /❯\s+\(untitled\) \[current\]/u)

  await app.quit(0)
})

test('/bg reports a missing workspace service for registry actions', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)
  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  terminal.input('\u001bn')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /workspace service is not available/u)
  await app.quit(0)
})

test('workspace guards and failures stay non-destructive', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const records = [sessionRecord('session-test', '/tmp/project', 5), sessionRecord('s1', '/tmp/project', 2)]
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [
      {
        id: 'w1',
        path: '/tmp/project',
        title: 'Project A',
        sessionIds: ['session-test', 's1'],
      },
    ],
  })
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: { ...fakeQuery(), listSessions: async () => records } as unknown as SessionQueryEngine,
    sessionProjectionCache: fakeCache({ s1: 'Other session' }),
    workspaceRegistry: workspaces.registry,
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
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)
  terminal.input('/bg')
  terminal.input('\r')
  await settle()

  // The current workspace registration cannot be removed.
  terminal.input('\u001b[D')
  await settle()
  terminal.input('\u001bd')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Switch to a session in another workspace/u)
  assert.deepEqual(workspaces.state.deletes, [])

  // The current session cannot be archived.
  terminal.input('\u001b[C')
  await settle()
  terminal.input('\u0004')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Switch to another session before archiving/u)
  assert.deepEqual(workspaces.state.archivedCalls, [])

  // A registry failure becomes one notice, not a crash.
  terminal.input('\u001b[D')
  await settle()
  terminal.input('\u001bn')
  await settle()
  terminal.input('/nope')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Could not update the workspace: invalid path/u)
  assert.equal(workspaces.entities.length, 1)

  // Registering an existing directory reports that it already exists.
  terminal.input('\u001bn')
  await settle()
  terminal.input('/tmp/project')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Workspace already registered: Project A/u)

  // The rename prompt still works at 80×24.
  terminal.resize(80, 24)
  terminal.input('\u0012')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Rename workspace/u)
  terminal.input(' renamed')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Project A renamed/u)
  for (const line of tui.getScreenLines()) {
    assert.ok(visibleWidth(stripTerminalSequences(line)) <= 80, `line exceeds 80: ${stripTerminalSequences(line)}`)
  }

  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})
test('/jobs static running dots do not start the bg repaint timer', async (t) => {
  resetFixtureSeq()
  const h = createAppHarness({
    columns: 120,
    rows: 40,
    services: {
      jobs: {
        list: () => [{ id: 'bash-1', label: 'npm test', status: 'running' }],
      },
    },
    app: { startupHintMs: 0 },
  })
  const { terminal, tui, app, settle } = h
  await h.start()
  await h.live()

  t.mock.timers.enable({ apis: ['setInterval'] })
  terminal.input('/jobs')
  terminal.input('\r')
  await settle()

  let renders = 0
  tui.requestRender = () => {
    renders += 1
  }
  t.mock.timers.tick(80)
  assert.equal(renders, 0, 'a static running dot requests no animation frame')

  terminal.input('\u001b')
  await settle()
  const closed = renders
  t.mock.timers.tick(240)
  assert.equal(renders, closed, 'closing the modal leaves no repaint timer behind')

  await app.quit(0)
})

test('F1 no longer hides bg hints and they stay visible across reopen', async () => {
  resetFixtureSeq()
  const h = createAppHarness({ columns: 80, rows: 24, app: { startupHintMs: 0 } })
  const { terminal, tui, app, screen, settle } = h
  await h.start()
  await h.live()

  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Read-only/u)

  terminal.input('\u001bOP')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Read-only/u, 'F1 does not toggle the hint block')

  terminal.input('\u001b')
  await settle()
  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Read-only/u, 'hints stay visible after reopening the modal')

  // With no modal open, F1 is inert: the editor still reads "ab", not "a;b".
  terminal.input('\u001b')
  await settle()
  terminal.input('a')
  terminal.input('\u001bOP')
  terminal.input('b')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /ab/u)
  assert.doesNotMatch(screen(), /a;b/u)

  await app.quit(0)
})

test('/bg workspace paging expands by ten, resets and toggles all with Ctrl+A', async () => {
  resetFixtureSeq()
  const ids = Array.from({ length: 25 }, (_, index) => (index === 0 ? 'session-test' : `s${index}`))
  const records = ids.map((id, index) => sessionRecord(id, '/tmp/project', 1_000 - index))
  const titles = Object.fromEntries(ids.map((id, index) => [id, `Session ${String(index + 1).padStart(2, '0')}`]))
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ids }],
  })
  const h = createAppHarness({
    columns: 100,
    rows: 40,
    query: {
      ...fakeQuery(),
      listSessions: async () => records,
    } as unknown as SessionQueryEngine,
    services: {
      workspaceRegistry: workspaces.registry,
      sessionProjectionCache: fakeCache(titles),
    },
    app: { startupHintMs: 0 },
  })
  const { terminal, tui, screen, settle } = h
  const selected = (): string =>
    screen()
      .split('\n')
      .find((line) => line.includes('❯')) ?? ''
  const moveTo = async (needle: string, key: string): Promise<void> => {
    for (let step = 0; step < 80; step += 1) {
      tui.renderNow(true)
      if (selected().includes(needle)) return
      terminal.input(key)
      await settle(1)
    }
    assert.fail(`selection ${needle} was not reachable`)
  }

  try {
    await h.start()
    await h.live()
    terminal.input('/bg')
    terminal.input('\r')
    await settle()
    tui.renderNow(true)
    assert.match(screen(), /Project A.*25 sessions/u)
    assert.match(screen(), /Session 01/u)
    assert.match(screen(), /\/22\)/u, 'the initial list holds the workspace, twenty sessions and Show more')

    await moveTo('Show more (5 remaining)', '\u001b[B')
    assert.match(selected(), /Show more \(5 remaining\)/u)
    terminal.input('\u001b[C')
    await settle()
    tui.renderNow(true)
    assert.doesNotMatch(screen(), /Show more/u)
    assert.match(selected(), /Session 25/u)
    assert.match(screen(), /\/26\)/u)

    await moveTo('Project A', '\u001b[A')
    terminal.input('\u001b[D')
    await settle()
    tui.renderNow(true)
    assert.doesNotMatch(screen(), /Session 01/u)
    terminal.input('\u001b[C')
    await settle()
    tui.renderNow(true)
    assert.match(screen(), /\/22\)/u)
    await moveTo('Show more (5 remaining)', '\u001b[B')
    assert.match(selected(), /Show more \(5 remaining\)/u)
    terminal.input('\r')
    await settle()
    tui.renderNow(true)
    assert.doesNotMatch(screen(), /Show more/u)
    assert.match(selected(), /Session 25/u)

    terminal.input('\u0001')
    await settle()
    tui.renderNow(true)
    assert.match(screen(), /\/22\)/u)
    assert.match(selected(), /Project A/u)
    terminal.input('\u0001')
    await settle()
    tui.renderNow(true)
    assert.match(screen(), /\/26\)/u)

    terminal.input('\u001b')
    await settle()
    tui.renderNow(true)
    assert.doesNotMatch(screen(), /Background/u)
    terminal.input('/bg')
    terminal.input('\r')
    await settle()
    tui.renderNow(true)
    assert.match(screen(), /\/22\)/u)
    await moveTo('Show more (5 remaining)', '\u001b[B')
    assert.match(selected(), /Show more \(5 remaining\)/u)
    terminal.input('\u001b')
    await settle()
  } finally {
    await h.quit(0)
  }
})

test('Ctrl+Z toggles /bg fullscreen, hides the transcript and restores the dock modal and composer', async () => {
  resetFixtureSeq()
  const h = createAppHarness({
    columns: 100,
    rows: 40,
    query: {
      ...fakeQuery(),
      listSessions: async () => [sessionRecord('session-test', '/tmp/project', 1)],
    } as unknown as SessionQueryEngine,
    app: { startupHintMs: 0 },
  })
  const { terminal, tui, screen, settle } = h

  await h.start()
  const agent = await h.live()
  agent.emitSession(userMessage('TRANSCRIPT_MARKER'))
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /TRANSCRIPT_MARKER/u)
  assert.match(screen(), /ctrl\+c clear · ctrl\+d quit/u)
  assert.match(screen(), /ctx -- · -- tok\/s/u)

  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Background/u)
  assertModalHeight(tui, 40)
  assert.match(screen(), /TRANSCRIPT_MARKER/u, 'the normal dock modal keeps the transcript visible')

  let renders = 0
  const requestRender = tui.requestRender.bind(tui)
  tui.requestRender = (force?: boolean) => {
    renders += 1
    requestRender(force)
  }
  terminal.input('\u001a')
  await settle()
  assert.ok(renders > 0, 'toggling fullscreen requests a repaint')
  tui.renderNow(true)
  const full = screen()
  assertFullscreenHeight(tui, 100, 40)
  assert.match(full, /Background/u)
  assert.doesNotMatch(full, /TRANSCRIPT_MARKER/u)
  assert.doesNotMatch(full, /ctrl\+c clear · ctrl\+d quit/u)
  assert.doesNotMatch(full, /ctx -- · -- tok\/s/u)

  terminal.resize(80, 24)
  await settle()
  tui.renderNow(true)
  assertFullscreenHeight(tui, 80, 24)
  assert.doesNotMatch(screen(), /TRANSCRIPT_MARKER/u)
  terminal.resize(100, 40)
  await settle()
  tui.renderNow(true)
  assertFullscreenHeight(tui, 100, 40)

  terminal.input('\u001a')
  await settle()
  tui.renderNow(true)
  assertModalHeight(tui, 40)
  assert.match(screen(), /Background/u)
  assert.match(screen(), /TRANSCRIPT_MARKER/u, 'returning to the dock modal restores the transcript')

  terminal.input('\u001a')
  await settle()
  tui.renderNow(true)
  assertFullscreenHeight(tui, 100, 40)
  terminal.input('\u001b')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Background/u)
  assert.match(screen(), /TRANSCRIPT_MARKER/u)
  assert.match(screen(), /ctrl\+c clear · ctrl\+d quit/u)
  assert.match(screen(), /ctx -- · -- tok\/s/u)

  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assertModalHeight(tui, 40)
  assert.match(screen(), /Background/u)
  assert.match(screen(), /TRANSCRIPT_MARKER/u, 'a reopened background view starts as a normal modal')
  terminal.input('\u001b')
  await settle()
  await h.quit(0)
})

test('/bg fullscreen toggles on all four tabs and keeps each tab active', async () => {
  resetFixtureSeq()
  const records = [sessionRecord('session-test', '/tmp/project', 5)]
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ['session-test'] }],
  })
  const h = createAppHarness({
    columns: 100,
    rows: 40,
    query: {
      ...fakeQuery(),
      listSessions: async () => records,
    } as unknown as SessionQueryEngine,
    services: {
      workspaceRegistry: workspaces.registry,
      sessionProjectionCache: fakeCache({ 'session-test': 'Fix login' }),
      jobs: {
        list: () => [{ id: 'bash-1', label: 'build', status: 'completed' }],
      },
      agentTeams: {
        listTasks: () => [{ id: 'T1', subject: 'Fix the flaky test', status: 'in_progress' }],
      },
      subagents: {
        listDescendants: async () => [
          {
            kind: 'child',
            id: 'c1',
            path: 'reviewer/checker',
            mode: 'continuable',
            activity: 'inactive',
            outcome: 'completed',
          },
        ],
      },
    },
    app: { startupHintMs: 0 },
  })
  const { terminal, tui, screen, settle } = h

  await h.start()
  await h.live()
  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  const tabs = [
    { label: 'workspace', content: /Project A.*1 session/u },
    { label: 'jobs', content: /bash-1\s+·\s+completed\s+·\s+build/u },
    { label: 'subagents', content: /reviewer\/checker\s+·\s+continuable/u },
    { label: 'team', content: /T1\s+·\s+in progress\s+·\s+Fix the flaky test/u },
  ]
  for (let index = 0; index < tabs.length; index += 1) {
    const tab = tabs[index]
    assert.ok(tab !== undefined)
    if (index > 0) {
      terminal.input('\t')
      await settle()
      tui.renderNow(true)
    }
    assertModalHeight(tui, 40)
    assert.match(screen(), tab.content, `${tab.label}: content visible in the normal modal`)
    assert.match(screen(), /ctrl\+z/u, `${tab.label}: hint mentions ctrl+z`)

    terminal.input('\u001a')
    await settle()
    tui.renderNow(true)
    assertFullscreenHeight(tui, 100, 40)
    assert.match(screen(), tab.content, `${tab.label}: content survives fullscreen`)
    assert.match(screen(), /ctrl\+z/u, `${tab.label}: fullscreen hint keeps ctrl+z`)

    terminal.input('\u001a')
    await settle()
    tui.renderNow(true)
    assertModalHeight(tui, 40)
    assert.match(screen(), tab.content, `${tab.label}: content survives returning`)
  }
  terminal.input('\u001b')
  await settle()
  await h.quit(0)
})

test('fullscreen /bg shows list rows beyond the half-screen budget', async () => {
  resetFixtureSeq()
  const jobs = Array.from({ length: 50 }, (_, index) => ({
    id: `bash-${String(index + 1).padStart(2, '0')}`,
    label: `job ${String(index + 1).padStart(2, '0')}`,
    status: 'completed',
  }))
  const h = createAppHarness({
    columns: 100,
    rows: 40,
    services: {
      jobs: { list: () => jobs },
    },
    app: { startupHintMs: 0 },
  })
  const { terminal, tui, screen, settle } = h

  await h.start()
  await h.live()
  terminal.input('/jobs')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assertModalHeight(tui, 40)
  const normalJobs = screen()
    .split('\n')
    .filter((line) => /job \d\d/u.test(line)).length
  assert.ok(normalJobs > 0, 'the normal modal shows some jobs')
  assert.ok(normalJobs <= 20, `the normal modal stays within the half-screen list budget: ${normalJobs}`)
  assert.doesNotMatch(screen(), /job 30/u, 'the half-screen budget hides distant jobs')

  terminal.input('\u001a')
  await settle()
  tui.renderNow(true)
  assertFullscreenHeight(tui, 100, 40)
  const fullScreen = screen()
  const fullJobs = fullScreen.split('\n').filter((line) => /job \d\d/u.test(line)).length
  assert.ok(fullJobs > normalJobs, 'fullscreen shows more rows than the half-screen budget')
  assert.ok(fullJobs > 20, `fullscreen uses the full screen height: ${fullJobs}`)
  assert.match(fullScreen, /job 30/u)
  assert.ok((fullScreen.split('\n').at(-1)?.trim().length ?? 0) > 0, 'the modal reaches the final row')
  terminal.input('\u001b')
  await settle()
  await h.quit(0)
})

test('fullscreen PgDn and PgUp page the jobs list instead of jumping to its ends', async () => {
  resetFixtureSeq()
  const jobs = Array.from({ length: 50 }, (_, index) => ({
    id: `bash-${String(index + 1).padStart(2, '0')}`,
    label: `job ${String(index + 1).padStart(2, '0')}`,
    status: 'completed',
  }))
  const h = createAppHarness({
    columns: 100,
    rows: 40,
    services: {
      jobs: { list: () => jobs },
    },
    app: { startupHintMs: 0 },
  })
  const { terminal, tui, screen, settle } = h
  const selected = (): string =>
    screen()
      .split('\n')
      .find((line) => line.includes('❯')) ?? ''

  try {
    await h.start()
    await h.live()
    terminal.input('/jobs')
    terminal.input('\r')
    await settle()
    tui.renderNow(true)
    terminal.input('\u001a')
    await settle()
    tui.renderNow(true)
    assertFullscreenHeight(tui, 100, 40)
    assert.match(selected(), /job 01/u)

    terminal.input('\u001b[B')
    await settle()
    tui.renderNow(true)
    assert.match(selected(), /job 02/u)

    terminal.input('\u001b[6~')
    await settle()
    tui.renderNow(true)
    const paged = selected()
    assert.match(paged, /job \d\d/u)
    assert.doesNotMatch(paged, /job 50/u, 'PgDn advances one page instead of jumping to the last job')
    assert.doesNotMatch(paged, /job 02/u, 'PgDn moves away from the starting row')

    terminal.input('\u001b[5~')
    await settle()
    tui.renderNow(true)
    assert.match(selected(), /job 02/u, 'PgUp returns to the previous page start')
  } finally {
    terminal.input('\u001b')
    await settle()
    await h.quit(0)
  }
})

test('Ctrl+Z preserves workspace search, cursor, expansion and pagination', async () => {
  resetFixtureSeq()
  const ids = Array.from({ length: 45 }, (_, index) => (index === 0 ? 'session-test' : `s${index}`))
  const records = ids.map((id, index) => sessionRecord(id, '/tmp/project', 2_000 - index))
  const titles = Object.fromEntries(ids.map((id, index) => [id, `Session ${String(index + 1).padStart(2, '0')}`]))
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: ids }],
  })
  const h = createAppHarness({
    columns: 100,
    rows: 40,
    query: {
      ...fakeQuery(),
      listSessions: async () => records,
    } as unknown as SessionQueryEngine,
    services: {
      workspaceRegistry: workspaces.registry,
      sessionProjectionCache: fakeCache(titles),
    },
    app: { startupHintMs: 0 },
  })
  const { terminal, tui, screen, settle } = h
  const selected = (): string =>
    screen()
      .split('\n')
      .find((line) => line.includes('❯')) ?? ''
  const searchRow = (): string =>
    screen()
      .split('\n')
      .find((line) => line.trimStart().startsWith('> '))
      ?.trim() ?? ''
  const moveTo = async (needle: string, key: string): Promise<void> => {
    for (let step = 0; step < 120; step += 1) {
      tui.renderNow(true)
      if (selected().includes(needle)) return
      terminal.input(key)
      await settle(1)
    }
    assert.fail(`selection ${needle} was not reachable`)
  }

  try {
    await h.start()
    await h.live()
    terminal.input('/bg')
    terminal.input('\r')
    await settle()
    tui.renderNow(true)
    await moveTo('Show more (25 remaining)', '\u001b[B')
    terminal.input('\u001b[C')
    await settle()
    tui.renderNow(true)
    assert.match(selected(), /Show more \(15 remaining\)/u)

    terminal.input('session')
    await settle()
    tui.renderNow(true)
    assert.equal(searchRow(), '> session')
    assert.doesNotMatch(screen(), /Show more/u)
    const searchSelected = selected()

    terminal.input('\u001a')
    await settle()
    tui.renderNow(true)
    assertFullscreenHeight(tui, 100, 40)
    assert.equal(searchRow(), '> session', 'fullscreen keeps the search text')
    assert.equal(selected(), searchSelected, 'fullscreen keeps the selected row')
    assert.doesNotMatch(screen(), /Show more/u)

    terminal.input('\u001a')
    await settle()
    tui.renderNow(true)
    assertModalHeight(tui, 40)
    assert.equal(searchRow(), '> session')
    assert.equal(selected(), searchSelected)
    assert.doesNotMatch(screen(), /Show more/u)

    for (let step = 0; step < 7; step += 1) terminal.input('\u007f')
    await settle()
    tui.renderNow(true)
    assert.match(selected(), /Show more \(15 remaining\)/u)
    assert.match(screen(), /Session 30/u)
    assert.doesNotMatch(screen(), /Session 31/u)
    terminal.input('\u001b')
    await settle()
  } finally {
    await h.quit(0)
  }
})

test('Ctrl+Z inside /bg toggles fullscreen and never undoes pending; esc closes /bg while main esc cancels pending', async () => {
  resetFixtureSeq()
  const h = createAppHarness({
    columns: 100,
    rows: 40,
    app: { startupHintMs: 0 },
  })
  const { terminal, tui, screen, settle } = h

  await h.start()
  await h.live()
  const agent = h.registry.agent
  assert.ok(agent !== undefined)
  agent.mirrorInbox = true
  agent.status = 'running'
  terminal.input('interject one')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.equal(agent.inbox.nextStep.length, 1)
  assert.match(screen(), /Interjection · pending · esc undo/u)

  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assertModalHeight(tui, 40)
  assert.match(screen(), /Background/u)

  terminal.input('\u001a')
  await settle()
  tui.renderNow(true)
  assertFullscreenHeight(tui, 100, 40)
  assert.equal(agent.inbox.nextStep.length, 1, 'fullscreen toggle leaves the pending message alone')

  terminal.input('\u001a')
  await settle()
  tui.renderNow(true)
  assertModalHeight(tui, 40)
  assert.equal(agent.inbox.nextStep.length, 1, 'returning to the dock leaves the pending message alone')

  terminal.input('\u001b')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Background/u)
  assert.equal(agent.inbox.nextStep.length, 1, 'esc closes /bg without cancelling pending')
  assert.match(screen(), /Interjection · pending/u)

  terminal.input('\u001a')
  await settle()
  tui.renderNow(true)
  assert.equal(agent.inbox.nextStep.length, 1, 'ctrl+z on the main screen leaves pending alone')

  terminal.input('\u001b')
  await settle()
  tui.renderNow(true)
  assert.equal(agent.inbox.nextStep.length, 0)
  assert.equal(agent.cancels.length, 0, 'main esc cancels pending before interrupting the running agent')
  assert.doesNotMatch(screen(), /Interjection · pending/u)
  await h.quit(0)
})
