import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { LlmAttemptId, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { readGitBranch } from '../src/adapters/platform/git.js'
import { DefaultsStore } from '../src/adapters/platform/preferences.js'
import { DialogHost } from '../src/app/dialog-host.js'
import { PromptService } from '../src/app/prompt-service.js'
import { App } from '../src/app/tui-app.js'
import type { AgentPresetsLike } from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeScheduler } from './fake-scheduler.js'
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
import { fakeWorkspaceRegistry } from './harness/app-harness.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** Drive the draft through its first message, then keep the inbox clean. */
async function startLive(terminal: FakeTerminal, registry: { agent: FakeAgent | undefined }): Promise<FakeAgent> {
  terminal.input('seed')
  terminal.input('\r')
  for (let step = 0; step < 4; step += 1) await tick()
  const agent = registry.agent
  assert.ok(agent !== undefined)
  agent.followups.length = 0
  return agent
}

class Registry implements AgentRegistryLike {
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

function liveObservation(id: string, events: readonly unknown[] = []): unknown {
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

function fakeQuery(): SessionQueryEngine {
  return {
    observeSession: async (id: string) => liveObservation(id),
    readSession: async () => {
      throw new Error('the adapter must not read the log')
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
}

test('app boots, streams, shows cards, resolves approval, cancels and restores the terminal', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: join(tmpdir(), 'dsh-jing-tui') })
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
    startupHintMs: 0,
  })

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
  assert.match(running, /Working…/)
  terminal.input('\u0003')
  assert.equal(agent.cancels.length, 1)
  agent.emitSession(turnEnd('aborted', 3_000))
  agent.status = 'idle'
  await tick()
  tui.renderNow(true)
  assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /Interrupted/)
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
  assert.match(collapsed, /Thinking\.\.\./)
  assert.doesNotMatch(collapsed, /Ctrl\+T to expand/)
  assert.doesNotMatch(collapsed, /visible reasoning/)

  terminal.input('\x1b[116;5u')
  tui.renderNow(true)
  const expanded = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(expanded, /Thinking\.\.\./)
  assert.match(expanded, /visible reasoning/)

  terminal.input('\x1b[116;5:3u')
  tui.renderNow(true)
  const afterRelease = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(afterRelease, /Thinking\.\.\./)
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

