import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { renderStartupBanner } from '../src/ui/startup-banner.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const banner = { version: '1.2.3', dshVersion: '0.2.2-rc.5' }

function plain(lines: readonly string[]): string[] {
  return lines.map((line) => stripTerminalSequences(line))
}

test('startup banner renders version and intro at 80 and 120 columns', () => {
  const theme = createTheme('256color')
  for (const width of [80, 120]) {
    const lines = renderStartupBanner(banner, width, i18n, theme)
    assert.equal(lines.length, 2)
    assert.equal(plain(lines)[0], ' dsh-jing-tui v1.2.3 · DSH v0.2.2-rc.5')
    assert.equal(plain(lines)[1], ' A pi-tui frontend for DeepSeek Harness.')
    for (const line of lines) assert.ok(visibleWidth(line) <= width)
  }
})

test('startup banner degrades a missing DSH version to --', () => {
  const lines = renderStartupBanner({ version: '1.2.3' }, 80, i18n, createTheme('256color'))
  assert.equal(plain(lines)[0], ' dsh-jing-tui v1.2.3 · DSH --')
})

test('startup banner emits no ANSI when colours are disabled', () => {
  const lines = renderStartupBanner(banner, 80, i18n, createTheme('256color', false))
  for (const line of lines) assert.doesNotMatch(line, /\u001b\[/)
})

test('startup banner wraps narrow columns without overflowing', () => {
  const theme = createTheme('256color')
  for (const width of [10, 20, 32]) {
    const lines = renderStartupBanner(banner, width, i18n, theme)
    assert.ok(lines.length > 2)
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `${line} exceeds ${width}`)
  }
  assert.deepEqual(renderStartupBanner(banner, 1, i18n, theme), [])
})

test('startup intro mirrors the package description', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    description?: string
  }
  assert.equal(en['startup.intro'], manifest.description)
})
