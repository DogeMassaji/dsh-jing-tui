import assert from 'node:assert/strict'
import test from 'node:test'
import { CURSOR_MARKER, stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { MultiSelectModal } from '../src/ui/multi-select-modal.js'
import { SecretPromptModal } from '../src/ui/secret-prompt-modal.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plainTheme = createTheme('256color', false)

function secretModal(overrides: Partial<ConstructorParameters<typeof SecretPromptModal>[0]> = {}) {
  const submitted: string[] = []
  let cancelled = 0
  const modal = new SecretPromptModal({
    title: 'API key',
    hint: 'Paste the key; it stays masked.',
    placeholder: 'Paste key',
    i18n,
    theme,
    onSubmit: (value) => submitted.push(value),
    onCancel: () => {
      cancelled += 1
    },
    ...overrides,
  })
  return { modal, submitted, cancelled: () => cancelled }
}

test('secret prompt masks every character, trims on submit and never echoes the value', () => {
  const { modal, submitted } = secretModal()
  modal.focused = true
  assert.match(stripTerminalSequences(modal.render(80).join('\n')), /Paste key/u)
  const secret = 'sk-XYZ987654321'
  for (const char of secret) modal.handleInput(char)
  const rendered = modal.render(80).join('\n')
  assert.equal(rendered.includes(secret), false)
  assert.equal(rendered.includes('XYZ'), false)
  assert.match(stripTerminalSequences(rendered), new RegExp(`•{${secret.length}}`, 'u'))
  modal.handleInput(' ')
  modal.handleInput('\r')
  assert.deepEqual(submitted, [secret])
  for (const line of modal.render(80)) assert.ok(visibleWidth(line) <= 80)
})

test('secret prompt edits locally and supports bracketed paste and cancellation', () => {
  const first = secretModal()
  first.modal.handleInput('\u001b[200~sk-paste')
  first.modal.handleInput('d-key\u001b[201~')
  first.modal.handleInput('\r')
  assert.deepEqual(first.submitted, ['sk-pasted-key'])

  const second = secretModal()
  second.modal.handleInput('abcdef')
  second.modal.handleInput('\u001b[D\u001b[D')
  second.modal.handleInput('\u001b[3~') // delete e
  second.modal.handleInput('\u007f') // backspace removes d
  second.modal.handleInput('\u0001') // home
  second.modal.handleInput('\u0005') // end
  second.modal.handleInput('\u0015') // ctrl+u clears
  second.modal.handleInput('')
  second.modal.handleInput('\r')
  assert.deepEqual(second.submitted, [])

  const third = secretModal()
  third.modal.handleInput('\u001b[200~alpha\tbeta\u001b[201~')
  third.modal.handleInput('\r')
  // The modal preserves pasted control characters; validation rejects them.
  assert.deepEqual(third.submitted, ['alpha\tbeta'])
  third.modal.handleInput('\u001b')
  assert.equal(third.cancelled(), 1)
})

test('secret prompt fits 80/120 widths, hints budgets and disables ANSI with colors off', () => {
  const narrow = secretModal({
    title: 'A very long secret title that must be truncated safely',
    hint: 'This hint is long enough to wrap onto more than two lines and should be capped by the modal budget.',
  })
  narrow.modal.handleInput('x'.repeat(200))
  for (const width of [80, 120]) {
    for (const line of narrow.modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `line exceeds ${width}`)
    }
  }
  const budgeted = secretModal({
    hint: 'first line\nsecond line\nthird line',
    maxRows: () => 6,
  })
  assert.ok(budgeted.modal.render(80).length <= 6)

  const plain = secretModal({ theme: plainTheme })
  plain.modal.focused = false
  plain.modal.handleInput('sk-secret-value')
  for (const line of plain.modal.render(80)) {
    assert.equal(line.includes('\u001b'), false, 'no ANSI when colors are disabled')
  }
})

