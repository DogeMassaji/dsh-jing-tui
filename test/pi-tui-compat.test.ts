import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CURSOR_MARKER,
  Editor,
  renderFakeCursor,
  stripTerminalSequences,
  type TUI,
  TuiAltScreen,
} from '@earendil-works/pi-tui'
import { sanitizeLine } from '../src/core/text/sanitize.js'
import { sanitizeExternalText, sanitizeModalLine } from '../src/ui/modal-primitives.js'
import {
  type CompatAutocompleteList,
  installAltScreenOverlayBadges,
  installEditorCompat,
  sanitizePreservingCursorMarkers,
  stripFakeCursorMarkers,
  stripFakeCursorMarkersFromLines,
  tapRender,
} from '../src/ui/runtime/pi-tui-compat.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeTerminal } from './fake-terminal.js'

const theme = createTheme('256color')

function fakeTui(): TUI {
  return {
    requestRender: () => {},
    terminal: { columns: 80, rows: 24 },
    setFocus: () => {},
  } as unknown as TUI
}

function createEditor(): Editor {
  return new Editor(fakeTui(), theme.editor, { paddingX: 1, autocompleteMaxVisible: 8 })
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await tick()
  }
}

test('fake cursor stripping removes APC wrappers and keeps the public cursor marker', () => {
  const line = `${CURSOR_MARKER}${renderFakeCursor('x')}tail`
  assert.equal(stripFakeCursorMarkers(line), `${CURSOR_MARKER}xtail`)
  assert.deepEqual(stripFakeCursorMarkersFromLines([line, 'plain']), [`${CURSOR_MARKER}xtail`, 'plain'])
})

test('real pi-tui Editor keeps cursor markers while focused and loses fake cursors when stripped', () => {
  const editor = createEditor()
  const diagnostics: string[] = []
  installEditorCompat(editor, { onDiagnostic: (message) => diagnostics.push(message) })
  editor.setText('draft')

  editor.focused = true
  const focused = editor.render(40).join('\n')
  assert.ok(focused.includes(CURSOR_MARKER), 'focused render emits the public hardware cursor marker')
  assert.ok(focused.includes(renderFakeCursor(' ')), 'focused render keeps the fake cursor wrapper')

  editor.focused = false
  const rawBlurred = editor.render(40).join('\n')
  assert.equal(rawBlurred.includes(CURSOR_MARKER), false)
  const blurred = stripFakeCursorMarkersFromLines(editor.render(40)).join('\n')
  assert.equal(blurred.includes('\x1b_pi:fc\x07'), false)
  assert.equal(blurred.includes('\x1b_pi:/fc\x07'), false)
  assert.match(stripTerminalSequences(blurred), /draft/u)
  assert.deepEqual(diagnostics, [])
})

test('real pi-tui Editor autocomplete wrapper applies list render transforms', async () => {
  const editor = createEditor()
  const diagnostics: string[] = []
  const prefixes: string[] = []
  installEditorCompat(editor, {
    onAutocompleteList: (list, prefix) => {
      prefixes.push(prefix)
      const render = list.render.bind(list)
      list.render = (width: number) => render(width).map((line) => line.replace('→', '❯'))
    },
    onDiagnostic: (message) => diagnostics.push(message),
  })
  editor.setAutocompleteProvider({
    getSuggestions: async () => ({
      prefix: '/',
      items: [{ value: 'model', label: '/model', description: 'Choose the model' }],
    }),
    applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
  })

  editor.handleInput('/')
  await waitFor(() => editor.isShowingAutocomplete())
  const lines = editor.render(80).map((line) => stripTerminalSequences(line))
  assert.deepEqual(prefixes, ['/'])
  const row = lines.find((line) => line.includes('/model'))
  assert.ok(row !== undefined, 'the completion list is rendered')
  assert.match(row, /❯ \/model/u)
  assert.doesNotMatch(lines.join('\n'), /→/u)
  assert.deepEqual(diagnostics, [])
})

test('autocomplete compat wrapper passes prefixes and trigger handle through on synthetic targets', () => {
  let triggers = 0
  const list: CompatAutocompleteList = { render: () => ['→ row'] }
  const target = {
    focused: false,
    createAutocompleteList(prefix: string): CompatAutocompleteList {
      assert.equal(prefix, '@')
      return list
    },
    tryTriggerAutocomplete(): void {
      triggers += 1
    },
  }
  const seen: string[] = []
  const diagnostics: string[] = []
  const compat = installEditorCompat(target, {
    onAutocompleteList: (candidate, prefix) => {
      seen.push(prefix)
      assert.equal(candidate, list)
    },
    onDiagnostic: (message) => diagnostics.push(message),
  })
  const internals = target as unknown as {
    createAutocompleteList(prefix: string, items: readonly unknown[]): unknown
  }
  assert.equal(internals.createAutocompleteList('@', []), list)
  assert.deepEqual(list.render(80), ['❯ row'], 'the compat wrapper swaps the autocomplete pointer centrally')
  compat.triggerAutocomplete()
  compat.triggerAutocomplete()
  assert.deepEqual(seen, ['@'])
  assert.equal(triggers, 2)
  assert.deepEqual(diagnostics, [])
})

