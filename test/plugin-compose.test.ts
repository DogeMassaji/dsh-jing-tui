import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { TuiAltScreen } from '@earendil-works/pi-tui'
import type { AgentRegistryLike } from '../src/adapters/dsh/session-host.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { App, TuiApp } from '../src/app/tui-app.js'
import { composeTui } from '../src/plugin/compose.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeTerminal } from './fake-terminal.js'

class Registry implements AgentRegistryLike {
  async create(options: Parameters<AgentRegistryLike['create']>[0]): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.sessionId))
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(options: Parameters<AgentRegistryLike['resume']>[0]): Promise<AgentHandle> {
    const agent = new FakeAgent(String(options.resumeSessionId))
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  get(_id: Parameters<AgentRegistryLike['get']>[0]): Agent | undefined {
    return undefined
  }
}

test('App remains the public compatibility alias for TuiApp', () => {
  assert.equal(App, TuiApp)
})

test('composeTui injects the configured cwd, status store and terminal host', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-compose-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const ctx = new Context()
    ctx.provide('agents', new Registry())
    ctx.provide('agentLoop', {})
    const terminal = new FakeTerminal()
    const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
    const status = new SessionStatusStore()
    const { runtime, app } = composeTui({
      ctx,
      config: { cwd: '/w/compose' },
      env: { DSH_HOME: dir, HOME: dir },
      terminal,
      tui,
      clipboardText: { write: async () => true },
      status,
      onExit: () => {},
      releaseTerminal: () => {},
    })

    assert.ok(app instanceof TuiApp)
    assert.equal(runtime.cwd, '/w/compose')
    assert.equal(runtime.sessionStatus, status)
    assert.ok(runtime.providerAdmin !== undefined)
    await app.dispose()
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(dir, { recursive: true, force: true })
  }
})