test('secret prompt styles the prompt/placeholder muted, mask text, and keeps cursor markers without selected', () => {
  const { modal } = secretModal()
  modal.focused = true
  const emptyRows = modal.render(80)
  const inputRow = emptyRows.find((line) => stripTerminalSequences(line).trimStart().startsWith('> ')) ?? ''
  assert.ok(inputRow.startsWith(` ${theme.muted('> ')}`), 'secret prompt is muted')
  assert.ok(inputRow.includes(theme.muted('Paste key')), 'placeholder is muted')
  assert.equal(inputRow.includes('\u001b[1m'), false)

  modal.handleInput('sk-XYZ')
  const typedRows = modal.render(80)
  const maskRow = typedRows.find((line) => stripTerminalSequences(line).includes('•')) ?? ''
  assert.ok(maskRow.startsWith(` ${theme.muted('> ')}${theme.text('•')}`), 'mask glyphs use normal text')
  assert.equal(maskRow.includes('sk-XYZ'), false, 'the secret value is never echoed')
  assert.ok(maskRow.includes(theme.text('•')))
  assert.ok(maskRow.includes(CURSOR_MARKER), 'hardware cursor marker is preserved')
  assert.ok(maskRow.includes(theme.text(' ')), 'trailing cursor space uses normal text')
  assert.equal(maskRow.includes(theme.selected('•')), false, 'masked characters never use selected')
  assert.equal(maskRow.includes(theme.selected(' ')), false, 'cursor space never uses selected')
  assert.equal(maskRow.includes('\u001b[38;5;111m'), false, 'mask row has no accent span')
  assert.equal(maskRow.includes('\u001b[1m'), false, 'mask row is not bold')
  assert.ok(visibleWidth(maskRow) <= 80)

  modal.handleInput('\u001b[D')
  const movedRow = modal.render(80).find((line) => stripTerminalSequences(line).includes('•')) ?? ''
  assert.ok(movedRow.includes(CURSOR_MARKER), 'moving the cursor keeps its marker')
  assert.equal(movedRow.includes(theme.selected('•')), false)
  for (const width of [20, 80, 120]) {
    for (const line of modal.render(width)) assert.ok(visibleWidth(line) <= width, `secret width ${width}`)
  }
})

function multiModal(overrides: Partial<ConstructorParameters<typeof MultiSelectModal>[0]> = {}) {
  const confirmed: Array<readonly string[]> = []
  let cancelled = 0
  const modal = new MultiSelectModal({
    title: 'Select models',
    hint: 'space toggle · enter confirm · esc cancel',
    items: [
      { id: 'a', label: 'Model A', description: 'first' },
      { id: 'b', label: 'Model B' },
      { id: 'c', label: 'Model C', description: 'third' },
    ],
    selected: ['a'],
    i18n,
    theme,
    onConfirm: (ids) => confirmed.push(ids),
    onCancel: () => {
      cancelled += 1
    },
    ...overrides,
  })
  return { modal, confirmed, cancelled: () => cancelled }
}

test('multi-select search row, row roles, selected span, pager and hints follow the style rules', () => {
  const { modal } = multiModal()
  const rows = modal.render(80)
  const searchRow = rows.find((line) => stripTerminalSequences(line).startsWith(' > ')) ?? ''
  assert.ok(searchRow.startsWith(` ${theme.muted('> ')}`), 'search prompt is muted')
  assert.ok(searchRow.includes(theme.muted('Search choices')), 'placeholder is muted')

  const selectedRow = rows.find((line) => stripTerminalSequences(line).includes('[x] Model A')) ?? ''
  const selectedPlain = stripTerminalSequences(selectedRow).slice(1)
  assert.ok(selectedRow.includes(theme.selected(selectedPlain)), 'selected row is one selected span')
  assert.match(selectedPlain, /^❯ \[x\] Model A — first$/u)
  assert.equal(selectedRow.includes('\u001b[7m'), false)
  assert.equal(selectedRow.includes('\u001b[48;'), false)

  const unselectedRow = rows.find((line) => stripTerminalSequences(line).includes('Model C')) ?? ''
  assert.ok(unselectedRow.includes(theme.muted('[ ] ')), 'checkbox is muted')
  assert.ok(unselectedRow.includes(theme.text('Model C')), 'label uses normal text')
  assert.ok(unselectedRow.includes(theme.muted(' — third')), 'description uses muted text')
  assert.equal(unselectedRow.includes('\u001b[1m'), false)
  assert.ok(rows.join('\n').includes(theme.muted('space toggle · enter confirm · esc cancel')))

  modal.handleInput('model')
  const typedRows = modal.render(80)
  const typedSearch = typedRows.find((line) => stripTerminalSequences(line).startsWith(' > ')) ?? ''
  assert.match(stripTerminalSequences(typedSearch), /^ > model$/u)
  assert.ok(typedSearch.startsWith(` ${theme.muted('> ')}${theme.text('x').split('x')[0]}`))

  const many = multiModal({
    items: Array.from({ length: 20 }, (_, index) => ({ id: `m${index}`, label: `Model ${index}` })),
    maxVisible: 4,
    selected: [],
  })
  for (let step = 0; step < 10; step += 1) many.modal.handleInput('\u001b[B')
  const pagerRows = many.modal.render(80)
  const pagerPlain = pagerRows.map((line) => stripTerminalSequences(line)).join('\n')
  assert.match(pagerPlain, /\(11\/20\)/u)
  const pagerRow = pagerRows.find((line) => stripTerminalSequences(line).includes('(11/20)')) ?? ''
  assert.ok(pagerRow.includes(theme.muted('  (11/20)')), 'pager row is muted')

  const plainModal = multiModal({ theme: plainTheme }).modal
  for (const width of [20, 80, 120]) {
    for (const line of plainModal.render(width)) {
      assert.equal(line.includes('\u001b'), false, `multi-select colourless at ${width}`)
      assert.ok(visibleWidth(line) <= width, `multi-select width ${width}: ${visibleWidth(line)}`)
    }
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `multi-select width ${width}: ${visibleWidth(line)}`)
    }
  }
})

