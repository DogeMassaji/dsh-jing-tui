import assert from 'node:assert/strict'
import test from 'node:test'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer, AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { ApprovalBroker } from '../src/adapters/dsh/interactions/approval-broker.js'
import type { GlobalSettings } from '../src/core/preferences/settings.js'
import { abortedQuestion, QuestionBroker } from '../src/adapters/dsh/interactions/question-broker.js'
import type { SessionRow } from '../src/adapters/dsh/session-browser.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { ChoiceModal } from '../src/ui/choice-modal.js'
import { ApprovalModal, QuestionModal } from '../src/ui/modal.js'
import { ModelModal } from '../src/ui/model-modal.js'
import { ResumeModal } from '../src/ui/resume-modal.js'
import { SettingsModal } from '../src/ui/settings-modal.js'
import { TextPromptModal } from '../src/ui/text-prompt-modal.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function approvalRequest(agent: FakeAgent, signal?: AbortSignal): ApprovalRequest {
  return {
    agent: agent.asAgent(),
    toolName: 'bash',
    reason: 'clean build artifacts',
    ...(signal === undefined ? {} : { signal }),
  } as unknown as ApprovalRequest
}

function questionRequest(agent: FakeAgent, signal?: AbortSignal): AskUserQuestionRequest {
  return {
    agent: agent.asAgent(),
    questions: [
      { id: 'q1', question: 'Pick a color', options: [{ label: 'Red' }, { label: 'Blue' }] },
      { id: 'q2', question: 'Pick many', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] },
    ],
    ...(signal === undefined ? {} : { signal }),
  } as unknown as AskUserQuestionRequest
}

