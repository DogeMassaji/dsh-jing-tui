import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { LlmAttemptId } from '@deepseek-ai/dsh-llm'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { DefaultsStore } from '../src/adapters/platform/preferences.js'
import { App } from '../src/app/tui-app.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeTerminal } from './fake-terminal.js'
import {
  assistantMessage,
  compactionEnd,
  compactionStart,
  compactionSummary,
  event,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'
import {
  createAppHarness,
  fakeQuery,
  fakeWorkspaceRegistry,
  liveObservation,
  Registry,
  startLive,
  tick,
} from './harness/app-harness.js'

test('app boots, streams, shows cards, resolves approval, cancels and restores the terminal', async () => {
  resetFixtureSeq()
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: join(tmpdir(), 'dsh-jing-tui') })
  let exitCode: number | undefined
  const h = createAppHarness({
    runtime,
    registry,
    onExit: (code) => {
      exitCode = code
    },
    app: { startupHintMs: 0 },
  })
  const { terminal, tui, app } = h

  await app.start()
  tui.renderNow(true)
  const boot = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(boot, /dsh-jing-tui/)
  assert.match(boot, /ctx --/)
  assert.match(boot, /ctx --/)

  terminal.input('hello')
  terminal.input('\r')
  await tick()
  const agent = registry.agent
  assert.ok(agent !== undefined)
  assert.equal(agent.followups.length, 1)

  agent.emitSession(userMessage('hello'))
  agent.emitStream({ type: 'start', attemptId: 'a1' as LlmAttemptId, revision: 1, turn: 1, step: 1 })
  agent.emitStream({
    type: 'chunk',
    attemptId: 'a1' as LlmAttemptId,
    revision: 2,
    index: 0,
    time: 1,
    chunk: { type: 'text-delta', index: 0, text: 'streaming ' },
  })
  agent.emitStream({
    type: 'chunk',
    attemptId: 'a1' as LlmAttemptId,
    revision: 3,
    index: 1,
    time: 2,
    chunk: { type: 'text-delta', index: 1, text: 'answer' },
  })
  tui.renderNow(true)
  assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /streaming answer/)

  agent.emitSession(assistantMessage('streaming answer'))
  agent.emitSession(toolCall('call-1', 'bash', '{"command":"npm test"}'))
  agent.emitSession(toolResult('call-1', 'ok', { meta: { output: 'ok', exitCode: 0 } }))
  tui.renderNow(true)
  const toolScreen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(toolScreen, /bash command="npm test"/)
  assert.match(toolScreen, /\bok\b/)
  assert.match(toolScreen, /npm test/)

  const approval = agent.emitApproval({
    agent: agent.asAgent(),
    toolName: 'bash',
    reason: 'run tests',
  } as unknown as ApprovalRequest)
  await tick()
  tui.renderNow(true)
  const approvalScreen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(approvalScreen, /Confirmation needed/)
  // The approval is a dock modal: it replaces the editor instead of covering
  // the transcript with an overlay, which also hides the status bar.
  assert.doesNotMatch(approvalScreen, /ctx (?:--|\d+%)/)
  terminal.input('\r')
  assert.equal(await approval, 'allowed-once')
  tui.renderNow(true)
  const afterApproval = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.doesNotMatch(afterApproval, /Confirmation needed/)
  assert.match(afterApproval, /ctx (?:--|\d+%)/)

  agent.emitSession(turnStart(2_000))
  agent.status = 'running'
  tui.renderNow(true)
  const running = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(running, /Working….*esc interrupt/u)
  terminal.input('\u001b')
  assert.equal(agent.cancels.length, 1)
  agent.emitSession(turnEnd('aborted', 3_000))
  agent.status = 'idle'
  await tick()
  tui.renderNow(true)
  assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /interrupted/)
  assert.doesNotMatch(stripTerminalSequences(tui.getScreenLines().join('\n')), /Working…/)
  terminal.input('\u0003')
  await tick()
  await tick()

  assert.equal(exitCode, 0)
  assert.equal(terminal.stopped, true)
  assert.match(terminal.output, /\u001b\[\?1049l/)
  // Exiting must restore the shell screen instead of repainting the transcript
  // and status bar onto the main screen.
  const afterAltScreen = terminal.output.slice(terminal.output.lastIndexOf('\u001b[?1049l'))
  assert.doesNotMatch(afterAltScreen, /Assistant|dsh-jing-tui|workspace/)
})