test('status bar reports permission, branch and composed preset, and follows /permission', async () => {
  resetFixtureSeq()
  const root = mkdtempSync(join(tmpdir(), 'jing-status-'))
  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  try {
    const terminal = new FakeTerminal()
    terminal.columns = 120
    const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
    const registry = new Registry()
    const permission = { preset: 'workspace-write' }
    const runtime = new DshRuntime({
      agents: registry,
      sessionQuery: fakeQuery(),
      commands: fakePermissionCommands(permission),
      permissionPresets: { current: () => permission.preset },
      agentPresets: fakePresets(),
      cwd: root,
    })
    const app = new App({
      tui,
      terminal,
      runtime,
      i18n: new I18n(en),
      theme: createTheme('256color'),
      onExit: () => {},
      readGitBranch,
    })
    const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

    await app.start()
    await startLive(terminal, registry)
    tui.renderNow(true)
    assert.match(screen(), /workspace-write/)
    assert.match(screen(), /· main/)
    assert.match(screen(), /-- · standard/)

    terminal.input('/permission danger-full-access')
    terminal.input('\r')
    await tick()
    tui.renderNow(true)
    assert.match(screen(), /danger-full-access/)
    assert.doesNotMatch(screen(), /workspace-write/)
    await app.quit(0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('status bar reads the global default effort when the session has none', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const runtime = new DshRuntime({
    agents: new Registry(),
    sessionQuery: fakeQuery(),
    agentPresets: fakePresets(),
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'p1', model: 'm1', reasoningEffort: 'high' as ReasoningEffortId }),
      saveSelection: async () => {},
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  tui.renderNow(true)
  assert.match(screen(), /fake-model · high · ctx -- · -- tok\/s/u)
  await app.quit(0)
})

test('status bar shows the live token rate while streaming and clears at turn end', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const terminal = new FakeTerminal()
  terminal.columns = 120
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
    scheduler,
    startupHintMs: 0,
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(turnStart(10_000))
  agent.emitStream({ type: 'start', attemptId: 'rate-1' as LlmAttemptId, revision: 1, turn: 1, step: 1 })
  scheduler.advance(1_000)
  agent.emitStream({
    type: 'chunk',
    attemptId: 'rate-1' as LlmAttemptId,
    revision: 2,
    index: 0,
    time: 11_000,
    chunk: { type: 'text-delta', index: 0, text: 'x'.repeat(400) },
  })
  scheduler.advance(1_000)
  tui.renderNow(true)
  assert.match(screen(), /fake-model · -- · ctx -- · 50 tok\/s$/mu)

  agent.emitSession(turnEnd('completed', 12_000))
  tui.renderNow(true)
  assert.match(screen(), /fake-model · -- · ctx -- · 50 tok\/s$/mu, 'the final rate stays visible after the turn')
  scheduler.advance(5_000)
  tui.renderNow(true)
  assert.match(screen(), /fake-model · -- · ctx -- · 50 tok\/s$/mu, 'idle time does not zero the session rate')
  await app.quit(0)
})

test('the model picker saves the chosen effort as the global default', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const saved: Array<{ provider: string; model: string; reasoningEffort?: ReasoningEffortId }> = []
  let currentDefault: { provider: string; model: string; reasoningEffort?: ReasoningEffortId } = {
    provider: 'p1',
    model: 'm1',
  }
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    agentPresets: fakePresets(),
    agentDefaultModel: {
      currentSelection: () => currentDefault,
      saveSelection: async (next) => {
        currentDefault = next
        saved.push(next)
      },
    },
    llm: {
      listProviders: () => [{ id: 'p1', name: 'P1' }],
      listModels: async () => [{ provider: 'p1', id: 'm1', name: 'Model one' }],
      resolveModelInfo: async () => ({
        provider: 'p1',
        id: 'm1',
        name: 'Model one',
        context: { contextWindow: 64_000 },
        reasoning: {
          efforts: [
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High' },
          ],
          defaultEffort: 'high',
        },
      }),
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }

  await app.start()
  await startLive(terminal, registry)
  await settle()
  tui.renderNow(true)
  // No model default is seeded at startup; the adapter default is display-only.
  assert.deepEqual(saved, [])
  assert.match(screen(), /fake-model · high · ctx -- · -- tok\/s/u)

  terminal.input('/model')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/u)
  assert.match(screen(), /p1\/m1/u)

  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Reasoning effort/u)
  assert.doesNotMatch(screen(), /\bdefault\b/u)

  // High is preselected; move to Low and apply.
  terminal.input('\u001b[B')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.deepEqual(saved.at(-1), { provider: 'p1', model: 'm1', reasoningEffort: 'low' })
  assert.match(screen(), /m1 · low · ctx -- · -- tok\/s/u)

  // Reopening marks the chosen pair as the global default.
  terminal.input('/model')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /p1\/m1 · Model one \(default\)/u)
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Low \(default\)/u)
  terminal.input('\u001b')
  terminal.input('\u001b')
  await tick()
  await app.quit(0)
})

test('/permission lists the catalog in the dock and applies full access directly', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 100
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  class FakePermissionState {
    preset = 'workspace-write'

    current(): string {
      return this.preset
    }

    catalog(): { options: Array<{ value: string; name: string }> } {
      return {
        options: [
          { value: 'workspace-write', name: 'Workspace Write' },
          { value: 'danger-full-access', name: 'Full access' },
        ],
      }
    }

    set(_session: unknown, name: string): void {
      this.preset = name
    }
  }
  const state = new FakePermissionState()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    permissionPresets: state,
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
  await startLive(terminal, registry)
  tui.renderNow(true)
  assert.match(screen(), /workspace-write/u)

  terminal.input('/permission')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /Permission preset/u)
  assert.match(screen(), /❯ · workspace-write — Workspace Write \(default\)/u)
  assert.match(screen(), /danger-full-access — Full access/u)

  // Full access is applied on the first Enter: no risk confirmation step.
  terminal.input('\u001b[B')
  terminal.input('\r')
  await tick()
  await tick()
  tui.renderNow(true)
  assert.equal(state.preset, 'danger-full-access')
  assert.doesNotMatch(screen(), /Enable full access\?/u)
  assert.match(screen(), /danger-full-access/u)

  // Reopening marks the new current value; Esc keeps it.
  terminal.input('/permission')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /· danger-full-access — Full access/u)
  terminal.input('\u001b')
  await tick()
  tui.renderNow(true)
  assert.equal(state.preset, 'danger-full-access')
  await app.quit(0)
})