const plainText = (lines: readonly string[]): string =>
  lines.map((line) => line.replace(/\u001b\[[0-9;]*m/gu, '')).join('\n')

test('selected rows use the accent highlight, not reverse video', () => {
  assert.match(theme.selected('X'), /\u001b\[38;5;111m/u, 'accent foreground')
  assert.match(theme.selected('X'), /\u001b\[1m/u, 'bold')
  assert.doesNotMatch(theme.selected('X'), /\u001b\[7m/u)

  const modal = new ChoiceModal(
    i18n,
    theme,
    'Resume session',
    [
      { id: 'a', label: 'First' },
      { id: 'b', label: 'Second' },
    ],
    'hint',
    () => {},
    () => {},
  )
  const lines = modal.render(60)
  const active = lines.find((line) => plainText([line]).includes('❯ First'))
  assert.ok(active !== undefined, 'the active row keeps the pointer')
  assert.match(active, /\u001b\[1m/u)
  assert.doesNotMatch(active, /\u001b\[7m/u)
  const inactive = lines.find((line) => plainText([line]).includes('Second'))
  assert.ok(inactive !== undefined)
  assert.doesNotMatch(inactive, /\u001b\[1m/u)
})

test('question options use one pointer glyph and keep multi-select checkboxes', () => {
  const modal = new QuestionModal(
    questionRequest(new FakeAgent()),
    i18n,
    theme,
    () => {},
    () => {},
  )
  const first = plainText(modal.render(60))
  assert.match(first, /❯ Red/u)
  assert.match(first, /  Blue/u)
  assert.doesNotMatch(first, /\(•\)|\( \)/u)

  // Move to Blue and answer, which advances to the multi-select question.
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.match(plainText(modal.render(60)), /❯ \[ \] A/u)
  modal.handleInput(' ')
  assert.match(plainText(modal.render(60)), /❯ \[x\] A/u)
  assert.match(plainText(modal.render(60)), /  \[ \] B/u)
})

test('approval modal allows, denies and cancels', () => {
  const decisions: ApprovalOutcome[] = []
  const decisionsOf = () => {
    let outcome: ApprovalOutcome | undefined
    const modal = new ApprovalModal({ toolName: 'bash', reason: 'clean build artifacts' }, i18n, theme, (value) => {
      outcome = value
      decisions.push(value)
    })
    return { modal, outcome: () => outcome }
  }

  const allow = decisionsOf()
  const text = allow.modal
    .render(60)
    .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
    .join('\n')
  assert.match(text, /Confirmation needed/)
  assert.match(text, /Tool: bash/)
  assert.match(text, /Allow once/)
  assert.match(text, /Deny/)
  allow.modal.handleInput('\r')

  const deny = decisionsOf()
  deny.modal.handleInput('\u001b[C')
  deny.modal.handleInput('\r')

  const cancel = decisionsOf()
  cancel.modal.handleInput('\u001b')
  assert.deepEqual(decisions, ['allowed-once', 'rejected', 'cancelled'])
})

test('question modal supports single, multi and custom answers', () => {
  const answers: AskUserQuestionAnswer[] = []
  const request = questionRequest(new FakeAgent())
  const modal = new QuestionModal(
    request,
    i18n,
    theme,
    (answer) => answers.push(answer),
    () => {},
  )
  modal.focused = true
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  modal.handleInput('\u001b[B')
  modal.handleInput(' ')
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  for (const char of 'custom text') modal.handleInput(char)
  modal.handleInput('\r')

  assert.equal(answers.length, 1)
  assert.deepEqual(answers[0]?.answers, [
    { id: 'q1', selected: ['Blue'] },
    { id: 'q2', selected: ['B'], custom: 'custom text' },
  ])
})

test('question options window inside the row budget and keep the selection visible', () => {
  const questions = [
    {
      id: 'q',
      question: 'Pick one',
      options: Array.from({ length: 20 }, (_, index) => ({ label: `Option ${index + 1}` })),
    },
  ]
  const modal = new QuestionModal(
    { questions } as AskUserQuestionRequest,
    i18n,
    theme,
    () => {},
    () => {},
  )
  modal.setMaxRows(() => 12)
  assert.ok(modal.render(80).length <= 12, 'the modal never exceeds the row budget')
  assert.match(plainText(modal.render(80)), /❯ Option 1/)
  assert.doesNotMatch(plainText(modal.render(80)), /Option 20/)

  for (let step = 0; step < 19; step += 1) modal.handleInput('\u001b[B')
  const tail = modal.render(80)
  assert.ok(tail.length <= 12)
  assert.match(plainText(tail), /❯ Option 20/)
  assert.match(plainText(tail), /Type a custom answer/)

  // The pointer can sit on the custom row; the tail options stay on screen.
  modal.handleInput('\u001b[B')
  const custom = modal.render(80)
  assert.ok(custom.length <= 12)
  assert.match(plainText(custom), /❯ Type a custom answer/)
  assert.match(plainText(custom), /Option 20/)
})

test('approval modal uses muted reason lines and lowercase key hints', () => {
  const modal = new ApprovalModal({ toolName: 'bash', reason: 'clean build artifacts' }, i18n, theme, () => {})
  const lines = modal.render(80)
  const raw = lines.join('\n')
  const plain = plainText(lines)
  assert.match(plain, /Confirmation needed/u)
  assert.match(plain, /Tool: bash/u)
  assert.match(plain, /Reason: clean build artifacts/u)
  assert.match(plain, /←\/→ select · enter confirm · esc cancel/u)
  assert.equal(plain.includes('Enter confirm'), false)
  assert.ok(raw.includes(theme.muted('Tool: bash')), 'tool line is muted')
  assert.ok(raw.includes(theme.muted('Reason: clean build artifacts')), 'reason line is muted')
  assert.ok(raw.includes(theme.selected(' Allow once ')), 'selected option is accent bold without a pointer')
  assert.equal(plain.includes('❯'), false, 'approval uses the pointer-less horizontal option exception')
  const reasonRow = lines.find((line) => plainText([line]).includes('Reason:'))
  assert.ok(reasonRow !== undefined && !reasonRow.includes('\u001b[7m'))
})

test('question modal styles body text, option roles and the custom input helper', () => {
  const request = {
    questions: [
      {
        id: 'q1',
        header: 'Color',
        question: 'Pick a color',
        detail: 'One choice only.',
        options: [
          { label: 'Red', description: 'warm' },
          { label: 'Blue', description: 'cool' },
        ],
      },
      {
        id: 'q2',
        question: 'Pick many',
        multiSelect: true,
        options: [{ label: 'A' }, { label: 'B' }],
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
  modal.focused = true
  const firstRows = modal.render(80)
  const firstRaw = firstRows.join('\n')
  const firstPlain = plainText(firstRows)
  assert.match(firstPlain, /Color/u)
  assert.match(firstPlain, /Pick a color/u)
  assert.match(firstPlain, /One choice only\./u)
  assert.match(firstPlain, /↑\/↓ select · enter next/u)
  assert.ok(firstRaw.includes(theme.muted('Color')), 'header is muted')
  assert.ok(firstRaw.includes(theme.text('Pick a color')), 'question body is normal text')
  assert.ok(firstRaw.includes(theme.muted('One choice only.')), 'detail is muted')
  const selectedRow = firstRows.find((line) => plainText([line]).includes('Red')) ?? ''
  assert.ok(selectedRow.includes(theme.selected('❯ Red — warm')), 'selected option is one selected span')
  assert.equal(selectedRow.includes('\u001b[7m'), false)
  const unselectedRow = firstRows.find((line) => plainText([line]).includes('Blue')) ?? ''
  assert.ok(unselectedRow.includes(theme.text('Blue')), 'unselected label uses normal text')
  assert.ok(unselectedRow.includes(theme.muted(' — cool')), 'unselected description and separator are muted')

  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  const multiRows = modal.render(80)
  const multiPlain = plainText(multiRows)
  assert.match(multiPlain, /space toggle · enter next/u)
  assert.equal(multiPlain.includes('Space toggle'), false)
  const activeMulti = multiRows.find((line) => plainText([line]).includes('A')) ?? ''
  assert.ok(
    activeMulti.includes(theme.selected('❯ [ ] A')),
    'selected multi row includes the checkbox in the selected span',
  )
  const inactiveMulti = multiRows.find((line) => plainText([line]).includes('B')) ?? ''
  assert.ok(inactiveMulti.includes(theme.muted('[ ] ')), 'unselected checkbox is muted')
  assert.ok(inactiveMulti.includes(theme.text('B')), 'unselected label is normal text')

  // Return to a single question and enter custom mode.
  const customModal = new QuestionModal(
    {
      questions: [{ id: 'q', question: 'Pick', options: [{ label: 'A' }] }],
    } as AskUserQuestionRequest,
    i18n,
    theme,
    () => {},
    () => {},
  )
  customModal.focused = true
  customModal.handleInput('\u001b[B')
  customModal.handleInput('\r')
  const customRows = customModal.render(80)
  const inputRow = customRows.find((line) => plainText([line]).startsWith(' > ')) ?? ''
  assert.ok(inputRow.startsWith(` ${theme.muted('> ')}`), 'custom input row uses the helper prompt')
  assert.match(plainText(customRows), /Type a custom answer · enter next/u)
  customModal.handleInput('x')
  const typedRows = customModal.render(80)
  const typedRow = typedRows.find((line) => plainText([line]).startsWith(' > ')) ?? ''
  assert.match(plainText([typedRow]), /^ > x/u)
  assert.ok(
    typedRow.startsWith(` ${theme.muted('> ')}${theme.text('x').split('x')[0]}`),
    'custom input text uses normal text',
  )
})

test('approval and question modals stay width-bounded and colourless output has no ANSI', () => {
  const plainTheme = createTheme('256color', false)
  const request = {
    questions: [
      {
        id: 'q',
        question: 'Pick a color with a long sentence '.repeat(4),
        options: [{ label: 'Red', description: 'warm '.repeat(20) }, { label: 'Blue' }],
      },
    ],
  } as unknown as AskUserQuestionRequest
  for (const width of [20, 80, 120]) {
    const approval = new ApprovalModal(
      { toolName: 'bash', reason: 'clean build artifacts '.repeat(8) },
      i18n,
      theme,
      () => {},
    )
    approval.setMaxRows(() => 12)
    for (const line of approval.render(width)) {
      assert.ok(visibleWidth(line) <= width, `approval ${width}: ${visibleWidth(line)}`)
    }
    const question = new QuestionModal(
      request,
      i18n,
      theme,
      () => {},
      () => {},
    )
    question.setMaxRows(() => 12)
    for (const line of question.render(width)) {
      assert.ok(visibleWidth(line) <= width, `question ${width}: ${visibleWidth(line)}`)
    }
    for (const line of new ApprovalModal(
      { toolName: 'bash', reason: 'x'.repeat(100) },
      i18n,
      plainTheme,
      () => {},
    ).render(width)) {
      assert.equal(line.includes('\u001b'), false, `approval colourless ${width}`)
    }
    for (const line of new QuestionModal(
      request,
      i18n,
      plainTheme,
      () => {},
      () => {},
    ).render(width)) {
      assert.equal(line.includes('\u001b'), false, `question colourless ${width}`)
    }
  }
})

test('question modal cancels on escape', () => {
  let cancelled = 0
  const modal = new QuestionModal(
    questionRequest(new FakeAgent()),
    i18n,
    theme,
    () => {},
    () => {
      cancelled += 1
    },
  )
  modal.handleInput('\u001b')
  assert.equal(cancelled, 1)
})

test('choice modal selects and cancels', () => {
  const selected: string[] = []
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Resume session',
    [
      { id: 'a', label: 'First' },
      { id: 'b', label: 'Second' },
    ],
    '↑/↓ select · Enter resume · Esc cancel',
    (item) => selected.push(item.id),
    () => selected.push('cancelled'),
  )
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  modal.handleInput('\u001b')
  assert.deepEqual(selected, ['b', 'cancelled'])
})

test('choice modal windows long lists and keeps the selection on screen', () => {
  const items = Array.from({ length: 20 }, (_, index) => ({
    id: String(index),
    label: `Session ${index + 1}`,
    description: `${index} turns`,
  }))
  const selected: string[] = []
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Resume session',
    items,
    '↑/↓ select · Enter resume · Esc cancel',
    (item) => selected.push(item.id),
    () => {},
    { maxVisible: 7 },
  )
  const plain = (width = 72): string[] => modal.render(width).map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))

  const first = plain()
  assert.ok(first.length <= 20)
  assert.match(first.join('\n'), /Session 1\b/)
  assert.doesNotMatch(first.join('\n'), /Session 8\b/)

  for (let step = 0; step < 15; step += 1) modal.handleInput('\u001b[B')
  const moved = plain()
  assert.match(moved.join('\n'), /Session 16\b/)
  assert.match(moved.join('\n'), /\(16\/20\)/)
  assert.doesNotMatch(moved.join('\n'), /Session 1\b/)

  modal.handleInput('\u001b[6~')
  assert.match(plain().join('\n'), /Session 20\b/)
  modal.handleInput('\u001b[5~')
  assert.match(plain().join('\n'), /Session 13\b/)

  modal.handleInput('\r')
  assert.deepEqual(selected, ['12'])
})

test('choice modal keeps disabled rows focusable but unconfirmable', () => {
  const selected: string[] = []
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Permission preset',
    [
      { id: 'read-only', label: 'Read Only', description: 'Sandboxed read access', disabled: true },
      { id: 'workspace-write', label: 'Workspace Write', active: true },
      { id: 'danger-full-access', label: 'Full access', disabled: true },
    ],
    '↑/↓ select · Enter apply · Esc cancel',
    (item) => selected.push(item.id),
    () => {},
    { maxVisible: 10 },
  )
  const plain = (): string =>
    modal
      .render(60)
      .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
      .join('\n')

  const first = plain()
  assert.match(first, /❯ Read Only/u)
  assert.match(first, /Sandboxed read access/u, 'the focused disabled row explains itself in the hint bar')
  assert.match(first, /Workspace Write \[current\]/u)

  // Enter on a disabled row is a no-op, not a selection.
  modal.handleInput('\r')
  assert.deepEqual(selected, [])

  modal.handleInput('\u001b[B')
  assert.match(plain(), /❯ Workspace Write \[current\]/u)
  assert.doesNotMatch(plain(), /Sandboxed read access/u)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['workspace-write'])

  modal.handleInput('\u001b[B')
  assert.match(plain(), /❯ Full access/u)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['workspace-write'])
})

test('choice modal renders [current] before (default) and Shift+Enter updates the default', () => {
  const defaults: string[] = []
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Agent preset',
    [
      { id: 'standard', label: 'standard', active: true, default: true },
      { id: 'ptc', label: 'ptc' },
    ],
    '↑/↓ select · Enter switch · Shift+Enter default · Esc cancel',
    () => {},
    () => {},
    {
      onDefault: (item) => {
        defaults.push(item.id)
        return true
      },
    },
  )
  const plain = (): string =>
    modal
      .render(60)
      .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
      .join('\n')

  assert.match(plain(), /❯ standard \[current\] \(default\)/u)
  assert.match(plain(), /  ptc/u)
  assert.doesNotMatch(plain(), /· ptc/u)
  assert.doesNotMatch(plain(), /· standard/u)

  modal.handleInput('\u001b[B')
  assert.match(plain(), /❯ ptc/u)
  modal.handleInput('\n')
  assert.deepEqual(defaults, ['ptc'])
  assert.match(plain(), /❯ ptc \(default\)/u)
  assert.match(plain(), /  standard \[current\]$/mu)
  assert.doesNotMatch(plain(), /standard \(default\)/u)
})

test('choice modal search rows, option roles, tags and colourless output follow the style rules', () => {
  const make = (plainTheme = theme): ChoiceModal =>
    new ChoiceModal(
      i18n,
      plainTheme,
      'Agent preset',
      [
        { id: 'a', label: 'Alpha', active: true, default: true, description: 'first preset' },
        { id: 'b', label: 'Beta', disabled: true },
        { id: 'c', label: 'Gamma' },
      ],
      '↑/↓ select · enter apply · shift+enter default · esc cancel',
      () => {},
      () => {},
      { maxVisible: 6 },
    )
  const modal = make()
  const rawRows = modal.render(80)
  const raw = rawRows.join('\n')
  const plain = plainText(rawRows)
  const searchRow = rawRows.find((line) => plainText([line]).startsWith(' > ')) ?? ''
  assert.ok(searchRow.startsWith(` ${theme.muted('> ')}`), 'search prompt is muted')
  assert.ok(searchRow.includes(theme.muted('S')), 'search placeholder is muted')
  const selected = rawRows.find((line) => plainText([line]).includes('Alpha')) ?? ''
  assert.ok(selected.includes(theme.selected('❯ Alpha [current] (default)')), 'selected row is one accent-bold span')
  assert.ok(raw.includes(theme.muted('first preset')), 'focused description sits in the muted hint')
  const disabled = rawRows.find((line) => plainText([line]).includes('Beta')) ?? ''
  assert.ok(disabled.includes(theme.muted('  Beta')), 'disabled row is muted')
  assert.equal(disabled.includes('\u001b[1m'), false)
  const normal = rawRows.find((line) => plainText([line]).includes('Gamma')) ?? ''
  assert.ok(normal.includes(theme.text('Gamma')), 'unselected enabled label uses theme.text')
  assert.equal(normal.includes('\u001b[1m'), false)
  // Moving the cursor off the tagged row keeps its tags weak while unselected.
  modal.handleInput('\u001b[B')
  const unselectedTagged = modal.render(80).find((line) => plainText([line]).includes('Alpha')) ?? ''
  assert.ok(unselectedTagged.includes(theme.text('Alpha')), 'unselected owner label uses theme.text')
  assert.ok(unselectedTagged.includes(theme.muted(' [current]')), 'unselected current tag stays muted')
  assert.ok(unselectedTagged.includes(theme.muted(' (default)')), 'unselected default tag stays muted')
  assert.equal(unselectedTagged.includes('\u001b[1m'), false)
  modal.handleInput('\u001b[A')
  assert.match(plain, /↑\/↓ select · enter apply · shift\+enter default · esc cancel/u)

  modal.handleInput('abc')
  const filteredRows = modal.render(80)
  const typedSearch = filteredRows.find((line) => plainText([line]).startsWith(' > ')) ?? ''
  assert.match(plainText([typedSearch]), /^ > abc/u)
  assert.ok(
    typedSearch.startsWith(` ${theme.muted('> ')}${theme.text('x').split('x')[0]}`),
    'typed query after the prompt uses theme.text',
  )
  assert.match(plainText(filteredRows), /No matching choices\./u)

  const noColor = createTheme('256color', false)
  const colourless = new ChoiceModal(
    i18n,
    noColor,
    'Agent preset',
    [
      { id: 'a', label: 'Alpha', active: true, default: true, description: 'first preset' },
      { id: 'b', label: 'Beta', disabled: true },
    ],
    '↑/↓ select · enter apply · shift+enter default · esc cancel',
    () => {},
    () => {},
    { searchable: false },
  )
  for (const width of [20, 80, 120]) {
    const rows = colourless.render(width)
    for (const line of rows) {
      assert.equal(line.includes('\u001b'), false, `choice colourless at ${width}`)
      assert.ok(visibleWidth(line) <= width)
    }
  }
  for (const width of [20, 80, 120]) {
    const rows = make().render(width)
    for (const line of rows) assert.ok(visibleWidth(line) <= width, `choice width ${width}: ${visibleWidth(line)}`)
  }
})

test('choice modal accepts the ESC CR shift+enter variant', () => {
  const defaults: string[] = []
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Agent preset',
    [{ id: 'standard', label: 'standard' }],
    'hint',
    () => {},
    () => {},
    {
      onDefault: (item) => {
        defaults.push(item.id)
        return true
      },
    },
  )
  modal.handleInput('\u001b\r')
  assert.deepEqual(defaults, ['standard'])
})

test('choice modal keeps the marker when a default is rejected', () => {
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Permission preset',
    [
      { id: 'workspace-write', label: 'workspace-write', default: true },
      { id: 'auto', label: 'auto' },
    ],
    'hint',
    () => {},
    () => {},
    { onDefault: () => false },
  )
  const plain = (): string =>
    modal
      .render(60)
      .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
      .join('\n')
  modal.handleInput('\u001b[B')
  modal.handleInput('\n')
  assert.match(plain(), /workspace-write \(default\)/u)
  assert.doesNotMatch(plain(), /auto \(default\)/u)
})

