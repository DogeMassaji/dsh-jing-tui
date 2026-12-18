import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import {
  CommandController,
  type CommandChoice,
  type CommandHost,
} from '../src/dsh/commands.js'
import type {
  PermissionCatalogLike,
  PermissionOption,
  PermissionPresetsLike,
} from '../src/dsh/services.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { FakeAgent } from './fake-dsh.js'

const i18n = new I18n(en)
const signal = new AbortController().signal

interface TestHost extends CommandHost {
  choices: CommandChoice[]
  answers: Array<string | undefined>
  notices: Array<{ key: string; level: string; params?: Readonly<Record<string, string | number>> }>
  outputs: string[]
}

function host(): TestHost {
  const choices: CommandChoice[] = []
  const answers: Array<string | undefined> = []
  const notices: TestHost['notices'] = []
  const outputs: string[] = []
  return {
    choices,
    answers,
    notices,
    outputs,
    newSession: async () => {},
    resumeSession: async () => {},
    chooseModel: async () => {},
    chooseProvider: async () => {},
    chooseEffort: async () => {},
    background: async () => {},
    tree: () => {},
    fork: () => {},
    choose: async (choice) => {
      choices.push(choice)
      return answers.shift()
    },
    renameSession: async () => {},
    settings: async () => {},
    quit: () => {},
    notice: (level, key, params) => {
      notices.push({ level, key, ...(params === undefined ? {} : { params }) })
    },
    output: (text) => {
      outputs.push(text)
    },
  }
}

interface FakePermissions extends PermissionPresetsLike {
  preset: string
  readonly options: PermissionOption[]
  readonly sets: string[]
  catalogError?: unknown
  setError?: unknown
}

function permissions(
  options: Array<{ value: string; name?: string; description?: string }>,
  current = 'workspace-write',
): FakePermissions {
  const sets: string[] = []
  const fake: FakePermissions = {
    preset: current,
    options: options.map((option) => ({ ...option, name: option.name ?? option.value })),
    sets,
    current: () => fake.preset,
    catalog: (): PermissionCatalogLike => {
      if (fake.catalogError !== undefined) throw fake.catalogError
      return { options: fake.options }
    },
    set: (_session, name) => {
      if (fake.setError !== undefined) throw fake.setError
      fake.preset = name
      sets.push(name)
    },
  }
  return fake
}

function controller(
  permissionsService: PermissionPresetsLike | undefined,
  hostOverride: TestHost,
  commands?: CommandRuntime,
): CommandController {
  return new CommandController({
    agent: new FakeAgent().asAgent(),
    ...(commands === undefined ? {} : { commands }),
    ...(permissionsService === undefined ? {} : { permissions: permissionsService }),
    i18n,
    host: hostOverride,
  })
}

function remoteCommands(executed: string[]): CommandRuntime {
  return {
    list: () => [{ name: 'permission', description: 'Switch the permission preset' }],
    execute: async (_agent: unknown, line: string) => {
      executed.push(line)
      return { commandId: 'c', result: { kind: 'success', text: `remote ${line}` } }
    },
  } as unknown as CommandRuntime
}

test('/permission opens a picker that lists the catalog and marks the current preset', async () => {
  const service = permissions([
    { value: 'workspace-write', name: 'Workspace Write', description: 'Write inside the workspace' },
    { value: 'danger-full-access', name: 'Full access' },
  ])
  const testHost = host()
  testHost.answers.push(undefined)
  await controller(service, testHost).execute('/permission', signal)

  assert.equal(testHost.choices.length, 1)
  const choice = testHost.choices[0]
  assert.ok(choice !== undefined)
  assert.equal(choice.title, 'Permission preset')
  assert.deepEqual(choice.items.map((item) => item.label), [
    'workspace-write — Workspace Write',
    'danger-full-access — Full access',
  ])
  assert.equal(choice.items[0]?.active, true)
  assert.equal(choice.items[1]?.active, undefined)
  assert.equal(choice.items[0]?.description, 'Write inside the workspace')
  assert.deepEqual(service.sets, [], 'cancelling changes nothing')
})

test('/permission applies a normal choice directly', async () => {
  const service = permissions([
    { value: 'read-only', name: 'Read Only' },
    { value: 'workspace-write', name: 'Workspace Write' },
  ])
  const testHost = host()
  testHost.answers.push('read-only')
  await controller(service, testHost).execute('/permission', signal)

  assert.equal(testHost.choices.length, 1)
  assert.deepEqual(service.sets, ['read-only'])
  assert.deepEqual(testHost.notices.at(-1), {
    level: 'info',
    key: 'command.permission.selected',
    params: { name: 'read-only' },
  })
})

test('/permission applies full access directly, without a second confirmation', async () => {
  const service = permissions([{ value: 'workspace-write' }, { value: 'danger-full-access' }])
  const testHost = host()
  testHost.answers.push('danger-full-access')
  await controller(service, testHost).execute('/permission', signal)

  assert.equal(testHost.choices.length, 1)
  assert.deepEqual(service.sets, ['danger-full-access'])
})