test('switching sessions closes a picker and settles its pending command', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 100
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    permissionPresets: {
      current: () => 'workspace-write',
      catalog: () => ({ options: [{ value: 'workspace-write', name: 'Workspace Write' }] }),
      set: () => {},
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  tui.renderNow(true)
  terminal.input('/permission')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /Permission preset/u)

  // The UI disables the editor while a picker is open, but a session switch
  // can still start from elsewhere; it must cancel the orphaned picker.
  await app.switchSession()
  await tick()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Permission preset/u)

  // The app remains usable: a fresh picker opens on the new session.
  terminal.input('/permission')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /Permission preset/u)
  await app.quit(0)
})

test('/preset lists presets in the dock and switches on a blank session', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 100
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  let composed = 'standard'
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    agentPresets: {
      available: true,
      list: async () => [
        { id: 'standard', name: 'Standard mode' },
        { id: 'ptc', name: 'PTC mode' },
      ],
      resolve: async (id?: string) => ({ id: id ?? 'standard', name: 'Standard mode' }),
      select: async (_agent, id: string) => {
        composed = id
        return id
      },
      mount: async () => undefined,
      defaultId: async () => 'standard',
      composedPreset: () => composed,
      diagnostics: async () => [],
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)
  tui.renderNow(true)
  assert.match(screen(), /· standard/u)

  terminal.input('/preset')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /Agent preset/u)
  assert.match(screen(), /❯ · standard — Standard mode \(default\)/u)
  assert.match(screen(), /ptc — PTC mode/u)

  terminal.input('\u001b[B')
  terminal.input('\r')
  await tick()
  await tick()
  tui.renderNow(true)
  assert.equal(composed, 'ptc')
  assert.match(screen(), /· ptc/u)
  assert.match(screen(), /Agent preset: ptc/u)
  await app.quit(0)
})

test('the dock picker routes Shift+Enter to the default callback without closing', async () => {
  const host = new DialogHost()
  const prompts = new PromptService({
    dialogs: host,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    modalMaxRows: () => 20,
    dockWindowSize: () => 8,
  })
  const defaults: string[] = []
  let settled = false
  const pending = prompts.choose({
    title: 'Pick',
    hint: '↑/↓ select · Enter apply · Shift+Enter default · Esc cancel',
    items: [
      { id: 'standard', label: 'standard', active: true, default: true },
      { id: 'ptc', label: 'ptc' },
    ],
    onDefault: (id) => {
      defaults.push(id)
      return true
    },
  })
  void pending.then(() => {
    settled = true
  })

  const modal = host.top?.view
  assert.ok(modal !== undefined)
  modal.handleInput('\u001b[13;2u')
  assert.deepEqual(defaults, ['standard'])
  assert.match(
    modal
      .render(60)
      .map((line) => stripTerminalSequences(line))
      .join('\n'),
    /standard \(default\)/u,
  )

  await tick()
  assert.equal(settled, false, 'Shift+Enter keeps the picker open')

  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.equal(await pending, 'ptc')
  assert.equal(host.size, 0)
})

