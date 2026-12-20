import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { DialogHost } from '../src/app/dialog-host.js'
import { NoticeService } from '../src/app/notice-service.js'
import type { CommandChoice } from '../src/core/command/commands.js'
import { DEFAULT_SETTINGS } from '../src/core/preferences/settings.js'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { PreferencesController } from '../src/app/preferences-controller.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent, FakePresetRegistry } from './fake-dsh.js'

const i18n = new I18n(en)

type CreateOptions = Parameters<AgentRegistryLike['create']>[0]
type ResumeOptions = Parameters<AgentRegistryLike['resume']>[0]

class FakeAgents implements AgentRegistryLike {
  readonly created: CreateOptions[] = []
  readonly resumed: ResumeOptions[] = []
  readonly live = new Map<string, Agent>()
  blank = true

  async create(options: CreateOptions): Promise<AgentHandle> {
    this.created.push(options)
    const agent = new FakeAgent(String(options.sessionId))
    await options.setup?.(agent.ctx as never, agent.asAgent())
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(options: ResumeOptions): Promise<AgentHandle> {
    this.resumed.push(options)
    const agent = new FakeAgent(String(options.resumeSessionId))
    await options.setup?.(agent.ctx as never, agent.asAgent())
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  get(id: string): Agent | undefined {
    return this.live.get(id)
  }

  turnBoundaryOf(): { openTurnStartSeq: number | null; lastTurn: number } {
    return this.blank ? { openTurnStartSeq: null, lastTurn: 0 } : { openTurnStartSeq: null, lastTurn: 1 }
  }
}

function commandHost(): {
  notices: Array<{ key: string; level: string; params?: Readonly<Record<string, string | number>> }>
  outputs: string[]
  choices: CommandChoice[]
  answers: Array<string | undefined>
} {
  return { notices: [], outputs: [], choices: [], answers: [] }
}

function presetEvent(seq: number, preset: string): SessionEvent {
  return { seq, type: 'agent-preset/selected', data: { agentPreset: preset } } as unknown as SessionEvent
}

test('fake DSH walks /preset list, switch, lock and unknown id end to end', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresetRegistry(
    [
      { id: 'standard', name: 'Standard mode', order: 1 },
      { id: 'ptc', name: 'PTC mode', order: 2 },
      { id: 'minimal', name: 'Minimal mode', order: 3 },
    ],
    { default: 'standard' },
  )
  const runtime = new DshRuntime({ agents, agentPresets: presets })
  await runtime.open()

  // Creating the session mounted the default preset before publication.
  assert.deepEqual(
    presets.mounts.map((mount) => mount.id),
    ['standard'],
  )

  const agent = runtime.agent
  assert.ok(agent !== undefined)
  const host = commandHost()
  const controller = new PreferencesController({
    dialogs: new DialogHost(),
    prompts: {
      choose: async (choice) => {
        host.choices.push(choice)
        return host.answers.shift()
      },
    },
    notices: new NoticeService({
      notice: (level, key, params) => host.notices.push({ level, key, ...(params === undefined ? {} : { params }) }),
      output: (text) => host.outputs.push(text),
    }),
    i18n,
    theme: createTheme('256color'),
    modalMaxRows: () => 20,
    requestRender: () => {},
    currentAgent: () => agent,
    presets: () => presets,
    permissions: () => undefined,
    defaults: () => undefined,
    isBlankSession: () => runtime.isBlankSession(agent),
    remote: async () => false,
    viewSettings: {
      read: () => ({ ...DEFAULT_SETTINGS }),
      apply: () => {},
    },
  })

  // 1. Bare invocation opens the picker instead of printing a listing.
  host.answers.push(undefined)
  await controller.executePreset('')
  const choice = host.choices[0]
  assert.ok(choice !== undefined)
  assert.deepEqual(
    choice.items.map((item) => item.label),
    ['standard — Standard mode', 'ptc — PTC mode', 'minimal — Minimal mode'],
  )
  assert.equal(choice.items[0]?.default, true)
  assert.equal(presets.selects.length, 0)

  // 2. Switch on the blank session.
  agents.blank = true
  await controller.executePreset('ptc')
  assert.deepEqual(
    presets.selects.map((select) => select.id),
    ['ptc'],
  )
  assert.deepEqual(host.notices.at(-1), {
    level: 'info',
    key: 'command.preset.selected',
    params: { id: 'ptc' },
  })

  // 3. Refuse once the session has a completed turn.
  agents.blank = false
  await controller.executePreset('standard')
  assert.deepEqual(
    presets.selects.map((select) => select.id),
    ['ptc'],
  )
  assert.deepEqual(host.notices.at(-1), { level: 'warn', key: 'command.preset.locked' })

  // 4. Unknown id reports the roster instead of selecting.
  await controller.executePreset('nope')
  assert.deepEqual(
    presets.selects.map((select) => select.id),
    ['ptc'],
  )
  assert.deepEqual(host.notices.at(-1), {
    level: 'warn',
    key: 'command.preset.unknown',
    params: { id: 'nope', available: 'standard, ptc, minimal' },
  })
})

test('resuming a session mounts the preset recorded in its log', async () => {
  const agents = new FakeAgents()
  const presets = new FakePresetRegistry([
    { id: 'standard', name: 'Standard mode' },
    { id: 'minimal', name: 'Minimal mode' },
  ])
  const sessionQuery = {
    observeSession: async (id: string) => ({
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events: [presetEvent(0, 'minimal')],
      cursor: 0,
      projections: { asOfSeq: 0, values: { agentPreset: 'minimal' } },
      retain() {
        return this
      },
      [Symbol.dispose]: () => {},
    }),
  } as unknown as SessionQueryEngine
  const runtime = new DshRuntime({ agents, agentPresets: presets, sessionQuery })

  await runtime.open('saved-session')
  assert.equal(typeof agents.resumed[0]?.setup, 'function')
  assert.deepEqual(
    presets.mounts.map((mount) => mount.id),
    ['minimal'],
  )
})
