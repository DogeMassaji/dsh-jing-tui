import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, type TUI, visibleWidth } from '@earendil-works/pi-tui'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { applyArgumentHint, EditorPane } from '../src/ui/editor-pane.js'
import { swapAutocompletePointer } from '../src/ui/runtime/pi-tui-compat.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

function fakeTui(): TUI {
  return {
    requestRender: () => {},
    terminal: { columns: 80, rows: 24 },
    setFocus: () => {},
  } as unknown as TUI
}

function pane(commands: Array<{ name: string; description: string; inputHint?: string }>): EditorPane {
  return new EditorPane({
    tui: fakeTui(),
    i18n,
    theme,
    commands: () => commands,
    onSubmit: async () => {},
  })
}

function rendered(editor: EditorPane, width = 80): string[] {
  return editor.editor.render(width).map((line) => stripTerminalSequences(line))
}

test('applyArgumentHint borrows trailing padding and keeps the row width', () => {
  const row = ` /rename ${' '.repeat(71)}`
  const lines = applyArgumentHint(['top', row, 'bottom'], '<new title>')
  assert.equal(lines.length, 3)
  assert.equal(visibleWidth(lines[1] ?? ''), 80)
  assert.match(lines[1] ?? '', / \/rename <new title> +$/)
  assert.equal(lines[0], 'top')
  assert.equal(lines[2], 'bottom')
})

test('applyArgumentHint leaves a full or short row untouched', () => {
  const full = 'x'.repeat(80)
  assert.deepEqual(applyArgumentHint(['top', full, 'bottom'], 'hint'), ['top', full, 'bottom'])
  const barelyAnyRoom = `text ${' '.repeat(0)}`
  assert.deepEqual(applyArgumentHint(['top', barelyAnyRoom, 'bottom'], 'hint'), ['top', barelyAnyRoom, 'bottom'])
  assert.deepEqual(applyArgumentHint([], 'hint'), [])
})

test('the editor shows a command hint only for a complete name with empty arguments', () => {
  const editor = pane([
    { name: 'rename', description: 'Rename', inputHint: '<new title>' },
    { name: 'help', description: 'Help' },
  ])

  editor.setText('/rename ')
  assert.equal(editor.resolveArgumentHint(), '<new title>')
  const hinted = rendered(editor)
  assert.match(hinted.join('\n'), /<new title>/)
  for (const line of hinted) assert.ok(visibleWidth(line) <= 80)

  editor.setText('/rename New title')
  assert.equal(editor.resolveArgumentHint(), undefined)
  assert.doesNotMatch(rendered(editor).join('\n'), /<new title>/)

  editor.setText('/he')
  assert.equal(editor.resolveArgumentHint(), undefined)
  editor.setText('/help ')
  assert.equal(editor.resolveArgumentHint(), undefined, 'a command without an input hint stays bare')

  editor.setText('hello')
  assert.equal(editor.resolveArgumentHint(), undefined)
  editor.setText('/unknown ')
  assert.equal(editor.resolveArgumentHint(), undefined)
  editor.setText('/rename\nmore')
  assert.equal(editor.resolveArgumentHint(), undefined, 'multi-line input never shows a hint')
})

test('the hint accepts tabs and repeated spaces after a complete command name', () => {
  const editor = pane([{ name: 'rename', description: 'Rename', inputHint: '<new title>' }])
  for (const text of ['/rename\t', '/rename  ', '/rename \t ']) {
    editor.setText(text)
    assert.equal(editor.resolveArgumentHint(), '<new title>', JSON.stringify(text))
    assert.match(rendered(editor).join('\n'), /<new title>/)
  }
  // The hint is text-based: moving the cursor inside the trailing spaces keeps it.
  editor.setText('/rename ')
  editor.editor.handleInput('\u001b[D')
  assert.equal(editor.resolveArgumentHint(), '<new title>')
})

