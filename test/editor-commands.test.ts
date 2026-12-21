import assert from 'node:assert/strict'
import test from 'node:test'
import type { CommandDescriptor, CommandExecution, CommandRuntime } from '@deepseek-ai/dsh-commands'
import { stripTerminalSequences, type TUI } from '@earendil-works/pi-tui'
import { DialogHost } from '../src/app/dialog-host.js'
import { NoticeService } from '../src/app/notice-service.js'
import { CommandGateway } from '../src/adapters/dsh/command-gateway.js'
import { type CommandChoice, parseSlashCommand } from '../src/core/command/commands.js'
import { DEFAULT_SETTINGS } from '../src/core/preferences/settings.js'
import type { AgentPresetSummary, AgentPresetsLike } from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { SlashCommandProvider } from '../src/ui/autocomplete.js'
import { type LocalCommandHandler, CommandRouter } from '../src/app/command-router.js'
import { EditorPane } from '../src/ui/editor-pane.js'
import { type PreferencesDefaults, PreferencesController } from '../src/app/preferences-controller.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

interface TestHost {
  calls: string[]
  notices: Array<{ key: string; level: string; params?: Readonly<Record<string, string | number>> }>
  outputs: string[]
  choices: CommandChoice[]
  answers: Array<string | undefined>
}

function createHost(): TestHost {
  return { calls: [], notices: [], outputs: [], choices: [], answers: [] }
}

function noticesFor(host: TestHost): NoticeService {
  return new NoticeService({
    notice: (level, key, params) => host.notices.push({ key, level, ...(params === undefined ? {} : { params }) }),
    output: (text) => host.outputs.push(text),
  })
}

function routerFor(
  host: TestHost,
  options: {
    runtime?: CommandRuntime
    skills?: { list(): Promise<Array<{ name: string; description: string; invocation?: { userInvocable: boolean } }>> }
    handlers?: Readonly<Record<string, LocalCommandHandler>>
  } = {},
): CommandRouter {
  const agent = new FakeAgent()
  const push =
    (name: string): LocalCommandHandler =>
    () => {
      host.calls.push(name)
    }
  const handlers: Record<string, LocalCommandHandler> = {
    new: push('new'),
    resume: push('resume'),
    model: push('model'),
    provider: push('provider'),
    login: push('login'),
    logout: push('logout'),
    effort: push('effort'),
    permission: push('permission'),
    preset: push('preset'),
    settings: push('settings'),
    bg: push('background:workspace'),
    jobs: push('background:jobs'),
    team: push('background:team'),
    subagents: push('background:subagents'),
    tree: push('tree'),
    fork: push('fork'),
    rename: ({ rawInput }) => {
      host.calls.push(`rename:${rawInput}`)
    },
    quit: push('quit'),
    ...options.handlers,
  }
  const gateway = new CommandGateway({
    agent: agent.asAgent(),
    ...(options.runtime === undefined ? {} : { commands: options.runtime }),
    ...(options.skills === undefined ? {} : { skills: options.skills }),
  })
  return new CommandRouter({ i18n, notice: noticesFor(host), gateway, handlers })
}

class FakePresets implements AgentPresetsLike {
  available = true
  reason: string | undefined
  readonly selects: Array<{ id: string }> = []
  readonly rows: AgentPresetSummary[]
  readonly diagnosticsList: Array<{ id: string; reason: string }> = []
  readonly default: string | undefined
  selectError: unknown

  constructor(
    rows: AgentPresetSummary[],
    options: { default?: string; diagnostics?: Array<{ id: string; reason: string }> } = {},
  ) {
    this.rows = rows
    this.default = options.default ?? rows[0]?.id
    this.diagnosticsList = options.diagnostics ?? []
  }

  async ready(): Promise<void> {}

  async list(): Promise<readonly AgentPresetSummary[]> {
    return this.rows
  }

  async resolve(id?: string): Promise<AgentPresetSummary> {
    const found = this.rows.find((row) => row.id === (id ?? this.default))
    if (found === undefined) throw new Error('unknown preset')
    return found
  }