test('choice modal empty text replaces the default session message', () => {
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Agent preset',
    [],
    'hint',
    () => {},
    () => {},
    { emptyText: 'No agent presets are available.' },
  )
  const text = modal
    .render(60)
    .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
    .join('\n')
  assert.match(text, /No agent presets are available\./u)
  assert.doesNotMatch(text, /No sessions in this workspace/u)
})

test('choice modal re-evaluates a function window on every render', () => {
  const items = Array.from({ length: 20 }, (_, index) => ({ id: String(index), label: `Item ${index + 1}` }))
  let window = 3
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Pick',
    items,
    'hint',
    () => {},
    () => {},
    { maxVisible: () => window },
  )
  const plain = (): string =>
    modal
      .render(60)
      .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
      .join('\n')

  assert.match(plain(), /Item 3\b/u)
  assert.doesNotMatch(plain(), /Item 4\b/u)
  window = 6
  assert.match(plain(), /Item 6\b/u)
  assert.doesNotMatch(plain(), /Item 7\b/u)
})

test('choice modal caps wrapped hints so a narrow dock keeps the list visible', () => {
  const hint =
    'Auto review runs without a sandbox. Before every tool call the same model reviews whether to allow it; denied calls still ask you. It is experimental, can wrongly allow or deny actions, and uses extra tokens.'
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Enable auto review?',
    [
      { id: 'cancel', label: 'Cancel' },
      { id: 'confirm', label: 'Enable auto review' },
    ],
    hint,
    () => {},
    () => {},
    { maxVisible: 3 },
  )
  const lines = modal.render(16)
  assert.ok(lines.length <= 12, `modal used ${lines.length} rows`)
  const text = lines.map((line) => line.replace(/\u001b\[[0-9;]*m/gu, '')).join('\n')
  assert.match(text, /Auto review/u)
  assert.match(text, /…/u)
  assert.doesNotMatch(text, /extra tokens/u)
})