function fakePresets(): AgentPresetsLike {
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
function fakePermissionCommands(state: { preset: string }): CommandRuntime {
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
  assert.match(boot, /A pi-tui frontend for DeepSeek Harness\./)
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

test('running sends show pending rows and ctrl+z follows the interjection setting', async () => {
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
    assert.match(screen(), /You  20:26:01 \[copy\] · Interjection · pending · Ctrl\+Z undo/u)
    assert.match(screen(), /Interjection · pending · Ctrl\+Z undo/u)
    assert.match(screen(), /interject one/u)

    terminal.input('\u001a')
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
    assert.equal(agent.inbox.nextStep.length, 1)
    assert.match(screen(), /first/u)
    assert.doesNotMatch(screen(), /second/u)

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
    assert.match(screen(), /You  20:26:01 \[copy\] · Queued · pending · Ctrl\+Z undo/u)
    assert.match(screen(), /Queued · pending · Ctrl\+Z undo/u)
    assert.match(screen(), /queued next/u)

    assert.equal(agent.inbox.nextTurn.length, 1)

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

test('ctrl+c clears an idle draft before quitting and ctrl+d exits only when empty', async () => {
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

  // ctrl+d with text stays with the editor: no exit, and the forward-delete
  // binding still removes the character under the cursor.
  terminal.input('zebra')
  terminal.input('\u001b[D')
  terminal.input('\u0004')
  tui.renderNow(true)
  assert.equal(exitCode, undefined)
  assert.doesNotMatch(screen(), /zebra/u)
  assert.match(screen(), /zebr/u)

  // Idle and empty: ctrl+c clears nothing and exits only on the empty prompt.
  terminal.input('\u0003')
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /zebr/u)
  assert.equal(exitCode, undefined, 'ctrl+c on a non-empty draft only clears it')
  terminal.input('\u0004')
  await tick()
  assert.equal(exitCode, 0, 'ctrl+d exits on an idle, empty prompt')
})

test('ctrl+c interrupts a running turn instead of quitting', async () => {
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
  await tick()
  tui.renderNow(true)
  // While working, the dock row carries the shortcuts that are actually usable.
  assert.match(
    stripTerminalSequences(tui.getScreenLines().join('\n')),
    /Working….*ctrl\+o tools · ctrl\+t thinking · ctrl\+c interrupt/u,
  )
  terminal.input('\u0003')
  await tick()
  assert.equal(agent.cancels.length, 1)
  assert.equal(exitCode, undefined)
  agent.emitStatus('idle')
  await app.quit(0)
  assert.equal(exitCode, 0)
})

test('working row shows compaction and settles Interrupted when it ends', async () => {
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
  assert.match(screen(), /Interrupted/)
  // The marker is durable presentation state, not a one-frame flash.
  tui.renderNow(true)
  assert.match(screen(), /Interrupted/)

  // Manual `/compact` runs outside a turn; finishing it settles the previous
  // abnormal outcome instead of leaving `Interrupted` on screen forever.
  now += 500
  agent.emitSession(compactionStart('c2'))
  tui.renderNow(true)
  assert.match(screen(), /Compacting context…/)
  assert.doesNotMatch(screen(), /Interrupted/)

  now += 500
  agent.emitSession(compactionEnd('c2'))
  tui.renderNow(true)
  assert.match(screen(), /ctrl\+d quit/)
  assert.doesNotMatch(screen(), /Interrupted/)
  assert.doesNotMatch(screen(), /Compacting context…/)

  // A later abnormal turn is still cleared by its own next `turn/start`.
  now += 500
  agent.emitSession(turnStart(now))
  now += 500
  agent.emitSession(turnEnd('aborted', now))
  tui.renderNow(true)
  assert.match(screen(), /Interrupted/)

  now += 500
  agent.emitSession(turnStart(now))
  tui.renderNow(true)
  assert.match(screen(), /Working…/)
  assert.doesNotMatch(screen(), /Interrupted/)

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
function fakeLlm(options: { efforts?: boolean; providers?: boolean } = {}) {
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

function assertFits(tui: TuiAltScreen, columns: number): void {
  for (const line of tui.getScreenLines()) {
    assert.ok(
      visibleWidth(stripTerminalSequences(line)) <= columns,
      `line exceeds ${columns} columns: ${stripTerminalSequences(line)}`,
    )
  }
}

test('/effort lists the model efforts, applies the pick and persists it', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const saved: Array<{ provider: string; model: string; reasoningEffort?: ReasoningEffortId }> = []
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    llm: fakeLlm(),
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'fake', model: 'fake-model' }),
      saveSelection: async (next) => {
        saved.push(next)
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' as ReasoningEffortId }
  await settle()

  terminal.input('/effort')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Reasoning effort/u)
  assert.match(screen(), /❯ · high — High/u)
  assert.match(screen(), /  low — Low/u)
  assertFits(tui, 120)

  terminal.input('\u001b[B')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  // The live route is p1/m1; the effort-only change keeps it.
  assert.deepEqual(agent.selections.at(-1), { provider: 'p1', model: 'm1', reasoningEffort: 'low' })
  assert.deepEqual(saved.at(-1), { provider: 'p1', model: 'm1', reasoningEffort: 'low' })
  assert.equal(agent.selections.length, 1, 'one select per apply')
  assert.equal(saved.length, 1, 'one save per apply')
  assert.match(screen(), /· low ·/u)

  // Same picker on a narrow terminal stays inside the width.
  terminal.columns = 80
  tui.requestRender(true)
  terminal.input('/effort')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Reasoning effort/u)
  assertFits(tui, 80)
  terminal.input('\u001b')
  await settle()
  await app.quit(0)
})

test('/effort warns when the session has no model at all', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const runtime = new DshRuntime({
    agents: new Registry(),
    sessionQuery: fakeQuery(),
    llm: fakeLlm(),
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
  // A live session normally has a route; clear it to exercise the warning.
  const agent = (runtime as unknown as { agent?: { currentModel?: unknown } }).agent
  assert.ok(agent !== undefined)
  agent.currentModel = undefined
  terminal.input('/effort')
  terminal.input('\r')
  for (let step = 0; step < 4; step += 1) await tick()
  tui.renderNow(true)
  assert.match(screen(), /No model is selected/u)
  assert.doesNotMatch(screen(), /Reasoning effort/u)
  await app.quit(0)
})

test('/effort degrades when the LLM service or the efforts are missing', async () => {
  resetFixtureSeq()
  const cases: Array<{ llm: ReturnType<typeof fakeLlm> | undefined; expected: RegExp }> = [
    { llm: undefined, expected: /The model catalog is unavailable\./u },
    { llm: fakeLlm({ efforts: false }), expected: /This model has no reasoning efforts\./u },
  ]
  for (const item of cases) {
    const terminal = new FakeTerminal()
    const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
    const runtime = new DshRuntime({
      agents: new Registry(),
      sessionQuery: fakeQuery(),
      ...(item.llm === undefined ? {} : { llm: item.llm }),
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'p1', model: 'm1' }),
        saveSelection: async () => {},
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
    await app.start()
    terminal.input('/effort')
    terminal.input('\r')
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), item.expected)
    assert.doesNotMatch(stripTerminalSequences(tui.getScreenLines().join('\n')), /Reasoning effort/u)
    await app.quit(0)
  }
})

test('/provider narrows the catalog to one provider and saves the route', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const saved: Array<{ provider: string; model: string; reasoningEffort?: ReasoningEffortId }> = []
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    llm: fakeLlm(),
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'fake', model: 'fake-model' }),
      saveSelection: async (next) => {
        saved.push(next)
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' as ReasoningEffortId }
  await settle()

  terminal.input('/provider')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Provider/u)
  assert.match(screen(), /❯ · p1 — P1/u)
  assert.match(screen(), /  p2 — P2/u)

  terminal.input('\u001b[B')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/u)
  assert.match(screen(), /p2\/m2/u)
  assert.doesNotMatch(screen(), /p1\/m1/u)

  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Reasoning effort/u)
  terminal.input('\u001b[B')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.deepEqual(agent.selections.at(-1), { provider: 'p2', model: 'm2', reasoningEffort: 'low' })
  assert.deepEqual(saved.at(-1), { provider: 'p2', model: 'm2', reasoningEffort: 'low' })
  assert.equal(agent.selections.length, 1, 'one select per apply')
  assert.equal(saved.length, 1, 'one save per apply')
  assert.match(screen(), /· low ·/u)
  assert.ok(tui.getScreenLines().length <= 40, 'a 40-row terminal never overflows')
  assertFits(tui, 120)
  await app.quit(0)
})

