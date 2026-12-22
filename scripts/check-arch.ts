import { readdirSync, readFileSync, statSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { join, posix, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ts from 'typescript'

export interface SourceFile {
  readonly path: string
  readonly text: string
}

export type Layer =
  'core' | 'dsh' | 'platform' | 'app' | 'ui' | 'i18n' | 'plugin' | 'version' | 'entry' | 'cli' | 'other'

function normalizedPath(path: string): string {
  const slashed = path.split(sep).join('/').replace(/\\/gu, '/').replace(/^\.\//u, '')
  return slashed.startsWith('src/') ? slashed : `src/${slashed}`
}

export function layerOf(path: string): Layer {
  const normalized = normalizedPath(path).slice('src/'.length)
  if (normalized.startsWith('core/')) return 'core'
  if (normalized.startsWith('adapters/dsh/')) return 'dsh'
  if (normalized.startsWith('adapters/platform/')) return 'platform'
  if (normalized.startsWith('app/')) return 'app'
  if (normalized.startsWith('ui/')) return 'ui'
  if (normalized.startsWith('i18n/')) return 'i18n'
  if (normalized.startsWith('plugin/')) return 'plugin'
  if (normalized === 'version.ts' || normalized === 'version.js') return 'version'
  if (normalized === 'index.ts' || normalized === 'index.js') return 'entry'
  if (normalized.startsWith('cli/')) return 'cli'
  return 'other'
}

function isNodeIo(specifier: string): boolean {
  return specifier.startsWith('node:') || isBuiltin(specifier)
}

function isPiTui(specifier: string): boolean {
  return specifier === '@earendil-works/pi-tui'
}

function isCordis(specifier: string): boolean {
  return specifier === '@deepseek-ai/cordis' || specifier.startsWith('@deepseek-ai/cordis/')
}

function isDshPackage(specifier: string): boolean {
  return specifier.startsWith('@deepseek-ai/')
}

function isRelative(specifier: string): boolean {
  return specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../')
}

function resolvedLayer(sourcePath: string, specifier: string): Layer {
  const target = posix.normalize(posix.join(posix.dirname(normalizedPath(sourcePath)), specifier))
  return layerOf(target)
}

/** Minimal, documented exceptions for platform files that bridge pi-tui or Photon. */
const PLATFORM_FILE_ALLOWANCES: Readonly<Record<string, readonly string[]>> = {
  'src/adapters/platform/clipboard.ts': ['@earendil-works/pi-tui'],
  'src/adapters/platform/image-codec.ts': ['@earendil-works/pi-tui', '@silvia-odwyer/photon-node'],
}

/** Minimal, documented DSH package exceptions inside the plugin composition root. */
const PLUGIN_DSH_ALLOWANCES: Readonly<Record<string, true>> = {
  'src/plugin/index.ts': true,
  'src/plugin/compose.ts': true,
}

function platformAllows(path: string, specifier: string): boolean {
  return PLATFORM_FILE_ALLOWANCES[normalizedPath(path)]?.includes(specifier) === true
}

function pluginAllowsDsh(path: string, specifier: string): boolean {
  if (isCordis(specifier)) return true
  const normalized = normalizedPath(path)
  if (PLUGIN_DSH_ALLOWANCES[normalized] === true) return true
  // `preset-host` resolves host DSH packages dynamically from the installation.
  return normalized.startsWith('src/plugin/preset-host/') && isDshPackage(specifier)
}

/** Return the boundary rule id when one import crosses the target layering. */
export function violationKind(path: string, specifier: string): string | undefined {
  const layer = layerOf(path)
  const relativeSpecifier = isRelative(specifier)
  const target = relativeSpecifier ? resolvedLayer(path, specifier) : 'other'

  if (layer === 'core') {
    if (!relativeSpecifier) return 'core-impure'
    return target === 'core' ? undefined : 'core-impure'
  }

  if (layer === 'dsh') {
    if (relativeSpecifier) {
      if (target === 'dsh' || target === 'core') return undefined
      if (target === 'ui') return 'dsh-ui'
      if (target === 'i18n') return 'dsh-i18n'
      if (target === 'app') return 'dsh-app'
      if (target === 'plugin') return 'dsh-plugin'
      if (target === 'platform') return 'dsh-platform'
      return 'dsh-layer'
    }
    if (isNodeIo(specifier)) return undefined
    if (isDshPackage(specifier)) return undefined
    if (isPiTui(specifier)) return 'dsh-ui-toolkit'
    return 'dsh-foreign'
  }

  if (layer === 'platform') {
    if (relativeSpecifier) {
      if (target === 'platform' || target === 'core') return undefined
      if (target === 'dsh') return 'platform-dsh'
      if (target === 'ui') return 'platform-ui'
      if (target === 'app') return 'platform-app'
      if (target === 'plugin') return 'platform-plugin'
      if (target === 'i18n') return 'platform-i18n'
      return 'platform-layer'
    }
    if (isNodeIo(specifier)) return undefined
    if (platformAllows(path, specifier)) return undefined
    if (isDshPackage(specifier)) return 'platform-dsh'
    return 'platform-foreign'
  }

  if (layer === 'app') {
    if (relativeSpecifier) {
      if (target === 'app' || target === 'core' || target === 'ui' || target === 'i18n' || target === 'version') {
        return undefined
      }
      return 'app-layer'
    }
    if (isPiTui(specifier)) return undefined
    if (isNodeIo(specifier)) return 'app-node-io'
    if (isDshPackage(specifier)) return 'app-dsh'
    return 'app-foreign'
  }

  if (layer === 'ui') {
    if (relativeSpecifier) {
      if (target === 'ui' || target === 'core' || target === 'i18n') return undefined
      return 'ui-layer'
    }
    if (isPiTui(specifier)) return undefined
    if (isNodeIo(specifier)) return 'ui-node-io'
    if (isDshPackage(specifier)) return 'ui-dsh'
    return 'ui-foreign'
  }

  if (layer === 'i18n') {
    if (relativeSpecifier) return target === 'i18n' ? undefined : 'i18n-layer'
    return 'i18n-foreign'
  }

  if (layer === 'plugin') {
    if (relativeSpecifier) {
      if (target === 'other') return 'plugin-layer'
      return undefined
    }
    if (isNodeIo(specifier)) return undefined
    if (isPiTui(specifier)) return undefined
    if (pluginAllowsDsh(path, specifier)) return undefined
    if (isDshPackage(specifier)) return 'plugin-dsh'
    return 'plugin-foreign'
  }

  if (layer === 'version') {
    if (relativeSpecifier) return target === 'version' ? undefined : 'version-layer'
    if (isNodeIo(specifier)) return undefined
    return 'version-foreign'
  }

  if (layer === 'entry') {
    if (relativeSpecifier) return target === 'plugin' ? undefined : 'entry-layer'
    if (isCordis(specifier)) return undefined
    return 'entry-foreign'
  }

  if (layer === 'cli') {
    if (relativeSpecifier) return target === 'cli' || target === 'version' ? undefined : 'cli-layer'
    if (isNodeIo(specifier)) return undefined
    return 'cli-foreign'
  }

  return undefined
}

function importedSpecifiers(file: SourceFile): string[] {
  const info = ts.preProcessFile(file.text, true, true)
  return [...new Set(info.importedFiles.map((entry) => entry.fileName))].sort()
}

/** Zero-baseline scan: every layer violation is reported directly. */
export function scanViolations(files: readonly SourceFile[]): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  for (const file of files) {
    const violations = importedSpecifiers(file).filter((specifier) => violationKind(file.path, specifier) !== undefined)
    if (violations.length > 0) result[file.path] = violations.sort()
  }
  return result
}

/** Flatten violations into errors; there is no tolerated baseline. */
export function newViolations(actual: Readonly<Record<string, readonly string[]>>): string[] {
  const errors: string[] = []
  for (const [file, specifiers] of Object.entries(actual)) {
    for (const specifier of specifiers) {
      errors.push(`${file}: forbidden dependency on ${specifier} (${violationKind(file, specifier) ?? 'violation'})`)
    }
  }
  return errors
}

function parseSource(file: SourceFile): ts.SourceFile {
  return ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

export function findExplicitAny(files: readonly SourceFile[]): string[] {
  const found: string[] = []
  for (const file of files) {
    const source = parseSource(file)
    const visit = (node: ts.Node): void => {
      if (node.kind === ts.SyntaxKind.AnyKeyword) {
        const position = source.getLineAndCharacterOfPosition(node.getStart(source))
        found.push(`${file.path}:${position.line + 1}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return found
}

const TIMER_GLOBALS = new Set(['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'])

/**
 * Core must stay deterministic: no ambient clock, randomness or timers.
 * Pure conversions such as `new Date(timestamp)` (explicit argument) remain
 * allowed, and comments/strings are naturally ignored by the AST scan.
 */
export function findCoreImpurities(files: readonly SourceFile[]): string[] {
  const found: string[] = []
  for (const file of files) {
    if (layerOf(file.path) !== 'core') continue
    const source = parseSource(file)
    const report = (node: ts.Node, reason: string): void => {
      const position = source.getLineAndCharacterOfPosition(node.getStart(source))
      found.push(`${file.path}:${position.line + 1}: ${reason}`)
    }
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        const text = node.getText(source)
        if (
          text === 'Date.now' ||
          text === 'globalThis.Date.now' ||
          text === 'Math.random' ||
          text === 'globalThis.Math.random' ||
          text === 'performance.now' ||
          text === 'globalThis.performance.now'
        ) {
          report(node, `${text} is forbidden in core`)
        }
      } else if (ts.isCallExpression(node)) {
        const text = node.expression.getText(source)
        if (text === 'Date' || text === 'globalThis.Date') {
          report(node, `${text}() is forbidden in core`)
        } else if (TIMER_GLOBALS.has(text) || [...TIMER_GLOBALS].some((name) => text === `globalThis.${name}`)) {
          report(node, `${text} is forbidden in core`)
        }
      } else if (ts.isNewExpression(node)) {
        const text = node.expression.getText(source)
        const argumentCount = node.arguments?.length ?? 0
        if ((text === 'Date' || text === 'globalThis.Date') && argumentCount === 0) {
          report(node, 'new Date() without an injected timestamp is forbidden in core')
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return found
}

const PI_TUI_COMPAT_FILE = 'src/ui/runtime/pi-tui-compat.ts'
const PI_TUI_PRIVATE_IDENTIFIERS = new Set(['createAutocompleteList', 'tryTriggerAutocomplete', 'doRender'])

function hasPrivateCursorLiteral(text: string): boolean {
  return (
    text.includes('\\x1b_pi:') ||
    text.includes('\\x1B_pi:') ||
    text.includes('\\u001b_pi:') ||
    text.includes('\\u001B_pi:') ||
    text.includes('\x1b_pi:')
  )
}

/** Find pi-tui private protocol/method dependencies outside the compat module. */
export function findPiTuiPrivateUsage(files: readonly SourceFile[]): string[] {
  const found: string[] = []
  for (const file of files) {
    if (normalizedPath(file.path) === PI_TUI_COMPAT_FILE) continue
    const source = parseSource(file)
    const report = (node: ts.Node, reason: string): void => {
      const position = source.getLineAndCharacterOfPosition(node.getStart(source))
      found.push(`${file.path}:${position.line + 1}: ${reason}`)
    }
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && PI_TUI_PRIVATE_IDENTIFIERS.has(node.text)) {
        report(node, `pi-tui private member ${node.text}`)
      } else if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateExpression(node) ||
        ts.isRegularExpressionLiteral(node)
      ) {
        if (hasPrivateCursorLiteral(node.getText(source)) || node.getText(source).includes('\x1b_pi:')) {
          report(node, 'pi-tui private cursor marker')
        }
      } else if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        (node.expression.getText(source) === 'Object.defineProperty' ||
          node.expression.getText(source) === 'Reflect.defineProperty')
      ) {
        const nameArg = node.arguments[1]
        if (nameArg !== undefined && ts.isStringLiteral(nameArg) && nameArg.text === 'focused') {
          report(node, 'focused property mirror')
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return found
}

const TERMINAL_OWNER_FILE = 'src/plugin/terminal-host.ts'
const TERMINAL_CONSTRUCTORS = new Set(['ProcessTerminal', 'TuiAltScreen'])

function isStderrTarget(node: ts.Expression, source: ts.SourceFile): boolean {
  const text = node.getText(source)
  return /^(?:globalThis\.)?process\.stderr$/u.test(text)
}

function isStderrWriteLeft(node: ts.Expression, source: ts.SourceFile): boolean {
  const text = node.getText(source)
  return (
    /^(?:globalThis\.)?process\.stderr\.write$/u.test(text) ||
    /^(?:globalThis\.)?process\.stderr\[['"]write['"]\]$/u.test(text)
  )
}

function isStderrPropertyCall(node: ts.CallExpression, source: ts.SourceFile): boolean {
  const callee = node.expression.getText(source)
  if (callee !== 'Object.defineProperty' && callee !== 'Reflect.defineProperty' && callee !== 'Reflect.set') {
    return false
  }
  const target = node.arguments[0]
  const property = node.arguments[1]
  if (target === undefined || !isStderrTarget(target, source)) return false
  if (property === undefined || !ts.isStringLiteral(property) || property.text !== 'write') return false
  return true
}

/** Only the plugin terminal host may construct the real terminal or install the stderr wrapper. */
export function findTerminalOwnerViolations(files: readonly SourceFile[]): string[] {
  const found: string[] = []
  for (const file of files) {
    if (normalizedPath(file.path) === TERMINAL_OWNER_FILE) continue
    const source = parseSource(file)
    const report = (node: ts.Node, reason: string): void => {
      const position = source.getLineAndCharacterOfPosition(node.getStart(source))
      found.push(`${file.path}:${position.line + 1}: ${reason}`)
    }
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node)) {
        const name = node.expression.getText(source)
        if (TERMINAL_CONSTRUCTORS.has(name)) {
          report(node, `terminal construction ${name} is owned by plugin/terminal-host`)
        }
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (isStderrWriteLeft(node.left, source)) {
          report(node, 'stderr wrapper assignment is owned by plugin/terminal-host')
        }
      } else if (ts.isCallExpression(node) && isStderrPropertyCall(node, source)) {
        report(node, 'stderr wrapper assignment is owned by plugin/terminal-host')
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return found
}

function sourceFiles(directory: string): SourceFile[] {
  const files: SourceFile[] = []
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path))
    else if (path.endsWith('.ts')) files.push({ path: relative('.', path), text: readFileSync(path, 'utf8') })
  }
  return files
}

function main(): void {
  const source = sourceFiles('src')
  const allFiles = [...source, ...sourceFiles('test'), ...sourceFiles('scripts')]
  const errors = newViolations(scanViolations(source))
  errors.push(...findCoreImpurities(source).map((where) => `${where}: core impurity`))
  errors.push(...findExplicitAny(allFiles).map((where) => `${where}: explicit any is forbidden in src/test/scripts`))
  errors.push(...findPiTuiPrivateUsage(source).map((where) => `${where}: pi-tui private usage outside compat`))
  errors.push(...findTerminalOwnerViolations(source))
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`arch check: ${error}\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write(
    `arch check passed (${source.length} source files, ${allFiles.length} total files, zero baseline)\n`,
  )
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main()
}