test('choice modal keeps the pager and cursor when every row is disabled', () => {
  const selected: string[] = []
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Agent preset',
    Array.from({ length: 12 }, (_, index) => ({
      id: String(index),
      label: `Preset ${index + 1}`,
      disabled: true,
    })),
    'Session already started · run /new before switching · Esc cancel',
    (item) => selected.push(item.id),
    () => {},
    { maxVisible: 3 },
  )
  const plain = (): string =>
    modal
      .render(80)
      .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
      .join('\n')
  assert.match(plain(), /❯ Preset 1/u)
  assert.match(plain(), /\(1\/12\)/u)
  modal.handleInput('\u001b[B')
  assert.match(plain(), /❯ Preset 2/u)
  modal.handleInput('\r')
  assert.deepEqual(selected, [])
  assert.match(plain(), /run \/new/u)
})

test('choice modal starts on the requested item and applies it', () => {
  const selected: string[] = []
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Reasoning effort',
    [
      { id: 'low', label: 'low — Low' },
      { id: 'high', label: 'high — High', active: true },
    ],
    '↑/↓ select · Enter apply · Esc cancel',
    (item) => selected.push(item.id),
    () => {},
    { initialId: 'high' },
  )
  const plain = (): string =>
    modal
      .render(60)
      .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
      .join('\n')
  assert.match(plain(), /❯ high — High \[current\]/u)
  assert.match(plain(), /  low — Low/u)
  modal.handleInput('\u001b[A')
  assert.match(plain(), /❯ low — Low/u)
  modal.handleInput('\r')
  assert.deepEqual(selected, ['low'])
})

test('choice modal renders one row per item and moves the focused description to the hint bar', () => {
  const items = [
    { id: 'standard', label: 'Standard', description: 'default mode' },
    { id: 'cordis', label: 'Creator', description: 'unavailable: waiting for cordisInspect', disabled: true },
  ]
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Agent preset',
    items,
    'hint',
    () => {},
    () => {},
    {
      maxVisible: 6,
    },
  )
  const plain = (): string =>
    modal
      .render(60)
      .map((line) => line.replace(/\u001b\[[0-9;]*m/gu, ''))
      .join('\n')

  const first = plain()
  assert.match(first, /Standard/u)
  assert.match(first, /Creator/u)
  assert.equal(first.match(/default mode/gu)?.length, 1, 'the description appears once, in the hint bar')

  modal.handleInput('\u001b[B')
  const moved = plain()
  assert.match(moved, /unavailable: waiting for cordisInspect/u)
  assert.doesNotMatch(moved, /default mode/u, 'only the focused row explains itself')
  assert.ok(modal.render(60).length <= 10, 'single-line rows keep the modal short')
})

test('approval broker queues FIFO, aborts and closes', async () => {
  const agent = new FakeAgent()
  const prompts: string[] = []
  const resolvers: Array<(outcome: ApprovalOutcome) => void> = []
  let closed = 0
  const broker = new ApprovalBroker(agent.asAgent(), {
    approval: (prompt) => {
      prompts.push(prompt.toolName)
      return new Promise<ApprovalOutcome>((resolve) => resolvers.push(resolve))
    },
    close: () => {
      closed += 1
    },
  })

  const first = agent.emitApproval(approvalRequest(agent))
  const second = agent.emitApproval(approvalRequest(agent))
  await tick()
  assert.deepEqual(prompts, ['bash'])
  resolvers[0]?.('allowed-once')
  await tick()
  assert.deepEqual(prompts, ['bash', 'bash'])
  resolvers[1]?.('rejected')
  assert.equal(await first, 'allowed-once')
  assert.equal(await second, 'rejected')

  const controller = new AbortController()
  const aborted = agent.emitApproval(approvalRequest(agent, controller.signal))
  await tick()
  controller.abort()
  assert.equal(await aborted, 'cancelled')

  const pending = agent.emitApproval(approvalRequest(agent))
  await tick()
  broker.close()
  assert.equal(await pending, 'cancelled')
  assert.equal(closed, 1)
})

test('aborting a queued approval request does not block the next prompt', async () => {
  const agent = new FakeAgent()
  const prompts: string[] = []
  let resolveSecond: ((outcome: ApprovalOutcome) => void) | undefined
  new ApprovalBroker(agent.asAgent(), {
    approval: (prompt) => {
      prompts.push(prompt.toolName)
      if (prompts.length === 1) return new Promise<ApprovalOutcome>(() => {})
      return new Promise<ApprovalOutcome>((resolve) => {
        resolveSecond = resolve
      })
    },
  })
  const controller = new AbortController()
  const first = agent.emitApproval(approvalRequest(agent, controller.signal))
  const second = agent.emitApproval(approvalRequest(agent))
  await tick()
  assert.equal(prompts.length, 1)
  controller.abort()
  assert.equal(await first, 'cancelled')
  await tick()
  assert.equal(prompts.length, 2, 'the next prompt starts without waiting for the abandoned host promise')
  resolveSecond?.('rejected')
  assert.equal(await second, 'rejected')
})

test('question broker answers, aborts and closes', async () => {
  const agent = new FakeAgent()
  let closed = 0
  const resolvers: Array<(answer: AskUserQuestionAnswer) => void> = []
  const broker = new QuestionBroker(agent.asAgent(), {
    question: () => new Promise<AskUserQuestionAnswer>((resolve) => resolvers.push(resolve)),
    close: () => {
      closed += 1
    },
  })

  const first = agent.emitQuestion(questionRequest(agent))
  await tick()
  resolvers[0]?.({ answers: [{ id: 'q1', selected: ['Red'] }] })
  assert.deepEqual(await first, { answers: [{ id: 'q1', selected: ['Red'] }] })

  const controller = new AbortController()
  const aborted = agent.emitQuestion(questionRequest(agent, controller.signal))
  await tick()
  controller.abort()
  assert.ok(aborted !== undefined)
  await assert.rejects(aborted, (error: unknown) => error instanceof Error && error.name === 'AbortError')

  const pending = agent.emitQuestion(questionRequest(agent))
  await tick()
  broker.close()
  assert.ok(pending !== undefined)
  await assert.rejects(pending, (error: unknown) => error instanceof Error && error.message === 'ASK_ABORTED')
  assert.equal(closed, 1)
  assert.equal(abortedQuestion().name, 'AbortError')
})

