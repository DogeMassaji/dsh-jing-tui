import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { LlmAttemptId, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { BackgroundTokenRateTracker } from '../src/adapters/dsh/background-token-rate.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { DshRuntime } from '../src/adapters/dsh/session-host.js'
import { readGitBranch } from '../src/adapters/platform/git.js'
import { DialogHost } from '../src/app/dialog-host.js'
import { PromptService } from '../src/app/prompt-service.js'
import { App } from '../src/app/tui-app.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeScheduler } from './fake-scheduler.js'
import { FakeTerminal } from './fake-terminal.js'
import { resetFixtureSeq, turnEnd, turnStart } from './fixtures/events.js'
import {
  assertFits,
  createAppHarness,
  fakeLlm,
  fakePermissionCommands,
  fakePresets,
  fakeQuery,
  Registry,
  startLive,
  tick,
} from './harness/app-harness.js'

test('status bar reports permission, branch and composed preset, and follows /permission', async () => {
  resetFixtureSeq()
  const root = mkdtempSync(join(tmpdir(), 'jing-status-'))
  mkdirSync(join(root, '.git'))
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  try {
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
    const h = createAppHarness({
      columns: 120,
      runtime,
      registry,
      app: { readGitBranch },
    })
    const { terminal, tui, app, screen } = h

    await app.start()
    await startLive(terminal, registry)
    tui.renderNow(true)
    assert.match(screen(), /· -- · main\s+workspace-write · standard/u)
    assert.match(screen(), /workspace-write/)
    assert.match(screen(), /· main/)

    terminal.input('/permission danger-full-access')
    terminal.input('\r')
    await tick()
    tui.renderNow(true)
    assert.match(screen(), /· -- · main\s+danger-full-access · standard/u)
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

test('status bar follows a running descendant subagent while the current session waits', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const rates = new BackgroundTokenRateTracker({ clock: () => scheduler.now() })
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    backgroundTokenRates: rates,
    cwd: '/tmp/project',
  })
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
  const child = new FakeAgent('child-review')
  Object.assign(child.session.header, { parentSession: agent.id, origin: 'subagent' })
  rates.observeStatus(child, 'running')

  agent.emitSession(turnStart(10_000))
  agent.emitStream({ type: 'start', attemptId: 'parent-a' as LlmAttemptId, revision: 1, turn: 1, step: 1 })
  scheduler.advance(1_000)
  agent.emitStream({
    type: 'chunk',
    attemptId: 'parent-a' as LlmAttemptId,
    revision: 2,
    index: 0,
    time: 11_000,
    chunk: { type: 'text-delta', index: 0, text: 'x'.repeat(40) },
  })
  scheduler.advance(1_000)
  agent.emitStream({
    type: 'end',
    attemptId: 'parent-a' as LlmAttemptId,
    revision: 3,
    index: 1,
    outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 as never },
  })
  tui.renderNow(true)
  assert.match(screen(), /5 tok\/s$/mu, 'the parent keeps the rate of its short wait_agent step')

  rates.observeStream(child, { type: 'start', attemptId: 'child-a' as LlmAttemptId, revision: 1, turn: 1, step: 1 })
  scheduler.advance(1_000)
  rates.observeStream(child, {
    type: 'chunk',
    attemptId: 'child-a' as LlmAttemptId,
    revision: 2,
    index: 0,
    time: 13_000,
    chunk: { type: 'text-delta', index: 0, text: 'x'.repeat(1_600) },
  })
  scheduler.advance(1_000)
  tui.renderNow(true)
  assert.match(
    screen(),
    /200 tok\/s$/mu,
    'the status bar shows the running subagent rate instead of the stale parent rate',
  )

  rates.observeStream(child, {
    type: 'end',
    attemptId: 'child-a' as LlmAttemptId,
    revision: 3,
    index: 1,
    outcome: { kind: 'committed', eventType: 'assistant/message', seq: 2 as never },
  })
  tui.renderNow(true)
  assert.match(screen(), /200 tok\/s$/mu, 'the subagent rate remains while it works between streams')

  rates.observeStatus(child, 'idle')
  scheduler.advance(1_000)
  tui.renderNow(true)
  assert.match(screen(), /5 tok\/s$/mu, 'the parent rate returns once the subagent is no longer running')
  await app.quit(0)
})

test('the status timer keeps ticking for a background subagent while the parent session is idle', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const terminal = new FakeTerminal()
  terminal.columns = 120
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const status = new SessionStatusStore()
  const rates = new BackgroundTokenRateTracker({ clock: () => scheduler.now() })
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    sessionStatus: status,
    backgroundTokenRates: rates,
    cwd: '/tmp/project',
  })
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
  await startLive(terminal, registry)
  const parentId = 'session-test'
  const child = new FakeAgent('background-child')
  Object.assign(child.session.header, { parentSession: parentId, origin: 'subagent' })
  rates.observeStatus(child, 'running')
  status.observe(child.id, child.session.header)
  status.set(child.id, 'running')
  await tick()
  assert.ok(scheduler.delays.includes(1_000), 'the status timer starts while the parent itself is idle')

  scheduler.advance(1_000)
  rates.observeStream(child, { type: 'start', attemptId: 'bg-a' as LlmAttemptId, revision: 1, turn: 1, step: 1 })
  scheduler.advance(1_000)
  rates.observeStream(child, {
    type: 'chunk',
    attemptId: 'bg-a' as LlmAttemptId,
    revision: 2,
    index: 0,
    time: 12_000,
    chunk: { type: 'text-delta', index: 0, text: 'x'.repeat(400) },
  })
  scheduler.advance(1_000)
  tui.renderNow(true)
  assert.match(screen(), /50 tok\/s$/mu)

  rates.observeStatus(child, 'idle')
  status.set(child.id, 'completed')
  await tick()
  assert.equal(scheduler.delays.includes(1_000), false, 'the status timer stops after the background subagent settles')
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
  assert.match(screen(), /p1\/m1 · Model one \[current\] \(default\)/u)
  terminal.input('\r')
  await settle()
  tui.renderNow(true)
  assert.match(screen(), /Low \[current\] \(default\)/u)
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
  assert.match(screen(), /❯ workspace-write — Workspace Write \[current\] \(default\)/u)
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
  assert.match(screen(), /danger-full-access — Full access \[current\]/u)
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
  assert.match(screen(), /❯ standard — Standard mode \[current\] \(default\)/u)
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
    /standard \[current\] \(default\)/u,
  )

  await tick()
  assert.equal(settled, false, 'Shift+Enter keeps the picker open')

  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.equal(await pending, 'ptc')
  assert.equal(host.size, 0)
})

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
  assert.match(screen(), /❯ high — High \[current\]/u)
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
  const registry = new Registry()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const runtime = new DshRuntime({
    agents: registry,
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
  const agent = registry.agent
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
  assert.match(screen(), /❯ p1 — P1 \[current\]/u)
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
  assert.match(screen(), /❯ high — High \[current\]/u)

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
