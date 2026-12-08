import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { LOGO_HEIGHT, LOGO_WIDTH, renderJingLogo } from '../src/ui/logo.js'
import type { Theme } from '../src/ui/theme.js'
import { createTheme } from '../src/ui/theme.js'

const theme = createTheme('256color')
const plainTheme = createTheme('256color', false)
const plain = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line))

const COMPACT = [
  '  ▀█▀▀  ▄▄  ▄▄',
  '   █ █ █ █ █ █',
  '▀▄▄▀     ▄▄▄▄▀',
]

/** A theme stub that makes the two logo colours visible in assertions. */
const markedTheme = {
  accent: (value: string) => `<b>${value}</b>`,
  warning: (value: string) => `<y>${value}</y>`,
} as unknown as Theme

test('folds the source art to a fixed 14x3 compact mark', () => {
  const lines = renderJingLogo(80, plainTheme)
  assert.equal(lines.length, LOGO_HEIGHT)
  assert.equal(LOGO_WIDTH, 14)
  assert.deepEqual(lines, COMPACT)
  for (const line of lines) assert.equal(visibleWidth(line), LOGO_WIDTH)
})

test('paints blue with accent and yellow with warning', () => {
  const marked = renderJingLogo(80, markedTheme)
  assert.deepEqual(marked, [
    '  <b>▀</b><b>█</b><b>▀</b><b>▀</b>  <b>▄</b><b>▄</b>  <b>▄</b><b>▄</b>',
    '   <b>█</b> <y>█</y> <y>█</y> <b>█</b> <b>█</b> <b>█</b>',
    '<b>▀</b><b>▄</b><b>▄</b><b>▀</b>     <b>▄</b><b>▄</b><b>▄</b><b>▄</b><b>▀</b>',
  ])
  const joined = marked.join('')
  assert.equal((joined.match(/<y>/gu) ?? []).length, 2, 'exactly the two yellow accents')
  assert.equal((joined.match(/<b>/gu) ?? []).length, 21)
})

test('disappears when the content column cannot hold the mark', () => {
  assert.equal(renderJingLogo(LOGO_WIDTH, plainTheme).length, LOGO_HEIGHT)
  assert.deepEqual(renderJingLogo(LOGO_WIDTH - 1, plainTheme), [])
})

test('does not paint the source black background or leave trailing cells', () => {
  for (const line of [...renderJingLogo(80, markedTheme), ...renderJingLogo(80, plainTheme)]) {
    assert.equal(line, line.trimEnd())
  }
  assert.match(renderJingLogo(80, markedTheme)[2] ?? '', /<\/b>$/u, 'the mark ends on a blue cell')
})

test('colours disabled keeps the art byte-identical to the painted rows', () => {
  assert.deepEqual(plain(renderJingLogo(80, theme)), COMPACT)
  for (const line of renderJingLogo(80, theme)) assert.match(line, /\u001b\[/u)
  for (const line of renderJingLogo(80, plainTheme)) assert.doesNotMatch(line, /\u001b/u)
})