test('aborting a queued question does not block the next prompt', async () => {
  const agent = new FakeAgent()
  const prompts: string[] = []
  let resolveSecond: ((answer: AskUserQuestionAnswer) => void) | undefined
  new QuestionBroker(agent.asAgent(), {
    question: () => {
      prompts.push('q')
      if (prompts.length === 1) return new Promise<AskUserQuestionAnswer>(() => {})
      return new Promise<AskUserQuestionAnswer>((resolve) => {
        resolveSecond = resolve
      })
    },
  })
  const controller = new AbortController()
  const first = agent.emitQuestion(questionRequest(agent, controller.signal))
  const second = agent.emitQuestion(questionRequest(agent))
  await tick()
  assert.equal(prompts.length, 1)
  controller.abort()
  assert.ok(first !== undefined)
  await assert.rejects(first, (error: unknown) => error instanceof Error && error.name === 'AbortError')
  await tick()
  assert.equal(prompts.length, 2, 'the next question starts after the abandoned one')
  resolveSecond?.({ answers: [] })
  assert.deepEqual(await second, { answers: [] })
})

test('escape leaves custom question mode before cancelling the request', () => {
  let cancelled = 0
  const answer: AskUserQuestionAnswer[] = []
  const modal = new QuestionModal(
    {
      questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }] }],
    } as AskUserQuestionRequest,
    i18n,
    theme,
    (value) => answer.push(value),
    () => {
      cancelled += 1
    },
  )
  modal.focused = true
  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  modal.handleInput('x')
  modal.handleInput('\u001b')
  assert.equal(cancelled, 0)
  assert.equal(answer.length, 0)
  modal.handleInput('\u001b')
  assert.equal(cancelled, 1)
})

