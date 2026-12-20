import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { ProviderRouteView, ProviderSnapshot } from '../src/core/provider/admin.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { AuthorizationModal, PROVIDER_ADD_ID, ProviderModal, providerRowLabel } from '../src/ui/provider-modal.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plainTheme = createTheme('256color', false)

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

function snapshot(routes: readonly ProviderRouteView[], overrides: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    routes,
    namespaces: [],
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
    ...overrides,
  }
}

function plain(lines: readonly string[]): string {
  return stripTerminalSequences(lines.join('\n'))
}

test('provider row labels cover active, catalog, custom, current/default, env, signed-in, needs-key, error and no-auth states', () => {
  assert.match(providerRowLabel(route({ current: true, active: true }), i18n), /current.*active.*configured/u)
  assert.match(providerRowLabel(route({ default: true }), i18n), /default/u)
  assert.match(
    providerRowLabel(route({ active: false, configured: false, auth: { source: 'unknown', configured: false } }), i18n),
    /catalog.*not configured/u,
  )
  assert.match(
    providerRowLabel(route({ declared: true, active: false, auth: { source: 'none', configured: false } }), i18n),
    /custom.*not configured/u,
  )
  assert.match(
    providerRowLabel(
      route({ auth: { source: 'env', configured: true, origin: 'env', envNames: ['OPENAI_API_KEY'] } }),
      i18n,
    ),
    /key: env/u,
  )
  assert.match(
    providerRowLabel(route({ auth: { source: 'env', configured: false, envNames: ['OPENAI_API_KEY'] } }), i18n),
    /env/u,
  )
  assert.match(providerRowLabel(route({ auth: { source: 'account', configured: true } }), i18n), /signed in/u)
  assert.match(providerRowLabel(route({ auth: { source: 'api-key', configured: false } }), i18n), /needs key/u)
  assert.match(providerRowLabel(route({ auth: { source: 'account', configured: false } }), i18n), /not configured/u)
  assert.match(providerRowLabel(route({ error: 'broken config' }), i18n), /error/u)
  const envLabel = providerRowLabel(
    route({
      auth: { source: 'env', configured: false, envNames: ['DEEPSEEK_API_KEY'] },
    }),
    i18n,
  )
  assert.match(envLabel, /DEEPSEEK_API_KEY/u)
  const redacted = providerRowLabel(
    route({
      route: 'safe',
      displayName: 'leak api_key=sk-secret-9999',
    }),
    i18n,
  )
  assert.doesNotMatch(redacted, /sk-secret/u)
  assert.match(redacted, /\[redacted\]/u)
})

test('provider modal shows add entry first, navigates routes and reports selection', () => {
  const selected: string[] = []
  let cancelled = 0
  const routes = [
    route({ route: 'openai', displayName: 'OpenAI', current: true }),
    route({
      route: 'anthropic',
      displayName: 'Anthropic',
      active: false,
      configured: false,
      auth: { source: 'unknown', configured: false },
    }),
  ]
  const modal = new ProviderModal({
    i18n,
    theme,
    snapshot: snapshot(routes),
    onSelect: (id) => selected.push(id),
    onCancel: () => {
      cancelled += 1
    },
  })
  const text = (): string => plain(modal.render(80))
  assert.match(text(), /\+ Add provider…/u)
  assert.match(text(), /openai — OpenAI/u)
  assert.match(text(), /anthropic — Anthropic/u)

  // Default cursor starts on the current route; moving up reaches Add.
  modal.handleInput('\u001b[A')
  modal.handleInput('\r')
  assert.deepEqual(selected, [PROVIDER_ADD_ID])
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.deepEqual(selected, [PROVIDER_ADD_ID, 'openai'])
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.deepEqual(selected, [PROVIDER_ADD_ID, 'openai', 'anthropic'])
  modal.handleInput('\u001b')
  assert.equal(cancelled, 1)
})

