import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { AdmittedPromptContentPartLike } from '../src/core/ports/services.js'
import type { LlmAttemptId, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SessionQueryEngine, SessionRecord } from '@deepseek-ai/dsh-session-query'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import {
  resetCapabilitiesCache,
  setCapabilities,
  setCellDimensions,
  stripTerminalSequences,
  TuiAltScreen,
  visibleWidth,
} from '@earendil-works/pi-tui'
import { DialogHost } from '../src/app/dialog-host.js'
import { PromptService } from '../src/app/prompt-service.js'
import { writeClipboardImage } from '../src/adapters/platform/clipboard.js'
import { readGitBranch } from '../src/adapters/platform/git.js'
import { DefaultsStore } from '../src/adapters/platform/preferences.js'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import type {
  AgentPresetsLike,
  SubagentDescendantLike,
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
import { FakeScheduler } from './fake-scheduler.js'
import { FakeTerminal } from './fake-terminal.js'

const LOGO_URL = new URL('../docs/assets/Jing-logo.png', import.meta.url)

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

/**
 * The dock modal must fit the half-screen budget. The last full rule line is
 * its top edge; the footer is repainted below it, so the distance to the end of
 * the screen is the modal height.
 */
function assertModalHeight(tui: TuiAltScreen, rows: number): void {
  const lines = tui.getScreenLines().map((line) => stripTerminalSequences(line))
  const rule = lines.findLastIndex((line) => /^─+$/u.test(line.trim()))
  assert.ok(rule >= 0, 'the dock modal is visible')
  assert.ok(
    lines.length - rule <= Math.floor(rows / 2),
    `modal height ${lines.length - rule} exceeds half of ${rows} rows`,
  )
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

/** One session-corpus row for the workspace aggregation. */
function sessionRecord(id: string, cwd: string, createdAt: number, origin = 'root'): SessionRecord {
  return {
    header: { id, cwd, createdAt, origin },
    live: false,
    persisted: true,
  } as unknown as SessionRecord
}

function fakeCache(titles: Readonly<Record<string, string>>) {
  return {
    cachedSnapshot: (header: { id: unknown }) => {
      const title = titles[String(header.id)]
      return title === undefined ? undefined : { asOfSeq: 0, values: { title } }
    },
    cachedPredecessorTitle: () => undefined,
  }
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
  assert.match(screen(), /Background │ workspace\s+jobs\s+subagents\s+team/u)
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
  assert.ok(okLine?.includes(theme.success('●')), 'a completed child keeps its green outcome')
  assert.ok(badLine?.includes(theme.error('●')), 'a failed child keeps its red outcome')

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
function fakeWorkspaceRegistry(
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

  // Remove the new registration (the current workspace is refused).
  terminal.input('\u001bd')
  await settle()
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

  // The confirmation is a simple modal: no search box, and cancelling returns
  // to the row that was selected.
  const selectedBefore = screen()
    .split('\n')
    .find((line) => line.includes('❯'))
  terminal.input('\u0004')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Archive this session\?/u)
  assert.doesNotMatch(screen(), /Search choices/u)
  terminal.input('\u001b')
  await settle()
  tui.renderNow(true)
  assert.deepEqual(workspaces.state.archivedCalls, [], 'cancelling archives nothing')
  assert.equal(
    screen()
      .split('\n')
      .find((line) => line.includes('❯')),
    selectedBefore,
  )

  // Archive the pinned session after confirming; the row disappears.
  terminal.input('\u0004')
  await settle()
  terminal.input('\u001b[B')
  await settle()
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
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

test('workspace guards, cancelled confirmations and failures stay non-destructive', async () => {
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

  // Cancelling the confirmation archives nothing.
  terminal.input('\u001b[B')
  await settle()
  terminal.input('\u0004')
  await settle()
  terminal.input('\u001b')
  await settle()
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

test('Ctrl+V writes a clipboard image to a temp path and submits that path', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  const directory = mkdtempSync(join(tmpdir(), 'jing-paste-'))
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboard: {
      read: async () => ({ kind: 'image', image: { data: imageBytes, mediaType: 'image/png' } }),
    },
    pasteDirectory: directory,
    writeClipboardImage,
  })
  try {
    await app.start()
    tui.renderNow(true)
    terminal.input('\u0016')
    for (let step = 0; step < 10; step += 1) await tick()
    terminal.input('\r')
    for (let step = 0; step < 10; step += 1) await tick()

    const agent = registry.agent
    assert.ok(agent !== undefined)
    assert.equal(agent.followups.length, 1)
    const message = agent.followups[0]
    assert.ok(message !== undefined)
    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
    assert.match(text, /jing-clipboard-[0-9a-f-]+\.png/u)
    const path = text.trim()
    assert.deepEqual(new Uint8Array(readFileSync(path)), imageBytes)
  } finally {
    await app.quit(0)
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Ctrl+V falls back to clipboard text and reports clipboard failures', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  let fail = false
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboard: {
      read: async () => {
        if (fail) throw new Error('no clipboard tool')
        return { kind: 'text', text: 'from clipboard' }
      },
    },
  })
  try {
    await app.start()
    tui.renderNow(true)
    terminal.input('\u0016')
    for (let step = 0; step < 10; step += 1) await tick()
    terminal.input('\r')
    for (let step = 0; step < 10; step += 1) await tick()
    const agent = registry.agent
    assert.ok(agent !== undefined)
    assert.match(
      agent.followups[0]?.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('') ?? '',
      /from clipboard/,
    )

    fail = true
    terminal.input('\u0016')
    await tick()
    tui.renderNow(true)
    assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /Could not paste from the clipboard/u)
  } finally {
    await app.quit(0)
  }
})

