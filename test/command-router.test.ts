import assert from 'node:assert/strict'
import test from 'node:test'
import type { CommandDescriptor, CommandExecution, CommandRuntime } from '@deepseek-ai/dsh-commands'
import { NoticeService } from '../src/app/notice-service.js'
import { CommandGateway } from '../src/adapters/dsh/command-gateway.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { CommandRouter, type LocalCommandInvocation } from '../src/app/command-router.js'
import { FakeAgent } from './fake-dsh.js'

const i18n = new I18n(en)

interface Harness {
  router: CommandRouter
  calls: string[]
  invocations: LocalCommandInvocation[]
  notices: Array<{ level: string; key: string; params?: Readonly<Record<string, string | number>> }>
  outputs: string[]
  executed: string[]
  refreshSkills: () => Promise<void>
  failSkills: (value: boolean) => void
}

function harness(
  options: {
    remote?: CommandDescriptor[]
    commands?: boolean
    execute?: (line: string) => Promise<CommandExecution | undefined> | CommandExecution | undefined
    skills?: Array<{ name: string; description: string; invocation?: { userInvocable: boolean } }>
  } = {},
): Harness {
  const calls: string[] = []
  const invocations: LocalCommandInvocation[] = []
  const notices: Harness['notices'] = []
  const outputs: string[] = []
  const executed: string[] = []
  let skillsFail = false
  const descriptors = options.remote ?? [
    { name: 'compact', description: 'compact' },
    { name: 'goal', description: 'goal' },
  ]
  const runtime =
    options.commands === false
      ? undefined
      : ({
          list: () => descriptors,
          execute: async (_agent: unknown, line: string) => {
            executed.push(line)
            if (options.execute !== undefined) return options.execute(line)
            return {
              commandId: 'c1',
              result: line.includes('/compact') ? { kind: 'success', text: 'done' } : { kind: 'success' },
            }
          },
        } as unknown as CommandRuntime)
  const skills = options.skills ?? [
    { name: 'dev', description: 'Engineering', invocation: { userInvocable: true } },
    { name: 'system-only', description: 'Model only', invocation: { userInvocable: false } },
    { name: 'model', description: 'Shadowed', invocation: { userInvocable: true } },
  ]
  const gateway = new CommandGateway({
    agent: new FakeAgent().asAgent(),
    ...(runtime === undefined ? {} : { commands: runtime }),
    skills: {
      list: async () => {
        if (skillsFail) throw new Error('skills unavailable')
        return skills
      },
    },
  })
  const notice = new NoticeService({
    notice: (level, key, params) => notices.push({ level, key, ...(params === undefined ? {} : { params }) }),
    output: (text) => outputs.push(text),
  })
  const handler = (name: string) => (invocation: LocalCommandInvocation) => {
    calls.push(name)
    invocations.push(invocation)
  }
  const handlers = {
    new: handler('new'),
    resume: handler('resume'),
    model: handler('model'),
    provider: handler('provider'),
    login: handler('login'),
    logout: handler('logout'),
    effort: handler('effort'),
    permission: handler('permission'),
    preset: handler('preset'),
    rename: handler('rename'),
    settings: handler('settings'),
    bg: handler('bg'),
    tree: handler('tree'),
    fork: handler('fork'),
    jobs: handler('jobs'),
    team: handler('team'),
    subagents: handler('subagents'),
    parent: handler('parent'),
    quit: handler('quit'),
  }
  const router = new CommandRouter({ i18n, notice, gateway, handlers })
  return {
    router,
    calls,
    invocations,
    notices,
    outputs,
    executed,
    refreshSkills: () => router.refreshSkills(),
    failSkills: (value) => {
      skillsFail = value
    },
  }
}

test('local commands route through the handler map with raw input and signal', async () => {
  const h = harness()
  const signal = new AbortController().signal
  const names = [
    'new',
    'resume',
    'model',
    'provider',
    'login',
    'logout',
    'effort',
    'bg',
    'jobs',
    'team',
    'subagents',
    'parent',
    'tree',
    'fork',
    'quit',
  ]
  for (const name of names) {
    assert.equal(await h.router.execute(`/${name}`, signal), true)
  }
  assert.equal(await h.router.execute('/permission read-only', signal), true)
  assert.equal(await h.router.execute('/preset ptc', signal), true)
  assert.equal(await h.router.execute('/rename New title', signal), true)
  assert.equal(await h.router.execute('/settings', signal), true)
  assert.deepEqual(h.calls, [...names, 'permission', 'preset', 'rename', 'settings'])
  const permission = h.invocations.find((_, index) => h.calls[index] === 'permission')
  assert.ok(permission !== undefined)
  assert.equal(permission.rawInput, 'read-only')
  assert.equal(permission.line, '/permission read-only')
  assert.equal(permission.signal, signal)
  assert.equal(
    h.router
      .list()
      .map((item) => item.name)
      .slice(0, 20)
      .join(','),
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
    ].join(','),
  )
  assert.equal(h.router.list().at(-1)?.name, 'goal')
})

