import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyDeclarationImport,
  classifyRuntimeImport,
  type PackageManifest,
  validatePackFiles,
  validatePatchDependencies,
} from '../scripts/pack-check.js'

const manifest: PackageManifest = {
  name: 'dsh-jing-tui',
  dependencies: {
    '@earendil-works/pi-tui': '1.6.1',
    '@deepseek-ai/dsh-workspace': '0.2.2-rc.5',
    '@deepseek-ai/dsh-api-workspace-files': '0.2.2-rc.5',
  },
  devDependencies: {
    '@deepseek-ai/dsh-session': '0.2.2-rc.5',
  },
}

test('runtime imports classify internal, builtin, declared and forbidden host values', () => {
  assert.equal(classifyRuntimeImport('./app.js', manifest), 'internal')
  assert.equal(classifyRuntimeImport('node:fs', manifest), 'builtin')
  assert.equal(classifyRuntimeImport('@earendil-works/pi-tui', manifest), 'dependency')
  assert.equal(classifyRuntimeImport('@deepseek-ai/dsh-session', manifest), 'forbidden-host')
  assert.equal(classifyRuntimeImport('left-pad', manifest), 'missing-dependency')
})

test('declaration imports classify host types as declared and reject undeclared packages', () => {
  assert.equal(classifyDeclarationImport('@deepseek-ai/dsh-session', manifest), 'declared')
  assert.equal(classifyDeclarationImport('@earendil-works/pi-tui', manifest), 'declared')
  assert.equal(classifyDeclarationImport('node:fs', manifest), 'builtin')
  assert.equal(classifyDeclarationImport('unknown-package', manifest), 'undeclared')
})

test('patch rows must declare inserted host packages as dependencies', () => {
  const good = "    - id: workspace\n      name: '@deepseek-ai/dsh-workspace'\n"
  assert.deepEqual(validatePatchDependencies(good, manifest), [])
  const bad = "    - id: workspace\n      name: '@deepseek-ai/dsh-workspace'\n"
  assert.equal(validatePatchDependencies(bad, { name: 'dsh-jing-tui', dependencies: {} }).length, 1)
})

test('pack file validation rejects stale, development and unexpected files', () => {
  const good = [
    'package.json',
    'cordis.patch.yml',
    'README.md',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/presets/host.js',
    'presets/standard/agent.cordis.yml',
  ]
  assert.deepEqual(validatePackFiles(good), [])
  const errors = validatePackFiles([...good, 'src/index.ts', 'test/a.test.ts', 'dist/ui/hint-bar.js', 'notes.txt'])
  assert.ok(errors.some((error) => error.includes('development path src/index.ts')))
  assert.ok(errors.some((error) => error.includes('stale build artifact')))
  assert.ok(errors.some((error) => error.includes('unexpected path notes.txt')))
  assert.ok(validatePackFiles(['package.json']).some((error) => error.includes('missing')))
})