test('a read_image tool result paints a Kitty image row in the transcript', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const imageRef = {
    attachmentId: 'attachment-image',
    mediaType: 'image/png' as const,
    bytes: imageBytes.length,
    width: 16,
    height: 16,
    name: 'Jing-logo.png',
  }
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp',
    attachments: {
      readImage: async (ref) => ({ ref, data: imageBytes }),
      admitPromptContent: async () => [],
    },
  })
  setCellDimensions({ widthPx: 9, heightPx: 18 })
  setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  try {
    await app.start()
    const agent = await startLive(terminal, registry)
    agent.emitSession(toolCall('call-image', 'read_image', '{"file_path":"/tmp/a.png"}'))
    agent.emitSession(
      toolResult('call-image', 'Read image file [image/png]', {
        images: [{ type: 'image', attachment: imageRef }],
      }),
    )
    for (let step = 0; step < 10; step += 1) await tick()
    tui.renderNow(true)
    assert.match(terminal.output, /\u001b_G/u)
  } finally {
    await app.quit(0)
    resetCapabilitiesCache()
  }
})

test('Ctrl+V attaches an image to the next message instead of inserting a path', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp',
    attachments: {
      readImage: async (ref) => ({ ref, data: imageBytes }),
      admitPromptContent: async (parts) =>
        parts.map((part, index): AdmittedPromptContentPartLike => {
          if (part.type !== 'image' || 'attachment' in part) return part
          return {
            type: 'image',
            attachment: {
              attachmentId: `image-${index}` as never,
              mediaType: part.mediaType,
              bytes: imageBytes.length,
              width: 16,
              height: 16,
              ...(part.name === undefined ? {} : { name: part.name }),
            },
          }
        }),
    },
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboard: {
      read: async () => ({ kind: 'image', image: { data: imageBytes, mediaType: 'image/png' } }),
    },
  })
  try {
    await app.start()
    tui.renderNow(true)
    terminal.input('\u0016')
    for (let step = 0; step < 10; step += 1) await tick()
    tui.renderNow(true)
    assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /🖼 1 image/u)

    terminal.input('\r')
    for (let step = 0; step < 10; step += 1) await tick()
    const agent = registry.agent
    assert.ok(agent !== undefined)
    const message = agent.followups[0]
    assert.ok(message !== undefined)
    assert.equal(message.content[0]?.type, 'image')
    if (message.content[0]?.type === 'image') {
      assert.equal(message.content[0].attachment.name, 'image-1.png')
      assert.equal(message.content[0].attachment.mediaType, 'image/png')
    }
    tui.renderNow(true)
    assert.doesNotMatch(stripTerminalSequences(tui.getScreenLines().join('\n')), /🖼 1 image/u)
  } finally {
    await app.quit(0)
  }
})

