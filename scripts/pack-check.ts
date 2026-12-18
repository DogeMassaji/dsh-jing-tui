import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ts from 'typescript'

export interface PackageManifest {
  readonly name: string
  readonly dependencies?: Readonly<Record<string, string>>
  readonly devDependencies?: Readonly<Record<string, string>>
}

export interface DistImports {
  readonly js: ReadonlyMap<string, readonly string[]>
  readonly dts: ReadonlyMap<string, readonly string[]>
}

export type RuntimeImportKind = 'internal' | 'builtin' | 'dependency' | 'forbidden-host' | 'missing-dependency'
export type DeclarationImportKind = 'internal' | 'builtin' | 'declared' | 'undeclared'

const BUILTIN = /^node:/u
/** DSH packages the bundle's patch inserts; they must be installed in a TUI-only profile. */
const PATCH_HOST_PACKAGES = new Set(['@deepseek-ai/dsh-workspace', '@deepseek-ai/dsh-api-workspace-files'])
/** The only place host packages may be resolved dynamically at runtime. */
const DYNAMIC_HOST_ENTRY = 'presets/host.js'

export function classifyRuntimeImport(specifier: string, manifest: PackageManifest): RuntimeImportKind {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return 'internal'
  if (BUILTIN.test(specifier)) return 'builtin'
  if (specifier.startsWith('@deepseek-ai/')) return 'forbidden-host'
  return manifest.dependencies?.[specifier] === undefined ? 'missing-dependency' : 'dependency'
}

export function classifyDeclarationImport(specifier: string, manifest: PackageManifest): DeclarationImportKind {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return 'internal'
  if (BUILTIN.test(specifier)) return 'builtin'
  if (specifier.startsWith('@deepseek-ai/')) {
    return manifest.devDependencies?.[specifier] !== undefined || manifest.dependencies?.[specifier] !== undefined
      ? 'declared'
      : 'undeclared'
  }
  return manifest.dependencies?.[specifier] !== undefined || manifest.devDependencies?.[specifier] !== undefined
    ? 'declared'
    : 'undeclared'
}

function walk(directory: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) files.push(...walk(path))
    else files.push(path)
  }
  return files
}

function importsOf(path: string): readonly string[] {
  const info = ts.preProcessFile(readFileSync(path, 'utf8'), true, true)
  return info.importedFiles.map((entry) => entry.fileName)
}

/** Scan emitted JS and declaration files for external module specifiers. */
export function scanDistImports(distDirectory = 'dist'): DistImports {
  const js = new Map<string, readonly string[]>()
  const dts = new Map<string, readonly string[]>()
  for (const path of walk(distDirectory)) {
    if (path.endsWith('.js')) js.set(relative(distDirectory, path), importsOf(path))
    else if (path.endsWith('.d.ts')) dts.set(relative(distDirectory, path), importsOf(path))
  }
  return { js, dts }
}

export function validateDistImports(imports: DistImports, manifest: PackageManifest): string[] {
  const errors: string[] = []
  for (const [file, specifiers] of imports.js) {
    for (const specifier of specifiers) {
      const kind = classifyRuntimeImport(specifier, manifest)
      if (kind === 'forbidden-host') {
        errors.push(
          `${file}: runtime import of host package ${specifier} (implement locally or resolve dynamically in ${DYNAMIC_HOST_ENTRY})`,
        )
      } else if (kind === 'missing-dependency') {
        errors.push(`${file}: runtime import ${specifier} is not declared in dependencies`)
      }
    }
  }
  for (const [file, specifiers] of imports.dts) {
    for (const specifier of specifiers) {
      const kind = classifyDeclarationImport(specifier, manifest)
      if (kind === 'undeclared') {
        errors.push(
          `${file}: declaration imports ${specifier} which is not declared in dependencies or devDependencies`,
        )
      }
    }
  }
  return errors
}

export function validatePatchDependencies(patchText: string, manifest: PackageManifest): string[] {
  const errors: string[] = []
  const names = [...patchText.matchAll(/^\s+name:\s*['"]?([^'"\s]+)['"]?\s*$/gmu)].map((match) => match[1] ?? '')
  for (const name of names) {
    if (!name.startsWith('@')) continue
    if (name === manifest.name) continue
    if (PATCH_HOST_PACKAGES.has(name) && manifest.dependencies?.[name] === undefined) {
      errors.push(`cordis.patch.yml: inserted package ${name} is not declared in dependencies`)
    }
  }
  return errors
}

export function validatePackFiles(files: readonly string[]): string[] {
  const errors: string[] = []
  const normalized = files.map((file) => file.split(sep).join('/'))
  for (const file of normalized) {
    if (
      file.startsWith('src/') ||
      file.startsWith('test/') ||
      file.startsWith('scripts/') ||
      file.startsWith('node_modules/')
    ) {
      errors.push(`tarball contains development path ${file}`)
    }
    if (
      !(
        file === 'package.json' ||
        file === 'cordis.patch.yml' ||
        file === 'README.md' ||
        file.startsWith('dist/') ||
        file.startsWith('presets/')
      )
    ) {
      errors.push(`tarball contains unexpected path ${file}`)
    }
    if (file.includes('hint-bar')) errors.push(`tarball contains stale build artifact ${file}`)
  }
  for (const required of [
    'package.json',
    'cordis.patch.yml',
    'README.md',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/presets/host.js',
  ]) {
    if (!normalized.includes(required)) errors.push(`tarball is missing ${required}`)
  }
  return errors
}

function packFileList(): string[] {
  const result = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`npm pack --dry-run failed: ${result.stderr || result.stdout}`)
  }
  const parsed = JSON.parse(result.stdout) as unknown
  const entries = Array.isArray(parsed)
    ? (parsed as Array<{ files?: Array<{ path: string }> }>)
    : Object.values(parsed as Record<string, { files?: Array<{ path: string }> }>)
  const files = entries[0]?.files
  if (files === undefined) throw new Error('npm pack --dry-run returned no file list')
  return files.map((file) => file.path)
}

function main(): void {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as PackageManifest
  if (!existsSync('dist/index.js')) throw new Error('dist/index.js is missing; run npm run build first')
  const errors: string[] = []
  errors.push(...validateDistImports(scanDistImports('dist'), manifest))
  errors.push(...validatePatchDependencies(readFileSync('cordis.patch.yml', 'utf8'), manifest))
  errors.push(...validatePackFiles(packFileList()))
  for (const dependency of [...PATCH_HOST_PACKAGES, '@earendil-works/pi-tui', '@silvia-odwyer/photon-node']) {
    if (manifest.dependencies?.[dependency] === undefined)
      errors.push(`package.json: ${dependency} must stay a dependency`)
  }
  for (const hostPackage of [
    ...Object.keys(manifest.devDependencies ?? {}).filter((name) => name.startsWith('@deepseek-ai/')),
  ]) {
    if (manifest.dependencies?.[hostPackage] !== undefined) {
      errors.push(`package.json: host package ${hostPackage} must not be duplicated in dependencies`)
    }
  }
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`pack check: ${error}\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write('pack check passed: dist imports classified, tarball list clean\n')
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main()
}
