import assert from 'node:assert/strict'
import test from 'node:test'
import type { CommandDescriptor, CommandRuntime } from '@deepseek-ai/dsh-commands'
import {
  CommandController,
  type CommandChoice,
  type CommandHost,
  type DraftCommandState,
} from '../src/dsh/commands.js'
import type { AgentPresetSummary, AgentPresetsLike, PermissionPresetsLike } from '../src/dsh/services.js'
import { I18n } from '../src/i18n/index.js'
import { FakeAgent } from './fake-dsh.js'
import { en } from '../src/i18n/en.js'

const i18n = new I18n(en)

interface Notice {
  key: string
  level: string
  params?: Readonly<Record<string, string | number>>
}

function createHost(): CommandHost & {
  calls: string[]
  notices: Notice[]
  choices: CommandChoice[]
  answers: Array<string | undefined>
} {
  const calls: string[] = []
  const notices: Notice[] = []
  const choices: CommandChoice[] = []
  const answers: Array<string | undefined> = []
  return {
    calls,
    notices,
    choices,
    answers,
    newSession: async () => { calls.push('new') },
    resumeSession: async () => { calls.push('resume') },
    chooseModel: async () => { calls.push('model') },
    chooseProvider: async () => { calls.push('provider') },
    chooseEffort: async () => { calls.push('effort') },
    choose: async (choice) => {
      choices.push(choice)
      return answers.shift()
    },
    renameSession: async (title) => { calls.push(`rename:${title}`) },
    settings: async () => { calls.push('settings') },
    background: async (tab) => { calls.push(`background:${tab}`) },
    quit: () => { calls.push('quit') },
    notice: (level, key, params) => {
      notices.push({ key, level, ...(params === undefined ? {} : { params }) })
    },
    output: () => {},
  }
}

function createDraft(initial: { preset?: string; permission?: string } = {}): DraftCommandState & {
  presetCalls: string[]
  permissionCalls: string[]
} {
  let preset = initial.preset
  let permission = initial.permission
  const presetCalls: string[] = []
  const permissionCalls: string[] = []
  return {
    presetCalls,
    permissionCalls,
    preset: () => preset,
    setPreset: (id) => {
      preset = id
      presetCalls.push(id)
    },
    permission: () => permission,
    setPermission: (name) => {
      permission = name
      permissionCalls.push(name)
    },
  }
}

function createPresets(rows: AgentPresetSummary[]): AgentPresetsLike & { selects: string[] } {
  const selects: string[] = []
  return {
    available: true,
    selects,
    list: async () => rows,
    resolve: async (id?: string) => {
      const found = rows.find((row) => row.id === id) ?? rows[0]
      if (found === undefined) throw new Error('unknown preset')
      return found
    },
    select: async (_agent, id) => {
      selects.push(id)
      return id
    },
    mount: async () => ({}),
    defaultId: async () => rows[0]?.id,
    diagnostics: async () => [],
  }
}

function createPermissions(): PermissionPresetsLike & { sets: string[] } {
  const sets: string[] = []
  return {
    sets,
    current: () => 'workspace-write',
    catalog: () => ({
      options: [
        { value: 'workspace-write', name: 'Workspace write' },
        { value: 'danger-full-access', name: 'Full access' },
        { value: 'auto', name: 'Auto' },
      ],
    }),
    set: (_session, name) => {
      sets.push(name)
    },
  }
}

test('a draft /preset switches the draft instead of composing an agent', async () => {
  const host = createHost()
  const draft = createDraft({ preset: 'standard' })
  const presets = createPresets([{ id: 'standard' }, { id: 'ptc' }])
  const controller = new CommandController({ draft, presets, i18n, host })

  assert.equal(await controller.execute('/preset ptc', new AbortController().signal), true)
  assert.deepEqual(draft.presetCalls, ['ptc'])
  assert.deepEqual(presets.selects, [])
  assert.deepEqual(host.notices.map((notice) => notice.key), ['command.preset.selected'])
})

test('a broken draft preset is rejected before it can reach session creation', async () => {
  const host = createHost()
  const draft = createDraft({ preset: 'standard' })
  const presets = createPresets([{ id: 'standard' }, { id: 'broken', broken: 'missing plugin' }])
  const controller = new CommandController({ draft, presets, i18n, host })

  await controller.execute('/preset broken', new AbortController().signal)
  assert.deepEqual(draft.presetCalls, [])
  const notice = host.notices.at(-1)
  assert.equal(notice?.key, 'command.preset.broken')
  assert.deepEqual(notice?.params, { id: 'broken', reason: 'missing plugin' })
})

