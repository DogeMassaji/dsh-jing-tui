import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { HELP_SECTIONS, HelpModal } from '../src/ui/help-modal.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

function contentRows(): number {
  return HELP_SECTIONS.reduce(
    (total, section, index) => total + 1 + section.rows.length + (index === HELP_SECTIONS.length - 1 ? 0 : 1),
    0,
  )
}

function make(options: { maxRows?: () => number; onCancel?: () => void } = {}): HelpModal {
  return new HelpModal({
    i18n,
    theme,
    ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
    onCancel: options.onCancel ?? (() => {}),
  })
}

function plain(modal: HelpModal, width = 80): string {
  return stripTerminalSequences(modal.render(width).join('\n'))
}

test('help lists every keyboard shortcut in named sections and only shortcuts', () => {
  const modal = make()
  const text = plain(modal)
  assert.match(text, /Keyboard shortcuts/u)
  assert.match(text, /Global & editor/u)
  assert.match(text, /Completion/u)
  assert.match(text, /Pending images/u)
  assert.match(text, /Dialogs/u)
  assert.match(text, /Text inputs/u)
  assert.match(text, /Session views/u)
  assert.match(text, /Background view/u)
  assert.match(text, /Approval & questions/u)
  assert.match(text, /Send message/u)
  assert.match(text, /Leave custom answer \/ cancel/u)

  const keys = new Set(HELP_SECTIONS.flatMap((section) => section.rows.map((row) => row.keys)))
  const expected = [
    'alt+a',
    'alt+d',
    'alt+h',
    'alt+n',
    'backspace',
    'backspace / delete',
    'ctrl+a',
    'ctrl+a / ctrl+e',
    'ctrl+c',
    'ctrl+d',
    'ctrl+e',
    'ctrl+end',
    'ctrl+j / shift+enter',
    'ctrl+k',
    'ctrl+l',
    'ctrl+n',
    'ctrl+o',
    'ctrl+p',
    'ctrl+q',
    'ctrl+r',
    'ctrl+t',
    'ctrl+u',
    'ctrl+v',
    'ctrl+x',
    'ctrl+z',
    'enter',
    'esc',
    'esc / ctrl+c',
    'home / end',
    'k',
    'o',
    'pgup / pgdn',
    'shift+enter',
    'shift+tab',
    'shift+tab / esc',
    'space',
    'tab / enter',
    'tab / shift+tab',
    '↑ / ↓',
    '← / →',
  ]
  assert.deepEqual([...keys].sort(), expected.sort())
  assert.equal(keys.has('d / delete'), false, 'the old resume removal keys are gone from the shortcut set')

  const sessionSection = HELP_SECTIONS.find((section) => section.titleKey === 'modal.help.section.session')
  assert.ok(sessionSection !== undefined)
  const resumeRemove = sessionSection.rows.find((row) => row.descriptionKey === 'modal.help.item.resumeRemove')
  assert.equal(resumeRemove?.keys, 'ctrl+d', 'Session views lists ctrl+d for removing a resume entry')

  const ctrlQ = HELP_SECTIONS.flatMap((section) => section.rows).find((row) => row.keys === 'ctrl+q')
  assert.ok(ctrlQ !== undefined, 'the help sections keep the ctrl+q row')
  assert.equal(i18n.t(ctrlQ.descriptionKey), 'Exit idle session (subagent: back to parent)')
  assert.match(text, /ctrl\+q\s+Exit idle session \(subagent: back to parent\)/u)

  const backgroundSection = HELP_SECTIONS.find((section) => section.titleKey === 'modal.help.section.background')
  assert.ok(backgroundSection !== undefined)
  const expandAll = backgroundSection.rows.find((row) => row.keys === 'ctrl+a')
  assert.ok(expandAll !== undefined, 'Background lists ctrl+a for expanding or collapsing workspace sessions')
  assert.match(i18n.t(expandAll.descriptionKey), /workspace/i)
  assert.match(i18n.t(expandAll.descriptionKey), /all|every/iu)

  // No commands, skills or mouse actions are listed for now.
  assert.doesNotMatch(text, /\/new\b|\/model\b|\/bg\b|\/fork\b/u)
  assert.doesNotMatch(text, /skill|mouse/iu)
  assert.doesNotMatch(text, /modal\.help\./u)

  for (const section of HELP_SECTIONS) {
    assert.ok(i18n.has(section.titleKey), `${section.titleKey} must exist`)
    for (const row of section.rows) {
      assert.ok(i18n.has(row.descriptionKey), `${row.descriptionKey} must exist`)
      assert.ok(i18n.t(row.descriptionKey) !== '', `${row.descriptionKey} must not be empty`)
    }
  }
})

