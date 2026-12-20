import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  ALLOWED_DSH_DEPENDENCIES,
  classifyDeclarationImport,
  classifyRuntimeImport,
  dynamicHostReferences,
  validateDistImports,
  validateHostDependencies,
  validatePackFiles,
  validatePatchDependencies,
  validateResolvedImports,
  type DistImports,
  type PackageManifest,
} from '../scripts/pack-check.js'

const manifest: PackageManifest = {
  name: 'dsh-jing-tui',
  dependencies: {
    '@earendil-works/pi-tui': '1.6.1',
    ...Object.fromEntries(Object.keys(ALLOWED_DSH_DEPENDENCIES).map((name) => [name, '0.2.2-rc.5'])),
  },
  devDependencies: {
    '@deepseek-ai/dsh-session': '0.2.2-rc.5',
  },
}

function imports(overrides: Partial<DistImports> = {}): DistImports {
  return {
    js: new Map(),
    dts: new Map(),
    hostReferences: new Map(),
    ...overrides,
  }
}

test('runtime imports classify internal, builtin, declared and forbidden host values', () => {
  assert.equal(classifyRuntimeImport('./app.js', manifest), 'internal')
  assert.equal(classifyRuntimeImport('node:fs', manifest), 'builtin')
  assert.equal(classifyRuntimeImport('fs', manifest), 'builtin')
  assert.equal(classifyRuntimeImport('@earendil-works/pi-tui', manifest), 'dependency')
  assert.equal(classifyRuntimeImport('@earendil-works/pi-tui/dist/foo.js', manifest), 'dependency')
  assert.equal(classifyRuntimeImport('@deepseek-ai/dsh-session', manifest), 'forbidden-host')
  assert.equal(classifyRuntimeImport('left-pad', manifest), 'missing-dependency')
})

test('declaration imports classify host types as declared and reject undeclared packages', () => {
  assert.equal(classifyDeclarationImport('@deepseek-ai/dsh-session', manifest), 'declared')
  assert.equal(classifyDeclarationImport('@deepseek-ai/dsh-session/types', manifest), 'declared')
  assert.equal(classifyDeclarationImport('@earendil-works/pi-tui', manifest), 'declared')
  assert.equal(classifyDeclarationImport('node:fs', manifest), 'builtin')
  assert.equal(classifyDeclarationImport('unknown-package', manifest), 'undeclared')
})

test('dist validation catches forbidden host imports, missing deps and dynamic host references', () => {
  const errors = validateDistImports(
    imports({
      js: new Map([
        ['plugin.js', ['@deepseek-ai/dsh-session', 'left-pad']],
        ['main.js', ['node:fs', './ok.js']],
      ]),
      hostReferences: new Map([
        ['main.js', ['@deepseek-ai/dsh-agent-preset-registry']],
        ['plugin/preset-host/host.js', ['@deepseek-ai/dsh-agent-preset-registry']],
      ]),
    }),
    manifest,
  )
  assert.ok(errors.some((error) => error.includes('runtime import of host package @deepseek-ai/dsh-session')))
  assert.ok(errors.some((error) => error.includes('runtime import left-pad is not declared')))
  assert.ok(errors.some((error) => error.includes('main.js: dynamic host package reference')))
  assert.equal(
    errors.some((error) => error.includes('plugin/preset-host/host.js: dynamic host')),
    false,
  )
})

test('dynamic host references scan ignores comments and static imports but sees resolve calls', () => {
  const code = [
    '// @deepseek-ai/dsh-comment',
    "import type { X } from '@deepseek-ai/dsh-agent'",
    "const anchor = createRequire('/opt/dsh/package.json')",
    "anchor.resolve('@deepseek-ai/dsh-agent-preset-registry')",
  ].join('\n')
  assert.deepEqual(dynamicHostReferences(code), ['@deepseek-ai/dsh-agent-preset-registry'])
})

