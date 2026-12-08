import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { Context } from '@deepseek-ai/cordis'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { startupBanner } from '../src/plugin.js'
import { renderJingLogo } from '../src/ui/logo.js'
import { renderStartupBanner } from '../src/ui/startup-banner.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const banner = { version: '1.2.3', dshVersion: '0.2.2-rc.5' }
const version = 'dsh-jing-tui v1.2.3 · DSH v0.2.2-rc.5'
const intro = 'A pi-tui frontend for DeepSeek Harness.'

function plain(lines: readonly string[]): string[] {
  return lines.map((line) => stripTerminalSequences(line))
}

test('startup banner puts the wordmark left of the version and intro', () => {
  const theme = createTheme('256color')
  for (const width of [80, 120]) {
    const lines = plain(renderStartupBanner(banner, width, i18n, theme))
    const logo = renderJingLogo(width - 1, createTheme('256color', false))
    assert.equal(logo.length, 3)
    assert.equal(lines.length, 3)
    assert.equal(lines[0], ` ${logo[0]}  ${version}`)
    assert.equal(lines[1], ` ${logo[1]}  ${intro}`)
    assert.equal(lines[2], ` ${logo[2]}`)
    for (const line of lines) assert.ok(visibleWidth(line) <= width)
  }
})

test('startup banner degrades a missing DSH version to --', () => {
  const lines = plain(renderStartupBanner({ version: '1.2.3' }, 80, i18n, createTheme('256color')))
  assert.ok(lines[0]?.endsWith('dsh-jing-tui v1.2.3 · DSH --'))
})

test('startup banner emits no ANSI when colours are disabled', () => {
  const lines = renderStartupBanner(banner, 80, i18n, createTheme('256color', false))
  for (const line of lines) assert.doesNotMatch(line, /\u001b\[/)
})

test('startup banner drops the mark when the text column gets too narrow', () => {
  const theme = createTheme('256color')
  for (const width of [10, 20, 32]) {
    const lines = plain(renderStartupBanner(banner, width, i18n, theme))
    assert.ok(lines.length > 2)
    assert.doesNotMatch(lines.join('\n'), /[▀▄█]/u, 'text-only below the two-column threshold')
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `${line} exceeds ${width}`)
  }
  assert.deepEqual(renderStartupBanner(banner, 1, i18n, theme), [])
})

test('startup banner keeps the mark while the text column can wrap', () => {
  const theme = createTheme('256color')
  const lines = renderStartupBanner(banner, 40, i18n, theme)
  assert.match(plain(lines).join('\n'), /[▀▄█]/u)
  assert.ok(lines.length > 3, 'wrapped text continues below the mark')
  for (const line of lines) assert.ok(visibleWidth(line) <= 40, `${line} exceeds 40`)
})

test('startup intro mirrors the package description', () => {
  // SPEC pins the intro line to package.json's description. The catalog holds
  // the same English text so it can be localized later; changing the npm
  // description requires updating `startup.intro` in the same edit. The path
  // assumes tests run from `test/` via tsx (npm test), one level below the root.
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    description?: string
  }
  assert.equal(en['startup.intro'], manifest.description)
})

test('startupBanner resolves this package version and the host manifest', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'jing-tui-banner-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'package.json'), '{"name":"@deepseek-ai/dsh","version":"0.2.2-rc.5"}')
  const ctx = {
    get: (name: string) => (name === 'profileContext' ? { installAnchor: join(dir, 'package.json') } : undefined),
  } as unknown as Context
  const own = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }
  const data = startupBanner(ctx)
  assert.equal(data.version, own.version)
  assert.equal(data.dshVersion, '0.2.2-rc.5')

  const bare = startupBanner({ get: () => undefined } as unknown as Context)
  assert.equal(bare.version, own.version)
  assert.equal(bare.dshVersion, undefined)
})

test('startup banner normalizes a leading v in the host version', () => {
  const lines = plain(
    renderStartupBanner(
      { version: '1.2.3', dshVersion: 'v0.2.2-rc.5' },
      80,
      i18n,
      createTheme('256color'),
    ),
  )
  assert.ok(lines[0]?.endsWith('dsh-jing-tui v1.2.3 · DSH v0.2.2-rc.5'))
})