test('/new releases the live session and the next message starts a new one', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  let creates = 0
  const base = new Registry()
  const registry: AgentRegistryLike = {
    create: async () => {
      creates += 1
      return base.create()
    },
    resume: async () => base.resume(),
    get: () => base.agent?.asAgent(),
  }
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  let exited = false
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {
      exited = true
    },
  })

  await app.start()
  const first = await startLive(terminal, base)
  assert.equal(creates, 1)
  terminal.input('/new')
  terminal.input('\r')
  for (let step = 0; step < 3; step += 1) await tick()
  tui.renderNow(true)
  assert.doesNotMatch(stripTerminalSequences(tui.getScreenLines().join('\n')), /Could not/)
  // /new opens its replacement immediately instead of waiting for a message.
  assert.equal(creates, 2)

  terminal.input('still here')
  terminal.input('\r')
  for (let step = 0; step < 3; step += 1) await tick()
  assert.equal(creates, 2)
  assert.notEqual(base.agent, first)
  assert.equal(base.agent?.followups.length, 1)
  assert.equal(exited, false)
  await app.quit(0)
})

test('a Kitty Ctrl+T release does not toggle thinking a second time', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(assistantMessage('answer', 'visible reasoning'))
  tui.renderNow(true)
  const collapsed = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(collapsed, /Thinking…/)
  assert.doesNotMatch(collapsed, /Ctrl\+T to expand/)
  assert.doesNotMatch(collapsed, /visible reasoning/)

  terminal.input('\x1b[116;5u')
  tui.renderNow(true)
  const expanded = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(expanded, /Thinking…/)
  assert.match(expanded, /visible reasoning/)

  terminal.input('\x1b[116;5:3u')
  tui.renderNow(true)
  const afterRelease = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(afterRelease, /Thinking…/)
  assert.match(afterRelease, /visible reasoning/)
  await app.quit(0)
})

test('Ctrl+O expands tool output and collapses it again', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })

  await app.start()
  const agent = await startLive(terminal, registry)
  const output = Array.from({ length: 15 }, (_, index) => `row ${index + 1}`).join('\n')
  agent.emitSession(toolCall('call-1', 'bash', '{"command":"seq 15"}'))
  agent.emitSession(toolResult('call-1', output))
  tui.renderNow(true)
  const folded = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(folded, /bash/)
  assert.doesNotMatch(folded, /row 1\b/)
  assert.doesNotMatch(folded, /row 15/)

  terminal.input('\x0f')
  tui.renderNow(true)
  const expanded = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(expanded, /row 15/)
  assert.doesNotMatch(expanded, /ctrl\+o/)

  terminal.input('\x0f')
  tui.renderNow(true)
  const refolded = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.doesNotMatch(refolded, /row 15/)
  await app.quit(0)
})

test('turn end moves the completion clock to the Assistant label and appends the footer line', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const completedAt = new Date(2026, 11, 15, 17, 42, 5).getTime()
  const now = new Date(2026, 11, 15, 18, 0, 0).getTime()
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clock: () => now,
  })

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(userMessage('ship it'))
  agent.emitSession(turnStart(completedAt - 35_000))
  agent.emitSession(assistantMessage('done'))
  tui.renderNow(true)
  const before = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.doesNotMatch(before, /Completed in/)
  assert.doesNotMatch(before, /Assistant\s+17:42:05/)

  agent.emitSession(turnEnd('completed', completedAt))
  tui.renderNow(true)
  const screen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(screen, /Assistant\s+17:42:05/)
  assert.match(screen, /Completed in 35s\n/)
  assert.doesNotMatch(screen, /Completed in 35s ·/)
  await app.quit(0)
})