test('the draft preset picker marks the draft choice and stays unlocked', async () => {
  const host = createHost()
  const draft = createDraft({ preset: 'ptc' })
  const presets = createPresets([{ id: 'standard' }, { id: 'ptc' }])
  const controller = new CommandController({ draft, presets, i18n, host })

  host.answers.push(undefined)
  await controller.execute('/preset', new AbortController().signal)
  const choice = host.choices[0]
  assert.ok(choice !== undefined)
  const active = choice.items.find((item) => item.active)
  assert.equal(active?.id, 'ptc')
  assert.match(choice.hint, /Enter switch/)
  assert.deepEqual(draft.presetCalls, [])
})

test('a draft /permission rewrites the draft and never touches a session', async () => {
  const host = createHost()
  const draft = createDraft({ preset: 'standard', permission: 'workspace-write' })
  const permissions = createPermissions()
  const controller = new CommandController({ draft, permissions, i18n, host })

  await controller.execute('/permission danger-full-access', new AbortController().signal)
  assert.deepEqual(draft.permissionCalls, ['danger-full-access'])
  assert.deepEqual(permissions.sets, [])
  assert.equal(host.notices.at(-1)?.key, 'command.permission.selected')
})

test('the draft permission picker marks the draft choice', async () => {
  const host = createHost()
  const draft = createDraft({ permission: 'danger-full-access' })
  const permissions = createPermissions()
  const controller = new CommandController({ draft, permissions, i18n, host })

  host.answers.push('workspace-write')
  await controller.execute('/permission', new AbortController().signal)
  const choice = host.choices[0]
  assert.ok(choice !== undefined)
  assert.equal(choice.items.find((item) => item.active)?.id, 'danger-full-access')
  assert.deepEqual(draft.permissionCalls, ['workspace-write'])
})

test('draft /compact explains that a message is needed; unknown slash lines fall through', async () => {
  const host = createHost()
  const draft = createDraft()
  const executed: string[] = []
  const remote: CommandDescriptor[] = [{ name: 'goal', description: 'goal' }]
  const runtime = {
    list: () => remote,
    execute: async () => {
      executed.push('run')
      return undefined
    },
  } as unknown as CommandRuntime
  const controller = new CommandController({ draft, commands: runtime, i18n, host })

  assert.equal(await controller.execute('/compact', new AbortController().signal), true)
  // Without an agent no remote descriptor can be resolved, so a skill name
  // (or any other unknown `/text`) must stay a prompt instead of being
  // swallowed as an unknown command.
  assert.equal(await controller.execute('/goal ship it', new AbortController().signal), false)
  assert.equal(await controller.execute('/dev fix it', new AbortController().signal), false)
  assert.deepEqual(executed, [])
  assert.deepEqual(host.notices.map((notice) => notice.key), ['command.needSession'])
  // Draft autocomplete keeps the local surface only; remote descriptors need an agent.
  assert.deepEqual(controller.list().map((item) => item.name), [
    'new',
    'resume',
    'model',
    'effort',
    'provider',
    'permission',
    'preset',
    'settings',
    'bg',
    'tasks',
    'subagents',
    'rename',
    'compact',
    'help',
    'quit',
  ])
})

test('draft dispatch keeps /new, /rename and /model on the host', async () => {
  const host = createHost()
  const draft = createDraft()
  const controller = new CommandController({ draft, i18n, host })

  await controller.execute('/new', new AbortController().signal)
  await controller.execute('/model', new AbortController().signal)
  await controller.execute('/provider', new AbortController().signal)
  await controller.execute('/effort', new AbortController().signal)
  await controller.execute('/bg', new AbortController().signal)
  await controller.execute('/rename Draft title', new AbortController().signal)
  await controller.execute('/quit', new AbortController().signal)

  assert.deepEqual(host.calls, [
    'new',
    'model',
    'provider',
    'effort',
    'background:workspace',
    'rename:Draft title',
    'quit',
  ])
})

test('the controller rejects configurations with neither or both session surfaces', () => {
  const host = createHost()
  assert.throws(() => new CommandController({ i18n, host }), TypeError)
  assert.throws(
    () =>
      new CommandController({
        agent: new FakeAgent().asAgent(),
        draft: createDraft(),
        i18n,
        host,
      }),
    TypeError,
  )
})
