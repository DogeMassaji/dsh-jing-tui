import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { Terminal } from '@earendil-works/pi-tui'
import type { AgentRegistryLike } from '../src/adapters/dsh/session-host.js'
import { startPlugin } from '../src/plugin/lifecycle.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'
import { fakeWorkspaceRegistry } from './harness/app-harness.js'

class Registry implements AgentRegistryLike {
  readonly created: string[] = []
  readonly disposed: string[] = []
  readonly resumes: string[] = []
  private readonly live = new Map<string, Agent>()

  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    const id = String(options.sessionId)
    const agent = new FakeAgent(id)
    this.created.push(id)
    this.live.set(id, agent.asAgent())
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(id)
      },
    }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    const id = String(options.resumeSessionId)
    const agent = new FakeAgent(id)
    this.resumes.push(id)
    this.live.set(id, agent.asAgent())
    return {
      agent: agent.asAgent(),
      dispose: async () => {
        this.disposed.push(id)
      },
    }
  }

  get(id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return this.live.get(String(id))
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for the Cordis plugin contract')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function lifecycleDeps(terminal: FakeTerminal, home: string) {
  return {
    isTTY: () => true,
    env: { DSH_HOME: home, HOME: home },
    createTerminal: () => terminal as unknown as Terminal,
  }
}

test('the plugin mounts through a real Cordis context and cleans up on fiber dispose', async () => {
  const home = mkdtempSync(join(tmpdir(), 'jing-cordis-contract-'))
  const originalWrite = process.stderr.write
  const ctx = new Context()
  const registry = new Registry()
  const workspaces = fakeWorkspaceRegistry({
    workspaces: [{ id: 'w1', path: home, title: 'home', sessionIds: [] }],
  })
  const terminal = new FakeTerminal()
  let fiber: { dispose(): Promise<void> } | undefined
  try {
    ctx.provide('agents', registry)
    ctx.provide('agentLoop', {})
    fiber = ctx.plugin({
      name: 'dsh-jing-tui-contract',
      apply(pluginCtx) {
        startPlugin(pluginCtx as Context, { cwd: home }, lifecycleDeps(terminal, home))
      },
    })
    await waitFor(() => registry.created.length === 1 && terminal.started)
    assert.equal(terminal.started, true)
    assert.notEqual(process.stderr.write, originalWrite, 'the plugin owns the stderr wrapper while active')

    // Real Cordis injection: a late workspaceRegistry triggers the pending attach.
    ctx.provide('workspaceRegistry', workspaces.registry)
    await waitFor(() => workspaces.state.attached.includes(registry.created[0] ?? ''))
    assert.deepEqual(
      workspaces.state.attached,
      [registry.created[0]],
      'ctx.inject flushes the pending workspace attach',
    )

    await fiber.dispose()
    fiber = undefined
    assert.equal(terminal.stopped, true, 'fiber disposal restores the terminal')
    assert.equal(registry.disposed.length, 1, 'fiber disposal releases the owned session')
    assert.equal(process.stderr.write, originalWrite, 'fiber disposal restores stderr')
  } finally {
    await fiber?.dispose().catch(() => {})
    if (process.stderr.write !== originalWrite) process.stderr.write = originalWrite
    rmSync(home, { recursive: true, force: true })
  }
})

test('a cold Cordis activation mounts the shell and cancels cleanly before services arrive', async () => {
  const home = mkdtempSync(join(tmpdir(), 'jing-cordis-cold-'))
  const originalWrite = process.stderr.write
  const ctx = new Context()
  const registry = new Registry()
  const terminal = new FakeTerminal()
  let fiber: { dispose(): Promise<void> } | undefined
  try {
    fiber = ctx.plugin({
      name: 'dsh-jing-tui-contract-cold',
      apply(pluginCtx) {
        startPlugin(pluginCtx as Context, { cwd: home }, lifecycleDeps(terminal, home))
      },
    })
    await waitFor(() => terminal.started)
    assert.equal(registry.created.length, 0, 'the session waits for the hard services')

    await fiber.dispose()
    fiber = undefined
    ctx.provide('agents', registry)
    ctx.provide('agentLoop', {})
    await new Promise((resolve) => setTimeout(resolve, 30))

    assert.equal(registry.created.length, 0, 'a disposed activation never opens a session later')
    assert.equal(terminal.stopped, true)
    assert.equal(process.stderr.write, originalWrite)
  } finally {
    await fiber?.dispose().catch(() => {})
    if (process.stderr.write !== originalWrite) process.stderr.write = originalWrite
    rmSync(home, { recursive: true, force: true })
  }
})