test('Shift+Tab focuses the attachment strip, selects and deletes images', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp',
    attachments: {
      readImage: async (ref) => ({ ref, data: imageBytes }),
      admitPromptContent: async (parts) => parts as unknown as AdmittedPromptContentPartLike[],
    },
  })
  setCellDimensions({ widthPx: 9, heightPx: 18 })
  setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboard: {
      read: async () => ({ kind: 'image', image: { data: imageBytes, mediaType: 'image/png' } }),
    },
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 6; step += 1) await tick()
    tui.renderNow(true)
  }
  try {
    await app.start()
    await settle()

    terminal.input('\u0016')
    await settle()
    terminal.input('\u0016')
    await settle()
    assert.match(screen(), /🖼 2 images/u)
    assert.match(screen(), /Shift\+Tab to manage images/u)
    assert.match(screen(), /image-1\.png/u)
    assert.match(screen(), /image-2\.png/u)
    assert.doesNotMatch(screen(), /❯ 1 image-1/u, 'the editor-focused list has no selection pointer')
    assert.doesNotMatch(screen(), /↑\/↓ select/u)

    // The editor no longer deletes a pending image on Backspace.
    terminal.input('\u007f')
    await settle()
    assert.match(screen(), /🖼 2 images/u)

    // Plain Tab remains the editor's completion key and does not focus the strip.
    terminal.input('\t')
    await settle()
    assert.doesNotMatch(screen(), /↑\/↓ select/u)

    // Shift+Tab works with text in the editor and leaves the text intact.
    terminal.input('hello')
    await settle()
    terminal.input('\u001b[Z')
    await settle()
    assert.match(screen(), /↑\/↓ select · Backspace\/Delete remove/u)
    assert.match(terminal.output, /\u001b_G/u, 'a focused strip paints Kitty thumbnails')
    terminal.input('\u001b')
    await settle()
    assert.match(screen(), /hello/u)

    terminal.input('\u0015')
    await settle()
    terminal.input('\u001b[Z')
    await settle()
    terminal.input('\u001b[B')
    await settle()
    assert.match(screen(), /❯ 2 image-2\.png/u)

    terminal.input('\u007f')
    await settle()
    assert.match(screen(), /🖼 1 image/u)
    assert.match(screen(), /image-1\.png/u)
    assert.doesNotMatch(screen(), /image-2\.png/u)

    // Removing the final image hides the strip and returns focus to the editor.
    terminal.input('\u007f')
    await settle()
    assert.doesNotMatch(screen(), /🖼/u)

    for (let paste = 0; paste < 5; paste += 1) {
      terminal.input('\u0016')
      await settle()
    }
    assert.match(screen(), /At most 4 images/u)

    // Ctrl+C still clears all pending images, even while the strip owns focus.
    terminal.input('\u001b[Z')
    await settle()
    terminal.input('\u0003')
    await settle()
    assert.doesNotMatch(screen(), /🖼/u)
  } finally {
    await app.quit(0)
    resetCapabilitiesCache()
  }
})

test('Ctrl+E toggles the latest settled step group only on an empty editor', async () => {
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(userMessage('run tests'))
  agent.emitSession(turnStart(1_000))
  agent.emitSession(toolCall('call-e', 'bash', '{"command":"npm test"}'))
  agent.emitSession(toolResult('call-e', 'ok'))
  agent.emitSession(turnEnd('completed', 3_000))
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\) · Ctrl\+E/u)
  assert.doesNotMatch(screen(), /npm test/u)

  terminal.input('\u0005')
  tui.renderNow(true)
  assert.match(screen(), /Hide steps \(1\) · Ctrl\+E/u)
  assert.match(screen(), /npm test/u)

  terminal.input('\u0005')
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\)/u)

  terminal.input('typing')
  terminal.input('\u0005')
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\)/u, 'Ctrl+E keeps end-of-line while the editor has text')
  await app.quit(0)
})

test('/settings steps view applies to the live transcript', async () => {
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(userMessage('run tests'))
  agent.emitSession(turnStart(1_000))
  agent.emitSession(toolCall('call-s', 'bash', '{"command":"npm test"}'))
  agent.emitSession(toolResult('call-s', 'ok'))
  agent.emitSession(turnEnd('completed', 3_000))
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\)/u)

  terminal.input('/settings')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /❯ steps view +after turn/u)
  terminal.input('\u001b[C')
  terminal.input('\u001b[C')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /steps view +always show/u)
  terminal.input('\u001b')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /npm test/u)
  assert.doesNotMatch(screen(), /Show steps/u)
  await app.quit(0)
})

