import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import * as ts from 'typescript'

export interface PackageManifest {
  readonly name: string
  readonly bin?: string | Readonly<Record<string, string>>
  readonly dependencies?: Readonly<Record<string, string>>
  readonly devDependencies?: Readonly<Record<string, string>>
}

export interface DistImports {
  readonly js: ReadonlyMap<string, readonly string[]>
  readonly dts: ReadonlyMap<string, readonly string[]>
  readonly hostReferences: ReadonlyMap<string, readonly string[]>
}

export type RuntimeImportKind = 'internal' | 'builtin' | 'dependency' | 'forbidden-host' | 'missing-dependency'
export type DeclarationImportKind = 'internal' | 'builtin' | 'declared' | 'undeclared'

/** DSH packages the bundle's patch inserts; they must be installed in a TUI-only profile. */
export const ALLOWED_DSH_DEPENDENCIES: Readonly<Record<string, string>> = {
  '@deepseek-ai/dsh-workspace': 'inserted workspace registry row shared with DSH profiles',
  '@deepseek-ai/dsh-api-workspace-files': 'inserted workspace-files row behind @ completion',
  '@deepseek-ai/dsh-cordis-host-runner': 'inserted cordis host runner row shared with DSH profiles',
  '@deepseek-ai/dsh-office-kit': 'inserted office kit row for shared office outputs',
  '@deepseek-ai/dsh-skill-office': 'inserted skill office row for office skills',
}

/**
 * Optional host rows whose package resolves from the DSH installation scope,
 * so the published bundle follows the installed host version instead of
 * pinning a second copy in the TUI manifest.
 */
export const HOST_INSTALLATION_PATCH_ROWS: Readonly<Record<string, string>> = {
  '@deepseek-ai/dsh-tool-subagent/model-selection-settings':
    'optional subagent model-selection settings row supplied by the DSH installation',
}

/**
 * Emitted modules allowed to resolve host modules dynamically. Each module
 * lists the exact package/module specifiers it may resolve, with the reason.
 */
export const DYNAMIC_HOST_ALLOW: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'plugin/preset-host/host.js': {
    '@deepseek-ai/dsh-agent-preset-registry': 'host preset registry mounted from profileContext.installAnchor',
    '@deepseek-ai/cordis-plugin-include':
      'host include YAML dialect (parseEntryYaml) mounted from profileContext.installAnchor',
  },
}

/** Package name for a module specifier (scoped packages keep `@scope/name`). */
export function packageName(specifier: string): string {
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) return `${parts[0] ?? ''}/${parts[1] ?? ''}`
  return parts[0] ?? specifier
}

export function classifyRuntimeImport(specifier: string, manifest: PackageManifest): RuntimeImportKind {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return 'internal'
  if (isBuiltin(specifier)) return 'builtin'
  if (specifier.startsWith('@deepseek-ai/')) return 'forbidden-host'
  const name = packageName(specifier)
  return manifest.dependencies?.[name] === undefined ? 'missing-dependency' : 'dependency'
}

export function classifyDeclarationImport(specifier: string, manifest: PackageManifest): DeclarationImportKind {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return 'internal'
  if (isBuiltin(specifier)) return 'builtin'
  const name = packageName(specifier)
  if (specifier.startsWith('@deepseek-ai/')) {
    return manifest.devDependencies?.[name] !== undefined || manifest.dependencies?.[name] !== undefined
      ? 'declared'
      : 'undeclared'
  }
  return manifest.dependencies?.[name] !== undefined || manifest.devDependencies?.[name] !== undefined
    ? 'declared'
    : 'undeclared'
}

/** Module specifiers imported statically by a JS or declaration file. */
function importsOf(text: string): readonly string[] {
  const info = ts.preProcessFile(text, true, true)
  return info.importedFiles.map((entry) => entry.fileName)
}

function isCreateRequireCall(node: ts.Expression): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createRequire'
}

function isPackageSpecifier(specifier: string): boolean {
  if (specifier === '' || specifier.startsWith('.') || specifier.startsWith('/')) return false
  return !isBuiltin(specifier)
}