  async select(_agent: unknown, id: string): Promise<string> {
    if (this.selectError !== undefined) throw this.selectError
    this.selects.push({ id })
    return id
  }

  async mount(): Promise<unknown> {
    return {}
  }

  async defaultId(): Promise<string | undefined> {
    return this.default
  }

  async diagnostics(): Promise<readonly { id: string; reason: string }[]> {
    return this.diagnosticsList
  }
}

test('parses slash commands without normalizing trailing input', () => {
  assert.deepEqual(parseSlashCommand('/compact keep context'), { name: 'compact', rawInput: 'keep context' })
  assert.deepEqual(parseSlashCommand(' /HELP '), { name: 'help', rawInput: '' })
  assert.equal(parseSlashCommand('hello'), undefined)
})

test('dispatches local commands and lists remote descriptors', async () => {
  const host = createHost()
  const remote: CommandDescriptor[] = [
    { name: 'compact', description: 'remote compact' },
    { name: 'goal', description: 'goal' },
  ]
  const runtime = {
    list: () => remote,
    execute: async () => undefined,
  } as unknown as CommandRuntime
  const controller = routerFor(host, { runtime })

  assert.equal(await controller.execute('/new', new AbortController().signal), true)
  assert.equal(await controller.execute('/resume', new AbortController().signal), true)
  assert.equal(await controller.execute('/model', new AbortController().signal), true)
  assert.equal(await controller.execute('/provider', new AbortController().signal), true)
  assert.equal(await controller.execute('/login', new AbortController().signal), true)
  assert.equal(await controller.execute('/logout', new AbortController().signal), true)
  assert.equal(await controller.execute('/effort high', new AbortController().signal), true)
  assert.equal(await controller.execute('/bg', new AbortController().signal), true)
  assert.equal(await controller.execute('/jobs now', new AbortController().signal), true)
  assert.equal(await controller.execute('/team', new AbortController().signal), true)
  assert.equal(await controller.execute('/subagents', new AbortController().signal), true)
  assert.equal(await controller.execute('/tree', new AbortController().signal), true)
  assert.equal(await controller.execute('/fork', new AbortController().signal), true)
  assert.equal(await controller.execute('/rename New title', new AbortController().signal), true)
  assert.equal(await controller.execute('/help', new AbortController().signal), true)
  assert.equal(await controller.execute('/quit', new AbortController().signal), true)
  assert.deepEqual(host.calls, [
    'new',
    'resume',
    'model',
    'provider',
    'login',
    'logout',
    'effort',
    'background:workspace',
    'background:jobs',
    'background:team',
    'background:subagents',
    'tree',
    'fork',
    'rename:New title',
    'quit',
  ])
  const help = host.notices.find((notice) => notice.key === 'command.help.body')
  assert.ok(help !== undefined)
  const helpBody = String(help.params?.commands ?? '')
  assert.match(helpBody, /\/model .*\/effort .*\/provider .*\/login .*\/logout .*\/permission/u)
  assert.match(helpBody, /\/bg .*\/tree .*\/fork .*\/jobs .*\/team .*\/subagents/u)
  assert.match(helpBody, /\/goal /u)
  assert.deepEqual(
    controller.list().map((item) => item.name),
    [
      'new',
      'resume',
      'model',
      'effort',
      'provider',
      'login',
      'logout',
      'permission',
      'preset',
      'settings',
      'bg',
      'tree',
      'fork',
      'jobs',
      'team',
      'subagents',
      'parent',
      'rename',
      'compact',
      'help',
      'quit',
      'goal',
    ],
  )
})