test('a new session shows context occupancy before its first turn ends', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  let pressure: { pressureTokens?: number; contextWindow?: number } = {}
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    tokenMeter: { contextPressure: () => pressure },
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(turnStart(1_000))
  pressure = { contextWindow: 100_000 }
  agent.emitSession(event('request/context', { provider: 'p', model: 'm', contextWindow: 100_000 }))
  pressure = { pressureTokens: 9_000, contextWindow: 100_000 }
  agent.emitSession(
    event('assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'assistant-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'model' },
      },
      stream: [],
      usage: { inputTokens: 2_000, outputTokens: 10, cacheReadTokens: 7_000, cacheWriteTokens: 0, totalTokens: 9_010 },
    }),
  )
  tui.renderNow(true)
  assert.match(screen(), /ctx 9% \(9k\/100k\)/)
  assert.doesNotMatch(screen(), /ctx --/)
  await app.quit(0)
})

test('the status bar refreshes context occupancy after compaction', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  let pressure: { pressureTokens?: number; projectedTokens?: number; contextWindow?: number } = {}
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    tokenMeter: { contextPressure: () => pressure },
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(turnStart(1_000))
  pressure = { pressureTokens: 543_466, projectedTokens: 543_608, contextWindow: 1_048_576 }
  agent.emitSession(event('request/context', { provider: 'p', model: 'm', contextWindow: 1_048_576 }))
  agent.emitSession(
    event('assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'assistant-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'model' },
      },
      stream: [],
      usage: {
        inputTokens: 100_000,
        outputTokens: 100,
        cacheReadTokens: 443_466,
        cacheWriteTokens: 0,
        totalTokens: 543_566,
      },
    }),
  )
  tui.renderNow(true)
  assert.match(screen(), /ctx 52% \(544k\/1M\)/)

  pressure = { pressureTokens: 543_466, projectedTokens: 135_317, contextWindow: 1_048_576 }
  agent.emitSession(compactionStart('c1'))
  agent.emitSession(compactionSummary('c1', 410_411))
  agent.emitSession(
    event(
      'user/message',
      {
        id: 'checkpoint-1',
        role: 'user',
        content: [{ type: 'text', text: 'condensed history' }],
        source: { kind: 'compact-checkpoint', compactionId: 'c1' },
      },
      { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 } },
    ),
  )
  agent.emitSession(compactionEnd('c1'))
  tui.renderNow(true)
  assert.match(screen(), /ctx 13% \(135k\/1M\)/)
  assert.doesNotMatch(screen(), /ctx 52%/)
  await app.quit(0)
})

test('dock shows the registered workspace title in the status bar', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: [] }],
  })
  const runtime = new DshRuntime({
    agents: new Registry(),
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

  await app.start()
  tui.renderNow(true)
  const screen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(screen, /Project A · -- · --/)
  assert.doesNotMatch(screen, /\/tmp\/project/)
  await app.quit(0)
})

test('status and dock refresh use cached workspace titles without reading the registry', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: '/tmp/project', title: 'Project A', sessionIds: [] }],
  })
  let listCalls = 0
  const originalList = workspaces.registry.list.bind(workspaces.registry)
  workspaces.registry.list = () => {
    listCalls += 1
    return originalList()
  }
  const status = new SessionStatusStore()
  const runtime = new DshRuntime({
    agents: new Registry(),
    sessionQuery: fakeQuery(),
    sessionStatus: status,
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  tui.renderNow(true)
  assert.match(screen(), /Project A · -- · --/)
  const callsAfterStart = listCalls
  assert.ok(callsAfterStart >= 1, 'startup loaded the title cache')
  status.set('session-test', 'completed')
  await tick()
  tui.renderNow(true)
  assert.equal(listCalls, callsAfterStart, 'status refresh never reads the workspace registry')
  assert.match(screen(), /Project A · -- · --/)

  workspaces.registry.list = () => {
    listCalls += 1
    throw new Error('registry offline')
  }
  status.set('session-test', 'failed')
  await tick()
  tui.renderNow(true)
  assert.equal(listCalls, callsAfterStart)
  assert.match(screen(), /Project A · -- · --/, 'the dock keeps the cached title on a refresh')
  await app.quit(0)
})