test('provider modal filters routes, supports paste/clear and keeps add hidden while filtering', () => {
  const selected: string[] = []
  const routes = [
    route({ route: 'openai', displayName: 'OpenAI' }),
    route({ route: 'gateway', displayName: 'My Gateway', declared: true, error: 'api_key=sk-secret-9999 bad' }),
  ]
  const modal = new ProviderModal({
    i18n,
    theme,
    snapshot: snapshot(routes),
    onSelect: (id) => selected.push(id),
    onCancel: () => {},
  })
  modal.handleInput('gate')
  const filtered = plain(modal.render(80))
  assert.match(filtered, /gateway — My Gateway/u)
  assert.doesNotMatch(filtered, /openai — OpenAI/u)
  assert.doesNotMatch(filtered, /Add provider/u)
  assert.doesNotMatch(filtered, /sk-secret/u)
  assert.match(filtered, /\[redacted\]/u)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['gateway'])
  modal.handleInput('\u0015')
  const cleared = plain(modal.render(80))
  assert.match(cleared, /\+ Add provider…/u)
  modal.handleInput('\u001b[200~openai\u001b[201~')
  assert.match(plain(modal.render(80)), /openai — OpenAI/u)
  modal.handleInput('\u007f')
  assert.match(plain(modal.render(80)), /No matching providers|openai/u)
})

test('provider modal disables add in read-only or missing-service snapshots with a reason', () => {
  const selected: string[] = []
  const readOnly = new ProviderModal({
    i18n,
    theme,
    snapshot: snapshot([route()], { writable: false }),
    onSelect: (id) => selected.push(id),
    onCancel: () => {},
  })
  const text = plain(readOnly.render(80))
  assert.match(text, /Read-only: provider management is unavailable\./u)
  readOnly.handleInput('\u001b[A')
  readOnly.handleInput('\r')
  assert.equal(selected.length, 0)

  const missing = new ProviderModal({
    i18n,
    theme,
    snapshot: snapshot([route()], {
      capabilities: {
        llm: true,
        settings: false,
        credentials: false,
        authorization: false,
        deepseekAccount: false,
        discovery: false,
      },
    }),
    onSelect: (id) => selected.push(id),
    onCancel: () => {},
  })
  assert.match(plain(missing.render(80)), /Read-only/u)
})

test('provider modal refreshes snapshot without losing the selected route and fits 80/120 columns', () => {
  const selected: string[] = []
  const first = route({ route: 'openai', displayName: 'OpenAI', current: true })
  const modal = new ProviderModal({
    i18n,
    theme,
    snapshot: snapshot([first]),
    onSelect: (id) => selected.push(id),
    onCancel: () => {},
  })
  modal.handleInput('\u001b[B') // move from openai to add? order add,openai; cursor at openai index1 -> down wraps add
  modal.handleInput('\u001b[A') // back to openai
  const updated = route({
    route: 'openai',
    displayName: 'OpenAI Updated',
    current: true,
    auth: { source: 'env', configured: true, envNames: ['OPENAI_API_KEY'] },
  })
  modal.setSnapshot(snapshot([updated, route({ route: 'extra', displayName: 'x'.repeat(120) })]))
  const text = plain(modal.render(80))
  assert.match(text, /OpenAI Updated/u)
  assert.match(text, /key: env/u)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['openai'])
  for (const width of [80, 120]) {
    for (const line of modal.render(width)) assert.ok(visibleWidth(line) <= width)
  }
})

test('provider modal sanitizes control text, windows long lists and stays within row budgets', () => {
  const routes = Array.from({ length: 20 }, (_, index) =>
    route({
      route: `route-${index}`,
      displayName: `Provider\n${index}`,
    }),
  )
  const modal = new ProviderModal({
    i18n,
    theme,
    snapshot: snapshot(routes),
    maxVisible: 4,
    onSelect: () => {},
    onCancel: () => {},
  })
  for (const line of modal.render(80)) {
    assert.doesNotMatch(stripTerminalSequences(line), /\n/u)
  }
  const text = plain(modal.render(80))
  assert.match(text, /\(2\/21\)|\(1\/21\)/u)
  for (let step = 0; step < 8; step += 1) modal.handleInput('\u001b[B')
  assert.match(plain(modal.render(80)), /route-6/u)

  const budgeted = new ProviderModal({
    i18n,
    theme,
    snapshot: snapshot(routes),
    maxRows: () => 9,
    onSelect: () => {},
    onCancel: () => {},
  })
  assert.ok(budgeted.render(80).length <= 9)
})