test('/resume description includes the quick-switch shortcut hint', () => {
  const h = harness()
  const resume = h.router.list().find((item) => item.name === 'resume')
  assert.ok(resume !== undefined)
  assert.match(resume.description, /Resume a recently visited session/u)
  assert.match(resume.description, /tab\/shift\+tab/u)
})

test('help includes local and remote commands and remote commands map outcomes', async () => {
  const h = harness()
  assert.equal(await h.router.execute('/help', new AbortController().signal), true)
  const help = h.notices.find((notice) => notice.key === 'command.help.body')
  assert.ok(help !== undefined)
  assert.match(String(help.params?.commands), /\/model .*\/permission .*\/goal/u)
  assert.equal(help.level, 'info')

  assert.equal(await h.router.execute('/compact keep context', new AbortController().signal), true)
  assert.deepEqual(h.executed, ['/compact keep context'])
  assert.deepEqual(h.outputs, ['done'])
})

test('remote feedback description identifies DeepSeek Harness without duplicating the suffix', async () => {
  const h = harness({
    remote: [
      { name: 'feedback', description: 'Record feedback about this session' },
      { name: 'goal', description: 'Goal' },
    ],
  })
  const feedback = h.router.list().find((item) => item.name === 'feedback')
  assert.equal(feedback?.description, 'Record feedback about this session (DeepSeek Harness)')

  const already = harness({
    remote: [{ name: 'feedback', description: 'Record feedback about this session (DeepSeek Harness)' }],
  })
  assert.equal(
    already.router.list().find((item) => item.name === 'feedback')?.description,
    'Record feedback about this session (DeepSeek Harness)',
  )

  assert.equal(await h.router.execute('/help', new AbortController().signal), true)
  const help = h.notices.find((notice) => notice.key === 'command.help.body')
  assert.match(String(help?.params?.commands), /\/feedback Record feedback about this session \(DeepSeek Harness\)/u)
})

test('remote failures, unknown executions and missing registrations stay distinct', async () => {
  const failing = harness({
    execute: () => ({ commandId: 'c1', result: { kind: 'error', text: 'boom' } }) as CommandExecution,
  })
  assert.equal(await failing.router.execute('/compact', new AbortController().signal), true)
  assert.deepEqual(failing.notices.at(-1), {
    level: 'error',
    key: 'command.failed',
    params: { reason: 'boom' },
  })

  const missingExecution = harness({ execute: () => undefined })
  assert.equal(await missingExecution.router.execute('/compact', new AbortController().signal), true)
  assert.deepEqual(missingExecution.notices.at(-1), {
    level: 'warn',
    key: 'command.unknown',
    params: { name: 'compact' },
  })

  const noRuntime = harness({ commands: false })
  assert.equal(await noRuntime.router.execute('/compact', new AbortController().signal), false)
  assert.equal(await noRuntime.router.execute('/missing', new AbortController().signal), false)
  assert.deepEqual(noRuntime.notices, [])
})

test('unknown slash lines fall through as prompts and skills suggest without executing', async () => {
  const h = harness()
  assert.equal(await h.router.execute('/dev fix it', new AbortController().signal), false)
  assert.equal(await h.router.execute('/missing', new AbortController().signal), false)
  assert.equal(await h.router.execute('hello', new AbortController().signal), false)
  assert.deepEqual(h.executed, [])

  await h.refreshSkills()
  assert.equal(
    h.router.suggestions().some((item) => item.name === 'dev'),
    true,
  )
  assert.equal(
    h.router.suggestions().some((item) => item.name === 'system-only'),
    false,
  )
  assert.equal(h.router.suggestions().filter((item) => item.name === 'model').length, 1)
  assert.equal(
    h.router.list().some((item) => item.name === 'dev'),
    false,
  )

  h.failSkills(true)
  await h.refreshSkills()
  assert.equal(
    h.router.suggestions().some((item) => item.name === 'dev'),
    true,
  )
})

test('runRemote is reusable for controller fallbacks and respects gateway registration', async () => {
  const h = harness({ remote: [{ name: 'permission', description: 'permission' }] })
  assert.equal(await h.router.runRemote('/permission workspace-write', new AbortController().signal), true)
  assert.deepEqual(h.executed, ['/permission workspace-write'])
  assert.equal(await h.router.runRemote('/permission', new AbortController().signal), true)
  assert.equal(await h.router.runRemote('/not-registered', new AbortController().signal), false)
})