test('startup banner shows once and survives /new', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const runtime = new DshRuntime({ agents: new Registry(), sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    banner: { version: '9.9.9', dshVersion: '0.2.2-rc.5' },
    onExit: () => {},
  })

  await app.start()
  tui.renderNow(true)
  const boot = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(boot, /dsh-jing-tui v9\.9\.9 · DSH v0\.2\.2-rc\.5/)
  assert.match(boot, /Terminal UI for DeepSeek Harness\./)
  assert.equal((boot.match(/dsh-jing-tui v9\.9\.9/gu) ?? []).length, 1)

  terminal.input('/new')
  terminal.input('\r')
  await tick()
  await tick()
  tui.renderNow(true)
  const afterNew = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.doesNotMatch(afterNew, /Could not/u)
  assert.equal((afterNew.match(/dsh-jing-tui v9\.9\.9/gu) ?? []).length, 1)
  await app.quit(0)
})

test('the startup banner adds no session events and observes the same live cut', async () => {
  resetFixtureSeq()
  const events = [userMessage('history'), assistantMessage('old answer')]

  const boot = async (withBanner: boolean) => {
    const terminal = new FakeTerminal()
    const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
    const registry = new Registry()
    const observations: string[][] = []
    const query = {
      observeSession: async (id: string) => {
        observations.push(events.map((event) => event.type))
        return liveObservation(id, events)
      },
      listSessions: async () => [],
      readTitleSnapshots: async () => [],
    } as unknown as SessionQueryEngine
    const runtime = new DshRuntime({ agents: registry, sessionQuery: query, cwd: '/tmp/project' })
    const app = new App({
      tui,
      terminal,
      runtime,
      i18n: new I18n(en),
      theme: createTheme('256color'),
      ...(withBanner ? { banner: { version: '9.9.9', dshVersion: '0.2.2-rc.5' } } : {}),
      onExit: () => {},
    })

    // Resume instead of seeding a message: the startup path must not send
    // anything, so `followups === 0` below stays an honest assertion.
    await app.start('session-test')
    tui.renderNow(true)
    const screen = stripTerminalSequences(tui.getScreenLines().join('\n'))
    const followups = registry.agent?.followups.length ?? -1
    await app.quit(0)
    return { observations, followups, screen }
  }

  const withoutBanner = await boot(false)
  const withBanner = await boot(true)

  // Banners are view-only: both boots observe the same live cut exactly once
  // and never send a message to the agent on their own.
  assert.deepEqual(withBanner.observations, withoutBanner.observations)
  assert.equal(withBanner.observations.length, 1)
  assert.equal(withoutBanner.followups, 0)
  assert.equal(withBanner.followups, 0)
  assert.match(withoutBanner.screen, /history/u)
  assert.match(withBanner.screen, /history/u)
  assert.match(withBanner.screen, /old answer/u)
})

