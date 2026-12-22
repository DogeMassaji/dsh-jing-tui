import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, posix, relative, sep } from 'node:path'
import test from 'node:test'
import * as ts from 'typescript'

function testSources(directory = 'test'): Array<{ path: string; text: string }> {
  const files: Array<{ path: string; text: string }> = []
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) files.push(...testSources(path))
    else if (path.endsWith('.ts')) files.push({ path: relative('.', path), text: readFileSync(path, 'utf8') })
  }
  return files
}

function specifiersOf(text: string): string[] {
  const info = ts.preProcessFile(text, true, true)
  return [...new Set(info.importedFiles.map((entry) => entry.fileName))]
}

test('every test import resolves into the target layered source tree', () => {
  const legacyRoots = ['src/dsh/', 'src/presets/', 'src/shared/', 'src/ui/app.', 'src/plugin.']
  const layerRoots = [
    'src/core/',
    'src/adapters/dsh/',
    'src/adapters/platform/',
    'src/app/',
    'src/ui/',
    'src/i18n/',
    'src/plugin/',
    'src/cli/',
  ]
  for (const file of testSources()) {
    const baseDir = posix.dirname(file.path.split(sep).join('/'))
    for (const specifier of specifiersOf(file.text)) {
      if (!specifier.startsWith('.')) continue
      const resolved = posix.normalize(posix.join(baseDir, specifier))
      if (!resolved.startsWith('src/')) continue
      for (const legacy of legacyRoots) {
        assert.equal(resolved.startsWith(legacy), false, `${file.path} imports legacy path ${specifier}`)
      }
      const isLayer =
        layerRoots.some((root) => resolved.startsWith(root)) ||
        resolved === 'src/version.js' ||
        resolved === 'src/index.js'
      assert.equal(isLayer, true, `${file.path} imports ${specifier} outside the layered src tree`)
      const sourcePath = resolved.replace(/\.js$/u, '.ts')
      assert.equal(existsSync(sourcePath), true, `${file.path} imports missing source ${specifier}`)
    }
  }
})
