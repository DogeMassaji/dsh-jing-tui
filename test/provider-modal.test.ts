import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { ProviderRouteView, ProviderSnapshot } from '../src/core/provider/admin.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import {
  AuthorizationModal,
  PROVIDER_ADD_ID,
  ProviderModal,
  ProviderReviewModal,
  providerColumnLayout,
  providerRowLabel,
} from '../src/ui/provider-modal.js'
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

test('provider row labels cover current/default/error tags and auth status values without legacy category labels', () => {
  assert.equal(providerRowLabel(route({ current: true, active: true }), i18n), 'openai — OpenAI [current]  configured')
  assert.equal(
    providerRowLabel(route({ current: true, default: true }), i18n),
    'openai — OpenAI [current] (default)  configured',
  )
  assert.equal(providerRowLabel(route({ default: true }), i18n), 'openai — OpenAI (default)  configured')
  assert.equal(
    providerRowLabel(route({ active: false, configured: false, auth: { source: 'unknown', configured: false } }), i18n),
    'openai — OpenAI  not configured',
  )
  assert.equal(
    providerRowLabel(route({ declared: true, active: false, auth: { source: 'none', configured: false } }), i18n),
    'openai — OpenAI  not configured',
  )
  assert.equal(
    providerRowLabel(
      route({ auth: { source: 'env', configured: true, origin: 'env', envNames: ['OPENAI_API_KEY'] } }),
      i18n,
    ),
    'openai — OpenAI  key: env',
  )
  assert.equal(
    providerRowLabel(route({ auth: { source: 'env', configured: false, envNames: ['OPENAI_API_KEY'] } }), i18n),
    'openai — OpenAI  env',
  )
  assert.equal(
    providerRowLabel(route({ auth: { source: 'account', configured: true } }), i18n),
    'openai — OpenAI  signed in',
  )
  assert.equal(
    providerRowLabel(route({ auth: { source: 'api-key', configured: false } }), i18n),
    'openai — OpenAI  needs key',
  )
  assert.equal(
    providerRowLabel(route({ auth: { source: 'account', configured: false } }), i18n),
    'openai — OpenAI  not configured',
  )
  assert.equal(providerRowLabel(route({ error: 'broken config' }), i18n), 'openai — OpenAI [error]  configured')
  const envLabel = providerRowLabel(
    route({
      auth: { source: 'env', configured: false, envNames: ['DEEPSEEK_API_KEY'] },
    }),
    i18n,
  )
  assert.doesNotMatch(envLabel, /DEEPSEEK_API_KEY/u)
  assert.doesNotMatch(envLabel, /\b(?:active|catalog|custom)\b/u)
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

test('provider modal renders fixed status dots, aligned columns, styled hints and bounded widths', () => {
  const routes = [
    route({
      route: 'deepseek-account',
      displayName: 'DeepSeek',
      active: true,
      current: true,
      default: true,
      auth: { source: 'account', configured: true },
    }),
    route({
      route: 'openai',
      displayName: 'OpenAI',
      active: true,
      auth: { source: 'api-key', configured: false },
    }),
    route({
      route: 'gemini',
      displayName: 'Google Gemini',
      active: false,
      configured: false,
      auth: { source: 'unknown', configured: false },
    }),
    route({
      route: 'gateway',
      displayName: 'My Gateway',
      active: true,
      declared: true,
      error: 'broken config',
      auth: { source: 'env', configured: true, origin: 'env', envNames: ['GATEWAY_KEY'] },
    }),
    route({
      route: 'envroute',
      displayName: 'Env Route',
      active: true,
      auth: { source: 'env', configured: false, envNames: ['ENV_ONLY_KEY'] },
    }),
  ]
  const modal = new ProviderModal({
    i18n,
    theme,
    snapshot: snapshot(routes),
    onSelect: () => {},
    onCancel: () => {},
  })
  const rawRows = modal.render(120)
  const plainRows = rawRows.map((line) => stripTerminalSequences(line))
  const plainScreen = plainRows.join('\n')
  const searchRow = rawRows.find((line) => stripTerminalSequences(line).startsWith(' > ')) ?? ''
  assert.ok(searchRow.startsWith(` ${theme.muted('> ')}`), 'provider search prompt is muted')
  assert.ok(searchRow.includes(theme.muted('Filter providers')), 'provider placeholder is muted')
  assert.match(plainScreen, /^ > Filter providers$/mu)
  assert.doesNotMatch(plainScreen, /\b(?:active|catalog|custom)\b/u)

  const selectedRow = rawRows.find((line) => stripTerminalSequences(line).includes('deepseek-account')) ?? ''
  const selectedPlain = stripTerminalSequences(selectedRow).slice(1)
  assert.match(selectedPlain, /^❯ ● deepseek-account — DeepSeek \[current\] \(default\) {2,}signed in$/u)
  const dotIndex = selectedPlain.indexOf('●')
  assert.equal(
    selectedRow.slice(1),
    `${theme.selected('❯ ')}${theme.success('●')} ${theme.selected(selectedPlain.slice(dotIndex + 2))}`,
    'selected route row keeps the green active dot and selects the rest',
  )
  assert.equal(selectedRow.includes(theme.selected('●')), false, 'the selected active dot is not accent blue')
  assert.equal(selectedRow.includes('\u001b[7m'), false)
  assert.equal(selectedRow.includes('\u001b[48;'), false)

  const addRow = rawRows.find((line) => stripTerminalSequences(line).includes('+ Add provider…')) ?? ''
  assert.ok(addRow.includes(theme.text('+ Add provider…')), 'unselected enabled add row uses theme.text')
  assert.equal(addRow.includes('\u001b[1m'), false)

  const openaiRow = rawRows.find((line) => stripTerminalSequences(line).includes('openai — OpenAI')) ?? ''
  assert.ok(openaiRow.includes(theme.success('● ')), 'active dot uses success green')
  assert.ok(openaiRow.includes(theme.text('openai — OpenAI')), 'unselected identity uses theme.text')
  assert.ok(openaiRow.includes(theme.text('needs key')), 'right column value uses theme.text')
  assert.equal(openaiRow.includes('\u001b[1m'), false)

  const geminiRow = rawRows.find((line) => stripTerminalSequences(line).includes('gemini — Google Gemini')) ?? ''
  assert.equal(stripTerminalSequences(geminiRow).includes('●'), false, 'inactive route leaves the dot column blank')
  assert.ok(geminiRow.includes(theme.text('gemini — Google Gemini')))

  const gatewayRow = rawRows.find((line) => stripTerminalSequences(line).includes('gateway — My Gateway')) ?? ''
  assert.ok(gatewayRow.includes(theme.error(' [error]')), 'error tag uses the error colour')
  assert.ok(gatewayRow.includes(theme.text('gateway — My Gateway')))
  assert.ok(gatewayRow.includes(theme.text('key: env')))

  const inner = 118
  const layout = providerColumnLayout(routes, i18n, inner)
  const rightStart = 1 + 4 + layout.leftWidth + 2
  const statuses: ReadonlyArray<[string, string]> = [
    ['deepseek-account', 'signed in'],
    ['openai', 'needs key'],
    ['gemini', 'not configured'],
    ['gateway', 'key: env'],
    ['envroute', 'env'],
  ]
  for (const [routeId, status] of statuses) {
    const line = plainRows.find((entry) => entry.includes(`${routeId} —`)) ?? ''
    assert.equal(line.lastIndexOf(status), rightStart, `${routeId} right value aligns at column ${rightStart}`)
  }
  for (const [_, status] of statuses) {
    assert.ok(status.length <= layout.rightWidth)
  }

  // Filtering keeps the right column at the full-route-set start.
  modal.handleInput('gate')
  const filteredRows = modal.render(120).map((line) => stripTerminalSequences(line))
  const filteredLine = filteredRows.find((line) => line.includes('gateway — My Gateway')) ?? ''
  assert.equal(filteredLine.lastIndexOf('key: env'), rightStart, 'filtering does not shift the right column')
  modal.handleInput('\u0015')
  modal.setSnapshot(snapshot(routes))
  const refreshed = modal.render(120).map((line) => stripTerminalSequences(line))
  const refreshedLine = refreshed.find((line) => line.includes('openai — OpenAI')) ?? ''
  assert.equal(refreshedLine.lastIndexOf('needs key'), rightStart, 'refreshing does not shift the right column')

  // Scrolling windows keep the same column start.
  const scrolled = new ProviderModal({
    i18n,
    theme,
    snapshot: snapshot(routes),
    maxVisible: 2,
    onSelect: () => {},
    onCancel: () => {},
  })
  scrolled.handleInput('\u001b[B')
  scrolled.handleInput('\u001b[B')
  const scrolledRows = scrolled.render(120).map((line) => stripTerminalSequences(line))
  for (const line of scrolledRows) {
    for (const [routeId, status] of statuses) {
      if (!line.includes(`${routeId} —`)) continue
      assert.equal(line.lastIndexOf(status), rightStart, `scrolling keeps ${routeId} aligned`)
    }
  }

  // Focus a route with an error: the whole error hint is error-coloured and keys stay muted.
  for (let step = 0; step < 3; step += 1) modal.handleInput('\u001b[B')
  const errorRows = modal.render(120)
  const errorRaw = errorRows.join('\n')
  const errorPlain = errorRows.map((line) => stripTerminalSequences(line)).join('\n')
  assert.match(errorPlain, /broken config/u)
  assert.ok(errorRaw.includes(theme.error('broken config')), 'error hint is error-coloured')
  assert.equal(errorRaw.includes(theme.muted('broken config')), false)
  assert.ok(errorRaw.includes(theme.muted('↑/↓ move · enter actions · esc close')), 'key hints stay muted')

  // Focus an env route: the variable names appear in the muted hint, not the row.
  modal.handleInput('\u001b[B')
  const envRows = modal.render(120)
  const envRaw = envRows.join('\n')
  const envPlain = envRows.map((line) => stripTerminalSequences(line)).join('\n')
  assert.match(envPlain, /Environment: ENV_ONLY_KEY/u)
  assert.ok(envRaw.includes(theme.muted('Environment: ENV_ONLY_KEY')))
  const envRow = envRows.find((line) => stripTerminalSequences(line).includes('envroute — Env Route')) ?? ''
  assert.equal(stripTerminalSequences(envRow).includes('ENV_ONLY_KEY'), false)

  const plainModal = new ProviderModal({
    i18n,
    theme: plainTheme,
    snapshot: snapshot(routes),
    onSelect: () => {},
    onCancel: () => {},
  })
  for (const width of [20, 24, 80, 120]) {
    for (const line of plainModal.render(width)) {
      assert.equal(line.includes('\u001b'), false, `provider colourless at ${width}`)
      assert.ok(visibleWidth(line) <= width, `provider width ${width}: ${visibleWidth(line)}`)
    }
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `provider width ${width}: ${visibleWidth(line)}`)
    }
  }
  const narrowPlain = plainModal
    .render(24)
    .map((line) => stripTerminalSequences(line))
    .join('\n')
  assert.match(narrowPlain, /signed in/u)
  assert.match(narrowPlain, /not configured/u)
  assert.match(narrowPlain, /key: env/u)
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
  assert.match(text, /Sign in: ChatGPT \(Codex\)/u)
  assert.match(text, /Continue in your browser api_key=\[redacted\]/u)
  assert.match(text, /URL: https:\/\/auth\.example\/start\?state=1&api_key=\[redacted\]/u)
  assert.match(text, /Code: CODE-1234/u)
  assert.match(text, /o open URL · esc cancel/u)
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
  assert.match(plain(noUrl.modal.render(80)), /esc cancel/u)
  assert.match(
    plain(noUrl.modal.render(80)),
    /^ Sign in: ChatGPT \(Codex\)\n \n Paste code\n Code: ABC\n \n esc cancel$/mu,
  )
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

test('provider review rows style labels muted, values text, missing values as -- and keep lowercase hints', () => {
  const modal = new ProviderReviewModal({
    title: 'Review provider',
    hint: i18n.t('provider.wizard.review.hint'),
    lines: [
      { label: 'Route', value: 'openai' },
      { label: 'Endpoint', value: '--' },
      { label: 'Display name', value: 'OpenAI' },
    ],
    warnings: ['Non-loopback endpoints should use https://.'],
    i18n,
    theme,
    onConfirm: () => {},
    onCancel: () => {},
  })
  const rows = modal.render(80)
  const reviewPlain = plain(rows)
  assert.match(reviewPlain, /Route: openai/u)
  assert.match(reviewPlain, /Endpoint: --/u)
  assert.match(reviewPlain, /enter save · esc cancel/u)
  assert.doesNotMatch(reviewPlain, /—/u)
  const routeRow = rows.find((line) => stripTerminalSequences(line).includes('Route: openai')) ?? ''
  assert.ok(routeRow.includes(theme.muted('Route: ')))
  assert.ok(routeRow.includes(theme.text('openai')))
  const missingRow = rows.find((line) => stripTerminalSequences(line).includes('Endpoint: --')) ?? ''
  assert.ok(missingRow.includes(theme.muted('Endpoint: ')))
  assert.ok(missingRow.includes(theme.muted('--')))
  const warningRow = rows.find((line) => stripTerminalSequences(line).includes('Non-loopback')) ?? ''
  assert.ok(warningRow.includes(theme.warning('Non-loopback endpoints should use https://.')))
  for (const width of [20, 80, 120]) {
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `review width ${width}: ${visibleWidth(line)}`)
    }
  }
  const plainModal = new ProviderReviewModal({
    title: 'Review provider',
    hint: i18n.t('provider.wizard.review.hint'),
    lines: [{ label: 'Route', value: 'openai' }],
    warnings: [],
    i18n,
    theme: plainTheme,
    onConfirm: () => {},
    onCancel: () => {},
  })
  for (const line of plainModal.render(80)) assert.equal(line.includes('\u001b'), false)
})