test('/settings persists a view preference and restores it on startup', async () => {
  resetFixtureSeq()
  const dir = mkdtempSync(join(tmpdir(), 'jing-settings-'))
  const path = join(dir, 'defaults.json')
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const boot = (): {
    app: App
    terminal: FakeTerminal
    tui: TuiAltScreen
    screen: () => string
  } => {
    const terminal = new FakeTerminal()
    const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
    const runtime = new DshRuntime({
      agents: new Registry(),
      sessionQuery: fakeQuery(),
      defaults: new DefaultsStore({ path }),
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
    return { app, terminal, tui, screen: () => stripTerminalSequences(tui.getScreenLines().join('\n')) }
  }
  try {
    const first = boot()
    await first.app.start()
    first.terminal.input('/settings')
    first.terminal.input('\r')
    await settle()
    first.tui.renderNow(true)
    assert.match(first.screen(), /Settings/u)
    assert.match(first.screen(), /Search settings/u)
    assert.match(first.screen(), /❯ steps view +after turn/u)
    assert.match(first.screen(), / +thinking view +fold/u)
    assert.match(first.screen(), / {2}tools view +fold/u)

    // Move to thinking to read its hint, then filter to tools.
    first.terminal.input('\u001b[B')
    await settle()
    first.tui.renderNow(true)
    assert.match(first.screen(), /Thinking blocks in the transcript/u)
    for (const char of 'tools') first.terminal.input(char)
    await settle()
    first.tui.renderNow(true)
    assert.doesNotMatch(first.screen(), /thinking view/u)
    assert.match(first.screen(), /❯ tools view +fold/u)
    assert.match(first.screen(), /Tool output cards/u)
    first.terminal.input('\u001b[C')
    await settle()
    first.tui.renderNow(true)
    assert.match(first.screen(), /❯ tools view +expand/u)

    // Clearing the query restores all rows; move to thinking and flip it.
    for (let step = 0; step < 5; step += 1) first.terminal.input('\u007f')
    first.terminal.input('\u001b[B')
    first.terminal.input('\u001b[C')
    await settle()
    first.tui.renderNow(true)
    assert.match(first.screen(), /❯ thinking view +expand/u)

    // ctrl+c closes the single-level modal.
    first.terminal.input('\u0003')
    await settle()
    first.tui.renderNow(true)
    assert.doesNotMatch(first.screen(), /Settings/u)

    // Reopening seeds from the live TranscriptView: both changes applied at once,
    // not only when the next app starts.
    first.terminal.input('/settings')
    first.terminal.input('\r')
    await settle()
    first.tui.renderNow(true)
    first.terminal.input('\u001b[B')
    await settle()
    first.tui.renderNow(true)
    assert.match(first.screen(), /❯ thinking view +expand/u)
    assert.match(first.screen(), / {2}tools view +expand/u)
    first.terminal.input('\u001b')
    await settle()

    const saved = JSON.parse(readFileSync(path, 'utf8')) as {
      preset: string
      settings: { stepsView: string; thinkingView: string; toolsView: string }
    }
    assert.equal(saved.settings.stepsView, 'afterTurn')
    assert.equal(saved.settings.thinkingView, 'expand')
    assert.equal(saved.settings.toolsView, 'expand')
    assert.equal(saved.preset, 'standard', 'existing fields stay intact')
    await first.app.quit(0)

    // A fresh app applies the persisted settings before the modal is opened.
    const second = boot()
    await second.app.start()
    second.terminal.input('/settings')
    second.terminal.input('\r')
    await settle()
    second.tui.renderNow(true)
    second.terminal.input('\u001b[B')
    await settle()
    second.tui.renderNow(true)
    assert.match(second.screen(), /❯ thinking view +expand/u)
    assert.match(second.screen(), / {2}tools view +expand/u)
    second.terminal.input('\u001b')
    await second.app.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('running sends show pending rows with esc undo and ctrl+z leaves them untouched', async () => {
  resetFixtureSeq()
  const dir = mkdtempSync(join(tmpdir(), 'jing-interject-'))
  const path = join(dir, 'defaults.json')
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const pendingAt = new Date(2026, 11, 11, 20, 26, 1).getTime()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    defaults: new DefaultsStore({ path }),
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clock: () => pendingAt,
    startupHintMs: 0,
    copyButtonMode: 'always',
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  try {
    await app.start()
    const agent = await startLive(terminal, registry)
    agent.mirrorInbox = true
    agent.status = 'running'

    terminal.input('interject one')
    terminal.input('\r')
    await settle()
    tui.renderNow(true)
    assert.equal(agent.steers.length, 1)
    assert.match(screen(), /You  20:26:01 \[copy\] · Interjection · pending · esc undo/u)
    assert.match(screen(), /Interjection · pending · esc undo/u)
    assert.match(screen(), /interject one/u)

    terminal.input('\u001a')
    await settle()
    tui.renderNow(true)
    assert.equal(agent.inbox.nextStep.length, 1, 'ctrl+z no longer undoes pending on the main screen')
    assert.match(screen(), /Interjection · pending · esc undo/u)

    terminal.input('\u001b')
    await settle()
    tui.renderNow(true)
    assert.equal(agent.inbox.nextStep.length, 0)
    assert.doesNotMatch(screen(), /Interjection · pending/u)

    terminal.input('first')
    terminal.input('\r')
    await settle()
    terminal.input('second')
    terminal.input('\r')
    await settle()
    tui.renderNow(true)
    assert.equal(agent.inbox.nextStep.length, 2)

    terminal.input('\u001a')
    await settle()
    tui.renderNow(true)
    assert.equal(agent.inbox.nextStep.length, 2, 'ctrl+z leaves both pending messages alone')

    terminal.input('\u001b')
    await settle()
    tui.renderNow(true)
    assert.equal(agent.inbox.nextStep.length, 1)
    assert.match(screen(), /first/u)
    assert.doesNotMatch(screen(), /second/u, 'esc cancels the newest pending message first')

    const claimed = agent.inbox.nextStep[0]
    assert.ok(claimed !== undefined)
    agent.claimInbox(claimed.id)
    await settle()
    tui.renderNow(true)
    assert.doesNotMatch(screen(), /pending/u)

    terminal.input('/settings')
    terminal.input('\r')
    await settle()
    for (const char of 'send') terminal.input(char)
    terminal.input('\u001b[C')
    await settle()
    terminal.input('\u001b')
    await settle()
    const saved = JSON.parse(readFileSync(path, 'utf8')) as {
      settings: { sendWhileRunning: string }
    }
    assert.equal(saved.settings.sendWhileRunning, 'queue')

    terminal.input('queued next')
    terminal.input('\r')
    await settle()
    tui.renderNow(true)
    assert.equal(agent.followups.length, 1)
    assert.match(screen(), /You  20:26:01 \[copy\] · Queued · pending · esc undo/u)
    assert.match(screen(), /Queued · pending · esc undo/u)
    assert.match(screen(), /queued next/u)

    assert.equal(agent.inbox.nextTurn.length, 1)

    terminal.input('\u001a')
    await settle()
    tui.renderNow(true)
    assert.equal(agent.inbox.nextTurn.length, 1, 'ctrl+z leaves a queued pending message alone')
    assert.match(screen(), /Queued · pending · esc undo/u)

    terminal.input('/new')
    terminal.input('\r')
    await settle()
    tui.renderNow(true)
    assert.doesNotMatch(screen(), /Queued · pending/u)
    assert.equal(agent.inbox.nextTurn.length, 1, 'the old session keeps its own inbox')
  } finally {
    await app.quit(0)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a busy exit warning renders after a pending row created at the same fold point', async () => {
  resetFixtureSeq()
  const h = createAppHarness({ columns: 120, rows: 40, app: { startupHintMs: 0 } })
  await h.start()
  const agent = await h.live()
  agent.emitSession(userMessage('durable history'))
  agent.mirrorInbox = true
  agent.emitStatus('running')
  h.input('pending after stop')
  h.input('\r')
  await h.settle()
  h.render()
  assert.equal(agent.inbox.nextStep.length, 1)
  assert.match(h.screen(), /pending after stop/u)

  agent.emitStatus('idle')
  await h.settle()
  h.render()
  assert.match(h.screen(), /pending after stop/u)

  h.input('\u0011')
  await h.settle()
  h.render()
  const text = h.screen()
  const warning = 'Cannot exit the current session while it is still working.'
  const pendingIndex = text.indexOf('pending after stop')
  const warningIndex = text.indexOf(warning)
  assert.ok(pendingIndex >= 0, 'the pending row stays visible')
  assert.ok(warningIndex >= 0, `busy warning missing: ${text}`)
  assert.ok(pendingIndex < warningIndex, `the pending row must render before the warning: ${text}`)
  await h.quit(0)
})

test('esc clears pending so ctrl+q exits the session without the busy warning', async () => {
  resetFixtureSeq()
  const h = createAppHarness({ columns: 120, rows: 40, app: { startupHintMs: 0 } })
  await h.start()
  const agent = await h.live()
  agent.emitSession(userMessage('durable history'))
  agent.mirrorInbox = true
  agent.emitStatus('running')
  h.input('pending before exit')
  h.input('\r')
  await h.settle()
  h.render()
  assert.equal(agent.inbox.nextStep.length, 1)
  assert.match(h.screen(), /pending before exit/u)

  agent.emitStatus('idle')
  await h.settle()
  h.render()
  assert.equal(agent.inbox.nextStep.length, 1, 'the pending message outlives the running turn')
  assert.match(h.screen(), /pending before exit/u)

  h.input('\u001b')
  await h.settle()
  h.render()
  assert.equal(agent.inbox.nextStep.length, 0, 'main-screen esc cancels the pending message')
  assert.equal(agent.cancels.length, 0, 'esc cancels pending without interrupting the idle agent')
  assert.doesNotMatch(h.screen(), /pending before exit/u)

  const metasBeforeExit = h.registry.metas.length
  h.input('\u0011')
  await h.settle()
  h.render()
  assert.doesNotMatch(
    h.screen(),
    /Cannot exit the current session while it is still working\./u,
    'ctrl+q does not refuse after the pending message was cancelled',
  )
  assert.ok(
    h.registry.metas.length > metasBeforeExit || h.registry.agent !== agent,
    'ctrl+q leaves the current session once pending is cleared',
  )
  await h.quit(0)
})

test('ctrl+c clears an idle draft and ctrl+d needs two presses when input remains', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp/project',
  })
  let exitCode: number | undefined
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: (code) => {
      exitCode = code
    },
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  terminal.input('draft text')
  tui.renderNow(true)
  assert.match(screen(), /draft text/u)

  // Idle with text: ctrl+c clears the prompt and keeps the TUI alive.
  terminal.input('\u0003')
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /draft text/u)
  assert.equal(exitCode, undefined)

  // ctrl+d with text arms a two-press exit and leaves the draft intact.
  terminal.input('zebra')
  tui.renderNow(true)
  terminal.input('\u0004')
  tui.renderNow(true)
  assert.equal(exitCode, undefined)
  assert.match(screen(), /zebra/u)
  assert.match(screen(), /input present · press ctrl\+d again to quit/u)

  terminal.input('\u0004')
  await tick()
  assert.equal(exitCode, 0, 'a second ctrl+d within the window exits')
})

test('esc interrupts a running turn even with a draft and keeps the draft', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp/project',
  })
  let exitCode: number | undefined
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: (code) => {
      exitCode = code
    },
  })

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitStatus('running')
  agent.emitSession(turnStart())
  terminal.input('keep me')
  await tick()
  tui.renderNow(true)
  // While working, the dock row carries the shortcuts that are actually usable.
  const workingScreen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(workingScreen, /Working….*esc interrupt/u)
  assert.match(workingScreen, /keep me/u)
  assert.doesNotMatch(workingScreen, /ctrl\+o tools|ctrl\+t thinking/u)
  terminal.input('\u001b')
  await tick()
  assert.equal(agent.cancels.length, 1)
  assert.equal(app.editorText, 'keep me')
  assert.equal(exitCode, undefined)
  agent.emitStatus('idle')
  await app.quit(0)
  assert.equal(exitCode, 0)
})