/** Non-static host package references (dynamic strings or install-anchor resolves). */
export function dynamicHostReferences(text: string): string[] {
  const source = ts.createSourceFile('module.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const found: string[] = []
  const requireAnchors = new Set<string>()
  const collectRequireAnchors = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      isCreateRequireCall(node.initializer)
    ) {
      requireAnchors.add(node.name.text)
    }
    ts.forEachChild(node, collectRequireAnchors)
  }
  collectRequireAnchors(source)
  const add = (specifier: string): void => {
    if (isPackageSpecifier(specifier)) found.push(specifier)
  }
  const isAnchorResolve = (node: ts.CallExpression): boolean => {
    if (!ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'resolve') return false
    const receiver = node.expression.expression
    if (ts.isIdentifier(receiver)) return requireAnchors.has(receiver.text)
    return isCreateRequireCall(receiver)
  }
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.ImportDeclaration || node.kind === ts.SyntaxKind.ExportDeclaration) return
    if (ts.isCallExpression(node)) {
      const first = node.arguments[0]
      if (
        first !== undefined &&
        (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) &&
        isAnchorResolve(node)
      ) {
        add(first.text)
      }
    }
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      node.text.startsWith('@deepseek-ai/')
    ) {
      add(node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...new Set(found)]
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

/** Scan emitted JS and declaration files for static and dynamic external references. */
export function scanDistImports(distDirectory = 'dist'): DistImports {
  const js = new Map<string, readonly string[]>()
  const dts = new Map<string, readonly string[]>()
  const hostReferences = new Map<string, readonly string[]>()
  for (const path of walk(distDirectory)) {
    const file = relative(distDirectory, path).split(sep).join('/')
    const text = readFileSync(path, 'utf8')
    if (path.endsWith('.js')) {
      js.set(file, importsOf(text))
      const refs = dynamicHostReferences(text)
      if (refs.length > 0) hostReferences.set(file, refs)
    } else if (path.endsWith('.d.ts')) {
      dts.set(file, importsOf(text))
    }
  }
  return { js, dts, hostReferences }
}

export function validateDistImports(imports: DistImports, manifest: PackageManifest): string[] {
  const errors: string[] = []
  for (const [file, specifiers] of imports.js) {
    for (const specifier of specifiers) {
      const kind = classifyRuntimeImport(specifier, manifest)
      if (kind === 'forbidden-host') {
        errors.push(
          `${file}: runtime import of host package ${specifier} (implement locally or resolve dynamically in plugin/preset-host/host.js)`,
        )
      } else if (kind === 'missing-dependency') {
        errors.push(`${file}: runtime import ${specifier} is not declared in dependencies`)
      }
    }
  }
  for (const [file, references] of imports.hostReferences) {
    const allowed = DYNAMIC_HOST_ALLOW[file]
    if (allowed === undefined) {
      const names = references.join(', ')
      errors.push(
        `${file}: dynamic host package reference ${names} outside ${Object.keys(DYNAMIC_HOST_ALLOW).join(', ')}`,
      )
      continue
    }
    const rejected = references.filter((reference) => !Object.hasOwn(allowed, reference))
    if (rejected.length > 0) {
      errors.push(
        `${file}: dynamic host package reference ${rejected.join(', ')} is not in the per-file dynamic allowlist`,
      )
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

export function validateHostDependencies(manifest: PackageManifest): string[] {
  const errors: string[] = []
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (!name.startsWith('@deepseek-ai/')) continue
    if (ALLOWED_DSH_DEPENDENCIES[name] === undefined) {
      errors.push(
        `package.json: host package ${name} must not be duplicated in dependencies; keep it in devDependencies`,
      )
    }
  }
  for (const name of Object.keys(ALLOWED_DSH_DEPENDENCIES)) {
    if (manifest.dependencies?.[name] === undefined) {
      errors.push(`package.json: ${name} must stay a dependency for the inserted patch row`)
    }
  }
  return errors
}

export function validatePatchDependencies(patchText: string, manifest: PackageManifest): string[] {
  const errors: string[] = []
  const names = [...patchText.matchAll(/^\s+name:\s*['"]?([^'"\s]+)['"]?\s*$/gmu)].map((match) => match[1] ?? '')
  for (const name of names) {
    if (name.startsWith('.') || name.startsWith('/') || name === manifest.name) continue
    const pkg = packageName(name)
    const hostProvided = HOST_INSTALLATION_PATCH_ROWS[name] !== undefined
    if (name.startsWith('@deepseek-ai/')) {
      const allowed = (name === pkg && ALLOWED_DSH_DEPENDENCIES[pkg] !== undefined) || hostProvided
      if (!allowed) {
        errors.push(`cordis.patch.yml: inserted host package ${name} is not in the dependency allowlist`)
      }
    }
    if (!hostProvided && manifest.dependencies?.[pkg] === undefined) {
      errors.push(`cordis.patch.yml: inserted package ${name} is not declared in dependencies`)
    }
  }
  return errors
}

export function validateLauncherBin(
  manifest: PackageManifest,
  files: readonly string[],
  scriptText?: string,
): string[] {
  const errors: string[] = []
  const bin = manifest.bin
  const target = typeof bin === 'string' ? undefined : bin?.['jing-tui']
  if (typeof target !== 'string' || target === '') {
    errors.push('package.json: bin["jing-tui"] must point to the launcher script')
    return errors
  }
  const normalized = target.replace(/^\.\//u, '').split(sep).join('/')
  if (!files.map((file) => file.split(sep).join('/')).includes(normalized)) {
    errors.push(`tarball is missing bin target ${normalized}`)
  }
  if (scriptText !== undefined && !scriptText.startsWith('#!')) {
    errors.push(`${normalized}: launcher script must start with a shebang`)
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
        file === 'README.zh-CN.md' ||
        file === 'LICENSE' ||
        file === 'icon.png' ||
        (file.startsWith('locale/') && file.endsWith('.json')) ||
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
  ]) {
    if (!normalized.includes(required)) errors.push(`tarball is missing ${required}`)
  }
  return errors
}

const MAX_ICON_BYTES = 256 * 1024
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

/** Validate the packaged icon bytes (PNG, bounded size). */
export function validateIconBytes(bytes: Uint8Array): string[] {
  const errors: string[] = []
  if (bytes.length === 0) errors.push('icon.png is empty')
  if (bytes.length > MAX_ICON_BYTES) errors.push(`icon.png exceeds ${MAX_ICON_BYTES} bytes`)
  if (bytes.length < PNG_SIGNATURE.length || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) {
    errors.push('icon.png is not a valid PNG image')
  }
  return errors
}

/** Validate the bundle display metadata exported for Plugin Manager. */
export function validateLocaleMetadata(text: string): string[] {
  const errors: string[] = []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return ['locale/en.json is not valid JSON']
  }
  const meta = typeof parsed === 'object' && parsed !== null ? (parsed as { meta?: unknown }).meta : undefined
  const record = typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>) : undefined
  if (record === undefined) return ['locale/en.json is missing meta']
  if (typeof record.title !== 'string' || record.title.trim() === '') {
    errors.push('locale/en.json meta.title must be a non-empty string')
  }
  if (typeof record.description !== 'string' || record.description.trim() === '') {
    errors.push('locale/en.json meta.description must be a non-empty string')
  }
  return errors
}

function readCString(header: Buffer, offset: number, length: number): string {
  return header.toString('utf8', offset, offset + length).split('\0')[0] ?? ''
}

/** Extract a packaged `.tgz` (npm pack layout under `package/`) without native tar. */
export function extractTarball(tarballPath: string, destination: string): void {
  const archive = gunzipSync(readFileSync(tarballPath))
  const rootResolved = resolve(destination)
  let offset = 0
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512)
    const rawName = readCString(header, 0, 100)
    if (rawName === '') break
    const sizeText = readCString(header, 124, 12).trim()
    const size = Number.parseInt(sizeText === '' ? '0' : sizeText, 8)
    if (!Number.isSafeInteger(size) || size < 0) throw new Error(`invalid tar entry size for ${rawName}`)
    const type = String.fromCharCode(header[156] ?? 0)
    const prefix = readCString(header, 345, 155)
    const fullName = prefix === '' ? rawName : `${prefix}/${rawName}`
    const dataStart = offset + 512
    if (type === '0' || type === '\0') {
      const rel = fullName.startsWith('package/') ? fullName.slice('package/'.length) : fullName
      const target = resolve(destination, rel)
      if (target !== rootResolved && !target.startsWith(`${rootResolved}${sep}`)) {
        throw new Error(`tar entry escapes destination: ${fullName}`)
      }
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, archive.subarray(dataStart, dataStart + size))
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
}

