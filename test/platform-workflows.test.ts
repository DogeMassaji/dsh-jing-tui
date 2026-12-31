import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from 'yaml'

interface WorkflowStep {
  readonly name?: string
  readonly run?: string
  readonly uses?: string
}

interface Workflow {
  readonly name?: string
  readonly on?: Record<string, unknown>
  readonly jobs?: Record<string, { readonly steps?: readonly WorkflowStep[] }>
}

function workflow(file: string): Workflow {
  return parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8')) as Workflow
}

test('real DSH contract and PTY smoke are gated on pull requests and pushes', () => {
  const smoke = workflow('smoke.yml')
  assert.ok(smoke.on !== undefined)
  for (const trigger of ['push', 'pull_request', 'workflow_dispatch']) {
    assert.ok(Object.hasOwn(smoke.on, trigger), `smoke.yml must include the ${trigger} trigger`)
  }
  const steps = smoke.jobs?.['real-dsh']?.steps ?? []
  const runScript = steps.map((step) => step.run ?? '').join('\n')
  assert.match(runScript, /@deepseek-ai\/dsh@0\.2\.3-alpha\.3/u)
  assert.doesNotMatch(runScript, /@deepseek-ai\/dsh@0\.2\.3-alpha\.2/u)
  assert.match(runScript, /apt-get install -y tmux/u)
  assert.ok(steps.some((step) => step.run === 'DSH_TUI_REAL_DSH=1 npm run test:contract'))
  assert.ok(steps.some((step) => step.run === 'DSH_TUI_PTY_SMOKE=1 npm run test:smoke'))
})

test('ci check job stays wired to pull requests and pushes', () => {
  const ci = workflow('ci.yml')
  assert.ok(ci.on !== undefined)
  assert.ok(Object.hasOwn(ci.on, 'push'))
  assert.ok(Object.hasOwn(ci.on, 'pull_request'))
  const steps = ci.jobs?.check?.steps ?? []
  const commands = steps.map((step) => step.run ?? '')
  assert.ok(commands.includes('npm run typecheck'))
  assert.ok(commands.includes('npm test'))
  assert.ok(commands.includes('npm run pack:check'))
})