test('dock modals render without a frame, background or overflow', () => {
  const plainTheme = createTheme('256color', false)
  const modals = [
    new ApprovalModal({ toolName: 'bash', reason: 'run tests' }, i18n, theme, () => {}),
    new QuestionModal(
      questionRequest(new FakeAgent()),
      i18n,
      theme,
      () => {},
      () => {},
    ),
    new ChoiceModal(
      i18n,
      theme,
      'Choice',
      [{ id: 'a', label: 'A' }],
      'hint',
      () => {},
      () => {},
    ),
    new ModelModal({
      rows: [{ provider: 'p', providerName: 'P', model: 'm', name: 'Model', efforts: [] }],
      i18n,
      theme,
      onApply: () => {},
      onCancel: () => {},
    }),
    new ResumeModal({
      rows: [{ id: 's', cwd: '/w', title: 'Session', createdAt: 1, live: false } as SessionRow],
      now: 1,
      i18n,
      theme,
      onSelect: () => {},
      onCancel: () => {},
    }),
  ]
  for (const modal of modals) {
    const lines = modal.render(80)
    assert.doesNotMatch(lines.join('\n'), /[╭╮╰╯│]/u, 'no frame characters')
    assert.doesNotMatch(lines.join('\n'), /\u001b\[4[0-9]m/u, 'no background SGR')
    assert.equal(lines[0]?.replace(/\u001b\[[0-9;]*m/gu, ''), '─'.repeat(80), 'single rule above the modal')
    assert.match(lines[1] ?? '', /^ \u001b\[1m/u, 'bold title with a one-space margin')
    assert.equal(lines[2], ' ', 'blank separator after the title')
    for (const width of [80, 120]) {
      for (const line of modal.render(width)) assert.ok(visibleWidth(line) <= width, 'rows stay inside the dock')
    }
  }

  const plainModals = [
    new ApprovalModal({ toolName: 'bash', reason: 'x'.repeat(200) }, i18n, plainTheme, () => {}),
    new QuestionModal(
      questionRequest(new FakeAgent()),
      i18n,
      plainTheme,
      () => {},
      () => {},
    ),
  ]
  // ChoiceModal now owns a text input like ModelModal/ResumeModal, so its rows
  // carry the input's cursor ANSI even with colors off; it is excluded here.
  for (const modal of plainModals) {
    for (const line of modal.render(80)) assert.equal(line.includes('\u001b'), false, 'no ANSI without colors')
  }
})

test('modalRows degrades at narrow widths and keeps the title', async () => {
  const { modalRows } = await import('../src/ui/modal.js')
  for (const width of [1, 2, 3, 4, 5, 6, 7, 8, 10]) {
    for (const line of modalRows('A long modal title', ['body text'], width, theme)) {
      assert.ok(visibleWidth(line) <= width, `width ${width}`)
    }
  }
  const narrow = modalRows('Title', ['body'], 5, theme)
  assert.equal(narrow.length, 2)
  assert.equal(narrow[0]?.replace(/\u001b\[[0-9;]*m/gu, ''), '─────')
  assert.doesNotMatch(narrow.join('\n'), /[╭╮╰╯│]/u)
  const wide = modalRows('Title', [], 40, theme)
  assert.equal(wide[0]?.replace(/\u001b\[[0-9;]*m/gu, ''), '─'.repeat(40))
  assert.equal(wide[1]?.replace(/\u001b\[[0-9;]*m/gu, ''), ' Title')
  assert.equal(wide[2], ' ')
})

test('long question and approval content stay inside the row budget', () => {
  const approval = new ApprovalModal({ toolName: 'bash', reason: 'x'.repeat(500) }, i18n, theme, () => {})
  approval.setMaxRows(() => 12)
  const approvalLines = approval.render(80)
  assert.ok(approvalLines.length <= 12, `approval is ${approvalLines.length} rows`)
  assert.match(plainText(approvalLines), /Allow once/)
  assert.match(plainText(approvalLines), /esc cancel/)

  const modal = new QuestionModal(
    {
      questions: [
        {
          id: 'q',
          question: 'q'.repeat(240),
          detail: 'd'.repeat(200),
          options: Array.from({ length: 5 }, (_, index) => ({ label: `O${index + 1}` })),
        },
      ],
    } as AskUserQuestionRequest,
    i18n,
    theme,
    () => {},
    () => {},
  )
  modal.setMaxRows(() => 12)
  const lines = modal.render(80)
  assert.ok(lines.length <= 12, `question is ${lines.length} rows`)
  assert.match(plainText(lines), /❯ O1/)
  assert.match(plainText(lines), /Type a custom answer/)
})

test('settings modal exposes the host subagent model selection switch with async confirmation', async () => {
  const calls: boolean[] = []
  let settle: ((value: boolean) => void) | undefined
  const modal = new SettingsModal({
    values: { stepsView: 'afterTurn', thinkingView: 'fold', toolsView: 'fold' },
    i18n,
    theme,
    maxRows: () => 14,
    onChange: () => {},
    onCancel: () => {},
    subagentModelSelection: {
      enabled: false,
      onToggle: (next) => {
        calls.push(next)
        return new Promise<boolean>((resolve) => {
          settle = resolve
        })
      },
    },
  })
  const text = (): string => stripTerminalSequences(plainText(modal.render(80)))
  for (const char of 'subagent') modal.handleInput(char)
  assert.match(text(), /❯ subagent model selection +off/u)
  assert.match(text(), /Allow agents to choose models for Subagents/u)
  assert.match(text(), /off: Subagents use configured defaults or inherit the parent model/u)

  modal.handleInput('\u001b[C')
  assert.deepEqual(calls, [true])
  assert.match(text(), /❯ subagent model selection +off/u, 'the displayed value waits for confirmation')
  modal.handleInput('\u001b[C')
  assert.deepEqual(calls, [true], 'a pending toggle ignores another press')
  settle?.(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.match(text(), /❯ subagent model selection +on/u)

  modal.handleInput('\u001b[C')
  assert.deepEqual(calls, [true, false])
  settle?.(false)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.match(text(), /❯ subagent model selection +on/u, 'a rejected change keeps the previous value')
})

test('settings modal filters by typing, keeps a key/value column and explains the row', () => {
  const changes: Array<Partial<GlobalSettings>> = []
  let cancelled = false
  const modal = new SettingsModal({
    values: { stepsView: 'afterTurn', thinkingView: 'expand', toolsView: 'fold' },
    i18n,
    theme,
    maxRows: () => 14,
    onChange: (next) => changes.push(next),
    onCancel: () => {
      cancelled = true
    },
  })
  const text = (): string => stripTerminalSequences(plainText(modal.render(80)))

  assert.match(text(), /Search settings/u)
  const lines = text().split('\n')
  const stepsRow = lines.find((line) => line.includes('steps view')) ?? ''
  const thinkingRow = lines.find((line) => line.includes('thinking view')) ?? ''
  const toolsRow = lines.find((line) => line.includes('tools view')) ?? ''
  const sendRow = lines.find((line) => line.includes('send while running')) ?? ''
  // Key/value columns line up: all values start at the same column.
  assert.equal(stepsRow.indexOf('after turn'), thinkingRow.indexOf('expand'))
  assert.equal(thinkingRow.indexOf('expand'), toolsRow.indexOf('fold'))
  assert.equal(toolsRow.indexOf('fold'), sendRow.indexOf('interject'))

  // The group-level step setting is first; move to thinking to read its hint.
  modal.handleInput('\u001b[B')
  assert.match(text(), /Thinking blocks in the transcript/u)
  assert.match(text(), /fold: collapsed by default · expand: shown by default/u)
  assert.match(text(), /←\/→ change · ↑\/↓ select · esc close/u)

  // Typing filters the rows; the hint follows the only remaining setting.
  for (const char of 'tools') modal.handleInput(char)
  const filtered = text()
  assert.match(filtered, /tool/, 'search row keeps the query')
  assert.doesNotMatch(filtered, /thinking view/u)
  assert.match(filtered, /tools view/u)
  assert.match(filtered, /Tool output cards/u)

  // ←/→ flips the filtered row in place, without a second step.
  modal.handleInput('\u001b[C')
  assert.deepEqual(changes, [{ toolsView: 'expand' }])
  assert.match(text(), /tools view +expand/u)

  // Clearing the query restores all aligned rows; move to thinking and flip it back.
  for (let step = 0; step < 5; step += 1) modal.handleInput('\u007f')
  assert.match(text(), /thinking view/u)
  modal.handleInput('\u001b[B')
  modal.handleInput('\u001b[C')
  assert.deepEqual(changes, [{ toolsView: 'expand' }, { thinkingView: 'fold' }])

  // Enter confirms nothing: it is neither a toggle nor a second step.
  modal.handleInput('\r')
  assert.equal(changes.length, 2)

  modal.handleInput('\u001b')
  assert.equal(cancelled, true)
})

test('settings modal search row, text rows, hint roles and key-first budget follow the style rules', () => {
  const modal = new SettingsModal({
    values: { stepsView: 'afterTurn', thinkingView: 'fold', toolsView: 'fold' },
    i18n,
    theme,
    maxRows: () => 20,
    onChange: () => {},
    onCancel: () => {},
  })
  const rawRows = modal.render(80)
  const raw = rawRows.join('\n')
  const plainRows = rawRows.map((line) => stripTerminalSequences(line))
  const plain = plainRows.join('\n')
  const searchRow = rawRows.find((line) => stripTerminalSequences(line).startsWith(' > ')) ?? ''
  assert.ok(searchRow.startsWith(` ${theme.muted('> ')}`), 'settings search prompt is muted')
  assert.ok(searchRow.includes(theme.muted('S')), 'settings placeholder is muted')
  assert.match(plain, /^ > Search settings\s*$/mu)
  for (const needle of ['Work steps', 'after turn: collapse at turn end', '←/→ change']) {
    const line = rawRows.find((entry) => stripTerminalSequences(entry).includes(needle)) ?? ''
    assert.ok(line !== '', `missing hint line containing ${needle}`)
    assert.ok(line.includes(theme.muted(stripTerminalSequences(line).trim())), `hint line ${needle} is muted`)
  }
  assert.ok(raw.includes(theme.muted('←/→ change · ↑/↓ select · esc close')))

  const stepsRow = rawRows.find((line) => stripTerminalSequences(line).includes('steps view')) ?? ''
  const stepsPlain = stripTerminalSequences(stepsRow).trim()
  assert.ok(stepsRow.includes(theme.selected(stepsPlain)), 'selected setting row is one selected span')
  assert.match(stepsPlain, /^❯ steps view +after turn$/u)
  const thinkingRow = rawRows.find((line) => stripTerminalSequences(line).includes('thinking view')) ?? ''
  const thinkingPlain = stripTerminalSequences(thinkingRow).slice(1)
  assert.ok(thinkingRow.includes(theme.text(thinkingPlain)), 'unselected setting row uses theme.text')
  assert.match(thinkingPlain.trim(), /^thinking view +fold$/u)

  for (const char of 'tools') modal.handleInput(char)
  const typedRows = modal.render(80)
  const typedSearch = typedRows.find((line) => stripTerminalSequences(line).startsWith(' > ')) ?? ''
  assert.match(stripTerminalSequences(typedSearch), /^ > tools/u)
  assert.ok(typedSearch.startsWith(` ${theme.muted('> ')}${theme.text('x').split('x')[0]}`))
  const typedPlain = typedRows.map((line) => stripTerminalSequences(line)).join('\n')
  assert.doesNotMatch(typedPlain, /steps view/u)
  assert.match(typedPlain, /tools view +fold/u)
  assert.match(typedPlain, /Tool output cards/u)

  // With one hint row left, the key hint survives and the explanation is cut.
  const tight = new SettingsModal({
    values: { stepsView: 'afterTurn', thinkingView: 'fold', toolsView: 'fold' },
    i18n,
    theme,
    maxRows: () => 11,
    onChange: () => {},
    onCancel: () => {},
  })
  const tightPlain = tight
    .render(80)
    .map((line) => stripTerminalSequences(line))
    .join('\n')
  assert.match(tightPlain, /←\/→ change · ↑\/↓ select · esc close/u)
  assert.doesNotMatch(tightPlain, /Work steps/u, 'the explanation is dropped before the key hint')

  const noColor = createTheme('256color', false)
  const plainModal = new SettingsModal({
    values: { stepsView: 'afterTurn', thinkingView: 'fold', toolsView: 'fold' },
    i18n,
    theme: noColor,
    onChange: () => {},
    onCancel: () => {},
  })
  plainModal.focused = false
  for (const width of [20, 80, 120]) {
    for (const line of plainModal.render(width)) {
      assert.equal(line.includes('\u001b'), false, `settings colourless at ${width}`)
      assert.ok(visibleWidth(line) <= width)
    }
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `settings width ${width}: ${visibleWidth(line)}`)
    }
  }
})

test('settings modal cycles steps view through three states', () => {
  const changes: Array<Partial<GlobalSettings>> = []
  const modal = new SettingsModal({
    values: { stepsView: 'afterTurn', thinkingView: 'fold', toolsView: 'fold' },
    i18n,
    theme,
    maxRows: () => 14,
    onChange: (next) => changes.push(next),
    onCancel: () => {},
  })
  const text = (): string => stripTerminalSequences(plainText(modal.render(80)))
  assert.match(text(), /❯ steps view +after turn/u)
  assert.match(text(), /after turn: collapse at turn end/u)

  modal.handleInput('\u001b[C')
  assert.match(text(), /steps view +always fold/u)
  modal.handleInput('\u001b[C')
  assert.match(text(), /steps view +always show/u)
  modal.handleInput('\u001b[C')
  assert.match(text(), /steps view +after turn/u)
  assert.deepEqual(changes, [{ stepsView: 'fold' }, { stepsView: 'expand' }, { stepsView: 'afterTurn' }])
})

test('settings modal toggles send while running and filters to it', () => {
  const changes: Array<Partial<GlobalSettings>> = []
  const modal = new SettingsModal({
    values: { stepsView: 'afterTurn', thinkingView: 'fold', toolsView: 'fold' },
    i18n,
    theme,
    maxRows: () => 14,
    onChange: (next) => changes.push(next),
    onCancel: () => {},
  })
  const text = (): string => stripTerminalSequences(plainText(modal.render(80)))

  assert.match(text(), / {2}send while running +interject/u)
  for (const char of 'send') modal.handleInput(char)
  assert.match(text(), /❯ send while running +interject/u)
  assert.match(text(), /When the agent is busy/u)
  assert.match(text(), /interject: next step · queue: next turn/u)

  modal.handleInput('\u001b[C')
  assert.match(text(), /❯ send while running +queue/u)
  modal.handleInput('\u001b[C')
  assert.match(text(), /❯ send while running +interject/u)
  assert.deepEqual(changes, [{ sendWhileRunning: 'queue' }, { sendWhileRunning: 'interject' }])
})

test('settings modal reports no match and stays inside its row budget', () => {
  const modal = new SettingsModal({
    values: { stepsView: 'afterTurn', thinkingView: 'fold', toolsView: 'fold' },
    i18n,
    theme,
    maxRows: () => 12,
    onChange: () => {},
    onCancel: () => {},
  })
  for (const char of 'zzz') modal.handleInput(char)
  assert.match(stripTerminalSequences(plainText(modal.render(80))), /No matching settings\./u)

  for (const width of [30, 80, 120]) {
    const lines = modal.render(width)
    assert.ok(lines.length <= 12, `${width}-col modal is ${lines.length} rows`)
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= width, `width ${width}: ${JSON.stringify(line)}`)
    }
  }

  // Four visible rows exactly fill the 10-row floor once hint lines are gone.
  const compact = new SettingsModal({
    values: { stepsView: 'afterTurn', thinkingView: 'fold', toolsView: 'fold' },
    i18n,
    theme,
    maxRows: () => 10,
    onChange: () => {},
    onCancel: () => {},
  })
  assert.ok(compact.render(80).length <= 10)
})

test('choice modal filters by label and description and reports no match', () => {
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Choice',
    [
      { id: 'apples', label: 'Apples', description: 'crisp red fruit' },
      { id: 'bananas', label: 'Bananas', description: 'yellow' },
      { id: 'cherries', label: 'Cherries', description: 'red stone fruit' },
    ],
    'hint',
    () => {},
    () => {},
  )
  const text = (): string => plainText(modal.render(80))

  // Label match.
  modal.handleInput('ban')
  assert.match(text(), /❯ Bananas/u)
  assert.doesNotMatch(text(), /Apples|Cherries/u)
  assert.match(text(), /Search choices|ban/u)

  // Description match.
  for (let step = 0; step < 3; step += 1) modal.handleInput('\u007f')
  modal.handleInput('stone')
  assert.match(text(), /Cherries/u)
  assert.doesNotMatch(text(), /Apples|Bananas/u)

  // No match uses the dedicated copy instead of the list-empty message.
  modal.handleInput('zzz')
  assert.match(text(), /No matching choices\./u)
  assert.doesNotMatch(text(), /No sessions in this workspace/u)

  // Clearing the query restores every row.
  for (let step = 0; step < 8; step += 1) modal.handleInput('\u007f')
  assert.match(text(), /Apples/u)
  assert.match(text(), /Bananas/u)
  assert.match(text(), /Cherries/u)
})

test('a non-searchable confirm modal hides the filter and ignores typing', () => {
  const calls: string[] = []
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Archive this session?',
    [
      { id: 'cancel', label: 'Cancel' },
      { id: 'confirm', label: 'Confirm' },
    ],
    'Archive it?',
    (item) => calls.push(item.id),
    () => calls.push('cancel'),
    { initialId: 'cancel', searchable: false },
  )
  const text = (): string => plainText(modal.render(60))
  assert.doesNotMatch(text(), /Search choices/u)
  assert.match(text(), /Archive it\?/u)

  // Typing is not a filter; the two choices stay put and nothing is selected.
  modal.handleInput('confirm')
  assert.equal(calls.length, 0)
  assert.match(text(), /Cancel/u)
  assert.match(text(), /Confirm/u)

  modal.handleInput('\u001b[B')
  modal.handleInput('\r')
  assert.deepEqual(calls, ['confirm'])

  const cancelled = new ChoiceModal(
    i18n,
    theme,
    'Archive this session?',
    [
      { id: 'cancel', label: 'Cancel' },
      { id: 'confirm', label: 'Confirm' },
    ],
    'Archive it?',
    () => {},
    () => {
      calls.push('escape')
    },
    { searchable: false },
  )
  cancelled.handleInput('\u001b')
  assert.deepEqual(calls, ['confirm', 'escape'])
})

test('choice modal Shift+Enter and pager work on the filtered list', () => {
  const items = Array.from({ length: 20 }, (_, index) => ({
    id: `item-${index}`,
    label: `Item ${index}`,
    ...(index === 12 ? { default: true } : {}),
  }))
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Choice',
    items,
    'hint',
    () => {},
    () => {},
    {
      maxVisible: 3,
      onDefault: () => true,
    },
  )
  const text = (): string => plainText(modal.render(80))

  modal.handleInput('item')
  // All twenty rows match "item"; the pager counts the filtered list.
  assert.match(text(), /\(1\/20\)/u)

  // A narrower query pages through the filtered subset, not the full list.
  const narrowed = new ChoiceModal(
    i18n,
    theme,
    'Choice',
    items,
    'hint',
    () => {},
    () => {},
    {
      maxVisible: 3,
    },
  )
  narrowed.handleInput('1')
  const narrowedText = plainText(narrowed.render(80))
  assert.match(narrowedText, /\(1\/11\)/u)
  assert.match(narrowedText, /❯ Item 1\n/u)

  // Shift+Enter on a filtered row still moves the default marker.
  const second = new ChoiceModal(
    i18n,
    theme,
    'Choice',
    [
      { id: 'a', label: 'Alpha', default: true },
      { id: 'b', label: 'Beta' },
      { id: 'c', label: 'Gamma' },
    ],
    'hint',
    () => {},
    () => {},
    { onDefault: () => true },
  )
  second.handleInput('gam')
  second.handleInput('\u001b\r')
  const lines = plainText(second.render(80))
  assert.match(lines, /❯ Gamma \(default\)/u)
  assert.doesNotMatch(lines, /Alpha/u, 'the unfiltered rows stay hidden')
})