test('multi-select toggles with Space, confirms in item order and cancels', () => {
  const { modal, confirmed, cancelled } = multiModal()
  const text = (): string => stripTerminalSequences(modal.render(80).join('\n'))
  assert.match(text(), /❯ \[x\] Model A — first/u)
  assert.match(text(), /  \[ \] Model B/u)
  modal.handleInput(' ')
  assert.match(text(), /❯ \[ \] Model A/u)
  modal.handleInput('\u001b[B')
  modal.handleInput(' ')
  modal.handleInput('\u001b[B')
  modal.handleInput(' ')
  assert.match(text(), /❯ \[x\] Model C/u)
  modal.handleInput('\r')
  assert.deepEqual(confirmed, [['b', 'c']])
  modal.handleInput('\u001b')
  assert.equal(cancelled(), 1)
})

test('multi-select filters with typing, backspace and paste, shows empty state and keeps hidden selections', () => {
  const { modal, confirmed } = multiModal({ selected: ['c'] })
  const text = (): string => stripTerminalSequences(modal.render(80).join('\n'))
  modal.handleInput('mo')
  assert.match(text(), /Model A/u)
  assert.match(text(), /Model B/u)
  modal.handleInput('del c')
  assert.match(text(), /Model C/u)
  assert.doesNotMatch(text(), /Model A/u)
  modal.handleInput('\r')
  assert.deepEqual(confirmed, [['c']])

  const pasted = multiModal()
  pasted.modal.handleInput('\u001b[200~model b\u001b[201~')
  assert.match(stripTerminalSequences(pasted.modal.render(80).join('\n')), /Model B/u)
  pasted.modal.handleInput('\u0015')
  pasted.modal.handleInput('zzz')
  assert.match(stripTerminalSequences(pasted.modal.render(80).join('\n')), /No matching choices/iu)

  const empty = multiModal({ items: [], emptyText: 'Nothing here' })
  assert.match(stripTerminalSequences(empty.modal.render(80).join('\n')), /Nothing here/u)
})

test('multi-select windows long lists, respects row budgets and stays within 80/120 columns', () => {
  const items = Array.from({ length: 20 }, (_, index) => ({ id: `m${index}`, label: `Model ${index}` }))
  const { modal } = multiModal({ items, maxVisible: 4, selected: [] })
  const text = (): string => stripTerminalSequences(modal.render(80).join('\n'))
  assert.match(text(), /Model 0/u)
  assert.doesNotMatch(text(), /Model 10/u)
  for (let step = 0; step < 10; step += 1) modal.handleInput('\u001b[B')
  assert.match(text(), /Model 10/u)
  assert.match(text(), /\(11\/20\)/u)
  modal.handleInput('\u001b[6~')
  assert.match(text(), /Model 14/u)
  modal.handleInput('\u001b[5~')
  assert.match(text(), /Model 10/u)

  const budgeted = multiModal({
    items,
    maxRows: () => 9,
    hint: 'one\ntwo\nthree\nfour\nfive\nsix',
  })
  assert.ok(budgeted.modal.render(80).length <= 9)
  for (const width of [80, 120]) {
    for (const line of modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `line exceeds ${width}`)
    }
  }
})

test('multi-select emits no ANSI when colors are off', () => {
  const { modal } = multiModal({ theme: plainTheme })
  modal.handleInput('model')
  for (const line of modal.render(80)) {
    assert.equal(line.includes('\u001b'), false)
  }
})