test('delegates remote commands and lets unknown slash lines fall through as prompts', async () => {
  const host = createHost()
  const executed: string[] = []
  const runtime = {
    list: () => [{ name: 'compact', description: 'compact' }],
    execute: async (_agent: unknown, line: string): Promise<CommandExecution> => {
      executed.push(line)
      return {
        commandId: 'c1' as never,
        result: line.includes('fail') ? { kind: 'error', text: 'nope' } : { kind: 'success', text: 'done' },
      }
    },
  } as unknown as CommandRuntime
  const controller = routerFor(host, { runtime })

  assert.equal(await controller.execute('/compact', new AbortController().signal), true)
  assert.deepEqual(executed, ['/compact'])
  assert.deepEqual(host.outputs, ['done'])

  // A user-invocable skill (`/dev`, `/rush`) is not a command: returning
  // false lets App send the raw line to the agent, where dsh-tool-skill's
  // pre-step gesture injects the skill body.
  assert.equal(await controller.execute('/dev fix it', new AbortController().signal), false)
  assert.equal(await controller.execute('/missing', new AbortController().signal), false)
  assert.deepEqual(executed, ['/compact'])
  assert.equal(
    host.notices.some((notice) => notice.key === 'command.unknown'),
    false,
  )
})

test('the slash menu adds user-invocable skills while /help stays commands-only', async () => {
  const host = createHost()
  const rows = [
    { name: 'dev', description: 'Engineering workflow', invocation: { userInvocable: true } },
    { name: 'system-only', description: 'Model only', invocation: { userInvocable: false } },
    { name: 'model', description: 'Shadowed by a command', invocation: { userInvocable: true } },
  ]
  let fail = false
  const controller = routerFor(host, {
    skills: {
      list: async () => {
        if (fail) throw new Error('discovery unavailable')
        return rows
      },
    },
  })

  await controller.refreshSkills()
  const suggestions = controller.suggestions()
  assert.equal(suggestions.find((item) => item.name === 'dev')?.description, 'Engineering workflow')
  assert.equal(
    suggestions.some((item) => item.name === 'system-only'),
    false,
  )
  assert.equal(suggestions.filter((item) => item.name === 'model').length, 1)
  assert.equal(
    controller.list().some((item) => item.name === 'dev'),
    false,
  )
  // A skill suggestion is still sent as a prompt, never executed as a command.
  assert.equal(await controller.execute('/dev', new AbortController().signal), false)

  // A later discovery failure keeps the last good snapshot.
  fail = true
  await controller.refreshSkills()
  assert.equal(
    controller.suggestions().some((item) => item.name === 'dev'),
    true,
  )
  assert.ok(controller.suggestions().some((item) => item.name === 'help'))
})

test('slash provider only suggests commands', async () => {
  const provider = new SlashCommandProvider(() => [
    { name: 'resume', description: 'Resume' },
    { name: 'new', description: 'New' },
    { name: 'plan', description: 'Plan' },
  ])
  const suggestions = await provider.getSuggestions(['/re'], 0, 3, { signal: new AbortController().signal })
  assert.deepEqual(
    suggestions?.items.map((item) => item.label),
    ['/resume'],
  )
  const applied = provider.applyCompletion(['/re'], 0, 3, { value: 'resume', label: '/resume' }, '/re')
  assert.deepEqual(applied.lines, ['/resume '])
  const midToken = provider.applyCompletion(['/plarename abc'], 0, 4, { value: 'plan', label: '/plan' }, '/pla')
  assert.deepEqual(midToken.lines, ['/plan rename abc'])
  assert.equal(midToken.cursorCol, 6)
  const spaced = provider.applyCompletion(['/pla abc'], 0, 4, { value: 'plan', label: '/plan' }, '/pla')
  assert.deepEqual(spaced.lines, ['/plan abc'])
  assert.equal(spaced.cursorCol, 6)
  assert.equal(await provider.getSuggestions(['hello'], 0, 5, { signal: new AbortController().signal }), null)
  assert.equal(await provider.getSuggestions(['/resume now'], 0, 9, { signal: new AbortController().signal }), null)
})