test('host dependencies enforce the explicit allowlist and reject duplicates in dependencies', () => {
  assert.deepEqual(validateHostDependencies(manifest), [])
  const duplicated = validateHostDependencies({
    ...manifest,
    dependencies: { ...manifest.dependencies, '@deepseek-ai/dsh-session': '0.2.2-rc.5' },
  })
  assert.ok(duplicated.some((error) => error.includes('@deepseek-ai/dsh-session')))
  const missing = validateHostDependencies({ name: 'dsh-jing-tui', dependencies: {} })
  assert.ok(missing.some((error) => error.includes('@deepseek-ai/dsh-workspace')))
})

test('patch rows must declare inserted packages and stay inside the host allowlist', () => {
  const good = "    - id: workspace\n      name: '@deepseek-ai/dsh-workspace'\n"
  assert.deepEqual(validatePatchDependencies(good, manifest), [])
  const unknown = "    - id: x\n      name: '@deepseek-ai/dsh-session'\n"
  const unknownErrors = validatePatchDependencies(unknown, manifest)
  assert.ok(unknownErrors.some((error) => error.includes('allowlist')))
  assert.ok(unknownErrors.some((error) => error.includes('not declared')))
})

test('pack file validation rejects stale, development and unexpected files', () => {
  const good = [
    'package.json',
    'cordis.patch.yml',
    'README.md',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/plugin/preset-host/host.js',
    ...['standard', 'ptc', 'minimal', 'cordis'].flatMap((id) => [
      `presets/${id}/preset.yml`,
      `presets/${id}/agent.cordis.yml`,
    ]),
  ]
  assert.deepEqual(validatePackFiles(good), [])
  const errors = validatePackFiles([...good, 'src/index.ts', 'test/a.test.ts', 'dist/ui/hint-bar.js', 'notes.txt'])
  assert.ok(errors.some((error) => error.includes('development path src/index.ts')))
  assert.ok(errors.some((error) => error.includes('stale build artifact')))
  assert.ok(errors.some((error) => error.includes('unexpected path notes.txt')))
  assert.ok(validatePackFiles(['package.json']).some((error) => error.includes('missing')))
})

test('minimal-profile resolution checks declared dependencies and internal files', () => {
  const root = mkdtempSync(join(tmpdir(), 'jing-pack-test-'))
  try {
    mkdirSync(join(root, 'dist'), { recursive: true })
    writeFileSync(join(root, 'dist', 'app.js'), "import x from 'fake-pkg'\n")
    writeFileSync(join(root, 'dist', 'local.js'), 'export {}\n')
    mkdirSync(join(root, 'node_modules', 'fake-pkg'), { recursive: true })
    writeFileSync(
      join(root, 'node_modules', 'fake-pkg', 'package.json'),
      JSON.stringify({ name: 'fake-pkg', main: 'index.js' }),
    )
    writeFileSync(join(root, 'node_modules', 'fake-pkg', 'index.js'), 'export default 1\n')
    const testManifest: PackageManifest = { name: 'fixture', dependencies: { 'fake-pkg': '1.0.0' } }
    const fileImports = imports({
      js: new Map([['app.js', ['fake-pkg', './local.js', 'node:fs']]]),
    })
    assert.deepEqual(validateResolvedImports(root, fileImports, testManifest), [])
    const absentManifest: PackageManifest = { name: 'fixture', dependencies: { 'absent-pkg': '1.0.0' } }
    const absentImports = imports({ js: new Map([['app.js', ['absent-pkg', './local.js']]]) })
    const missing = validateResolvedImports(root, absentImports, absentManifest)
    assert.ok(missing.some((error) => error.includes('absent-pkg cannot be resolved')))
    rmSync(join(root, 'dist', 'local.js'))
    assert.ok(
      validateResolvedImports(root, absentImports, absentManifest).some((error) =>
        error.includes('./local.js is missing'),
      ),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
