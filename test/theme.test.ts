import assert from 'node:assert/strict'
import test from 'node:test'
import {
  okhslColor,
  parseColor,
  stripTerminalSequences,
  styleText,
  type TerminalColorMode,
} from '@earendil-works/pi-tui'
import { createTheme } from '../src/ui/theme.js'

const bands = ['userBg', 'overlayBg', 'customBg'] as const
const modes: TerminalColorMode[] = ['truecolor', '256color']

test('background painters wrap the text in a background pair and restore it', () => {
  for (const mode of modes) {
    const theme = createTheme(mode)
    for (const name of bands) {
      const painted = theme[name]('band')
      assert.match(painted, /^\u001b\[48;/, `${name} opens a background in ${mode}`)
      assert.match(painted, /\u001b\[49m$/, `${name} closes the background in ${mode}`)
      assert.equal(stripTerminalSequences(painted), 'band')
    }
  }
})

test('each background band paints a different colour', () => {
  const theme = createTheme('truecolor')
  const prefixes = bands.map((name) => /^\u001b\[[0-9;]+m/u.exec(theme[name]('band'))?.[0])
  assert.equal(new Set(prefixes).size, bands.length)
})

test('background and emphasis painters are no-ops when colours are disabled', () => {
  for (const mode of modes) {
    const theme = createTheme(mode, false)
    for (const name of bands) assert.equal(theme[name]('band'), 'band')
    assert.equal(theme.userLabel('You'), 'You')
    assert.equal(theme.assistantLabel('Assistant'), 'Assistant')
    assert.equal(theme.italic('Thinking...'), 'Thinking...')
    assert.equal(theme.inverse('Jump to latest'), 'Jump to latest')
  }
})

test('the You badge paints white bold text on the same blue as the body bar', () => {
  const painted = createTheme('truecolor').userLabel('You')
  const whiteBold = styleText('You', { fg: parseColor('#ffffff'), bold: true }, 'truecolor')
  assert.match(painted, /^\u001b\[48;/u, 'the badge opens a background')
  assert.ok(painted.includes('\u001b[48;2;122;162;247m'), 'the badge uses the accent blue')
  assert.ok(!painted.includes('\u001b[48;2;33;59;73m'), 'the old dark user blue is gone')
  assert.ok(painted.includes(whiteBold), 'the badge uses white bold text')
  assert.match(painted, /\u001b\[49m$/u, 'the badge closes the background')
  assert.equal(stripTerminalSequences(painted), 'You')
})

test('the Assistant badge paints black bold text on warning yellow', () => {
  const painted = createTheme('truecolor').assistantLabel('Assistant')
  const blackBold = styleText('Assistant', { fg: parseColor('#000000'), bold: true }, 'truecolor')
  assert.match(painted, /^\u001b\[48;/u, 'the badge opens a background')
  assert.ok(painted.includes('\u001b[48;2;224;175;104m'), 'the badge uses the warning yellow')
  assert.ok(painted.includes(blackBold), 'the badge uses black bold text')
  assert.match(painted, /\u001b\[49m$/u, 'the badge closes the background')
  assert.equal(stripTerminalSequences(painted), 'Assistant')
})

test('the italic painter adds and restores the italic attribute', () => {
  const theme = createTheme('truecolor')
  assert.equal(theme.italic('x'), '\u001b[3mx\u001b[23m')
})

test('the inverse painter adds and restores reverse video', () => {
  const theme = createTheme('truecolor')
  assert.equal(theme.inverse('x'), '\u001b[7mx\u001b[27m')
})

test("thinking uses pi's thinkingText colour", () => {
  const expected = styleText('reasoning', { fg: okhslColor(226, 0.07, 0.65) }, 'truecolor')
  assert.equal(createTheme('truecolor').thinking('reasoning'), expected)
})