test('editor keeps trailing text when completing a slash command in place', async () => {
  const tui = {
    requestRender: () => {},
    terminal: { columns: 80, rows: 24 },
    setFocus: () => {},
  } as unknown as TUI
  const pane = new EditorPane({
    tui,
    i18n,
    theme,
    commands: () => [
      { name: 'rename', description: 'Rename', inputHint: '<new title>' },
      { name: 'plan', description: 'Plan' },
    ],
    onSubmit: async () => {},
  })

  pane.setText('/rename abc')
  pane.editor.handleInput('\u0001')
  pane.editor.handleInput('\u001b[C')
  pane.editor.handleInput('pla')
  await new Promise((resolve) => setTimeout(resolve, 10))
  pane.editor.handleInput('\t')
  await new Promise((resolve) => setTimeout(resolve, 10))

  assert.equal(pane.text, '/plan rename abc')
  assert.deepEqual(pane.editor.getCursor(), { line: 0, col: 6 })
})

test('slash provider refreshes the skill catalog only for slash input', async () => {
  const items: Array<{ name: string; description: string }> = [{ name: 'model', description: 'Model' }]
  let prepared = 0
  const provider = new SlashCommandProvider(
    () => items,
    async () => {
      prepared += 1
      if (!items.some((item) => item.name === 'dev')) items.push({ name: 'dev', description: 'Dev workflow' })
    },
  )

  const slash = await provider.getSuggestions(['/d'], 0, 2, { signal: new AbortController().signal })
  assert.deepEqual(
    slash?.items.map((item) => item.label),
    ['/dev'],
  )
  assert.equal(prepared, 1)

  await provider.getSuggestions(['hello'], 0, 5, { signal: new AbortController().signal })
  assert.equal(prepared, 1, 'plain text must not touch the skill catalog')
})

test('editor uses Enter to submit, Ctrl+J to newline, and history navigation', async () => {
  const tui = {
    requestRender: () => {},
    terminal: { columns: 80, rows: 24 },
    setFocus: () => {},
  } as unknown as TUI
  const submitted: string[] = []
  const pane = new EditorPane({
    tui,
    i18n,
    theme,
    commands: () => [{ name: 'help', description: 'Help' }],
    onSubmit: async (text) => {
      submitted.push(text)
    },
  })

  pane.setText('first')
  await pane.submit('first')
  assert.deepEqual(submitted, ['first'])
  assert.equal(pane.text, '')

  pane.setText('second')
  pane.editor.handleInput('\r')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(submitted, ['first', 'second'])

  pane.setText('line')
  pane.editor.handleInput('\n')
  assert.match(pane.text, /line\n/)

  pane.setText('')
  pane.editor.handleInput('\x1b[A')
  assert.equal(pane.text, 'second')
})

test('failed submit restores the text and reports instead of rejecting', async () => {
  const tui = {
    requestRender: () => {},
    terminal: { columns: 80, rows: 24 },
    setFocus: () => {},
  } as unknown as TUI
  const errors: unknown[] = []
  const pane = new EditorPane({
    tui,
    i18n,
    theme,
    commands: () => [],
    onSubmit: async () => {
      throw new Error('no live session')
    },
    onError: (error) => errors.push(error),
  })
  pane.setText('do not lose me')
  await pane.submit('do not lose me')
  assert.equal(pane.text, 'do not lose me')
  assert.equal(errors.length, 1)
})

test('editor mirrors focus changes and keeps its draft text', () => {
  const tui = {
    requestRender: () => {},
    terminal: { columns: 80, rows: 24 },
    setFocus: () => {},
  } as unknown as TUI
  const changes: boolean[] = []
  const pane = new EditorPane({
    tui,
    i18n,
    theme,
    commands: () => [],
    onSubmit: async () => {},
    onFocusChange: (focused) => changes.push(focused),
  })
  pane.setText('draft while the editor is blurred')

  pane.editor.focused = true
  const focused = stripTerminalSequences(pane.editor.render(40).join('\n'))
  pane.editor.focused = false
  const blurred = stripTerminalSequences(pane.editor.render(40).join('\n'))

  assert.deepEqual(changes, [true, false])
  assert.match(focused, /draft while the editor is blurred/)
  assert.match(blurred, /draft while the editor is blurred/)
})

