import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { ProviderEditApplyResult, WizardPrompt } from '../src/core/provider/wizard.js'
import { ProviderEditWizard, validateRouteId } from '../src/core/provider/wizard.js'
import type { ProviderApplyOutcome, ProviderPlan } from '../src/core/provider/plan.js'
import { isCredentialWrite, planFlags, providerPlan } from '../src/core/provider/plan.js'
import type { ProviderRouteView, ProviderSnapshot } from '../src/core/provider/admin.js'
import type { ProviderGateway } from '../src/core/provider/plan.js'

function route(overrides: Partial<ProviderRouteView> = {}): ProviderRouteView {
  return {
    route: 'openai',
    displayName: 'OpenAI',
    active: true,
    configurable: true,
    declared: false,
    settingsNs: 'llm-pi-ai',
    settingsPath: ['providers', 'openai'],
    configured: true,
    userConfigured: true,
    baseConfigured: false,
    auth: { source: 'api-key', configured: true, origin: 'stored' },
    current: false,
    default: false,
    ...overrides,
  }
}

function snapshot(routes: readonly ProviderRouteView[]): ProviderSnapshot {
  return {
    routes,
    namespaces: [{ ns: 'llm-pi-ai', value: { providers: {} }, user: {}, revision: 4 }],
    flows: [],
    writable: true,
    capabilities: {
      llm: true,
      settings: true,
      credentials: true,
      authorization: true,
      deepseekAccount: false,
      discovery: true,
    },
  }
}

test('provider plan flags distinguish transactions and record deletes', () => {
  const plan = providerPlan({
    kind: 'delete',
    settings: { ns: 'llm', expectedRevision: 1, ops: [{ op: 'unset', path: ['x'] }] },
    beforeSettings: [{ op: 'ensure', ref: 'X_API_KEY', value: 'draft', shared: false }],
    afterSettings: [
      { op: 'remove', ref: 'X_API_KEY', shared: false },
      { op: 'deleteRecord', key: 'llm/a' },
      { op: 'deleteRecord', key: 'llm/b' },
    ],
  })
  assert.deepEqual(planFlags(plan), {
    hasSettings: true,
    hasBeforeSettings: true,
    hasAfterSettings: true,
    deletesRecords: ['llm/a', 'llm/b'],
  })
  assert.equal(isCredentialWrite({ op: 'ensure', ref: 'A', value: 'x', shared: false }), true)
  assert.equal(isCredentialWrite({ op: 'replace', ref: 'A', value: 'x', shared: false }), true)
  assert.equal(isCredentialWrite({ op: 'remove', ref: 'A', shared: false }), false)
  assert.equal(isCredentialWrite({ op: 'deleteRecord', key: 'a/b' }), false)
  assert.deepEqual(
    planFlags({
      kind: 'delete',
      beforeSettings: [{ op: 'deleteRecord', key: 'llm/first' }],
      afterSettings: [{ op: 'deleteRecord', key: 'llm/second' }],
    }).deletesRecords,
    ['llm/first', 'llm/second'],
  )
})

test('core wizard and auth never call low-level credential or settings writes directly', () => {
  for (const file of ['src/core/provider/wizard.ts', 'src/core/provider/auth.ts']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    for (const forbidden of [
      '.resolveCredential(',
      '.setCredential(',
      '.removeCredential(',
      '.deleteRecord(',
      '.mutate(',
    ]) {
      assert.equal(source.includes(forbidden), false, `${file} must not call ${forbidden}`)
    }
  }
  const wizardSource = readFileSync(new URL('../src/core/provider/wizard.ts', import.meta.url), 'utf8')
  assert.match(wizardSource, /applyPlan\(/)
})

test('edit wizard sends targeted plan operations through the gateway', async () => {
  const view = snapshot([route()])
  const plans: ProviderPlan[] = []
  const gateway: ProviderGateway = {
    async snapshot() {
      return view
    },
    async applyPlan(plan): Promise<ProviderApplyOutcome> {
      plans.push(plan)
      return { kind: 'applied', warnings: [] }
    },
    async discoverModels() {
      return { kind: 'found', models: [] }
    },
    async beginAuthorization() {
      return { kind: 'authorized' }
    },
  }
  const wizard = new ProviderEditWizard(view.routes[0]!, view, 'displayName')
  const prompt: WizardPrompt | undefined = await wizard.prompt(gateway)
  assert.equal(prompt?.kind, 'text')
  assert.equal(wizard.submit('Friendly name').ok, true)
  const result: ProviderEditApplyResult = await wizard.apply(gateway)
  assert.deepEqual(result, { kind: 'applied', warnings: [] })
  assert.deepEqual(plans, [
    {
      kind: 'edit',
      route: 'openai',
      settings: {
        ns: 'llm-pi-ai',
        expectedRevision: 4,
        ops: [{ op: 'set', path: ['providers', 'openai', 'displayName'], value: 'Friendly name' }],
      },
    },
  ])
})

test('validation helpers keep returning provider error keys', () => {
  const result = validateRouteId('', [])
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.key, 'provider.error.routeRequired')
})