test('choice modal tab does not edit the query and rows stay inside the dock budget', () => {
  const modal = new ChoiceModal(
    i18n,
    theme,
    'Choice',
    [{ id: 'a', label: 'Alpha' }],
    'hint',
    () => {},
    () => {},
    {
      maxVisible: 3,
    },
  )
  modal.handleInput('\t')
  assert.doesNotMatch(plainText(modal.render(80)), /\t/u)

  const many = new ChoiceModal(
    i18n,
    theme,
    'Choice',
    Array.from({ length: 30 }, (_, index) => ({ id: `i${index}`, label: `Item ${index}` })),
    '↑/↓ select · Enter apply · Esc cancel',
    () => {},
    () => {},
    { maxVisible: 3 },
  )
  many.handleInput('item')
  const at80 = many.render(80)
  assert.ok(at80.length <= 12, `80-col modal is ${at80.length} rows`)
  for (const line of at80) assert.ok(visibleWidth(line) <= 80)

  const wide = new ChoiceModal(
    i18n,
    theme,
    'Choice',
    Array.from({ length: 30 }, (_, index) => ({ id: `i${index}`, label: `Item ${index}` })),
    '↑/↓ select · Enter apply · Esc cancel',
    () => {},
    () => {},
    { maxVisible: 11 },
  )
  const at120 = wide.render(120)
  assert.ok(at120.length <= 20, `120-col modal is ${at120.length} rows`)
})