function presetController(
  presets: AgentPresetsLike | undefined,
  options: { blank?: boolean | undefined; defaults?: PreferencesDefaults } = {},
): { host: TestHost; controller: PreferencesController } {
  const host = createHost()
  const agent = new FakeAgent()
  const controller = new PreferencesController({
    dialogs: new DialogHost(),
    prompts: {
      choose: async (choice) => {
        host.choices.push(choice)
        return host.answers.shift()
      },
    },
    notices: noticesFor(host),
    i18n,
    theme,
    modalMaxRows: () => 20,
    requestRender: () => {},
    currentAgent: () => agent.asAgent(),
    presets: () => presets,
    permissions: () => undefined,
    defaults: () => options.defaults,
    isBlankSession: () => ('blank' in options ? options.blank : true),
    remote: async () => false,
    viewSettings: {
      read: () => ({ ...DEFAULT_SETTINGS }),
      apply: () => {},
    },
  })
  return { host, controller }
}

test('/preset opens a picker with ids, default marker, broken and diagnostic rows', async () => {
  const presets = new FakePresets(
    [
      { id: 'standard', name: 'Standard mode' },
      { id: 'ptc', name: 'PTC mode', broken: 'missing tool' },
    ],
    { default: 'standard', diagnostics: [{ id: 'broken', reason: 'bad yaml' }] },
  )
  const { host, controller } = presetController(presets)
  host.answers.push(undefined)
  await controller.executePreset('')

  assert.equal(host.outputs.length, 0)
  assert.equal(host.choices.length, 1)
  const choice = host.choices[0]
  assert.ok(choice !== undefined)
  assert.equal(choice.title, 'Agent preset')
  assert.equal(choice.hint, en['modal.preset.hint'])
  assert.match(choice.hint ?? '', /enter apply/u)
  assert.doesNotMatch(choice.hint ?? '', /\b(?:Enter|Esc|Shift)\+?/u)
  assert.deepEqual(
    choice.items.map((item) => item.label),
    ['standard — Standard mode', 'ptc — PTC mode', 'skipped: broken'],
  )
  assert.equal(choice.items[0]?.default, true)
  assert.equal(choice.items[0]?.disabled, undefined)
  assert.equal(choice.items[1]?.disabled, true)
  assert.equal(choice.items[1]?.description, 'unavailable: missing tool')
  assert.equal(choice.items[2]?.disabled, true)
  assert.equal(choice.items[2]?.description, 'bad yaml')
  assert.deepEqual(presets.selects, [])
})

test('/preset Shift+Enter persists the default without switching', async () => {
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc' }])
  let defaultPreset = 'standard'
  const defaults: PreferencesDefaults = {
    preset: () => defaultPreset,
    permission: () => 'workspace-write',
    setPreset: (id) => {
      defaultPreset = id
    },
    setPermission: () => {},
    setSettings: () => {},
  }
  const { host, controller } = presetController(presets, { defaults })
  host.answers.push(undefined)
  await controller.executePreset('')

  const choice = host.choices[0]
  choice?.onDefault?.('ptc')
  assert.equal(defaultPreset, 'ptc')
  assert.deepEqual(presets.selects, [])
  assert.deepEqual(host.notices.at(-1), {
    level: 'info',
    key: 'command.preset.defaultSet',
    params: { id: 'ptc' },
  })
})

test('/preset applies the picker choice on a blank session', async () => {
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc', name: 'PTC mode' }])
  const { host, controller } = presetController(presets)
  host.answers.push('ptc')
  await controller.executePreset('')

  assert.deepEqual(presets.selects, [{ id: 'ptc' }])
  assert.deepEqual(
    host.notices.map((notice) => notice.key),
    ['command.preset.selected'],
  )
})

