import { readdirSync, readFileSync, statSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ts from 'typescript'

export interface SourceFile {
  readonly path: string
  readonly text: string
}

export type Layer = 'ui' | 'dsh' | 'presets' | 'core' | 'app' | 'plugin' | 'other'

export function layerOf(path: string): Layer {
  const normalized = path
    .split(sep)
    .join('/')
    .replace(/^src\//u, '')
  if (normalized.startsWith('ui/')) return 'ui'
  if (normalized.startsWith('dsh/')) return 'dsh'
  if (normalized.startsWith('presets/')) return 'presets'
  if (normalized.startsWith('core/')) return 'core'
  if (normalized.startsWith('app/')) return 'app'
  if (normalized.startsWith('plugin/')) return 'plugin'
  return 'other'
}

function isDsh(specifier: string): boolean {
  return specifier.startsWith('@deepseek-ai/') || /^(?:\.\.\/)+dsh\//u.test(specifier)
}

function isNodeIo(specifier: string): boolean {
  return specifier.startsWith('node:') || isBuiltin(specifier)
}

/** Return the boundary rule id when one import crosses the target layering. */
export function violationKind(path: string, specifier: string): string | undefined {
  const layer = layerOf(path)
  if (layer === 'ui') {
    if (isDsh(specifier)) return 'ui-dsh'
    if (isNodeIo(specifier)) return 'ui-node-io'
    if (specifier.startsWith('@earendil-works/') && !specifier.startsWith('@earendil-works/pi-tui')) return 'ui-foreign'
    if (/^(?:\.\.\/)+(?:plugin|presets)(?:\/|\.js$|$)|^\.\.\/index\.js$/u.test(specifier)) return 'ui-app-layer'
  }
  if (layer === 'dsh') {
    if (specifier.startsWith('@earendil-works/pi-tui')) return 'dsh-ui-toolkit'
    if (/^(?:\.\.\/)+ui(?:\/|$)/u.test(specifier)) return 'dsh-ui'
    if (/^(?:\.\.\/)+i18n(?:\/|$)/u.test(specifier)) return 'dsh-i18n'
    if (/^(?:\.\.\/)+plugin(?:\/|$)/u.test(specifier)) return 'dsh-plugin'
  }
  if (layer === 'presets') {
    if (/^(?:\.\.\/)+ui(?:\/|$)/u.test(specifier)) return 'presets-ui'
    if (specifier.startsWith('@earendil-works/pi-tui')) return 'presets-ui-toolkit'
    if (isDsh(specifier)) return 'presets-dsh'
  }
  if (layer === 'core') {
    if (
      isDsh(specifier) ||
      isNodeIo(specifier) ||
      /^(?:\.\.\/)+(ui|app|dsh|plugin|adapters|i18n)(?:\/|$)/u.test(specifier) ||
      specifier.startsWith('@earendil-works/')
    ) {
      return 'core-impure'
    }
  }
  if (layer === 'app') {
    if (
      isDsh(specifier) ||
      /^(?:\.\.\/)+(ui|adapters|plugin)(?:\/|$)/u.test(specifier) ||
      specifier.startsWith('@earendil-works/pi-tui')
    ) {
      return 'app-layer'
    }
  }
  return undefined
}

function importedSpecifiers(file: SourceFile): string[] {
  const info = ts.preProcessFile(file.text, true, true)
  return [...new Set(info.importedFiles.map((entry) => entry.fileName))]
}

/** Existing violations tolerated during P0; P3 and later remove them. */
export const BASELINE: Readonly<Record<string, readonly string[]>> = {
  'src/dsh/commands.ts': ['../i18n/index.js'],
  'src/dsh/file-completion.ts': ['../i18n/index.js', '@earendil-works/pi-tui'],
  'src/ui/app.ts': [
    '../dsh/approval-broker.js',
    '../dsh/background.js',
    '../dsh/command-gateway.js',
    '../dsh/commands.js',
    '../dsh/defaults.js',
    '../dsh/dock-status.js',
    '../dsh/file-completion.js',
    '../dsh/git-branch.js',
    '../dsh/image-attachments.js',
    '../dsh/last-activity.js',
    '../dsh/model-catalog.js',
    '../dsh/provider-admin.js',
    '../dsh/provider-auth.js',
    '../dsh/provider-wizard.js',
    '../dsh/question-broker.js',
    '../dsh/runtime.js',
    '../dsh/services.js',
    '../dsh/session-adapter.js',
    '../dsh/session-browser.js',
    '../dsh/session-status.js',
    '../dsh/session-title.js',
    '../dsh/skill-catalog.js',
    '../dsh/status-projector.js',
    '../dsh/stream-draft.js',
    '../dsh/transcript-fold.js',
    '../dsh/types.js',
    '../dsh/workspaces.js',
    '@deepseek-ai/dsh-agent',
    'node:os',
  ],
  'src/ui/attachment-strip.ts': ['../dsh/image-attachments.js'],
  'src/ui/autocomplete.ts': ['../dsh/commands.js', '../dsh/file-completion.js'],
  'src/ui/background-modal.ts': [
    '../dsh/background.js',
    '../dsh/job-history.js',
    '../dsh/session-browser.js',
    '../dsh/session-status.js',
    '../dsh/workspaces.js',
  ],
  'src/ui/clipboard-image.ts': ['node:child_process', 'node:crypto', 'node:fs/promises', 'node:os', 'node:path'],
  'src/ui/editor-pane.ts': ['../dsh/commands.js'],
  'src/ui/image-render.ts': ['@deepseek-ai/dsh-attachment'],
  'src/ui/message-view.ts': ['../dsh/messages.js', '../dsh/provider-admin.js', '../dsh/types.js'],
  'src/ui/modal.ts': ['../dsh/approval-broker.js', '../dsh/types.js'],
  // P2 transition: shared modal sanitization delegates secret redaction; P3 moves it behind a core port.
  'src/ui/modal-primitives.ts': ['../dsh/provider-admin.js'],
  // P2 transition: prompt service coordinates existing ui modals and dsh prompt DTOs; P3 moves it to app/core ports.
  'src/ui/prompt-service.ts': [
    '../dsh/approval-broker.js',
    '../dsh/commands.js',
    '../dsh/question-broker.js',
    '../dsh/types.js',
  ],
  // P2 transition: router will move to app/core command ports in P3.
  'src/ui/command-router.ts': ['../dsh/command-gateway.js', '../dsh/commands.js'],
  // P2 transition: branch controller owns tree/fork flows; P3 moves it behind app/core ports.
  'src/ui/branch-controller.ts': ['../dsh/session-title.js', '../dsh/types.js'],
  // P2 transition: preferences controller owns existing DSH preference flows; P3 moves it behind app/core ports.
  'src/ui/preferences-controller.ts': [
    '@deepseek-ai/dsh-agent',
    '../dsh/commands.js',
    '../dsh/defaults.js',
    '../dsh/services.js',
  ],
  // P2 transition: background controller will move to app/adapters in P3.
  'src/ui/background-controller.ts': [
    '@deepseek-ai/dsh-agent',
    '@deepseek-ai/dsh-session-query',
    '../dsh/background.js',
    '../dsh/session-status.js',
    '../dsh/services.js',
    '../dsh/session-title.js',
    '../dsh/workspaces.js',
    '../dsh/job-history.js',
  ],
  // P2 transition: provider controller owns existing DSH provider/model flows; P3 moves it to app/adapters.
  'src/ui/provider-controller.ts': [
    '@deepseek-ai/dsh-agent',
    '../dsh/commands.js',
    '../dsh/model-catalog.js',
    '../dsh/provider-admin.js',
    '../dsh/provider-auth.js',
    '../dsh/provider-wizard.js',
    '../dsh/runtime.js',
    '../dsh/services.js',
  ],
  'src/ui/model-modal.ts': ['../dsh/model-catalog.js'],
  'src/ui/pending-image-preview.ts': ['../dsh/image-attachments.js'],
  'src/ui/provider-modal.ts': ['../dsh/provider-admin.js', '../dsh/provider-auth.js'],
  'src/ui/resume-modal.ts': ['../dsh/session-browser.js', '../dsh/session-status.js', '../dsh/workspaces.js'],
  'src/ui/resume-view.ts': ['../dsh/session-browser.js'],
  'src/ui/sanitize.ts': ['node:crypto'],
  'src/ui/session-tree-modal.ts': ['../dsh/types.js'],
  'src/ui/session-tree.ts': ['../dsh/types.js'],
  'src/ui/settings-modal.ts': ['../dsh/defaults.js'],
  'src/ui/status-bar.ts': ['../dsh/dock-status.js', '../dsh/status-projector.js'],
  'src/ui/status-dot.ts': ['../dsh/session-status.js'],
  'src/ui/status-groups.ts': ['../dsh/dock-status.js'],
  'src/ui/step-view.ts': ['../dsh/defaults.js', '../dsh/types.js'],
  'src/ui/tool-card-view.ts': ['../dsh/messages.js', '../dsh/types.js', '@deepseek-ai/dsh-attachment'],
  'src/ui/transcript-interaction.ts': ['../dsh/stream-draft.js', '../dsh/types.js'],
  'src/ui/transcript-view.ts': ['../dsh/defaults.js', '../dsh/stream-draft.js', '../dsh/types.js'],
  'src/ui/workspace-tree.ts': ['../dsh/workspaces.js'],
  'src/presets/host.ts': ['../dsh/services.js', '@deepseek-ai/cordis'],
}

export function scanViolations(files: readonly SourceFile[]): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  for (const file of files) {
    const violations = importedSpecifiers(file).filter((specifier) => violationKind(file.path, specifier) !== undefined)
    if (violations.length > 0) result[file.path] = violations.sort()
  }
  return result
}

export function newViolations(actual: Readonly<Record<string, readonly string[]>>, baseline = BASELINE): string[] {
  const errors: string[] = []
  for (const [file, specifiers] of Object.entries(actual)) {
    const allowed = new Set(baseline[file] ?? [])
    for (const specifier of specifiers) {
      if (!allowed.has(specifier)) errors.push(`${file}: new dependency boundary violation on ${specifier}`)
    }
  }
  return errors
}

export function findExplicitAny(files: readonly SourceFile[]): string[] {
  const found: string[] = []
  for (const file of files) {
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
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
  errors.push(...findExplicitAny(allFiles).map((where) => `${where}: explicit any is forbidden in src/test/scripts`))
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`arch check: ${error}\n`)
    process.exitCode = 1
    return
  }
  process.stdout.write(
    `arch check passed (${source.length} source files, ${allFiles.length} total files, baseline ${Object.keys(BASELINE).length} files)\n`,
  )
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main()
}
