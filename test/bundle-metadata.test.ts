import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { validateIconBytes, validateLocaleMetadata } from '../scripts/pack-check.js'

test('bundle exports valid English display metadata and icon assets', () => {
  const localeText = readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8')
  assert.deepEqual(validateLocaleMetadata(localeText), [])
  const locale = JSON.parse(localeText) as { meta: { title: string; description: string; detail?: string } }
  assert.equal(locale.meta.title, 'Jing TUI')
  assert.match(locale.meta.description, /pi-tui/u)
  assert.match(locale.meta.description, /DeepSeek Harness/u)
  assert.equal(locale.meta.detail, undefined)

  const icon = readFileSync(new URL('../icon.png', import.meta.url))
  assert.deepEqual(validateIconBytes(icon), [])
  assert.deepEqual(icon, readFileSync(new URL('../docs/assets/Jing-logo.png', import.meta.url)))
})