test('choice modal trades item rows for wrapped hints under a row budget', () => {
  const description =
    'A very long explanation that wraps across several lines on an eighty column terminal and must never push the modal past its dock budget.'
  const items = Array.from({ length: 30 }, (_, index) => ({
    id: `i${index}`,
    label: `Item ${index}`,
    ...(index === 0 ? { description } : {}),
  }))
  const hint = '↑/↓ select · Enter apply · Shift+Enter default · Esc cancel'

  const at80 = new ChoiceModal(
    i18n,
    theme,
    'Choice',
    items,
    hint,
    () => {},
    () => {},
    {
      maxVisible: 3,
      maxRows: () => 12,
    },
  )
  const rows80 = at80.render(80)
  assert.ok(rows80.length <= 12, `80x24 modal is ${rows80.length} rows`)
  assert.match(plainText(rows80), /Item 0/u)
  assert.match(plainText(rows80), /↑\/↓ select/u)

  const at120 = new ChoiceModal(
    i18n,
    theme,
    'Choice',
    items,
    hint,
    () => {},
    () => {},
    {
      maxVisible: 11,
      maxRows: () => 20,
    },
  )
  const rows120 = at120.render(120)
  assert.ok(rows120.length <= 20, `120x40 modal is ${rows120.length} rows`)
  assert.match(plainText(rows120), /Shift\+Enter default/u)
})

test('text prompt submits the trimmed value and cancels on escape', () => {
  const submitted: string[] = []
  let cancels = 0
  const modal = new TextPromptModal({
    title: i18n.t('modal.prompt.renameWorkspace.title'),
    hint: i18n.t('modal.prompt.renameWorkspace.hint'),
    value: 'Old name',
    i18n,
    theme,
    onSubmit: (value) => {
      submitted.push(value)
    },
    onCancel: () => {
      cancels += 1
    },
  })
  assert.match(stripTerminalSequences(modal.render(80).join('\n')), /Old name/u)
  modal.handleInput('!')
  modal.handleInput('  ')
  modal.handleInput('\r')
  assert.deepEqual(submitted, ['Old name!'])
  assert.equal(cancels, 0)

  // An empty field is not a submission.
  for (let index = 0; index < 20; index += 1) modal.handleInput('\u007f')
  modal.handleInput('\r')
  assert.deepEqual(submitted, ['Old name!'])

  modal.handleInput('\u001b')
  assert.equal(cancels, 1)
})

test('text prompt strips control bytes from a prefilled value', () => {
  const submitted: string[] = []
  const modal = new TextPromptModal({
    title: 'Rename',
    hint: 'enter save · esc cancel',
    value: 'A\nB\u001b[2JC',
    i18n,
    theme,
    onSubmit: (value) => {
      submitted.push(value)
    },
    onCancel: () => {},
  })
  const text = stripTerminalSequences(modal.render(80).join('\n'))
  assert.doesNotMatch(text, /\u001b\[2J/u)
  modal.handleInput('!')
  modal.handleInput('\r')
  assert.deepEqual(submitted, ['A BC!'])
})

test('text prompt input row, hint and colourless output follow the style rules', () => {
  const modal = new TextPromptModal({
    title: i18n.t('modal.prompt.renameWorkspace.title'),
    hint: i18n.t('modal.prompt.renameWorkspace.hint'),
    placeholder: 'Type a title',
    i18n,
    theme,
    onSubmit: () => {},
    onCancel: () => {},
  })
  const rows = modal.render(80)
  const inputRow = rows.find((line) => stripTerminalSequences(line).trimStart().startsWith('> ')) ?? ''
  assert.ok(inputRow.startsWith(` ${theme.muted('> ')}`), 'prompt is muted')
  assert.ok(
    inputRow.includes(theme.muted('T')) && inputRow.includes(theme.muted('ype a title')),
    'placeholder is muted',
  )
  assert.ok(inputRow.startsWith(` ${theme.muted('> ')}${theme.text('x').split('x')[0]}`), 'row content uses theme.text')
  assert.ok(
    rows.join('\n').includes(theme.muted('Type the display title · enter save · esc cancel')),
    'hint is muted and uses lowercase keys',
  )

  for (const char of 'Old title') modal.handleInput(char)
  const typedRows = modal.render(80)
  const typedRow = typedRows.find((line) => stripTerminalSequences(line).trimStart().startsWith('> ')) ?? ''
  assert.match(stripTerminalSequences(typedRow), /^ > Old title\s*$/u)
  assert.ok(typedRow.startsWith(` ${theme.muted('> ')}${theme.text('x').split('x')[0]}`))
  assert.ok(typedRow.includes(theme.text('Old title')) || stripTerminalSequences(typedRow).includes('Old title'))

  const plainModal = new TextPromptModal({
    title: 'Rename',
    hint: i18n.t('modal.prompt.renameWorkspace.hint'),
    placeholder: 'Type a title',
    i18n,
    theme: createTheme('256color', false),
    onSubmit: () => {},
    onCancel: () => {},
  })
  plainModal.focused = false
  for (const width of [20, 80, 120]) {
    for (const line of plainModal.render(width)) {
      assert.equal(line.includes('\u001b'), false, `text prompt colourless at ${width}`)
      assert.ok(visibleWidth(line) <= width, `text prompt width ${width}: ${visibleWidth(line)}`)
    }
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `text prompt width ${width}: ${visibleWidth(line)}`)
    }
  }
})

test('text prompt stays inside 80/120 columns and the dock row budget', () => {
  const modal = new TextPromptModal({
    title: i18n.t('modal.prompt.newWorkspace.title'),
    hint: i18n.t('modal.prompt.newWorkspace.hint'),
    value: `/home/me/${'y'.repeat(120)}`,
    i18n,
    theme,
    maxRows: () => 10,
    onSubmit: () => {},
    onCancel: () => {},
  })
  for (const width of [80, 120]) {
    const lines = modal.render(width)
    for (const line of lines) {
      assert.ok(
        visibleWidth(stripTerminalSequences(line)) <= width,
        `line exceeds ${width}: ${stripTerminalSequences(line)}`,
      )
    }
    assert.ok(lines.length <= 10, `modal fits the budget: ${lines.length}`)
  }
})

test('modalRows puts the aside beside the title behind a vertical rule', async () => {
  const { modalRows } = await import('../src/ui/modal.js')
  const aside = `${theme.selected(' workspace ')} ${theme.muted(' jobs ')}`
  const wide = modalRows('Background', ['body'], 40, theme, aside)
  const wideTitle = stripTerminalSequences(wide[1] ?? '')
  assert.match(wideTitle, /^ Background │ workspace\s+jobs\s*$/u)
  assert.ok(wideTitle.startsWith(' Background │ '), 'no large gap before the aside')
  assert.doesNotMatch(wideTitle, / {3,}│/u)

  const narrow = modalRows('Background', [], 20, theme, aside)
  const narrowTitle = stripTerminalSequences(narrow[1] ?? '')
  assert.match(narrowTitle, /^ Background │/u)
  assert.match(narrowTitle, /…/u, 'the aside is clipped, not the title')
  assert.ok(visibleWidth(narrow[1] ?? '') <= 20)

  const tiny = modalRows('Background', [], 12, theme, aside)
  assert.match(stripTerminalSequences(tiny[1] ?? ''), /^ Background$/u)
  assert.doesNotMatch(stripTerminalSequences(tiny[1] ?? ''), /│/u)
  assert.equal(visibleWidth(tiny[1] ?? ''), 11)
})
