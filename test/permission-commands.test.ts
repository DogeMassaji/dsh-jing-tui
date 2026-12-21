import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { DialogHost } from '../src/app/dialog-host.js'
import { NoticeService } from '../src/app/notice-service.js'
import type { CommandChoice } from '../src/core/command/commands.js'
import { DEFAULT_SETTINGS } from '../src/core/preferences/settings.js'
import type { PermissionCatalogLike, PermissionOption, PermissionPresetsLike } from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { PreferencesController } from '../src/app/preferences-controller.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'

const i18n = new I18n(en)
const signal = new AbortController().signal

interface TestHost {
  choices: CommandChoice[]
  answers: Array<string | undefined>
  notices: Array<{ key: string; level: string; params?: Readonly<Record<string, string | number>> }>
  outputs: string[]
}

function host(): TestHost {
  return { choices: [], answers: [], notices: [], outputs: [] }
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
  testHost: TestHost,
  executed?: string[],
): PreferencesController {
  const agent = new FakeAgent().asAgent()
  return new PreferencesController({
    dialogs: new DialogHost(),
    prompts: {
      choose: async (choice) => {
        testHost.choices.push(choice)
        return testHost.answers.shift()
      },
    },
    notices: new NoticeService({
      notice: (level, key, params) =>
        testHost.notices.push({ level, key, ...(params === undefined ? {} : { params }) }),
      output: (text) => testHost.outputs.push(text),
    }),
    i18n,
    theme: createTheme('256color'),
    modalMaxRows: () => 20,
    requestRender: () => {},
    currentAgent: () => agent,
    presets: () => undefined,
    permissions: () => permissionsService,
    defaults: () => undefined,
    isBlankSession: () => true,
    remote: async (line) => {
      if (executed === undefined) return false
      executed.push(line)
      testHost.outputs.push(`remote ${line}`)
      return true
    },
    viewSettings: {
      read: () => ({ ...DEFAULT_SETTINGS }),
      apply: () => {},
    },
  })
}

test('/permission opens a picker that lists the catalog and marks the current preset', async () => {
  const service = permissions([
    { value: 'workspace-write', name: 'Workspace Write', description: 'Write inside the workspace' },
    { value: 'danger-full-access', name: 'Full access' },
  ])
  const testHost = host()
  testHost.answers.push(undefined)
  await controller(service, testHost).executePermission('/permission', '', signal)

  assert.equal(testHost.choices.length, 1)
  const choice = testHost.choices[0]
  assert.ok(choice !== undefined)
  assert.equal(choice.title, 'Permission preset')
  assert.equal(choice.hint, en['modal.permission.hint'])
  assert.match(choice.hint ?? '', /enter apply/u)
  assert.doesNotMatch(choice.hint ?? '', /\b(?:Enter|Esc|Shift)\+?/u)
  assert.deepEqual(
    choice.items.map((item) => item.label),
    ['workspace-write — Workspace Write', 'danger-full-access — Full access'],
  )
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
  await controller(service, testHost).executePermission('/permission', '', signal)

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
  await controller(service, testHost).executePermission('/permission', '', signal)

  assert.equal(testHost.choices.length, 1)
  assert.deepEqual(service.sets, ['danger-full-access'])
})

test('/permission keeps the current preset when the auto-review confirmation is cancelled', async () => {
  const service = permissions([{ value: 'workspace-write' }, { value: 'auto' }])
  const testHost = host()
  testHost.answers.push('auto', 'cancel')
  await controller(service, testHost).executePermission('/permission', '', signal)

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
  await controller(service, testHost).executePermission('/permission', '', signal)

  assert.deepEqual(service.sets, ['danger-full-access'])
  assert.equal(service.current(), 'danger-full-access')
})

test('/permission words the confirmation for auto review', async () => {
  const service = permissions([{ value: 'workspace-write' }, { value: 'auto', name: 'Auto review' }])
  const testHost = host()
  testHost.answers.push('auto', 'confirm')
  await controller(service, testHost).executePermission('/permission', '', signal)

  assert.equal(testHost.choices.length, 2)
  assert.equal(testHost.choices[1]?.title, 'Enable auto review?')
  assert.equal(testHost.choices[1]?.items[1]?.label, 'Enable auto review')
  assert.equal(testHost.choices[1]?.searchable, false)
  assert.deepEqual(service.sets, ['auto'])
})

test('/permission <name> switches without a picker or confirmation', async () => {
  const service = permissions([{ value: 'workspace-write' }, { value: 'danger-full-access' }])
  const testHost = host()
  await controller(service, testHost).executePermission('/permission danger-full-access', 'danger-full-access', signal)

  assert.equal(testHost.choices.length, 0)
  assert.deepEqual(service.sets, ['danger-full-access'])
})

test('/permission rejects an unknown name and lists the catalog', async () => {
  const service = permissions([{ value: 'workspace-write' }, { value: 'danger-full-access' }])
  const testHost = host()
  await controller(service, testHost).executePermission('/permission nope', 'nope', signal)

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
  await controller(service, testHost).executePermission('/permission', '', signal)

  assert.equal(testHost.choices.length, 0)
  assert.deepEqual(testHost.notices.at(-1), { level: 'warn', key: 'command.permission.empty' })
})

test('/permission reports a failing set call', async () => {
  const service = permissions([{ value: 'read-only' }, { value: 'workspace-write' }])
  service.setError = new Error('boom')
  const testHost = host()
  testHost.answers.push('read-only')
  await controller(service, testHost).executePermission('/permission', '', signal)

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
  await controller(service, testHost).executePermission('/permission', '', signal)

  assert.deepEqual(service.sets, [])
})

test('/permission falls back to the remote command without a catalog', async () => {
  const executed: string[] = []
  const testHost = host()
  const service: PermissionPresetsLike = { current: () => undefined }
  await controller(service, testHost, executed).executePermission(
    '/permission workspace-write',
    'workspace-write',
    signal,
  )

  assert.deepEqual(executed, ['/permission workspace-write'])
  assert.equal(testHost.outputs.at(-1), 'remote /permission workspace-write')
})

test('/permission falls back to the remote command when the catalog throws', async () => {
  const executed: string[] = []
  const service = permissions([{ value: 'workspace-write' }])
  service.catalogError = new Error('catalog unavailable')
  const testHost = host()
  await controller(service, testHost, executed).executePermission('/permission', '', signal)

  assert.deepEqual(executed, ['/permission'])
  assert.equal(testHost.choices.length, 0)
})

test('/permission treats a missing service as the remote command', async () => {
  const executed: string[] = []
  const testHost = host()
  await controller(undefined, testHost, executed).executePermission('/permission', '', signal)

  assert.deepEqual(executed, ['/permission'])
})
