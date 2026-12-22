import assert from 'node:assert/strict'
import test from 'node:test'
import * as arch from '../scripts/check-arch.js'
import {
  findCoreImpurities,
  findExplicitAny,
  findPiTuiPrivateUsage,
  findTerminalOwnerViolations,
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

test('layer detection maps the target source directories', () => {
  assert.equal(layerOf('src/core/pure.ts'), 'core')
  assert.equal(layerOf('src/adapters/dsh/runtime.ts'), 'dsh')
  assert.equal(layerOf('src/adapters/platform/git.ts'), 'platform')
  assert.equal(layerOf('src/app/tui-app.ts'), 'app')
  assert.equal(layerOf('src/ui/theme.ts'), 'ui')
  assert.equal(layerOf('src/i18n/index.ts'), 'i18n')
  assert.equal(layerOf('src/plugin/compose.ts'), 'plugin')
  assert.equal(layerOf('src/version.ts'), 'version')
  assert.equal(layerOf('src/index.ts'), 'entry')
  assert.equal(layerOf('src/cli/launcher.ts'), 'cli')
  assert.equal(layerOf('test/foo.test.ts'), 'other')
})

test('core allows only core relative imports and reuses pure helpers', () => {
  assert.equal(violationKind('src/core/a.ts', '../core/b.js'), undefined)
  assert.equal(violationKind('src/core/a.ts', './b.js'), undefined)
  assert.equal(violationKind('src/core/a.ts', 'node:crypto'), 'core-impure')
  assert.equal(violationKind('src/core/a.ts', 'fs'), 'core-impure')
  assert.equal(violationKind('src/core/a.ts', '@deepseek-ai/dsh-llm'), 'core-impure')
  assert.equal(violationKind('src/core/a.ts', '@earendil-works/pi-tui'), 'core-impure')
  assert.equal(violationKind('src/core/a.ts', 'lodash'), 'core-impure')
  assert.equal(violationKind('src/core/a.ts', '../../ui/theme.js'), 'core-impure')
})

test('core rejects ambient time, randomness and timers but allows explicit timestamps', () => {
  const good: SourceFile = {
    path: 'src/core/good.ts',
    text: [
      '// Date.now() Math.random() setTimeout() new Date() in a comment is fine',
      "const label = 'Date.now Math.random new Date()'",
      'export function format(timestamp: number, now: number): string {',
      '  return new Date(timestamp).toISOString() + new Date(now).toISOString()',
      '}',
    ].join('\n'),
  }
  assert.deepEqual(findCoreImpurities([good]), [])

  const bad: SourceFile = {
    path: 'src/core/bad.ts',
    text: [
      'export const a = Date.now()',
      'export const b = new Date()',
      'export const c = new Date',
      'export const d = Math.random()',
      'export function e(): number { setTimeout(() => {}, 1); setInterval(() => {}, 1); return 0 }',
    ].join('\n'),
  }
  assert.equal(findCoreImpurities([bad]).length, 6)
  assert.deepEqual(findCoreImpurities([{ path: 'src/ui/not-core.ts', text: 'export const a = Date.now()' }]), [])
})

test('adapters/dsh allows core, DSH, Cordis and Node but rejects other layers and pi-tui', () => {
  assert.equal(violationKind('src/adapters/dsh/a.ts', '../../core/x.js'), undefined)
  assert.equal(violationKind('src/adapters/dsh/a.ts', './b.js'), undefined)
  assert.equal(violationKind('src/adapters/dsh/a.ts', '@deepseek-ai/dsh-agent'), undefined)
  assert.equal(violationKind('src/adapters/dsh/a.ts', '@deepseek-ai/cordis'), undefined)
  assert.equal(violationKind('src/adapters/dsh/a.ts', 'node:crypto'), undefined)
  assert.equal(violationKind('src/adapters/dsh/a.ts', '@earendil-works/pi-tui'), 'dsh-ui-toolkit')
  assert.equal(violationKind('src/adapters/dsh/a.ts', '../../ui/x.js'), 'dsh-ui')
  assert.equal(violationKind('src/adapters/dsh/a.ts', '../../i18n/index.js'), 'dsh-i18n')
  assert.equal(violationKind('src/adapters/dsh/a.ts', '../../app/tui-app.js'), 'dsh-app')
  assert.equal(violationKind('src/adapters/dsh/a.ts', '../../plugin/compose.js'), 'dsh-plugin')
  assert.equal(violationKind('src/adapters/dsh/a.ts', '../platform/git.js'), 'dsh-platform')
  assert.equal(violationKind('src/adapters/dsh/a.ts', 'lodash'), 'dsh-foreign')
})

test('adapters/platform allows core, Node and the minimal pi-tui/Photon file allowances', () => {
  assert.equal(violationKind('src/adapters/platform/a.ts', '../../core/x.js'), undefined)
  assert.equal(violationKind('src/adapters/platform/a.ts', './b.js'), undefined)
  assert.equal(violationKind('src/adapters/platform/a.ts', 'node:fs'), undefined)
  assert.equal(violationKind('src/adapters/platform/a.ts', 'fs'), undefined)
  assert.equal(violationKind('src/adapters/platform/image-codec.ts', '@silvia-odwyer/photon-node'), undefined)
  assert.equal(violationKind('src/adapters/platform/image-codec.ts', '@earendil-works/pi-tui'), undefined)
  assert.equal(violationKind('src/adapters/platform/clipboard.ts', '@earendil-works/pi-tui'), undefined)
  assert.equal(violationKind('src/adapters/platform/a.ts', '@earendil-works/pi-tui'), 'platform-foreign')
  assert.equal(violationKind('src/adapters/platform/a.ts', '@silvia-odwyer/photon-node'), 'platform-foreign')
  assert.equal(violationKind('src/adapters/platform/a.ts', '@deepseek-ai/dsh-agent'), 'platform-dsh')
  assert.equal(violationKind('src/adapters/platform/a.ts', '../dsh/session-host.js'), 'platform-dsh')
  assert.equal(violationKind('src/adapters/platform/a.ts', '../../ui/theme.js'), 'platform-ui')
  assert.equal(violationKind('src/adapters/platform/a.ts', '../../app/tui-app.js'), 'platform-app')
  assert.equal(violationKind('src/adapters/platform/a.ts', '../../plugin/compose.js'), 'platform-plugin')
  assert.equal(violationKind('src/adapters/platform/a.ts', '../../i18n/index.js'), 'platform-i18n')
})

test('app allows core/ui/i18n/version and public pi-tui but no DSH, Cordis or Node I/O', () => {
  assert.equal(violationKind('src/app/a.ts', '../../core/x.js'), undefined)
  assert.equal(violationKind('src/app/a.ts', '../ui/theme.js'), undefined)
  assert.equal(violationKind('src/app/a.ts', '../i18n/index.js'), undefined)
  assert.equal(violationKind('src/app/a.ts', '../version.js'), undefined)
  assert.equal(violationKind('src/app/a.ts', './dialog-host.js'), undefined)
  assert.equal(violationKind('src/app/a.ts', '@earendil-works/pi-tui'), undefined)
  assert.equal(violationKind('src/app/a.ts', '@deepseek-ai/dsh-agent'), 'app-dsh')
  assert.equal(violationKind('src/app/a.ts', '@deepseek-ai/cordis'), 'app-dsh')
  assert.equal(violationKind('src/app/a.ts', 'node:fs'), 'app-node-io')
  assert.equal(violationKind('src/app/a.ts', 'node:path'), 'app-node-io')
  assert.equal(violationKind('src/app/a.ts', 'fs'), 'app-node-io')
  assert.equal(violationKind('src/app/a.ts', '../plugin/compose.js'), 'app-layer')
  assert.equal(violationKind('src/app/a.ts', '../adapters/dsh/services.js'), 'app-layer')
  assert.equal(violationKind('src/app/a.ts', '../adapters/platform/git.js'), 'app-layer')
  assert.equal(violationKind('src/app/a.ts', '@earendil-works/pi-tui/private'), 'app-foreign')
  assert.equal(violationKind('src/app/a.ts', 'lodash'), 'app-foreign')
})

test('ui allows core, i18n, ui and pi-tui but rejects adapters, app, Node and other packages', () => {
  assert.equal(violationKind('src/ui/a.ts', '../../core/x.js'), undefined)
  assert.equal(violationKind('src/ui/a.ts', './b.js'), undefined)
  assert.equal(violationKind('src/ui/a.ts', '../i18n/index.js'), undefined)
  assert.equal(violationKind('src/ui/a.ts', '@earendil-works/pi-tui'), undefined)
  assert.equal(violationKind('src/ui/a.ts', 'node:fs'), 'ui-node-io')
  assert.equal(violationKind('src/ui/a.ts', 'fs'), 'ui-node-io')
  assert.equal(violationKind('src/ui/a.ts', '../dsh/types.js'), 'ui-layer')
  assert.equal(violationKind('src/ui/a.ts', '@deepseek-ai/dsh-agent'), 'ui-dsh')
  assert.equal(violationKind('src/ui/a.ts', '../../adapters/dsh/session-host.js'), 'ui-layer')
  assert.equal(violationKind('src/ui/a.ts', '../app/tui-app.js'), 'ui-layer')
  assert.equal(violationKind('src/ui/a.ts', '../plugin/compose.js'), 'ui-layer')
  assert.equal(violationKind('src/ui/a.ts', '../version.js'), 'ui-layer')
  assert.equal(violationKind('src/ui/a.ts', '@earendil-works/pi-tui/private'), 'ui-foreign')
  assert.equal(violationKind('src/ui/a.ts', 'lodash'), 'ui-foreign')
})

test('i18n allows only its own directory', () => {
  assert.equal(violationKind('src/i18n/en.ts', './index.js'), undefined)
  assert.equal(violationKind('src/i18n/en.ts', '../../core/x.js'), 'i18n-layer')
  assert.equal(violationKind('src/i18n/en.ts', '../../ui/theme.js'), 'i18n-layer')
  assert.equal(violationKind('src/i18n/en.ts', 'node:fs'), 'i18n-foreign')
  assert.equal(violationKind('src/i18n/en.ts', '@deepseek-ai/cordis'), 'i18n-foreign')
})

test('plugin is the composition root with strict DSH import allowance', () => {
  assert.equal(violationKind('src/plugin/a.ts', '../../core/x.js'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', '../adapters/dsh/session-host.js'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', '../adapters/platform/git.js'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', '../app/tui-app.js'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', '../ui/theme.js'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', '../i18n/index.js'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', 'node:fs'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', '@deepseek-ai/cordis'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', '@earendil-works/pi-tui'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', '@deepseek-ai/dsh-agent'), 'plugin-dsh')
  assert.equal(violationKind('src/plugin/index.ts', '@deepseek-ai/dsh-agent'), undefined)
  assert.equal(violationKind('src/plugin/compose.ts', '@deepseek-ai/dsh-agent'), undefined)
  assert.equal(violationKind('src/plugin/preset-host/host.ts', '@deepseek-ai/dsh-agent'), undefined)
  assert.equal(violationKind('src/plugin/a.ts', 'lodash'), 'plugin-foreign')
})

test('entry and version files have narrow import rules', () => {
  assert.equal(violationKind('src/index.ts', '@deepseek-ai/cordis'), undefined)
  assert.equal(violationKind('src/index.ts', './plugin/index.js'), undefined)
  assert.equal(violationKind('src/index.ts', 'node:fs'), 'entry-foreign')
  assert.equal(violationKind('src/index.ts', '@deepseek-ai/dsh-agent'), 'entry-foreign')
  assert.equal(violationKind('src/index.ts', './app/tui-app.js'), 'entry-layer')

  assert.equal(violationKind('src/version.ts', 'node:fs'), undefined)
  assert.equal(violationKind('src/version.ts', '@deepseek-ai/cordis'), 'version-foreign')
  assert.equal(violationKind('src/version.ts', './app/tui-app.js'), 'version-layer')

  assert.equal(violationKind('src/cli/launcher.ts', 'node:child_process'), undefined)
  assert.equal(violationKind('src/cli/launcher.ts', './jing-tui.js'), undefined)
  assert.equal(violationKind('src/cli/launcher.ts', '../version.js'), undefined)
  assert.equal(violationKind('src/cli/launcher.ts', '@deepseek-ai/cordis'), 'cli-foreign')
  assert.equal(violationKind('src/cli/launcher.ts', '../app/tui-app.js'), 'cli-layer')
})

test('zero-baseline scan reports violations and has no tolerated baseline', () => {
  assert.equal(Object.keys(arch).includes('BASELINE'), false)
  const files = [
    file('src/ui/ok.ts', ['@earendil-works/pi-tui']),
    file('src/ui/bad.ts', ['../dsh/transcript-fold.js']),
    file('src/app/bad.ts', ['node:fs']),
  ]
  const actual = scanViolations(files)
  assert.deepEqual(actual, {
    'src/ui/bad.ts': ['../dsh/transcript-fold.js'],
    'src/app/bad.ts': ['node:fs'],
  })
  const errors = newViolations(actual)
  assert.equal(errors.length, 2)
  assert.match(errors.join('\n'), /src\/ui\/bad\.ts/u)
  assert.match(errors.join('\n'), /src\/app\/bad\.ts/u)
  assert.deepEqual(scanViolations([file('src/ui/ok.ts', ['@earendil-works/pi-tui'])]), {})
})

test('dynamic preset-host imports are scanned and allowed only there', () => {
  const presetHost: SourceFile = {
    path: 'src/plugin/preset-host/host.ts',
    text: "export const load = () => import('@deepseek-ai/dsh-agent-preset-registry')\n",
  }
  const lifecycle: SourceFile = {
    path: 'src/plugin/lifecycle.ts',
    text: "export const load = () => import('@deepseek-ai/dsh-agent')\n",
  }
  assert.deepEqual(scanViolations([presetHost]), {})
  assert.deepEqual(scanViolations([lifecycle]), {
    'src/plugin/lifecycle.ts': ['@deepseek-ai/dsh-agent'],
  })
})

test('explicit any is rejected by AST scan while comments and strings are ignored', () => {
  const bad: SourceFile = {
    path: 'src/ui/bad.ts',
    text: 'export function f(value: any): void { void value as any }\nexport type Box = Array<any>\n',
  }
  const good: SourceFile = {
    path: 'src/ui/good.ts',
    text: [
      '// any keyword in a comment is fine',
      "export const label = 'any'",
      'export function f(value: unknown): unknown { return value }',
    ].join('\n'),
  }
  const anyLocations = findExplicitAny([bad])
  assert.equal(anyLocations.length, 3)
  assert.deepEqual(findExplicitAny([good]), [])
})

test('pi-tui private protocols and methods are allowed only in the compat module', () => {
  const compat: SourceFile = {
    path: 'src/ui/runtime/pi-tui-compat.ts',
    text: [
      "export const marker = '\\x1b_pi:fc\\x07'",
      'export function wrap(editor: { createAutocompleteList?: () => void; tryTriggerAutocomplete?: () => void }) {',
      '  Object.defineProperty(editor, "focused", { value: true })',
      '  editor.createAutocompleteList?.()',
      '  editor.tryTriggerAutocomplete?.()',
      '}',
    ].join('\n'),
  }
  assert.deepEqual(findPiTuiPrivateUsage([compat]), [])

  const business: SourceFile = {
    path: 'src/ui/editor-pane.ts',
    text: [
      "export const fake = '\\x1b_pi:fc\\x07'",
      'export function wrap(editor: { createAutocompleteList?: () => void }) {',
      '  Object.defineProperty(editor, "focused", { value: true })',
      '  editor.createAutocompleteList?.()',
      '  editor.tryTriggerAutocomplete?.()',
      '  editor.doRender?.()',
      '}',
      'const re = /\\u001b_pi:fc/',
      'const tpl = `head \\x1b_pi:/fc tail`',
      '// comments mentioning \\x1b_pi:fc, createAutocompleteList and doRender are fine',
    ].join('\n'),
  }
  const found = findPiTuiPrivateUsage([business])
  assert.deepEqual(found, [
    'src/ui/editor-pane.ts:1: pi-tui private cursor marker',
    'src/ui/editor-pane.ts:2: pi-tui private member createAutocompleteList',
    'src/ui/editor-pane.ts:3: focused property mirror',
    'src/ui/editor-pane.ts:4: pi-tui private member createAutocompleteList',
    'src/ui/editor-pane.ts:5: pi-tui private member tryTriggerAutocomplete',
    'src/ui/editor-pane.ts:6: pi-tui private member doRender',
    'src/ui/editor-pane.ts:8: pi-tui private cursor marker',
    'src/ui/editor-pane.ts:9: pi-tui private cursor marker',
  ])
  assert.equal(
    found.some((where) => where.endsWith(':11: pi-tui private cursor marker')),
    false,
  )
})

test('terminal construction and stderr wrapper assignment stay in the plugin terminal host', () => {
  const owner: SourceFile = {
    path: 'src/plugin/terminal-host.ts',
    text: [
      'export function create(terminal: unknown) {',
      '  const real = new ProcessTerminal()',
      '  const tui = new TuiAltScreen(real, false)',
      '  process.stderr.write = () => true',
      '  return { terminal, tui }',
      '}',
    ].join('\n'),
  }
  assert.deepEqual(findTerminalOwnerViolations([owner]), [])

  const business: SourceFile = {
    path: 'src/app/tui-app.ts',
    text: [
      'export function bad() {',
      '  const terminal = new ProcessTerminal()',
      '  const tui = new TuiAltScreen(terminal, false)',
      '  process.stderr.write = () => true',
      '  process.stderr["write"] = () => true',
      '  Object.defineProperty(process.stderr, "write", { value: () => true })',
      '  process.stderr.write("diagnostic only is allowed")',
      '}',
      '// new ProcessTerminal() and process.stderr.write = in comments are fine',
    ].join('\n'),
  }
  const found = findTerminalOwnerViolations([business])
  assert.equal(found.length, 5)
  const joined = found.join('\n')
  assert.match(joined, /terminal construction ProcessTerminal/u)
  assert.match(joined, /terminal construction TuiAltScreen/u)
  assert.match(joined, /stderr wrapper assignment/u)
})
