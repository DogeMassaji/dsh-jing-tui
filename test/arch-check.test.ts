import assert from 'node:assert/strict'
import test from 'node:test'
import {
  findExplicitAny,
  layerOf,
  newViolations,
  type SourceFile,
  scanViolations,
  violationKind,
} from '../scripts/check-arch.js'

function file(path: string, imports: readonly string[]): SourceFile {
  return {
    path,
    text: imports.map((specifier) => `import type { X } from '${specifier}'\nexport type Y = X\n`).join(''),
  }
}

test('layer detection maps source paths', () => {
  assert.equal(layerOf('src/ui/app.ts'), 'ui')
  assert.equal(layerOf('src/dsh/runtime.ts'), 'dsh')
  assert.equal(layerOf('src/core/pure.ts'), 'core')
  assert.equal(layerOf('src/plugin.ts'), 'other')
})

test('forbidden imports are classified per layer', () => {
  assert.equal(violationKind('src/ui/a.ts', 'node:fs'), 'ui-node-io')
  assert.equal(violationKind('src/ui/a.ts', 'fs'), 'ui-node-io')
  assert.equal(violationKind('src/ui/a.ts', '../dsh/types.js'), 'ui-dsh')
  assert.equal(violationKind('src/ui/a.ts', '@deepseek-ai/dsh-agent'), 'ui-dsh')
  assert.equal(violationKind('src/ui/a.ts', '../plugin.js'), 'ui-app-layer')
  assert.equal(violationKind('src/dsh/a.ts', '@earendil-works/pi-tui'), 'dsh-ui-toolkit')
  assert.equal(violationKind('src/dsh/a.ts', '../i18n/index.js'), 'dsh-i18n')
  assert.equal(violationKind('src/dsh/a.ts', '../ui/app.js'), 'dsh-ui')
  assert.equal(violationKind('src/core/a.ts', 'node:crypto'), 'core-impure')
  assert.equal(violationKind('src/core/a.ts', 'fs'), 'core-impure')
  assert.equal(violationKind('src/presets/host.ts', '../dsh/services.js'), 'presets-dsh')
  assert.equal(violationKind('src/presets/host.ts', '@deepseek-ai/cordis'), 'presets-dsh')
  assert.equal(violationKind('src/core/a.ts', '@deepseek-ai/dsh-llm'), 'core-impure')
  assert.equal(violationKind('src/ui/a.ts', '@earendil-works/pi-tui'), undefined)
  assert.equal(violationKind('src/dsh/a.ts', 'node:fs'), undefined)
})

test('baseline admits known violations and rejects new files or specifiers', () => {
  const files = [file('src/ui/app.ts', ['../dsh/runtime.js']), file('src/ui/new.ts', ['../dsh/runtime.js'])]
  const actual = scanViolations(files)
  const baseline = { 'src/ui/app.ts': ['../dsh/runtime.js'] }
  const errors = newViolations(actual, baseline)
  assert.deepEqual(errors, ['src/ui/new.ts: new dependency boundary violation on ../dsh/runtime.js'])
  assert.deepEqual(scanViolations([file('src/ui/ok.ts', ['@earendil-works/pi-tui'])]), {})
})

test('explicit any is rejected by AST scan', () => {
  const bad: SourceFile = { path: 'src/ui/bad.ts', text: 'export function f(value: any): void { void value as any }\n' }
  const good: SourceFile = {
    path: 'src/ui/good.ts',
    text: 'export function f(value: unknown): unknown { return value }\n',
  }
  assert.equal(findExplicitAny([bad]).length, 2)
  assert.deepEqual(findExplicitAny([good]), [])
})