test('/tree opens the session tree and Enter reveals a folded tool', async () => {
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
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(userMessage('run tests'))
  agent.emitSession(turnStart(1_000))
  agent.emitSession(toolCall('call-t', 'bash', '{"command":"npm test"}'))
  agent.emitSession(toolResult('call-t', 'ok'))
  agent.emitSession(assistantMessage('done'))
  agent.emitSession(turnEnd('completed', 3_000))
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\)/u)

  terminal.input('/tree')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /Session tree/u)
  assert.match(screen(), /run tests/u)
  assert.match(screen(), /done/u)
  assert.doesNotMatch(screen(), /npm test/u)

  terminal.input('\u001b[C')
  tui.renderNow(true)
  assert.match(screen(), /npm test/u)
  terminal.input('\u001b[C')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Session tree/u)
  assert.match(screen(), /npm test/u)
  assert.match(screen(), /Hide steps \(1\)/u)
  await app.quit(0)
})

test('typing @ opens the root file completion list', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const listedPaths: string[] = []
  const workspaceFiles: WorkspaceFilesLike = {
    search: async () => ({ matches: [], truncated: false, incomplete: false }),
    list: async (scope, path) => {
      // The host service rejects an empty path, so the root must be absolute.
      assert.equal(path, scope.workspaceRoot)
      listedPaths.push(path)
      return {
        path: '',
        entries: [
          { name: 'README.md', type: 'file' },
          { name: 'src', type: 'directory' },
        ],
        truncated: false,
      }
    },
  }
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    workspaceFiles,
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

  terminal.input('@')
  // pi-tui debounces `@` by 20ms before asking the provider.
  await new Promise((resolve) => setTimeout(resolve, 50))
  await settle()
  tui.renderNow(true)
  assert.deepEqual(listedPaths, ['/tmp/project'])
  assert.match(screen(), /README\.md/u)
  assert.match(screen(), /src\//u)

  // `@ ` is ordinary prompt text, not a search: the list closes quietly.
  terminal.input(' ')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Workspace file search failed|path is required/u)
  assert.doesNotMatch(screen(), /README\.md/u)

  await app.quit(0)
})

test('selecting a directory reopens completion inside it', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const listed: string[] = []
  const workspaceFiles: WorkspaceFilesLike = {
    search: async () => ({ matches: [], truncated: false, incomplete: false }),
    list: async (_scope, path) => {
      listed.push(path)
      if (path === '/tmp/project') {
        return { path: '', entries: [{ name: 'src', type: 'directory' }], truncated: false }
      }
      if (path === 'src') {
        return { path: 'src', entries: [{ name: 'main.ts', type: 'file' }], truncated: false }
      }
      throw new Error(`unexpected list path: ${path}`)
    },
  }
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    workspaceFiles,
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
  const afterDebounce = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    await settle()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)

  terminal.input('@')
  await afterDebounce()
  tui.renderNow(true)
  assert.match(screen(), /src\//u)

  terminal.input('\r')
  await afterDebounce()
  tui.renderNow(true)
  assert.deepEqual(listed, ['/tmp/project', 'src'])
  assert.match(screen(), /main\.ts/u)
  assert.doesNotMatch(screen(), /path is required/u)

  await app.quit(0)
})

test('file completion shows long names beyond the default 32-column cap', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const longName = 'a-very-long-file-name-that-is-over-thirty-two-columns.ts'
  const workspaceFiles: WorkspaceFilesLike = {
    search: async () => ({ matches: [], truncated: false, incomplete: false }),
    list: async () => ({
      path: '',
      entries: [{ name: longName, type: 'file' }],
      truncated: false,
    }),
  }
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    workspaceFiles,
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

  terminal.input('@')
  await new Promise((resolve) => setTimeout(resolve, 50))
  await settle()
  tui.renderNow(true)
  assert.match(screen(), new RegExp(longName.replaceAll('.', '\\.'), 'u'))

  await app.quit(0)
})

test('/jobs static running dots do not start the bg repaint timer', async (t) => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    jobs: {
      list: () => [{ id: 'bash-1', label: 'npm test', status: 'running' }],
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
    startupHintMs: 0,
  })
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  await app.start()
  await startLive(terminal, registry)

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

test('F1 hides bg hints and the App keeps that choice across reopen', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 80
  terminal.rows = 24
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
    startupHintMs: 0,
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
  assert.match(screen(), /Read-only/u)

  // A plain semicolon is search text and must not toggle the hints.
  terminal.input(';')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /;/u, 'ordinary ; reaches the search box')
  assert.match(screen(), /Read-only/u, 'ordinary ; does not toggle the hints')
  terminal.input('\u007f')

  terminal.input('\u001bOP')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Read-only/u)

  terminal.input('\u001b')
  await settle()
  terminal.input('/bg')
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Read-only/u, 'the hidden state survives a reopen')

  terminal.input('\u001bOP')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Read-only/u)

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