function npmCommand(): string {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm'
}

interface PackedArchive {
  readonly files: string[]
  readonly tarball: string
}

function packArchive(tempDir: string): PackedArchive {
  const result = spawnSync(npmCommand(), ['pack', '--json', '--ignore-scripts', '--pack-destination', tempDir], {
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    throw new Error(`npm pack failed: ${result.stderr || result.stdout}`)
  }
  const parsed = JSON.parse(result.stdout) as unknown
  const entries = Array.isArray(parsed)
    ? (parsed as Array<{ files?: Array<{ path: string }>; filename?: string }>)
    : Object.values(parsed as Record<string, { files?: Array<{ path: string }>; filename?: string }>)
  const entry = entries[0]
  if (entry?.files === undefined || entry.filename === undefined) {
    throw new Error('npm pack returned no file list')
  }
  return { files: entry.files.map((file) => file.path), tarball: join(tempDir, entry.filename) }
}

/** Link only declared runtime dependencies into the extracted package, like a minimal profile. */
export function linkRuntimeDependencies(
  extractedRoot: string,
  manifest: PackageManifest,
  sourceNodeModules = resolve('node_modules'),
): void {
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    const source = join(sourceNodeModules, ...name.split('/'))
    if (!existsSync(source)) throw new Error(`dependency ${name} is not installed in ${sourceNodeModules}`)
    const target = join(extractedRoot, 'node_modules', ...name.split('/'))
    mkdirSync(dirname(target), { recursive: true })
    symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
  }
}