test('/provider returns to the provider list when the model step is cancelled', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 80
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const saved: unknown[] = []
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    llm: fakeLlm(),
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'fake', model: 'fake-model' }),
      saveSelection: async (next) => {
        saved.push(next)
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.currentModel = { provider: 'p1', model: 'm1', reasoningEffort: 'high' as ReasoningEffortId }
  await settle()

  terminal.input('/provider')
  terminal.input('\r')
  await settle()
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Model and reasoning/u)
  assertFits(tui, 80)

  terminal.input('\u001b')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Provider/u)
  assert.match(screen(), /p2 — P2/u)

  // Esc on the effort step unwinds the model step instead of returning to the
  // model list, so `/provider` needs a single keypress per level.
  terminal.input('\r')
  await settle()
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Reasoning effort/u)
  terminal.input('\u001b')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Provider/u)

  terminal.input('\u001b')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Provider/u)
  assert.equal(saved.length, 0)
  assert.equal(agent.selections.length, 0)
  await app.quit(0)
})

test('/provider reports an empty provider registry', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const runtime = new DshRuntime({
    agents: new Registry(),
    sessionQuery: fakeQuery(),
    llm: fakeLlm({ providers: false }),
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
  terminal.input('/provider')
  terminal.input('\r')
  for (let step = 0; step < 4; step += 1) await tick()
  tui.renderNow(true)
  assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /No providers are registered\./u)
  await app.quit(0)
})
test('/effort applies the pick to the live session and persists it', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const saved: Array<{ provider: string; model: string; reasoningEffort?: ReasoningEffortId }> = []
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    llm: fakeLlm(),
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'p1', model: 'm1' }),
      saveSelection: async (next) => {
        saved.push(next)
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }

  await app.start()
  terminal.input('/effort')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  // The model's default effort is what the draft would use, so it starts focused.
  assert.match(screen(), /❯ · high — High/u)

  terminal.input('\u001b[A')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  // The live session's route wins over the deployment default.
  assert.deepEqual(saved.at(-1), { provider: 'fake', model: 'fake-model', reasoningEffort: 'low' })
  assert.match(screen(), /· low ·/u)

  terminal.input('seed')
  terminal.input('\r')
  await settle()
  const agent = registry.agent
  assert.ok(agent !== undefined)
  assert.deepEqual(agent.selections.at(-1), { provider: 'fake', model: 'fake-model', reasoningEffort: 'low' })
  await app.quit(0)
})

