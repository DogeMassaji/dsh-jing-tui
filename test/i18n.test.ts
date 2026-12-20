import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import * as ts from 'typescript'
import { en } from '../src/i18n/en.js'
import { I18n, type MessageKey } from '../src/i18n/index.js'

test('renders English messages and interpolates parameters', () => {
  const i18n = new I18n(en)
  assert.equal(i18n.t('status.working'), 'Working…')
  assert.equal(i18n.t('time.minutesAgo', { count: 4 }), '4m ago')
  assert.equal(i18n.t('transcript.thinkingCollapsed'), 'Thinking...')
})

test('swaps catalogs without changing call sites', () => {
  const i18n = new I18n(en)
  i18n.setCatalog({ ...en, 'status.working': '处理中…' })
  assert.equal(i18n.t('status.working'), '处理中…')
  assert.equal(i18n.t('status.contextDetail', { percent: 12, tokens: '1.2k', window: '1M' }), 'ctx 12% (1.2k/1M)')
  assert.equal(i18n.t('status.tokenRate', { rate: '42' }), '42 tok/s')
  assert.equal(i18n.t('status.tokenRateUnknown'), '-- tok/s')
})

test('unknown keys remain visible instead of throwing', () => {
  const i18n = new I18n(en)
  const missing = 'missing.key' as MessageKey
  assert.equal(i18n.t(missing), 'missing.key')
  assert.equal(i18n.has('missing.key'), false)
  assert.equal(i18n.has('status.working'), true)
})

test('every static t() key in source exists in the English catalog', () => {
  const missing: string[] = []
  let references = 0
  for (const file of sourceFiles(join(process.cwd(), 'src'))) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/\.t\(\s*'([a-zA-Z0-9_.-]+)'/g)) {
      const key = match[1]
      if (key === undefined) continue
      references += 1
      if (!(key in en)) missing.push(`${file}: ${key}`)
    }
  }
  assert.ok(references > 100, 'scanner should see the UI key surface')
  assert.deepEqual(missing, [])
})

test('catalog templates have balanced, well-formed unique placeholders', () => {
  for (const [key, template] of Object.entries(en)) {
    const placeholders = [...template.matchAll(/\{([^}]*)\}/g)].map((match) => match[1] ?? '')
    assert.equal(new Set(placeholders).size, placeholders.length, `${key} has duplicate placeholders`)
    for (const placeholder of placeholders) {
      assert.match(placeholder, /^[a-zA-Z0-9_]+$/u, `${key} has a malformed placeholder`)
    }
    const stripped = template.replace(/\{[^}]*\}/g, '')
    assert.equal(/[{}]/u.test(stripped), false, `${key} has unbalanced braces`)
  }
})

test('source string literals contain no hard-coded CJK UI text', () => {
  const offenders: string[] = []
  for (const file of sourceFiles(join(process.cwd(), 'src'))) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        if (/[\u3400-\u9fff]/u.test(node.text)) offenders.push(`${file}: ${node.text}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  assert.deepEqual(offenders, [])
})

function sourceFiles(directory: string): string[] {
  const files: string[] = []
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path))
    else if (path.endsWith('.ts')) files.push(path)
  }
  return files
}

test('english catalog contains the full v0.1.0-dev.1 UI surface', () => {
  const required = [
    'attachment.headingOne',
    'attachment.headingMany',
    'attachment.manageHint',
    'attachment.navHint',
    'status.working',
    'status.compacting',
    'status.interrupted',
    'status.contextDetail',
    'status.tokenRate',
    'status.tokenRateUnknown',
    'status.unknown',
    'status.modelPending',
    'transcript.thinkingCollapsed',
    'transcript.userLabel',
    'transcript.copy',
    'transcript.copy.copied',
    'transcript.copy.failed',
    'transcript.pending.interject',
    'transcript.pending.queue',
    'transcript.pending.status',
    'transcript.pending.undo',
    'tool.failed',
    'modal.approval.allowOnce',
    'modal.question.customHint',
    'modal.resume.empty',
    'modal.resume.untitled',
    'modal.model.title',
    'modal.model.unavailable',
    'modal.model.default',
    'modal.settings.sendWhileRunning',
    'modal.settings.sendWhileRunning.description',
    'modal.settings.sendValues',
    'modal.settings.interject',
    'modal.settings.queue',
    'command.model.description',
    'command.rename.description',
    'command.preset.description',
    'command.preset.locked',
    'command.preset.selected',
    'command.preset.unavailable',
    'command.preset.empty',
    'command.permission.description',
    'command.permission.hint',
    'command.permission.empty',
    'command.permission.unknown',
    'command.permission.selected',
    'command.permission.failed',
    'modal.choice.default',
    'modal.preset.title',
    'modal.preset.hint',
    'modal.preset.lockedHint',
    'modal.preset.broken',
    'modal.preset.diagnostic',
    'modal.preset.empty',
    'modal.permission.title',
    'modal.permission.hint',
    'modal.permission.autoConfirmTitle',
    'modal.permission.autoConfirmHint',
    'modal.permission.autoConfirm',
    'modal.permission.cancel',
    'modal.provider.title',
    'modal.provider.auth.title',
    'modal.provider.auth.waiting',
    'provider.wizard.mode.title',
    'provider.wizard.review.title',
    'provider.edit.apiKey',
    'provider.edit.menuTitle',
    'provider.error.conflict',
    'provider.login.title',
    'provider.logout.title',
    'notice.provider.authSuccess',
    'notice.provider.added',
    'completion.file.unavailable',
    'notice.badEvent',
    'notice.interjection.gone',
    'error.interjection.undo',
    'error.startup',
  ]
  for (const key of required) assert.ok(key in en, `missing ${key}`)
  assert.equal(en['transcript.userLabel'], 'You')
  assert.equal(en['transcript.assistantLabel'], 'Assistant')
})