/**
 * Link dynamic host modules available from the source install into the extracted
 * minimal profile for resolution checks. DSH host packages that are not
 * installed beside the bundle (for example the preset registry and the
 * include YAML dialect used by `parseEntryYaml`) stay host provided; other
 * non-DSH dynamic modules are validated for real.
 */
export function linkDynamicHostDependencies(
  extractedRoot: string,
  imports: DistImports,
  sourceNodeModules = resolve('node_modules'),
): void {
  const linked = new Set<string>()
  for (const references of imports.hostReferences.values()) {
    for (const specifier of references) {
      if (specifier.startsWith('.') || specifier.startsWith('/') || isBuiltin(specifier)) continue
      if (specifier.startsWith('@deepseek-ai/')) continue
      const name = packageName(specifier)
      if (linked.has(name)) continue
      linked.add(name)
      const source = join(sourceNodeModules, ...name.split('/'))
      if (!existsSync(source)) continue
      const target = join(extractedRoot, 'node_modules', ...name.split('/'))
      if (existsSync(target)) continue
      mkdirSync(dirname(target), { recursive: true })
      symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
    }
  }
}

/** Resolve every runtime import from the extracted package with only declared dependencies present. */
export function validateResolvedImports(
  extractedRoot: string,
  imports: DistImports,
  manifest: PackageManifest,
): string[] {
  const errors: string[] = []
  for (const [file, specifiers] of imports.js) {
    const filePath = join(extractedRoot, 'dist', ...file.split('/'))
    const requireFrom = createRequire(filePath)
    for (const specifier of specifiers) {
      if (specifier.startsWith('.') || specifier.startsWith('/')) {
        const target = resolve(dirname(filePath), specifier)
        if (!existsSync(target)) errors.push(`${file}: internal import ${specifier} is missing from the tarball`)
        continue
      }
      if (isBuiltin(specifier)) continue
      if (classifyRuntimeImport(specifier, manifest) !== 'dependency') continue
      try {
        requireFrom.resolve(specifier)
      } catch {
        errors.push(`${file}: runtime import ${specifier} cannot be resolved in a minimal profile`)
      }
    }
  }
  for (const [file, references] of imports.hostReferences) {
    const filePath = join(extractedRoot, 'dist', ...file.split('/'))
    const requireFrom = createRequire(filePath)
    for (const specifier of references) {
      if (!isPackageSpecifier(specifier)) continue
      if (specifier.startsWith('@deepseek-ai/')) {
        // Host DSH modules resolve from profileContext.installAnchor, not from
        // this package's dependencies; the exact allowlist and the real DSH
        // contract test cover those host-provided modules.
        continue
      }
      try {
        requireFrom.resolve(specifier)
      } catch {
        errors.push(`${file}: dynamic host import ${specifier} cannot be resolved in a minimal profile`)
      }
    }
  }
  return errors
}

function main(): void {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as PackageManifest
  if (!existsSync('dist/index.js')) throw new Error('dist/index.js is missing; run npm run build first')
  const tempDir = mkdtempSync(join(tmpdir(), 'jing-pack-check-'))
  const errors: string[] = []
  try {
    const archive = packArchive(tempDir)
    errors.push(...validatePackFiles(archive.files))
    const extractedRoot = join(tempDir, 'package')
    extractTarball(archive.tarball, extractedRoot)
    linkRuntimeDependencies(extractedRoot, manifest)
    const imports = scanDistImports(join(extractedRoot, 'dist'))
    linkDynamicHostDependencies(extractedRoot, imports)
    errors.push(...validateDistImports(imports, manifest))
    errors.push(...validateResolvedImports(extractedRoot, imports, manifest))
    errors.push(...validateHostDependencies(manifest))
    errors.push(...validatePatchDependencies(readFileSync('cordis.patch.yml', 'utf8'), manifest))
    const launcherTarget = join(extractedRoot, 'dist', 'cli', 'jing-tui.js')
    errors.push(
      ...validateLauncherBin(
        manifest,
        archive.files,
        existsSync(launcherTarget) ? readFileSync(launcherTarget, 'utf8') : undefined,
      ),
    )
    errors.push(...validateIconBytes(readFileSync(join(extractedRoot, 'icon.png'))))
    errors.push(...validateLocaleMetadata(readFileSync(join(extractedRoot, 'locale', 'en.json'), 'utf8')))
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`pack check: ${error}\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write('pack check passed: dist imports resolved in minimal profile, tarball clean\n')
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main()
}