test('real pi-tui Editor focused mirror reports changes once and keeps rendering in sync', () => {
  const editor = createEditor()
  const changes: boolean[] = []
  const diagnostics: string[] = []
  installEditorCompat(editor, {
    onFocusChange: (focused) => changes.push(focused),
    onDiagnostic: (message) => diagnostics.push(message),
  })
  editor.setText('hello')

  assert.equal(editor.focused, false)
  editor.focused = true
  editor.focused = true
  assert.ok(editor.render(40).join('\n').includes(CURSOR_MARKER))
  editor.focused = false
  editor.focused = false
  assert.deepEqual(changes, [true, false])
  assert.deepEqual(diagnostics, [])
})

test('missing private editor capabilities degrade with one diagnostic each', () => {
  const target: { focused: boolean } = { focused: false }
  Object.defineProperty(target, 'focused', {
    value: false,
    writable: true,
    configurable: false,
    enumerable: true,
  })
  const diagnostics: string[] = []
  const changes: boolean[] = []
  const compat = installEditorCompat(target, {
    onFocusChange: (focused) => changes.push(focused),
    onDiagnostic: (message) => diagnostics.push(message),
  })

  assert.doesNotThrow(() => compat.triggerAutocomplete())
  assert.doesNotThrow(() => compat.triggerAutocomplete())
  target.focused = true
  assert.equal(target.focused, true)
  assert.deepEqual(changes, [])
  assert.equal(diagnostics.length, 3)
  assert.equal(diagnostics.filter((message) => message.includes('createAutocompleteList')).length, 1)
  assert.equal(diagnostics.filter((message) => message.includes('tryTriggerAutocomplete')).length, 1)
  assert.equal(diagnostics.filter((message) => message.includes('focused')).length, 1)
})

test('default diagnostic sink warns with the compat prefix', () => {
  const target = { focused: false }
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((value) => String(value)).join(' '))
  }
  try {
    installEditorCompat(target)
  } finally {
    console.warn = originalWarn
  }
  assert.ok(warnings.length > 0)
  assert.ok(warnings.every((line) => line.startsWith('[dsh-jing-tui] pi-tui compat:')))
})

test('modal cursor sanitization keeps trusted markers and cleans external text', () => {
  const hostile = '\u001b[2J\nspoof\u001b]0;title\u0007'
  const rendered = `${CURSOR_MARKER}> ${renderFakeCursor('h')}i${hostile}`
  const sanitized = sanitizeModalLine(rendered)
  assert.ok(sanitized.includes(CURSOR_MARKER), 'hardware/IME cursor marker survives')
  assert.ok(sanitized.includes('\x1b_pi:fc\x07'), 'fake cursor start marker survives')
  assert.ok(sanitized.includes('\x1b_pi:/fc\x07'), 'fake cursor end marker survives')
  assert.equal(sanitized.includes('\u001b[2J'), false)
  assert.equal(sanitized.includes('\u001b]0;'), false)
  assert.equal(sanitized.includes('\n'), false)
  assert.match(stripTerminalSequences(sanitized), /spoof/u)
  assert.equal(sanitizePreservingCursorMarkers(`a${CURSOR_MARKER}b`, sanitizeLine), `a${CURSOR_MARKER}b`)
})

test('tapRender observes real TuiAltScreen frames and detaches cleanly', () => {
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  tui.addChild({ render: () => ['hello'], invalidate: () => {} })
  const diagnostics: string[] = []
  let taps = 0
  let observed: TuiAltScreen | undefined
  const untap = tapRender(
    tui,
    (target) => {
      observed = target
      taps += 1
    },
    { onDiagnostic: (message) => diagnostics.push(message) },
  )
  tui.start()
  try {
    tui.renderNow(true)
    assert.ok(taps >= 1)
    assert.equal(observed, tui)
    const before = taps
    untap()
    tui.renderNow(true)
    assert.equal(taps, before)
    assert.deepEqual(diagnostics, [])
  } finally {
    tui.stop()
  }
})

test('tapRender degrades to a no-op with one diagnostic when the render hook is missing', () => {
  const target = {}
  const diagnostics: string[] = []
  let calls = 0
  const untap = tapRender(
    target,
    () => {
      calls += 1
    },
    { onDiagnostic: (message) => diagnostics.push(message) },
  )
  assert.equal(typeof untap, 'function')
  assert.doesNotThrow(() => untap())
  assert.doesNotThrow(() => untap())
  assert.equal(calls, 0)
  assert.equal(diagnostics.length, 1)
  assert.match(diagnostics[0] ?? '', /doRender/u)
})

