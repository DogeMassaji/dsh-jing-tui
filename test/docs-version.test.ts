import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const TARGET_DSH_VERSION = '0.2.3-alpha.3'
const PREVIOUS_DSH_VERSION = '0.2.3-alpha.2'

const PRODUCT_DOCS = [
  'README.md',
  'README.zh-CN.md',
  'docs/feature-catalog/14-compatibility-and-maintenance.md',
  'docs/feature-catalog/zh-CN/14-compatibility-and-maintenance.md',
  'docs/feature-catalog/15-architecture-and-maintenance-summary.md',
  'docs/feature-catalog/zh-CN/15-architecture-and-maintenance-summary.md',
] as const

const PRESET_SYNC_TOKENS = [
  'presets/<id>/agent.cordis.yml',
  'dsh-web-app/presets/<id>.patch.yml',
  'parseEntryYaml',
  'stringifyEntryYaml',
] as const

interface PackageManifest {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

async function readRepoFile(path: string): Promise<string> {
  return readFile(new URL(`../${path}`, import.meta.url), 'utf8')
}

test('package.json declares one unique @deepseek-ai/dsh-* target version', async () => {
  const manifest = JSON.parse(await readRepoFile('package.json')) as PackageManifest
  const versionEntries = [
    ...Object.entries(manifest.dependencies ?? {}),
    ...Object.entries(manifest.devDependencies ?? {}),
  ].filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))

  assert.ok(versionEntries.length > 0, 'expected @deepseek-ai/dsh-* dependencies in package.json')
  const versions = [...new Set(versionEntries.map(([, version]) => version))]
  assert.equal(
    versions.length,
    1,
    `expected a single unique @deepseek-ai/dsh-* version, got ${versions.join(', ')}`,
  )
  assert.equal(versions[0], TARGET_DSH_VERSION)
})

test('product docs declare the package DSH target version and no previous baseline', async () => {
  const manifest = JSON.parse(await readRepoFile('package.json')) as PackageManifest
  const versions = [
    ...Object.values(manifest.dependencies ?? {}),
    ...Object.values(manifest.devDependencies ?? {}),
  ]
  const targetVersion = [...new Set(versions)].find((version) => version === TARGET_DSH_VERSION)
  assert.ok(targetVersion, `package.json must target DSH ${TARGET_DSH_VERSION}`)

  for (const doc of PRODUCT_DOCS) {
    const text = await readRepoFile(doc)
    assert.ok(text.includes(targetVersion), `${doc} must reference DSH ${targetVersion}`)
    assert.ok(
      !text.includes(PREVIOUS_DSH_VERSION),
      `${doc} must not retain previous DSH baseline ${PREVIOUS_DSH_VERSION}`,
    )
  }
})

test('README install instructions reference the pinned DSH package version', async () => {
  const installSpec = `@deepseek-ai/dsh@${TARGET_DSH_VERSION}`
  for (const doc of ['README.md', 'README.zh-CN.md'] as const) {
    const text = await readRepoFile(doc)
    assert.ok(text.includes(installSpec), `${doc} must reference ${installSpec}`)
  }
})

test('feature-catalog 15 preset sync instructions keep the preset patch workflow', async () => {
  for (const doc of [
    'docs/feature-catalog/15-architecture-and-maintenance-summary.md',
    'docs/feature-catalog/zh-CN/15-architecture-and-maintenance-summary.md',
  ] as const) {
    const text = await readRepoFile(doc)
    for (const token of PRESET_SYNC_TOKENS) {
      assert.ok(text.includes(token), `${doc} must keep preset sync reference ${token}`)
    }
  }
})