test('working row shows compaction and settles interrupted when it ends', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp/project',
  })
  let now = 1_000
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clock: () => now,
    startupHintMs: 0,
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitStatus('running')
  agent.emitSession(turnStart(now))
  tui.renderNow(true)
  assert.match(screen(), /Working…/)

  agent.emitSession(compactionStart('c1'))
  tui.renderNow(true)
  assert.match(screen(), /Compacting context…/)
  assert.doesNotMatch(screen(), /Working…/)

  now += 400
  agent.emitSession(compactionEnd('c1'))
  tui.renderNow(true)
  assert.match(screen(), /Working…/)
  assert.doesNotMatch(screen(), /Compacting context…/)

  now += 1_000
  agent.emitSession(turnEnd('error', now))
  agent.status = 'idle'
  tui.renderNow(true)
  assert.match(screen(), /interrupted/)
  // The marker is durable presentation state, not a one-frame flash.
  tui.renderNow(true)
  assert.match(screen(), /interrupted/)

  // Manual `/compact` runs outside a turn; finishing it settles the previous
  // abnormal outcome instead of leaving `interrupted` on screen forever.
  now += 500
  agent.emitSession(compactionStart('c2'))
  tui.renderNow(true)
  assert.match(screen(), /Compacting context…/)
  assert.doesNotMatch(screen(), /interrupted/)

  now += 500
  agent.emitSession(compactionEnd('c2'))
  tui.renderNow(true)
  assert.match(screen(), /ctrl\+d quit/)
  assert.doesNotMatch(screen(), /interrupted/)
  assert.doesNotMatch(screen(), /Compacting context…/)

  // A later abnormal turn is still cleared by its own next `turn/start`.
  now += 500
  agent.emitSession(turnStart(now))
  now += 500
  agent.emitSession(turnEnd('aborted', now))
  tui.renderNow(true)
  assert.match(screen(), /interrupted/)

  now += 500
  agent.emitSession(turnStart(now))
  tui.renderNow(true)
  assert.match(screen(), /Working…/)
  assert.doesNotMatch(screen(), /interrupted/)

  // An idle session can compact too; the row returns to the idle hint after.
  now += 1_000
  agent.emitSession(turnEnd('completed', now))
  agent.status = 'idle'
  tui.renderNow(true)
  assert.match(screen(), /ctrl\+d quit/)

  now += 500
  agent.emitSession(compactionStart('c3'))
  tui.renderNow(true)
  assert.match(screen(), /Compacting context…/)

  now += 500
  agent.emitSession(compactionEnd('c3'))
  tui.renderNow(true)
  assert.match(screen(), /ctrl\+d quit/)
  assert.doesNotMatch(screen(), /Compacting context…/)

  await app.quit(0)
})