test('a hostile hint from a remote command is sanitized before rendering', () => {
  const editor = pane([{ name: 'goal', description: 'Goal', inputHint: '<objective>\u001b[2J\nspoof' }])
  editor.setText('/goal ')
  const lines = editor.editor.render(80)
  for (const line of lines) {
    assert.doesNotMatch(line, /\n|\r/)
    assert.doesNotMatch(line, /\u001b\[2J/)
    assert.ok(visibleWidth(line) <= 80)
  }
  assert.match(stripTerminalSequences(lines.join('\n')), /<objective>/)
})

test('hint rendering adds no ANSI when colors are off', () => {
  const plainTheme = createTheme('256color', false)
  const editor = new EditorPane({
    tui: fakeTui(),
    i18n,
    theme: plainTheme,
    commands: () => [{ name: 'rename', description: 'Rename', inputHint: '<new title>' }],
    onSubmit: async () => {},
  })
  editor.setText('/rename ')
  for (const line of editor.editor.render(80)) assert.equal(line.includes('\u001b'), false)
})

test('autocomplete rows use the dock pointer glyph', async () => {
  const selected = '\u001b[38;5;111m→ /model\u001b[39m'
  assert.equal(swapAutocompletePointer(selected), '\u001b[38;5;111m❯ /model\u001b[39m')
  assert.equal(swapAutocompletePointer('  /resume'), '  /resume')
  assert.equal(swapAutocompletePointer('text with → arrow'), 'text with → arrow')

  const editor = new EditorPane({
    tui: fakeTui(),
    i18n,
    theme,
    commands: () => [{ name: 'model', description: 'Choose the model' }],
    onSubmit: async () => {},
  })
  editor.editor.handleInput('/')
  await new Promise((resolve) => setTimeout(resolve, 120))
  const rawLines = editor.editor.render(80)
  const rawRow = rawLines.find((line) => stripTerminalSequences(line).includes('/model'))
  assert.ok(rawRow !== undefined, 'the completion list is rendered')
  const plainRow = stripTerminalSequences(rawRow).trim()
  assert.match(plainRow, /^❯ \/model +Choose the model$/u)
  assert.ok(
    rawRow.includes(theme.selected(plainRow)),
    'the selected completion row makes the pointer, command, and description one selected span',
  )
  assert.equal(rawRow.includes('\u001b[7m'), false, 'completion selection is not reverse video')
  assert.equal(rawRow.includes('\u001b[48;'), false, 'completion selection has no background')
  const lines = rawLines.map((line) => stripTerminalSequences(line))
  const row = lines.find((line) => line.includes('/model'))
  assert.ok(row !== undefined, 'the completion list is rendered')
  assert.match(row, /^ ❯ \/model/)
  assert.doesNotMatch(lines.join('\n'), /→/u)
})

test('insertText sanitizes external text while keeping logical newlines and normal input intact', () => {
  const editor = pane([])
  editor.insertText('first\u001b[2Jline\nsecond\u001b]0;title\u0007line\tend\u009b31m')
  assert.equal(editor.text, 'firstline\nsecondline   end')
  editor.setText('internal\nnewline')
  assert.equal(editor.text, 'internal\nnewline')
  editor.setText('')
  editor.editor.handleInput('o')
  editor.editor.handleInput('k')
  assert.equal(editor.text, 'ok')
})

test('editor input rows use theme.text while the argument hint stays muted and cursor markers survive', () => {
  const editor = pane([{ name: 'rename', description: 'Rename', inputHint: '<new title>' }])
  editor.editor.focused = true
  editor.setText('hello')
  const plainLine = editor.editor.render(80)[1] ?? ''
  const textStart = theme.text('x').slice(0, theme.text('x').indexOf('x'))
  assert.ok(plainLine.startsWith(textStart), 'input row starts with the text colour')
  assert.match(stripTerminalSequences(plainLine), /hello/u)
  assert.equal(plainLine.includes('\u001b[7m'), false)
  assert.equal(plainLine.includes('\u001b[48;'), false)

  editor.setText('/rename ')
  const hintedLine = editor.editor.render(80)[1] ?? ''
  assert.ok(hintedLine.startsWith(textStart), 'hinted input row still uses the text colour')
  assert.ok(hintedLine.includes(theme.muted('<new title>')), 'the argument hint is painted muted')
  assert.match(stripTerminalSequences(hintedLine), /\/rename\s+<new title>/u)
  assert.equal(hintedLine.includes('\u001b[7m'), false)
  assert.equal(hintedLine.includes('\u001b[48;'), false)
})

test('blurred editor rows drop fake cursor markers but keep the text colour when focused', () => {
  const editor = pane([{ name: 'rename', description: 'Rename', inputHint: '<new title>' }])
  editor.editor.focused = false
  editor.setText('/rename ')
  const lines = editor.editor.render(80)
  assert.equal(lines.join('\n').includes('\x1b_pi:fc\x07'), false)
  assert.equal(lines.join('\n').includes('\u001b[38;5;153m'), true)
  for (const line of lines) assert.ok(visibleWidth(line) <= 80)
})
