import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  ALLOWED_DSH_DEPENDENCIES,
  classifyDeclarationImport,
  classifyRuntimeImport,
  type DistImports,
  DYNAMIC_HOST_ALLOW,
  dynamicHostReferences,
  HOST_INSTALLATION_PATCH_ROWS,
  linkDynamicHostDependencies,
  type PackageManifest,
  validateDistImports,
  validateHostDependencies,
  validateIconBytes,
  validateLauncherBin,
  validateLocaleMetadata,
  validatePackFiles,
  validatePatchDependencies,
  validateResolvedImports,
} from '../scripts/pack-check.js'

const DSH_VERSION = '0.2.3-alpha.3'
const DSH_PACKAGES = [
  '@deepseek-ai/dsh-workspace',
  '@deepseek-ai/dsh-api-workspace-files',
  '@deepseek-ai/dsh-cordis-host-runner',
  '@deepseek-ai/dsh-office-kit',
  '@deepseek-ai/dsh-skill-office',
] as const

const manifest: PackageManifest = {
  name: 'dsh-jing-tui',
  dependencies: {
    '@earendil-works/pi-tui': '1.6.1',
    ...Object.fromEntries(DSH_PACKAGES.map((name) => [name, DSH_VERSION])),
  },
  devDependencies: {
    '@deepseek-ai/dsh-session': DSH_VERSION,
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
  const allowedDynamic = validateDistImports(
    imports({
      hostReferences: new Map([
        [
          'plugin/preset-host/host.js',
          ['@deepseek-ai/dsh-agent-preset-registry', '@deepseek-ai/cordis-plugin-include'],
        ],
      ]),
    }),
    manifest,
  )
  assert.deepEqual(allowedDynamic, [])
  const rejectedJsYaml = validateDistImports(
    imports({
      hostReferences: new Map([['plugin/preset-host/host.js', ['js-yaml']]]),
    }),
    manifest,
  )
  assert.ok(rejectedJsYaml.some((error) => error.includes('js-yaml')))
  assert.ok(rejectedJsYaml.some((error) => error.includes('per-file dynamic allowlist')))
  const rejectedDynamic = validateDistImports(
    imports({
      hostReferences: new Map([['plugin/preset-host/host.js', ['@deepseek-ai/dsh-agent', 'left-pad']]]),
    }),
    manifest,
  )
  assert.ok(rejectedDynamic.some((error) => error.includes('@deepseek-ai/dsh-agent')))
  assert.ok(rejectedDynamic.some((error) => error.includes('left-pad')))
  assert.ok(rejectedDynamic.some((error) => error.includes('per-file dynamic allowlist')))
})

test('DSH dependency allowlist names exactly the inserted runtime rows', () => {
  assert.deepEqual(Object.keys(ALLOWED_DSH_DEPENDENCIES).sort(), [...DSH_PACKAGES].sort())
})

test('host installation patch rows are explicit and need no duplicated dependency', () => {
  assert.deepEqual(Object.keys(HOST_INSTALLATION_PATCH_ROWS), [
    '@deepseek-ai/dsh-tool-subagent/model-selection-settings',
  ])
})

test('dynamic host allowlist names exact per-file modules', () => {
  assert.deepEqual(Object.keys(DYNAMIC_HOST_ALLOW['plugin/preset-host/host.js'] ?? {}).sort(), [
    '@deepseek-ai/cordis-plugin-include',
    '@deepseek-ai/dsh-agent-preset-registry',
  ])
  assert.equal(Object.hasOwn(DYNAMIC_HOST_ALLOW['plugin/preset-host/host.js'] ?? {}, 'js-yaml'), false)
  assert.equal(DYNAMIC_HOST_ALLOW['plugin/other.js'], undefined)
})

test('dynamic host references scan ignores comments and static imports but sees resolve calls', () => {
  const code = [
    '// @deepseek-ai/dsh-comment',
    "import type { X } from '@deepseek-ai/dsh-agent'",
    "const anchor = createRequire('/opt/dsh/package.json')",
    "anchor.resolve('@deepseek-ai/dsh-agent-preset-registry')",
    "anchor.resolve('js-yaml')",
    "anchor.resolve('left-pad')",
    "Promise.resolve('not-a-package')",
    "import('@deepseek-ai/dsh-session')",
  ].join('\n')
  assert.deepEqual(dynamicHostReferences(code), [
    '@deepseek-ai/dsh-agent-preset-registry',
    'js-yaml',
    'left-pad',
    '@deepseek-ai/dsh-session',
  ])
})

