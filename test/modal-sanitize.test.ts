import assert from 'node:assert/strict'
import test from 'node:test'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { CURSOR_MARKER, stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { ModelChoice } from '../src/core/provider/model-catalog.js'
import type { ProviderRouteView, ProviderSnapshot } from '../src/core/provider/admin.js'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { ChoiceModal } from '../src/ui/choice-modal.js'
import { ApprovalModal, modalRows, QuestionModal } from '../src/ui/modal.js'
import { ModelModal } from '../src/ui/model-modal.js'
import { ProviderModal } from '../src/ui/provider-modal.js'
import { SessionTreeModal } from '../src/ui/session-tree-modal.js'
import { createTheme } from '../src/ui/theme.js'
import { resetFixtureSeq, userMessage } from './fixtures/events.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const hostile = 'A\nB\tC\u001b[2JD\u001b]0;title\u0007E\u001b_Gi=1;AAAA\u001b\\F'

function assertSafeLines(lines: readonly string[], width: number): void {
  for (const line of lines) {
    assert.equal(line.includes('\n'), false, 'no physical newline inside a rendered row')
    assert.equal(line.includes('\r'), false, 'no carriage return inside a rendered row')
    assert.equal(line.includes('\t'), false, 'no raw tab inside a rendered row')
    assert.equal(line.includes('\u001b[2J'), false, 'no erase-display escape')
    assert.equal(line.includes('\u001b]0;'), false, 'no OSC escape')
    assert.equal(line.includes('\u001b_G'), false, 'no Kitty APC escape')
    assert.ok(visibleWidth(line) <= width, `row width ${visibleWidth(line)} exceeds ${width}`)
  }
}

function model(overrides: Partial<ModelChoice> = {}): ModelChoice {
  return {
    provider: 'provider',
    providerName: 'Provider',
    model: 'model',
    name: 'Model',
    efforts: [],
    ...overrides,
  }
}

test('approval modal sanitizes tool name and reason before layout', () => {
  const modal = new ApprovalModal(
    { toolName: `bash\n${hostile}`, reason: hostile } as unknown as ApprovalRequest,
    i18n,
    theme,
    () => {},
  )
  const lines = modal.render(60)
  assertSafeLines(lines, 60)
  const text = stripTerminalSequences(lines.join('\n'))
  assert.match(text, /bash/u)
  assert.match(text, /A B\s+C/u)
})

test('question modal sanitizes question, detail, header, options and custom answers', () => {
  const request = {
    questions: [
      {
        id: 'q1',
        header: `Header\n${hostile}`,
        question: `Question\n${hostile}`,
        detail: `Detail\n${hostile}`,
        options: [{ label: `Label\n${hostile}`, description: `Description\n${hostile}` }],
      },
    ],
  } as unknown as AskUserQuestionRequest
  const modal = new QuestionModal(
    request,
    i18n,
    theme,
    () => {},
    () => {},
  )
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  for (const char of `custom\n${hostile}`) modal.handleInput(char)
  modal.handleInput('\r')
  const lines = modal.render(70)
  assertSafeLines(lines, 70)
})

test('choice modal sanitizes title, labels, descriptions, hint and empty text', () => {
  const modal = new ChoiceModal(
    i18n,
    theme,
    `Title\n${hostile}`,
    [
      {
        id: 'a',
        label: `Label\n${hostile}`,
        description: `Description\n${hostile}`,
      },
    ],
    `Hint\n${hostile}`,
    () => {},
    () => {},
  )
  const lines = modal.render(64)
  assertSafeLines(lines, 64)
  const text = stripTerminalSequences(lines.join('\n'))
  assert.match(text, /Label/u)
  assert.match(text, /Description/u)

  const empty = new ChoiceModal(
    i18n,
    theme,
    'Empty',
    [],
    'hint',
    () => {},
    () => {},
    {
      emptyText: `Empty\n${hostile}`,
    },
  )
  assertSafeLines(empty.render(64), 64)
})

test('model modal sanitizes provider, model, display name, effort names and errors', () => {
  const modal = new ModelModal({
    rows: [
      model({
        provider: `prov\n${hostile}`,
        providerName: `Provider\n${hostile}`,
        model: `model\n${hostile}`,
        name: `Name\n${hostile}`,
        efforts: [{ id: 'high', name: `High\n${hostile}` }],
      }),
    ],
    i18n,
    theme,
    onApply: () => {},
    onCancel: () => {},
  })
  assertSafeLines(modal.render(64), 64)
  modal.handleInput('\r')
  const effortLines = modal.render(64)
  assertSafeLines(effortLines, 64)
  assert.match(stripTerminalSequences(effortLines.join('\n')), /High/u)

  const broken = new ModelModal({
    rows: [],
    i18n,
    theme,
    onApply: () => {},
    onCancel: () => {},
  })
  broken.setError(`Failed\n${hostile}`)
  assertSafeLines(broken.render(64), 64)
})

test('modalRows sanitizes title, aside and body while preserving safe SGR styling', () => {
  const styled = theme.muted(hostile)
  const lines = modalRows(`Title\n${hostile}`, [hostile, styled], 48, theme, `Aside\n${hostile}`)
  assertSafeLines(lines, 48)
  assert.ok(
    lines.some((line) => line.includes('\u001b[')),
    'safe SGR styling survives',
  )
})

test('provider modal and other modal views sanitize hostile external text within the row budget', () => {
  const route: ProviderRouteView = {
    route: `bad\n${hostile}`,
    displayName: `Name\t${hostile}`,
    active: true,
    configurable: true,
    declared: false,
    settingsNs: 'llm-pi-ai',
    settingsPath: ['providers', 'bad'],
    configured: false,
    userConfigured: false,
    baseConfigured: false,
    auth: { source: 'api-key', configured: false },
    current: false,
    default: false,
    error: `broken\n${hostile}`,
  }
  const snapshot: ProviderSnapshot = {
    routes: [route],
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
  }
  const provider = new ProviderModal({
    i18n,
    theme,
    snapshot,
    maxRows: () => 18,
    onSelect: () => {},
    onCancel: () => {},
  })
  assertSafeLines(provider.render(64), 64)

  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage(`message\n${hostile}`))
  const tree = new SessionTreeModal({
    state,
    i18n,
    theme,
    maxRows: () => 16,
    onJump: () => {},
    onCancel: () => {},
  })
  assertSafeLines(tree.render(64), 64)
})

test('modalRows strips forged cursor markers from title and aside but keeps trusted body markers', () => {
  const forged = '\u001b_pi:c\u0007forged\u001b_pi:fc\u0007x\u001b_pi:/fc\u0007'
  const trustedBody = `${CURSOR_MARKER}body`
  const lines = modalRows(`Title${forged}`, [trustedBody], 60, theme, `Aside${forged}`)
  const joined = lines.join('\n')
  assert.equal(joined.split('\u001b_pi:c\u0007').length - 1, 1, 'only the trusted body marker survives')
  assert.equal(joined.split('\u001b_pi:fc\u0007').length - 1, 0)
  assert.equal(joined.split('\u001b_pi:/fc\u0007').length - 1, 0)
  assert.match(stripTerminalSequences(joined), /Titleforged/u)
  assert.match(stripTerminalSequences(joined), /Asideforged/u)
})