test('provider modal emits no ANSI when colors are disabled', () => {
  const modal = new ProviderModal({
    i18n,
    theme: plainTheme,
    snapshot: snapshot([route({ error: 'bad key api_key=sk-secret-9999' })]),
    onSelect: () => {},
    onCancel: () => {},
  })
  for (const line of modal.render(80)) {
    assert.equal(line.includes('\u001b'), false)
    assert.equal(line.includes('sk-secret'), false)
  }
})

function authModal(overrides: Partial<ConstructorParameters<typeof AuthorizationModal>[0]> = {}) {
  const opened: string[] = []
  let cancelled = 0
  const modal = new AuthorizationModal({
    i18n,
    theme,
    label: 'ChatGPT (Codex)',
    onOpenUrl: (url) => opened.push(url),
    onCancel: () => {
      cancelled += 1
    },
    ...overrides,
  })
  return { modal, opened, cancelled: () => cancelled }
}

test('authorization modal renders notice, URL and code, opens URL and cancels', () => {
  const { modal, opened, cancelled } = authModal()
  assert.match(plain(modal.render(80)), /Waiting for the authorization flow/u)
  modal.setNotice({
    message: 'Continue in your browser\napi_key=sk-secret-9999',
    url: 'https://auth.example/start?state=1&api_key=sk-secret-9999',
    code: 'CODE-1234',
  })
  const text = plain(modal.render(80))
  assert.match(text, /Sign in — ChatGPT \(Codex\)/u)
  assert.match(text, /Continue in your browser api_key=\[redacted\]/u)
  assert.match(text, /URL: https:\/\/auth\.example\/start\?state=1&api_key=\[redacted\]/u)
  assert.match(text, /Code: CODE-1234/u)
  assert.match(text, /o open URL/u)
  assert.doesNotMatch(text, /sk-secret/u)
  modal.handleInput('o')
  assert.deepEqual(opened, ['https://auth.example/start?state=1&api_key=sk-secret-9999'])
  modal.handleInput('\u001b')
  assert.equal(cancelled(), 1)
})

test('authorization modal keeps the URL when the opener fails and handles missing URL', () => {
  let calls = 0
  const failing = new AuthorizationModal({
    i18n,
    theme,
    label: 'Codex',
    onOpenUrl: () => {
      calls += 1
      throw new Error('no browser')
    },
    onCancel: () => {},
  })
  failing.setNotice({ message: 'Open', url: 'https://auth.example/start' })
  failing.handleInput('o')
  assert.equal(calls, 1)
  assert.match(plain(failing.render(80)), /https:\/\/auth\.example\/start/u)

  const noUrl = authModal()
  noUrl.modal.setNotice({ message: 'Paste code', code: 'ABC' })
  noUrl.modal.handleInput('o')
  assert.deepEqual(noUrl.opened, [])
  assert.match(plain(noUrl.modal.render(80)), /Esc cancel/u)
})

test('authorization modal wraps long content, fits budgets and emits no ANSI without colors', () => {
  const { modal } = authModal({
    theme: plainTheme,
    maxRows: () => 8,
  })
  modal.setNotice({
    message: 'x'.repeat(300),
    url: `https://auth.example/${'y'.repeat(200)}`,
    code: 'z'.repeat(100),
  })
  for (const width of [80, 120]) {
    const lines = modal.render(width)
    assert.ok(lines.length <= 8)
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= width)
      assert.equal(line.includes('\u001b'), false)
    }
  }
})