test('/preset keeps the roster usable for defaults but refuses Enter once started', async () => {
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc' }])
  let defaultPreset = 'standard'
  const { host, controller } = presetController(presets, {
    blank: false,
    defaults: {
      preset: () => defaultPreset,
      permission: () => 'workspace-write',
      setPreset: (id) => {
        defaultPreset = id
      },
      setPermission: () => {},
      setSettings: () => {},
    },
  })
  host.answers.push('ptc')
  await controller.executePreset('')

  const choice = host.choices[0]
  assert.ok(choice !== undefined)
  assert.match(choice.hint, /Already started/u)
  assert.match(choice.hint, /shift\+enter default/u)
  assert.deepEqual(
    choice.items.map((item) => item.disabled),
    [undefined, undefined],
  )
  assert.equal(choice.onDefault?.('ptc'), true)
  assert.equal(defaultPreset, 'ptc')
  assert.deepEqual(presets.selects, [])
  assert.equal(
    host.notices.some((notice) => notice.key === 'command.preset.locked'),
    true,
  )
  assert.deepEqual(host.notices.at(-1), {
    level: 'info',
    key: 'command.preset.defaultSet',
    params: { id: 'ptc' },
  })
})

test('/preset <id> selects on a blank session and reports the result', async () => {
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc', name: 'PTC mode' }])
  const { host, controller } = presetController(presets)
  await controller.executePreset('ptc')

  assert.deepEqual(presets.selects, [{ id: 'ptc' }])
  assert.deepEqual(
    host.notices.map((notice) => notice.key),
    ['command.preset.selected'],
  )
  assert.equal(host.notices[0]?.level, 'info')
  assert.equal(host.notices[0]?.params?.id, 'ptc')
})

test('/preset <id> refuses a session that already started', async () => {
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc' }])
  const { host, controller } = presetController(presets, { blank: false })
  await controller.executePreset('ptc')

  assert.deepEqual(presets.selects, [])
  assert.deepEqual(
    host.notices.map((notice) => notice.key),
    ['command.preset.locked'],
  )
})

test('/preset <id> defers to the registry when the turn boundary is unknown', async () => {
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc' }])
  const { host, controller } = presetController(presets, { blank: undefined })
  await controller.executePreset('ptc')

  assert.deepEqual(presets.selects, [{ id: 'ptc' }])
  assert.deepEqual(
    host.notices.map((notice) => notice.key),
    ['command.preset.selected'],
  )
})

test('/preset <id> reports an unknown id with the available values', async () => {
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc' }])
  const { host, controller } = presetController(presets)
  await controller.executePreset('nope')

  assert.deepEqual(presets.selects, [])
  assert.deepEqual(
    host.notices.map((notice) => notice.key),
    ['command.preset.unknown'],
  )
  assert.equal(host.notices[0]?.params?.id, 'nope')
  assert.equal(host.notices[0]?.params?.available, 'standard, ptc')
})

test('/preset reports an unavailable registry with and without a reason', async () => {
  const missing = presetController(undefined)
  await missing.controller.executePreset('')
  assert.deepEqual(
    missing.host.notices.map((notice) => notice.key),
    ['command.preset.unavailable'],
  )

  const unavailable = new FakePresets([{ id: 'standard' }])
  unavailable.available = false
  unavailable.reason = 'no installer anchor'
  const { host, controller } = presetController(unavailable)
  await controller.executePreset('standard')
  assert.deepEqual(
    host.notices.map((notice) => notice.key),
    ['command.preset.unavailableReason'],
  )
  assert.equal(host.notices[0]?.params?.reason, 'no installer anchor')
})

test('/preset translates a racing agent-preset/locked failure', async () => {
  const presets = new FakePresets([{ id: 'standard' }, { id: 'ptc' }])
  presets.selectError = Object.assign(new Error('This session has already started'), {
    code: 'agent-preset/locked',
  })
  const { host, controller } = presetController(presets)
  await controller.executePreset('ptc')

  assert.deepEqual(
    host.notices.map((notice) => notice.key),
    ['command.preset.locked'],
  )
})