test('compat preserves existing focus accessors instead of overwriting them', () => {
  let backing = false
  let sets = 0
  const target = {
    get focused() {
      return backing
    },
    set focused(value: boolean) {
      sets += 1
      backing = value
    },
  }
  const changes: boolean[] = []
  const diagnostics: string[] = []
  installEditorCompat(target, {
    onFocusChange: (value) => changes.push(value),
    onDiagnostic: (message) => diagnostics.push(message),
  })
  target.focused = true
  target.focused = true
  assert.equal(backing, true)
  assert.equal(sets, 2, 'the original setter still runs on every write')
  assert.deepEqual(changes, [true], 'focus changes are reported once per actual change')
  assert.deepEqual(
    diagnostics.filter((message) => message.includes('Editor.focused')),
    [],
  )
})

test('compat degrades when an accessor focus property lacks a setter', () => {
  const diagnostics: string[] = []
  const target = Object.defineProperty({} as { focused: boolean }, 'focused', {
    configurable: true,
    get: () => true,
  })
  const handle = installEditorCompat(target, { onDiagnostic: (message) => diagnostics.push(message) })
  assert.equal(handle.triggerAutocomplete instanceof Function, true)
  assert.ok(diagnostics.some((message) => message.includes('Editor.focused')))
})

test('autocomplete list hook failures degrade with one diagnostic instead of throwing', () => {
  const frozen = Object.freeze({ render: () => ['→ row'] }) as CompatAutocompleteList
  const target = {
    focused: false,
    createAutocompleteList(): CompatAutocompleteList {
      return frozen
    },
  }
  const diagnostics: string[] = []
  installEditorCompat(target, {
    onAutocompleteList: (list) => {
      list.render = () => ['❯ row']
    },
    onDiagnostic: (message) => diagnostics.push(message),
  })
  const internals = target as unknown as {
    createAutocompleteList(prefix: string, items: readonly unknown[]): unknown
  }
  assert.equal(internals.createAutocompleteList('@', []), frozen)
  assert.equal(internals.createAutocompleteList('@', []), frozen)
  const listDiagnostics = diagnostics.filter((message) => message.includes('Editor.autocompleteList'))
  assert.equal(listDiagnostics.length, 1)
  assert.match(listDiagnostics[0] ?? '', /autocomplete list hook failed/u)
})

test('forged markers in external fields are stripped before trusted rendered lines keep real markers', () => {
  const forged = '\u001b_pi:c\u0007forged\u001b_pi:fc\u0007x\u001b_pi:/fc\u0007'
  const external = sanitizeExternalText(forged)
  assert.equal(external.includes('\u001b'), false)
  assert.match(external, /forgedx/u)

  const trusted = `${CURSOR_MARKER}> ${renderFakeCursor('h')}i`
  const mixed = `${trusted}${sanitizeExternalText(forged)}`
  const sanitized = sanitizeModalLine(mixed)
  assert.equal(sanitized.split(CURSOR_MARKER).length - 1, 1, 'only the real hardware marker survives')
  assert.equal(sanitized.split('\x1b_pi:fc\x07').length - 1, 1, 'only the real fake-cursor start survives')
  assert.equal(sanitized.split('\x1b_pi:/fc\x07').length - 1, 1, 'only the real fake-cursor end survives')
  assert.equal(sanitized, `${trusted}forgedx`)
})

test('overlay badges composite only their columns and detach cleanly', () => {
  const terminal = new FakeTerminal()
  terminal.columns = 20
  terminal.rows = 4
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  tui.addChild({ render: () => ['0123456789abcdefghij', 'second'], invalidate() {} })
  const diagnostics: string[] = []
  const detach = installAltScreenOverlayBadges(tui, () => [{ row: 0, col: 5, text: '\u001b[7mXX\u001b[27m' }], {
    onDiagnostic: (message) => diagnostics.push(message),
  })
  tui.start()
  try {
    tui.renderNow(true)
    assert.equal(stripTerminalSequences(tui.getScreenLines()[0] ?? ''), '01234XX789abcdefghij')
    detach()
    tui.renderNow(true)
    assert.equal(stripTerminalSequences(tui.getScreenLines()[0] ?? ''), '0123456789abcdefghij')
    assert.deepEqual(diagnostics, [])
  } finally {
    tui.stop()
  }
})

test('overlay badges degrade to a no-op with one diagnostic when the compositor is missing', () => {
  const diagnostics: string[] = []
  const detach = installAltScreenOverlayBadges({}, () => [], {
    onDiagnostic: (message) => diagnostics.push(message),
  })
  assert.equal(typeof detach, 'function')
  assert.doesNotThrow(() => detach())
  assert.equal(diagnostics.length, 1)
  assert.match(diagnostics[0] ?? '', /compositeFlashes/u)
})