test('host dependencies enforce the explicit allowlist and reject duplicates in dependencies', () => {
  assert.deepEqual(validateHostDependencies(manifest), [])
  for (const name of DSH_PACKAGES) {
    const withoutName = Object.fromEntries(
      Object.entries(manifest.dependencies ?? {}).filter(([dependency]) => dependency !== name),
    )
    const missing = validateHostDependencies({ ...manifest, dependencies: withoutName })
    assert.ok(
      missing.some((error) => error.includes(name)),
      `missing ${name} is rejected`,
    )
  }
  const missingAll = validateHostDependencies({ name: 'dsh-jing-tui', dependencies: {} })
  for (const name of DSH_PACKAGES) {
    assert.ok(
      missingAll.some((error) => error.includes(name)),
      `missing all reports ${name}`,
    )
  }
  for (const extra of ['@deepseek-ai/dsh-session', '@deepseek-ai/dsh-tool-cordis', '@deepseek-ai/cordis']) {
    const duplicated = validateHostDependencies({
      ...manifest,
      dependencies: { ...manifest.dependencies, [extra]: DSH_VERSION },
    })
    assert.ok(
      duplicated.some((error) => error.includes(extra)),
      `non-allowlisted ${extra} is rejected`,
    )
  }
})

test('patch rows must declare inserted packages and stay inside the host allowlist', () => {
  const patchRow = (name: string, id = 'tui-row'): string => `    - id: ${id}\n      name: '${name}'\n`
  for (const name of Object.keys(HOST_INSTALLATION_PATCH_ROWS)) {
    assert.deepEqual(validatePatchDependencies(patchRow(name), manifest), [], `${name} row is host-provided`)
    assert.deepEqual(
      validatePatchDependencies(patchRow(name), { name: 'dsh-jing-tui', dependencies: {} }),
      [],
      `${name} needs no duplicated manifest dependency`,
    )
  }
  for (const name of DSH_PACKAGES) {
    assert.deepEqual(validatePatchDependencies(patchRow(name), manifest), [], `${name} row is accepted`)
  }
  for (const name of DSH_PACKAGES) {
    const manifestWithout = {
      ...manifest,
      dependencies: Object.fromEntries(
        Object.entries(manifest.dependencies ?? {}).filter(([dependency]) => dependency !== name),
      ),
    }
    const errors = validatePatchDependencies(patchRow(name), manifestWithout)
    assert.ok(
      errors.some((error) => error.includes(name) && error.includes('not declared')),
      `${name} must be declared in dependencies`,
    )
  }
  for (const name of [
    '@deepseek-ai/dsh-tool-cordis',
    '@deepseek-ai/dsh-tool-cordis/host',
    '@deepseek-ai/dsh-tool-cordis/unknown',
  ]) {
    const errors = validatePatchDependencies(patchRow(name), manifest)
    assert.ok(
      errors.some((error) => error.includes('allowlist')),
      `${name} is rejected by the allowlist`,
    )
    assert.ok(
      errors.some((error) => error.includes('not declared')),
      `${name} is not a declared dependency`,
    )
  }
  for (const name of DSH_PACKAGES) {
    for (const subpath of ['host', 'server', 'unknown']) {
      const specifier = `${name}/${subpath}`
      const errors = validatePatchDependencies(patchRow(specifier), manifest)
      assert.ok(errors.length > 0, `${specifier} is rejected`)
      assert.ok(
        errors.some((error) => error.includes('allowlist')),
        `${specifier} is rejected by the allowlist`,
      )
    }
  }
  for (const name of ['@deepseek-ai/dsh-session', '@deepseek-ai/dsh-session/host']) {
    const errors = validatePatchDependencies(patchRow(name), manifest)
    assert.ok(
      errors.some((error) => error.includes('allowlist')),
      `${name} is not allowlisted`,
    )
    assert.ok(
      errors.some((error) => error.includes('not declared')),
      `${name} is not declared`,
    )
  }
})

test('pack file validation rejects stale, development and unexpected files', () => {
  const good = [
    'package.json',
    'cordis.patch.yml',
    'README.md',
    'README.zh-CN.md',
    'LICENSE',
    'icon.png',
    'locale/en.json',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/cli/jing-tui.js',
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
  const missingMetadata = validatePackFiles(good.filter((file) => file !== 'icon.png' && file !== 'locale/en.json'))
  assert.ok(missingMetadata.some((error) => error.includes('icon.png')))
  assert.ok(missingMetadata.some((error) => error.includes('locale/en.json')))
  const missingLicense = validatePackFiles(good.filter((file) => file !== 'LICENSE'))
  assert.ok(missingLicense.some((error) => error.includes('LICENSE')))
  const missingChineseReadme = validatePackFiles(good.filter((file) => file !== 'README.zh-CN.md'))
  assert.ok(missingChineseReadme.some((error) => error.includes('README.zh-CN.md')))
  assert.ok(validatePackFiles(['package.json']).some((error) => error.includes('LICENSE')))
  assert.ok(
    validatePackFiles([...good, 'locale/readme.txt']).some((error) =>
      error.includes('unexpected path locale/readme.txt'),
    ),
  )
})

test('launcher bin declaration, tarball target and shebang are validated', () => {
  const files = ['dist/cli/jing-tui.js']
  const manifestWithBin: PackageManifest = { name: 'dsh-jing-tui', bin: { 'jing-tui': './dist/cli/jing-tui.js' } }
  assert.deepEqual(validateLauncherBin(manifestWithBin, files, '#!/usr/bin/env node\n'), [])
  assert.ok(
    validateLauncherBin({ name: 'dsh-jing-tui' }, files, '#!/usr/bin/env node\n').some((error) =>
      error.includes('bin["jing-tui"]'),
    ),
  )
  assert.ok(
    validateLauncherBin(
      { name: 'dsh-jing-tui', bin: { 'jing-tui': './dist/cli/missing.js' } },
      files,
      '#!/usr/bin/env node\n',
    ).some((error) => error.includes('missing bin target')),
  )
  assert.ok(validateLauncherBin(manifestWithBin, files, 'console.log(1)\n').some((error) => error.includes('shebang')))
})

test('packaged icon and locale metadata validators reject malformed assets', () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
  assert.deepEqual(validateIconBytes(png), [])
  assert.ok(validateIconBytes(new Uint8Array()).some((error) => error.includes('empty')))
  assert.ok(validateIconBytes(Uint8Array.from([1, 2, 3])).some((error) => error.includes('PNG')))
  assert.ok(validateIconBytes(new Uint8Array(256 * 1024 + 1)).some((error) => error.includes('exceeds')))

  assert.deepEqual(validateLocaleMetadata('{"meta":{"title":"Jing TUI","description":"A TUI."}}'), [])
  assert.ok(validateLocaleMetadata('not json').some((error) => error.includes('valid JSON')))
  assert.ok(validateLocaleMetadata('{}').some((error) => error.includes('missing meta')))
  assert.ok(
    validateLocaleMetadata('{"meta":{"title":"","description":""}}').some((error) => error.includes('meta.title')),
  )
})