test('help lists the background fullscreen shortcut and esc covers pending cancellation and interrupting', () => {
  const background = HELP_SECTIONS.find((section) => section.titleKey === 'modal.help.section.background')
  assert.ok(background !== undefined)
  const fullscreen = background.rows.find((row) => row.keys === 'ctrl+z')
  assert.ok(fullscreen !== undefined, 'Background lists ctrl+z for the fullscreen toggle')
  const fullscreenText = i18n.t(fullscreen.descriptionKey)
  assert.match(fullscreenText, /fullscreen|full-screen|full screen|maximize/iu)
  assert.match(fullscreenText, /modal|dock|background|view/iu)

  const global = HELP_SECTIONS.find((section) => section.titleKey === 'modal.help.section.global')
  assert.ok(global !== undefined)
  assert.equal(
    global.rows.some((row) => row.keys === 'ctrl+z'),
    false,
    'Global & editor no longer lists ctrl+z for undo pending',
  )
  const escRow = global.rows.find((row) => row.keys === 'esc')
  assert.ok(escRow !== undefined, 'Global & editor keeps the esc row')
  const escapeText = i18n.t(escRow.descriptionKey)
  assert.match(escapeText, /pending/iu)
  assert.match(escapeText, /interrupt|interrupting/iu)

  const text = plain(make())
  assert.doesNotMatch(text, /ctrl\+z\s+Undo pending/u)
  assert.match(text, /esc\s+.*pending/iu)
  assert.match(text, /esc\s+.*interrupt/iu)
  assert.match(text, /ctrl\+z\s+.*(?:fullscreen|full-screen|full screen|maximize)/iu)
})

test('help scrolls by row and page, clamps at both ends, and shows a range pager', () => {
  const modal = make({ maxRows: () => 12 })
  const total = contentRows()
  const lines = modal.render(80).map((line) => stripTerminalSequences(line))
  assert.equal(lines.length, 12, 'modal stays inside its row budget')
  const first = lines.join('\n')
  assert.match(first, /Global & editor/u)
  assert.match(first, new RegExp(`\\(1-6/${total}\\)`, 'u'))

  modal.handleInput('\u001b[B')
  assert.match(plain(modal), new RegExp(`\\(2-7/${total}\\)`, 'u'))
  assert.match(plain(modal), /Send message/u)

  modal.handleInput('\u001b[6~')
  assert.match(plain(modal), new RegExp(`\\(8-13/${total}\\)`, 'u'))

  modal.handleInput('\u001b[5~')
  assert.match(plain(modal), new RegExp(`\\(2-7/${total}\\)`, 'u'))

  modal.handleInput('\u001b[A')
  assert.match(plain(modal), new RegExp(`\\(1-6/${total}\\)`, 'u'))
  modal.handleInput('\u001b[A')
  assert.match(plain(modal), new RegExp(`\\(1-6/${total}\\)`, 'u'), 'cannot scroll above the top')

  for (let step = 0; step < 100; step += 1) modal.handleInput('\u001b[6~')
  const bottom = plain(modal)
  assert.match(bottom, /Leave custom answer \/ cancel/u)
  assert.match(bottom, new RegExp(`\\(${total - 5}-${total}/${total}\\)`, 'u'))
  assert.equal(modal.render(80).length, 12)

  const before = bottom
  modal.handleInput('\u001b[6~')
  assert.equal(plain(modal), before, 'cannot scroll past the bottom')
})

test('help shows all rows without a pager when the dock budget is unlimited', () => {
  const modal = make()
  const total = contentRows()
  const lines = modal.render(80)
  assert.equal(lines.length, total + 5)
  const text = stripTerminalSequences(lines.join('\n'))
  assert.doesNotMatch(text, /\(\d+-\d+\/\d+\)/u)
  assert.match(text, /Approval & questions/u)
  assert.match(text, /Leave custom answer \/ cancel/u)
})

test('help can be cancelled with esc; other keys never close it', () => {
  let cancelled = 0
  const modal = make({ onCancel: () => (cancelled += 1) })
  modal.render(80)
  for (const key of ['\t', '\r', '\u001b[A', '\u001b[B', '\u001b[5~', '\u001b[6~', 'x']) {
    modal.handleInput(key)
  }
  assert.equal(cancelled, 0)
  modal.handleInput('\u001b')
  assert.equal(cancelled, 1)
})

test('help reflows to the dock budget and truncates cleanly on narrow widths', () => {
  let budget = 10
  const modal = make({ maxRows: () => budget })
  const tight = modal.render(40)
  for (const line of tight) assert.ok(visibleWidth(line) <= 40, `line exceeds 40: ${stripTerminalSequences(line)}`)
  assert.ok(tight.length <= 10)
  assert.match(stripTerminalSequences(tight.join('\n')), /Keyboard shortcuts/u)

  budget = 30
  const taller = modal.render(40)
  assert.ok(taller.length > tight.length)
  assert.ok(taller.length <= 30)
  for (const line of taller) assert.ok(visibleWidth(line) <= 40)
})
