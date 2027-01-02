import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import * as ts from 'typescript'
import { en } from '../src/i18n/en.js'
import { I18n, type MessageKey } from '../src/i18n/index.js'

test('renders English messages and interpolates parameters', () => {
  const i18n = new I18n(en)
  assert.equal(i18n.t('status.working'), 'Working…')
  assert.equal(i18n.t('time.minutesAgo', { count: 4 }), '4m ago')
  assert.equal(i18n.t('transcript.thinkingCollapsed'), 'Thinking…')
  assert.equal(i18n.t('transcript.stepsToggleKey'), 'ctrl+e')
  assert.equal(i18n.t('transcript.todo.toggleKey'), 'ctrl+l')
  assert.equal(i18n.t('transcript.presented.copyHint'), 'click below to copy')
  assert.equal(i18n.t('transcript.codeBlock.copyHint' as MessageKey), 'click below to copy')
  assert.equal(i18n.t('transcript.jumpToLatestKey'), 'ctrl+end')
  assert.equal(i18n.t('status.interrupted'), 'interrupted')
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

test('every static t()/has() key and literal key union exists in the English catalog', () => {
  const missing: string[] = []
  const placeholderMismatches: string[] = []
  let references = 0
  for (const file of projectFiles()) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text
        if (method === 't' || method === 'has') {
          const keys = literalKeys(node.arguments[0])
          if (method === 't' && keys.length > 0) references += keys.length
          for (const key of keys) {
            if (!(key in en)) missing.push(`${file}: ${key}`)
          }
          if (method === 't' && keys.length > 0 && node.arguments[0] !== undefined) {
            const params = paramKeys(node.arguments[1])
            if (params !== undefined) {
              for (const key of keys) {
                const template = en[key as keyof typeof en]
                if (template === undefined) continue
                const expected = [...new Set(placeholdersOf(template))].sort()
                const actual = [...new Set(params)].sort()
                if (expected.join('\u0000') !== actual.join('\u0000')) {
                  placeholderMismatches.push(
                    `${file}: ${key} expects [${expected.join(',')}] got [${actual.join(',')}]`,
                  )
                }
              }
            } else if (node.arguments.length < 2) {
              for (const key of keys) {
                const template = en[key as keyof typeof en]
                if (template !== undefined && placeholdersOf(template).length > 0) {
                  placeholderMismatches.push(`${file}: ${key} is missing its params object`)
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  assert.ok(references > 100, 'scanner should see the UI key surface')
  assert.deepEqual(missing, [])
  assert.deepEqual(placeholderMismatches, [])

  const providerKeys = unionStringLiterals('src/core/provider/keys.ts', 'ProviderMessageKey')
  assert.ok(providerKeys.length > 150, `expected a full provider key union, got ${providerKeys.length}`)
  for (const key of providerKeys) assert.ok(key in en, `ProviderMessageKey ${key} is missing from en`)
  const noticeKeys = unionStringLiterals('src/core/transcript/types.ts', 'NoticeMessageKey')
  assert.ok(noticeKeys.length > 80, `expected a full notice key union, got ${noticeKeys.length}`)
  for (const key of noticeKeys) assert.ok(key in en, `NoticeMessageKey ${key} is missing from en`)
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
  for (const file of projectFiles()) {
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

const ENGLISH_HARDCODE_WHITELIST = new Set([
  'BackgroundController requires dialogs for show()',
  'BackgroundController requires prompts for actions',
  'BackgroundController requires i18n for actions',
  'BackgroundController requires theme for show()',
  'BackgroundModal requires a controller or tab/load options',
  'TUI is quitting',
  'TUI is busy',
  'No live session',
  'clipboard paths contain control characters',
  'clipboard image writer is unavailable',
  '[dsh-jing-tui] pi-tui compat:',
  'focus property is not configurable; focus notifications are skipped',
  'focus property is an accessor without get/set; focus notifications are skipped',
  'autocomplete list hook is unavailable; using pi-tui defaults',
  'autocomplete retrigger is unavailable; skipping',
  'render hook is unavailable; render tap is disabled',
  'render hook is not configurable; render tap is disabled',
  'flash compositor is unavailable; overlay badges are disabled',
  'flash compositor is not configurable; overlay badges are disabled',
])

test('UI/App string literals contain no untranslated English prose outside the internal-error allowlist', () => {
  const offenders: string[] = []
  for (const file of ['src/ui', 'src/app'].flatMap((dir) => sourceFiles(join(process.cwd(), dir)))) {
    if (file.endsWith('src/ui/highlight.ts')) continue
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        const text = node.text
        if (
          /\b[A-Za-z]{2,}\s+[A-Za-z]{2,}\b/u.test(text) &&
          !/^[a-z0-9_.-]+$/u.test(text) &&
          !ENGLISH_HARDCODE_WHITELIST.has(text)
        ) {
          offenders.push(`${file}: ${JSON.stringify(text)}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  assert.deepEqual(offenders, [])
})

function projectFiles(): string[] {
  return ['src', 'scripts'].flatMap((dir) => sourceFiles(join(process.cwd(), dir)))
}

function literalKeys(node: ts.Expression | undefined): string[] {
  if (node === undefined) return []
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text]
  if (ts.isParenthesizedExpression(node)) return literalKeys(node.expression)
  if (ts.isConditionalExpression(node)) return [...literalKeys(node.whenTrue), ...literalKeys(node.whenFalse)]
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    return [...literalKeys(node.left), ...literalKeys(node.right)]
  }
  return []
}

function placeholdersOf(template: string): string[] {
  return [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1] ?? '')
}

function paramKeys(node: ts.Expression | undefined): string[] | undefined {
  if (node === undefined) return []
  if (!ts.isObjectLiteralExpression(node)) return undefined
  const keys: string[] = []
  for (const property of node.properties) {
    if (
      ts.isPropertyAssignment(property) ||
      ts.isShorthandPropertyAssignment(property) ||
      ts.isMethodDeclaration(property)
    ) {
      if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) keys.push(property.name.text)
      else return undefined
    } else {
      return undefined
    }
  }
  return keys
}

function unionStringLiterals(path: string, typeName: string): string[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(join(process.cwd(), path), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  )
  const keys: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === typeName) {
      const types = ts.isUnionTypeNode(node.type) ? node.type.types : [node.type]
      for (const member of types) {
        if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) keys.push(member.literal.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return keys
}

function sourceFiles(directory: string): string[] {
  const files: string[] = []
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path))
    else if (path.endsWith('.ts')) files.push(path)
  }
  return files
}

test('english catalog contains the full v0.1.0 UI surface', () => {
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
  assert.equal(en['modal.choice.current'], '[current]')
  assert.equal(en['modal.choice.default'], '(default)')
})