test('minimal-profile resolution checks declared dependencies and internal files', () => {
  const root = mkdtempSync(join(tmpdir(), 'jing-pack-test-'))
  try {
    mkdirSync(join(root, 'dist', 'plugin', 'preset-host'), { recursive: true })
    writeFileSync(join(root, 'dist', 'app.js'), "import x from 'fake-pkg'\n")
    writeFileSync(join(root, 'dist', 'local.js'), 'export {}\n')
    mkdirSync(join(root, 'node_modules', 'fake-pkg'), { recursive: true })
    writeFileSync(
      join(root, 'node_modules', 'fake-pkg', 'package.json'),
      JSON.stringify({ name: 'fake-pkg', main: 'index.js' }),
    )
    writeFileSync(join(root, 'node_modules', 'fake-pkg', 'index.js'), 'export default 1\n')
    mkdirSync(join(root, 'node_modules', 'yaml-lite'), { recursive: true })
    writeFileSync(
      join(root, 'node_modules', 'yaml-lite', 'package.json'),
      JSON.stringify({ name: 'yaml-lite', main: 'index.js' }),
    )
    writeFileSync(join(root, 'node_modules', 'yaml-lite', 'index.js'), 'export default {}\n')
    const testManifest: PackageManifest = { name: 'fixture', dependencies: { 'fake-pkg': '1.0.0' } }
    const fileImports = imports({
      js: new Map([['app.js', ['fake-pkg', './local.js', 'node:fs']]]),
    })
    assert.deepEqual(validateResolvedImports(root, fileImports, testManifest), [])
    const dynamicImports = imports({
      js: new Map([['app.js', ['fake-pkg', './local.js']]]),
      hostReferences: new Map([
        ['plugin/preset-host/host.js', ['@deepseek-ai/dsh-agent-preset-registry', 'yaml-lite']],
      ]),
    })
    assert.deepEqual(validateResolvedImports(root, dynamicImports, testManifest), [])
    const missingDynamic = imports({
      js: new Map([['app.js', ['./local.js']]]),
      hostReferences: new Map([['plugin/preset-host/host.js', ['missing-yaml']]]),
    })
    assert.ok(
      validateResolvedImports(root, missingDynamic, testManifest).some((error) =>
        error.includes('missing-yaml cannot be resolved in a minimal profile'),
      ),
    )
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
    const sourceRoot = mkdtempSync(join(tmpdir(), 'jing-pack-source-'))
    const linkRoot = mkdtempSync(join(tmpdir(), 'jing-pack-link-'))
    try {
      mkdirSync(join(linkRoot, 'dist', 'plugin', 'preset-host'), { recursive: true })
      mkdirSync(join(sourceRoot, 'yaml-lite'), { recursive: true })
      writeFileSync(
        join(sourceRoot, 'yaml-lite', 'package.json'),
        JSON.stringify({ name: 'yaml-lite', main: 'index.js' }),
      )
      writeFileSync(join(sourceRoot, 'yaml-lite', 'index.js'), 'export default {}\n')
      const linkImports = imports({
        hostReferences: new Map([['plugin/preset-host/host.js', ['yaml-lite']]]),
      })
      linkDynamicHostDependencies(linkRoot, linkImports, sourceRoot)
      assert.equal(existsSync(join(linkRoot, 'node_modules', 'yaml-lite', 'index.js')), true)
      assert.deepEqual(validateResolvedImports(linkRoot, linkImports, { name: 'fixture' }), [])
    } finally {
      rmSync(sourceRoot, { recursive: true, force: true })
      rmSync(linkRoot, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
