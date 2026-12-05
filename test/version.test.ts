import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { hostDshVersion, ownPackageVersion, readPackageVersion } from '../src/version.js'

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'jing-tui-version-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function manifest(dir: string, body: string): string {
  const path = join(dir, 'package.json')
  writeFileSync(path, body)
  return path
}

test('readPackageVersion handles valid, missing and malformed manifests', (t) => {
  const dir = tempDir(t)
  assert.equal(readPackageVersion(manifest(dir, '{"version":"1.2.3"}')), '1.2.3')
  assert.equal(readPackageVersion(manifest(dir, '{"version":"  1.2.3  "}')), '1.2.3')
  assert.equal(readPackageVersion(manifest(dir, '{"name":"x"}')), undefined)
  assert.equal(readPackageVersion(manifest(dir, '{"version":""}')), undefined)
  assert.equal(readPackageVersion(manifest(dir, '{"version":42}')), undefined)
  assert.equal(readPackageVersion(manifest(dir, 'not json')), undefined)
  assert.equal(readPackageVersion(manifest(dir, '"1.2.3"')), undefined)
})

test('readPackageVersion degrades when the file is missing', (t) => {
  const dir = tempDir(t)
  assert.equal(readPackageVersion(join(dir, 'absent.json')), undefined)
})

test('ownPackageVersion matches this package manifest', () => {
  const manifestPath = new URL('../package.json', import.meta.url)
  const expected = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown }
  assert.equal(ownPackageVersion(), expected.version)
  assert.ok((ownPackageVersion() ?? '').length > 0)
})

test('hostDshVersion accepts a manifest path and a directory anchor', (t) => {
  const dir = tempDir(t)
  const path = manifest(dir, '{"name":"@deepseek-ai/dsh","version":"0.2.2-rc.5"}')
  assert.equal(hostDshVersion({ installAnchor: path }), '0.2.2-rc.5')
  assert.equal(hostDshVersion({ installAnchor: dir }), '0.2.2-rc.5')
})

test('hostDshVersion degrades on missing or malformed contexts', (t) => {
  const dir = tempDir(t)
  assert.equal(hostDshVersion(undefined), undefined)
  assert.equal(hostDshVersion(null), undefined)
  assert.equal(hostDshVersion({}), undefined)
  assert.equal(hostDshVersion({ installAnchor: 42 }), undefined)
  assert.equal(hostDshVersion({ installAnchor: join(dir, 'absent.json') }), undefined)
  mkdirSync(join(dir, 'broken'))
  writeFileSync(join(dir, 'broken', 'package.json'), 'not json')
  assert.equal(hostDshVersion({ installAnchor: join(dir, 'broken') }), undefined)
})