test('working label drives the shared 80 ms repaint timer', async (t) => {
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
    clock: () => 1_000,
    startupHintMs: 0,
  })

  await app.start()
  const agent = await startLive(terminal, registry)
  let renders = 0
  tui.requestRender = () => {
    renders += 1
  }

  t.mock.timers.enable({ apis: ['setInterval'] })
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()
  const working = renders
  t.mock.timers.tick(80)
  assert.ok(renders > working, 'the working spinner requests a repaint')

  agent.emitSession(turnEnd('completed', 2_000))
  agent.status = 'idle'
  await tick()
  const settled = renders
  t.mock.timers.tick(240)
  assert.equal(renders, settled, 'an idle row stops the spinner timer')

  agent.emitSession(compactionStart('c1'))
  await tick()
  const compacting = renders
  t.mock.timers.tick(80)
  assert.ok(renders > compacting, 'the compacting spinner requests a repaint')

  agent.emitSession(compactionEnd('c1'))
  await tick()
  const done = renders
  t.mock.timers.tick(240)
  assert.equal(renders, done, 'a finished compaction stops the spinner timer')

  await app.quit(0)
})

test('ctrl+t and ctrl+o persist the view settings and idle shows the hint row', async () => {
  resetFixtureSeq()
  const dir = mkdtempSync(join(tmpdir(), 'jing-toggle-'))
  const path = join(dir, 'defaults.json')
  try {
    const terminal = new FakeTerminal()
    const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
    const runtime = new DshRuntime({
      agents: new Registry(),
      sessionQuery: fakeQuery(),
      defaults: new DefaultsStore({ path }),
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
    const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

    await app.start()
    await tick()
    await tick()
    tui.renderNow(true)
    // Idle keeps the shortcut row (no Working… label).
    assert.match(screen(), /ctrl\+d quit/u)
    assert.doesNotMatch(screen(), /Working…/u)

    terminal.input('\u0014')
    await tick()
    assert.equal(
      (JSON.parse(readFileSync(path, 'utf8')) as { settings: { thinkingView: string } }).settings.thinkingView,
      'expand',
    )

    terminal.input('\u000f')
    await tick()
    assert.equal(
      (JSON.parse(readFileSync(path, 'utf8')) as { settings: { toolsView: string } }).settings.toolsView,
      'expand',
    )
    await app.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
/** Two providers with distinct models; every model advertises low/high. */
