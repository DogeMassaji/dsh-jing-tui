import assert from 'node:assert/strict'
import test from 'node:test'
import type { CommandExecution, CommandRuntime } from '@deepseek-ai/dsh-commands'
import { CommandGateway } from '../src/adapters/dsh/command-gateway.js'
import { skillCatalogForAgent } from '../src/adapters/dsh/skill-catalog.js'
import { FakeAgent } from './fake-dsh.js'

test('command gateway projects descriptors, results and skills onto core DTOs', async () => {
  const agent = new FakeAgent()
  const commands = {
    list: () => [
      { name: 'compact', description: 'Compact', input: { hint: '<note>' } },
      { name: 'goal', description: 'Goal' },
    ],
    execute: async (_agent: unknown, line: string): Promise<CommandExecution> =>
      ({
        commandId: 'c1',
        result: line.includes('fail') ? { kind: 'error', text: 'boom' } : { kind: 'success', text: 'done' },
      }) as unknown as CommandExecution,
  } as unknown as CommandRuntime
  const gateway = new CommandGateway({
    agent: agent.asAgent(),
    commands,
    skills: {
      list: async () => [
        { name: 'dev', description: 'Engineering', invocation: { userInvocable: true } },
        { name: 'system', description: 'Hidden', invocation: { userInvocable: false } },
      ],
    },
  })
  assert.deepEqual(gateway.descriptors(), [
    { name: 'compact', description: 'Compact', input: { hint: '<note>' } },
    { name: 'goal', description: 'Goal' },
  ])
  assert.equal(gateway.handles('/compact'), true)
  assert.equal(gateway.handles('/missing'), false)
  assert.deepEqual(await gateway.execute('/compact', new AbortController().signal), { kind: 'success', text: 'done' })
  assert.deepEqual(await gateway.execute('/compact fail', new AbortController().signal), {
    kind: 'error',
    message: 'boom',
  })
  assert.deepEqual(await gateway.execute('/missing', new AbortController().signal), { kind: 'notRegistered' })
  assert.deepEqual(await gateway.skills(), [{ name: 'dev', description: 'Engineering' }])
})

test('command gateway degrades gracefully without a runtime and throws skill failures upward', async () => {
  const agent = new FakeAgent()
  const missing = new CommandGateway({ agent: agent.asAgent() })
  assert.deepEqual(missing.descriptors(), [])
  assert.equal(missing.handles('/compact'), false)
  assert.deepEqual(await missing.execute('/compact', new AbortController().signal), { kind: 'notRegistered' })
  assert.deepEqual(await missing.skills(), [])

  const throwing = new CommandGateway({
    agent: agent.asAgent(),
    commands: {
      list: () => {
        throw new Error('offline')
      },
      execute: async () => undefined,
    } as unknown as CommandRuntime,
    skills: {
      list: async () => {
        throw new Error('skills offline')
      },
    },
  })
  assert.deepEqual(throwing.descriptors(), [])
  await assert.rejects(() => throwing.skills(), /skills offline/u)
})

test('skill catalog adapter is agent-scoped and degrades to undefined when absent', async () => {
  const agent = new FakeAgent()
  assert.equal(skillCatalogForAgent(agent.asAgent(), '/fallback'), undefined)
  ;(agent.session.header as { cwd?: string }).cwd = '/work'
  const calls: Array<{ cwd: string; scope: unknown }> = []
  agent.services.set('skills', {
    list: async (options: { cwd: string; scope: unknown }) => {
      calls.push(options)
      return [
        { name: 'dev', description: 'Engineering', invocation: { userInvocable: true } },
        { name: 'plain', description: 'Plain' },
      ]
    },
  })
  const catalog = skillCatalogForAgent(agent.asAgent(), '/fallback')
  assert.ok(catalog !== undefined)
  assert.deepEqual(await catalog.list(), [
    { name: 'dev', description: 'Engineering', invocation: { userInvocable: true } },
    { name: 'plain', description: 'Plain' },
  ])
  assert.equal(calls[0]?.cwd, '/work')
  assert.equal(calls[0]?.scope, agent.asAgent())
})