test('/permission keeps the current preset when the auto-review confirmation is cancelled', async () => {
  const service = permissions([{ value: 'workspace-write' }, { value: 'auto' }])
  const testHost = host()
  testHost.answers.push('auto', 'cancel')
  await controller(service, testHost).execute('/permission', signal)

  assert.equal(service.preset, 'workspace-write')
  assert.deepEqual(service.sets, [])
})

test('/permission calls set on the service instance so class methods keep this', async () => {
  class Service implements PermissionPresetsLike {
    preset = 'workspace-write'
    readonly options: PermissionOption[] = [
      { value: 'workspace-write', name: 'Workspace write' },
      { value: 'danger-full-access', name: 'Danger full access' },
    ]
    readonly sets: string[] = []

    current(): string {
      return this.preset
    }

    catalog(): PermissionCatalogLike {
      return { options: this.options }
    }

    set(_session: Agent['session'], name: string): void {
      this.sets.push(name)
      this.preset = name
    }
  }

  const service = new Service()
  const testHost = host()
  testHost.answers.push('danger-full-access')
  await controller(service, testHost).execute('/permission', signal)

  assert.deepEqual(service.sets, ['danger-full-access'])
  assert.equal(service.current(), 'danger-full-access')
})

test('/permission words the confirmation for auto review', async () => {
  const service = permissions([{ value: 'workspace-write' }, { value: 'auto', name: 'Auto review' }])
  const testHost = host()
  testHost.answers.push('auto', 'confirm')
  await controller(service, testHost).execute('/permission', signal)

  assert.equal(testHost.choices.length, 2)
  assert.equal(testHost.choices[1]?.title, 'Enable auto review?')
  assert.equal(testHost.choices[1]?.items[1]?.label, 'Enable auto review')
  assert.equal(testHost.choices[1]?.searchable, false)
  assert.deepEqual(service.sets, ['auto'])
})

test('/permission <name> switches without a picker or confirmation', async () => {
  const service = permissions([{ value: 'workspace-write' }, { value: 'danger-full-access' }])
  const testHost = host()
  await controller(service, testHost).execute('/permission danger-full-access', signal)

  assert.equal(testHost.choices.length, 0)
  assert.deepEqual(service.sets, ['danger-full-access'])
})

test('/permission rejects an unknown name and lists the catalog', async () => {
  const service = permissions([{ value: 'workspace-write' }, { value: 'danger-full-access' }])
  const testHost = host()
  await controller(service, testHost).execute('/permission nope', signal)

  assert.deepEqual(service.sets, [])
  assert.deepEqual(testHost.notices.at(-1), {
    level: 'warn',
    key: 'command.permission.unknown',
    params: { id: 'nope', available: 'workspace-write, danger-full-access' },
  })
})

test('/permission reports an empty catalog instead of opening a blank picker', async () => {
  const service = permissions([])
  const testHost = host()
  await controller(service, testHost).execute('/permission', signal)

  assert.equal(testHost.choices.length, 0)
  assert.deepEqual(testHost.notices.at(-1), { level: 'warn', key: 'command.permission.empty' })
})

test('/permission reports a failing set call', async () => {
  const service = permissions([{ value: 'read-only' }, { value: 'workspace-write' }])
  service.setError = new Error('boom')
  const testHost = host()
  testHost.answers.push('read-only')
  await controller(service, testHost).execute('/permission', signal)

  assert.deepEqual(testHost.notices.at(-1), {
    level: 'error',
    key: 'command.permission.failed',
    params: { reason: 'boom' },
  })
})

test('/permission leaves the dock closed when the choice is already current', async () => {
  const service = permissions([{ value: 'workspace-write' }])
  const testHost = host()
  testHost.answers.push('workspace-write')
  await controller(service, testHost).execute('/permission', signal)

  assert.deepEqual(service.sets, [])
})

test('/permission falls back to the remote command without a catalog', async () => {
  const executed: string[] = []
  const testHost = host()
  const service: PermissionPresetsLike = { current: () => undefined }
  await controller(service, testHost, remoteCommands(executed)).execute('/permission workspace-write', signal)

  assert.deepEqual(executed, ['/permission workspace-write'])
  assert.equal(testHost.outputs.at(-1), 'remote /permission workspace-write')
})

test('/permission falls back to the remote command when the catalog throws', async () => {
  const executed: string[] = []
  const service = permissions([{ value: 'workspace-write' }])
  service.catalogError = new Error('catalog unavailable')
  const testHost = host()
  await controller(service, testHost, remoteCommands(executed)).execute('/permission', signal)

  assert.deepEqual(executed, ['/permission'])
  assert.equal(testHost.choices.length, 0)
})

test('/permission treats a missing service as the remote command', async () => {
  const executed: string[] = []
  const testHost = host()
  await controller(undefined, testHost, remoteCommands(executed)).execute('/permission', signal)

  assert.deepEqual(executed, ['/permission'])
})
