import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { skillCatalogForAgent } from '../src/adapters/dsh/skill-catalog.js'

interface FakeSkills {
  rows: readonly {
    name: string
    description: string
    invocation?: { userInvocable: boolean }
  }[]
  list(options: { cwd: string; scope: Agent }): Promise<FakeSkills['rows']>
}

function fakeAgent(options: { cwd?: string; skills?: FakeSkills }): Agent {
  const ctx = { get: (name: string) => (name === 'skills' ? options.skills : undefined) }
  return {
    ctx,
    session: options.cwd === undefined ? {} : { header: { cwd: options.cwd } },
  } as unknown as Agent
}

test('reads skills through the agent context with its cwd and scope', async () => {
  const calls: Array<{ cwd: string; scope: unknown }> = []
  const agent = fakeAgent({
    cwd: '/project',
    skills: {
      rows: [{ name: 'dev', description: 'Engineering workflow', invocation: { userInvocable: true } }],
      async list(options) {
        calls.push(options)
        return this.rows
      },
    },
  })

  const catalog = skillCatalogForAgent(agent, '/fallback')
  assert.ok(catalog !== undefined)
  assert.deepEqual(await catalog.list(), [
    { name: 'dev', description: 'Engineering workflow', invocation: { userInvocable: true } },
  ])
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.cwd, '/project')
  assert.equal(calls[0]?.scope, agent)
})

test('falls back to the runtime cwd when the session has none', async () => {
  const calls: Array<{ cwd: string }> = []
  const agent = fakeAgent({
    skills: {
      rows: [],
      async list(options) {
        calls.push(options)
        return this.rows
      },
    },
  })
  const catalog = skillCatalogForAgent(agent, '/fallback')
  assert.ok(catalog !== undefined)
  await catalog.list()
  assert.equal(calls[0]?.cwd, '/fallback')
})

test('a composition without a skill registry degrades to no catalog', () => {
  assert.equal(skillCatalogForAgent(fakeAgent({}), '/x'), undefined)
  const broken = { ctx: { get: () => ({ list: 'not a function' }) }, session: {} } as unknown as Agent
  assert.equal(skillCatalogForAgent(broken, '/x'), undefined)
  const noCtx = { ctx: {}, session: {} } as unknown as Agent
  assert.equal(skillCatalogForAgent(noCtx, '/x'), undefined)
})