test('/provider shows the empty model state when the provider has no models', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 100
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    llm: {
      listProviders: () => [{ id: 'empty', name: 'Empty' }],
      listModels: async () => [],
      resolveModelInfo: async (provider: string, model: string) => ({ provider, id: model, name: model }),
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

  await app.start()
  await startLive(terminal, registry)
  terminal.input('/provider')
  terminal.input('\r')
  await settle()
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  const screen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(screen, /Model and reasoning/u)
  assert.match(screen, /No models in the catalog\./u)
  await app.quit(0)
})
test('/provider warns when the LLM service is missing', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const runtime = new DshRuntime({
    agents: new Registry(),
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
  await app.start()
  terminal.input('/provider')
  terminal.input('\r')
  for (let step = 0; step < 4; step += 1) await tick()
  tui.renderNow(true)
  const screen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(screen, /The model catalog is unavailable\./u)
  assert.doesNotMatch(screen, /Provider/u)
  await app.quit(0)
})
test('/provider marks only the persisted default when the session has no model', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 100
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    llm: fakeLlm(),
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'p1', model: 'm1' }),
      saveSelection: async () => {},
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

  await app.start()
  const agent = await startLive(terminal, registry)
  // A session that never recorded a route must not look "current"; only the
  // persisted default marker applies.
  agent.currentModel = undefined
  terminal.input('/provider')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  const screen = stripTerminalSequences(tui.getScreenLines().join('\n'))
  assert.match(screen, /❯ p1 — P1 \(default\)/u)
  assert.doesNotMatch(screen, /· p1/u)
  await app.quit(0)
})
