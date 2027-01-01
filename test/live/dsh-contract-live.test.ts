import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveHostModules } from '../../src/plugin/preset-host/host.js'

const enabled = process.env.DSH_TUI_REAL_DSH === '1'
const repoRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)))

function locateDshAnchor(): string {
  const explicit = process.env.DSH_TUI_DSH_ROOT?.trim()
  if (explicit !== undefined && explicit !== '') {
    const anchor = explicit.endsWith('package.json') ? explicit : join(explicit, 'package.json')
    assert.ok(existsSync(anchor), `DSH_TUI_DSH_ROOT does not point to a DSH package: ${anchor}`)
    return anchor
  }
  const npmRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim()
  const anchor = join(npmRoot, '@deepseek-ai', 'dsh', 'package.json')
  assert.ok(existsSync(anchor), `DSH package not found under npm root -g: ${anchor}`)
  return anchor
}

test('real DSH host contracts resolve and compose the bundle (opt-in)', {
  skip: enabled ? false : 'set DSH_TUI_REAL_DSH=1 after installing the supported DSH version and running npm run build',
  timeout: 30_000,
}, async (t) => {
  assert.ok(existsSync(join(repoRoot, 'dist', 'plugin', 'preset-host', 'host.js')), 'run npm run build first')
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const targetVersions = new Set(
    [...Object.entries(manifest.dependencies ?? {}), ...Object.entries(manifest.devDependencies ?? {})]
      .filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))
      .map(([, target]) => target),
  )
  assert.equal(targetVersions.size, 1, 'the repository declares a single target DSH version')
  const [targetVersion] = [...targetVersions]
  assert.ok(targetVersion !== undefined && targetVersion !== '', 'the target DSH version is declared')

  const version = execFileSync('dsh', ['--version'], { encoding: 'utf8' }).trim()
  assert.notEqual(version, '', 'dsh --version must report the installed host version')
  t.diagnostic(`installed dsh: ${version}; target: ${targetVersion}`)
  assert.equal(version, targetVersion, 'dsh --version must match the repository target DSH version')

  const anchor = locateDshAnchor()
  const anchorPackage = JSON.parse(readFileSync(anchor, 'utf8')) as { name?: unknown; version?: unknown }
  assert.equal(anchorPackage.name, '@deepseek-ai/dsh', 'the DSH anchor must be the @deepseek-ai/dsh package')
  assert.equal(typeof anchorPackage.version, 'string', 'the anchored DSH package declares a version')
  assert.equal(
    anchorPackage.version,
    targetVersion,
    'the anchored DSH package version must match the repository target',
  )
  t.diagnostic(`anchored dsh: ${String(anchorPackage.version)}`)
  const host = await resolveHostModules(anchor)
  assert.equal(typeof host.AgentPresetRegistry, 'function')
  const presetText = readFileSync(join(repoRoot, 'presets', 'standard', 'agent.cordis.yml'), 'utf8')
  const parsed = host.parseYaml(presetText)
  assert.ok(Array.isArray(parsed) && parsed.length > 0, 'real include schema parses the bundled preset')
  const presetForSession = (host.AgentPresetRegistry.prototype as { presetForSession?: unknown }).presetForSession
  t.diagnostic(
    typeof presetForSession === 'function'
      ? 'host presetForSession is available'
      : 'host presetForSession is missing; exact observeSession fallback applies',
  )

  const home = mkdtempSync(join(tmpdir(), 'jing-dsh-contract-'))
  try {
    const profileDir = join(home, 'profiles', 'jing-contract')
    mkdirSync(join(profileDir, 'node_modules'), { recursive: true })
    symlinkSync(repoRoot, join(profileDir, 'node_modules', 'dsh-jing-tui'), 'dir')
    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify(
        {
          name: 'dsh-profile-jing-contract',
          private: true,
          dependencies: { 'dsh-jing-tui': `link:${repoRoot}` },
          dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-jing-tui'] } },
        },
        null,
        2,
      ),
    )
    const composed = execFileSync('dsh', ['--profile', 'jing-contract', '--dump-config'], {
      cwd: repoRoot,
      env: { ...process.env, DSH_HOME: home },
      encoding: 'utf8',
      timeout: 20_000,
    })
    assert.match(composed, /id: preset-host/u)
    assert.match(composed, /id: dsh-jing-tui\b/u)
    assert.match(composed, /id: dsh-jing-tui-workspace\b/u)
    assert.match(composed, /preset-host\/host\.js/u)
    assert.match(composed, /id: dsh-jing-tui-cordis-host-runner\b/u)
    for (const packageName of [
      '@deepseek-ai/dsh-workspace',
      '@deepseek-ai/dsh-cordis-host-runner',
      '@deepseek-ai/dsh-office-kit',
      '@deepseek-ai/dsh-skill-office',
    ]) {
      const escaped = packageName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      assert.match(
        composed,
        new RegExp(`name: ['"]?${escaped}['"]?`, 'u'),
        `dump-config must include the ${packageName} row`,
      )
    }
    assert.doesNotMatch(
      composed,
      /@deepseek-ai\/dsh-tool-cordis\/host/u,
      'dump-config must not include the removed tool-cordis host row',
    )
    assert.doesNotMatch(
      composed,
      /@deepseek-ai\/dsh-mcp-manager/u,
      'dump-config must not include the removed mcp-manager host row',
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
