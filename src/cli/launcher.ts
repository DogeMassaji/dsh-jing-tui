import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readPackageVersion } from '../version.js'

export const PACKAGE_NAME = 'dsh-jing-tui'
export const PROFILE_NAME = 'dsh-jing-tui'
export const BIN_NAME = 'jing-tui'

export type ProcessMode = 'inherit' | 'capture'

export interface ProcessResult {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: NodeJS.ErrnoException
}

export type ProcessRunner = (command: string, args: readonly string[], mode: ProcessMode) => Promise<ProcessResult>

export interface LauncherDeps {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly homeDir?: () => string
  readonly exists?: (path: string) => boolean
  readonly readFile?: (path: string) => string
  readonly run?: ProcessRunner
  readonly stdout?: (text: string) => void
  readonly stderr?: (text: string) => void
  readonly readVersion?: () => string | undefined
}

export type LauncherOutcome =
  { readonly kind: 'exit'; readonly code: number } | { readonly kind: 'signal'; readonly signal: NodeJS.Signals }

export interface ProfilePaths {
  readonly home: string
  readonly dir: string
  readonly manifest: string
  readonly installedManifest: string
}

type Writer = (text: string) => void

/** Quote one argument for cmd.exe's space-joined command line on Windows. */
function quoteWindowsArgument(value: string): string {
  if (value === '') return '""'
  if (!/[\s"^]/u.test(value)) return value
  return `"${value.replace(/(\\*)"/gu, '$1$1\\"').replace(/(\\+)$/u, '$1$1')}"`
}

/** Spawn a child with inherited stdio or captured-and-forwarded output. */
export const spawnProcess: ProcessRunner = (command, args, mode) => {
  return new Promise((resolveResult) => {
    let settled = false
    const finish = (result: ProcessResult): void => {
      if (settled) return
      settled = true
      resolveResult(result)
    }
    const isWindows = process.platform === 'win32'
    const commandLine = [command, ...args].map(quoteWindowsArgument).join(' ')
    const child = spawn(isWindows ? commandLine : command, isWindows ? [] : [...args], {
      stdio: mode === 'inherit' ? 'inherit' : ['inherit', 'pipe', 'pipe'],
      shell: isWindows,
    })
    let stdout = ''
    let stderr = ''
    if (mode === 'capture') {
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        stdout += chunk
        process.stdout.write(chunk)
      })
      child.stderr?.on('data', (chunk: string) => {
        stderr += chunk
        process.stderr.write(chunk)
      })
    }
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({ code: null, signal: null, stdout, stderr, error })
    })
    child.on('close', (code, signal) => {
      finish({ code, signal, stdout, stderr })
    })
  })
}

/** Resolve `$DSH_HOME` (defaults to `~/.dsh`) and the dedicated profile paths. */
export function resolveProfilePaths(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: () => string = homedir,
): ProfilePaths {
  const configured = env.DSH_HOME
  const home = configured !== undefined && configured !== '' ? resolve(configured) : join(homeDir(), '.dsh')
  const dir = join(home, 'profiles', PROFILE_NAME)
  return {
    home,
    dir,
    manifest: join(dir, 'package.json'),
    installedManifest: join(dir, 'node_modules', ...PACKAGE_NAME.split('/'), 'package.json'),
  }
}

/** Whether the dedicated profile and its installed bundle manifest are present and readable. */
export function isProfileReady(paths: ProfilePaths, deps: Pick<LauncherDeps, 'exists' | 'readFile'> = {}): boolean {
  const exists = deps.exists ?? existsSync
  const readFile = deps.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  if (!exists(paths.manifest) || !exists(paths.installedManifest)) return false
  try {
    const parsed: unknown = JSON.parse(readFile(paths.installedManifest))
    return typeof parsed === 'object' && parsed !== null && (parsed as { name?: unknown }).name === PACKAGE_NAME
  } catch {
    return false
  }
}

/** Read the installed bundle's package version, or undefined when missing or unreadable. */
function readInstalledVersion(paths: ProfilePaths, deps: Pick<LauncherDeps, 'readFile'> = {}): string | undefined {
  const readFile = deps.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  try {
    const parsed: unknown = JSON.parse(readFile(paths.installedManifest))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const version = (parsed as { version?: unknown }).version
    return typeof version === 'string' && version !== '' ? version : undefined
  } catch {
    return undefined
  }
}

/** Arguments for booting the dedicated DSH profile with app arguments appended verbatim. */
export function launchArgs(args: readonly string[]): string[] {
  return ['--profile', PROFILE_NAME, ...args]
}

/** Arguments for first-run profile initialization through DSH's plugin manager. */
export function bootstrapArgs(spec: string, workspaceRoot = false): string[] {
  return ['plugin', '--profile', PROFILE_NAME, 'add', ...(workspaceRoot ? ['-w'] : []), spec]
}

function describeDshFailure(error: NodeJS.ErrnoException): string {
  if (error.code === 'ENOENT') {
    return [
      `${BIN_NAME}: dsh was not found. Install DeepSeek Harness first:`,
      '  npm install -g @deepseek-ai/dsh',
    ].join('\n')
  }
  return `${BIN_NAME}: could not run dsh: ${error.message}`
}

function combinedOutput(result: ProcessResult): string {
  return `${result.stdout}\n${result.stderr}`
}

async function installProfilePackage(
  action: 'initialize' | 'update',
  spec: string,
  run: ProcessRunner,
  stdout: Writer,
  stderr: Writer,
): Promise<boolean> {
  let result = await run('dsh', bootstrapArgs(spec), 'capture')
  if (result.error !== undefined) {
    stderr(`${describeDshFailure(result.error)}\n`)
    return false
  }
  if (result.code !== 0 && combinedOutput(result).includes('ERR_PNPM_ADDING_TO_ROOT')) {
    stdout(`${BIN_NAME}: pnpm refused to add to the workspace root; retrying with -w…\n`)
    result = await run('dsh', bootstrapArgs(spec, true), 'capture')
    if (result.error !== undefined) {
      stderr(`${describeDshFailure(result.error)}\n`)
      return false
    }
  }
  if (result.code !== 0) {
    const code = result.code === null ? 'unknown' : String(result.code)
    const signal = result.signal === null ? '' : ` (${result.signal})`
    stderr(
      [
        `${BIN_NAME}: failed to ${action} the ${PROFILE_NAME} profile (exit ${code}${signal}). Retry manually:`,
        `  dsh plugin --profile ${PROFILE_NAME} add ${spec}`,
        '',
      ].join('\n'),
    )
    return false
  }
  return true
}

function verifyInstalledProfile(
  version: string | undefined,
  paths: ProfilePaths,
  deps: Pick<LauncherDeps, 'exists' | 'readFile'>,
  stderr: Writer,
): boolean {
  if (!isProfileReady(paths, deps)) {
    stderr(
      `${BIN_NAME}: dsh reported success, but the ${PROFILE_NAME} profile is still missing ${paths.installedManifest}.\n`,
    )
    return false
  }
  if (version === undefined) return true
  const installed = readInstalledVersion(paths, deps)
  if (installed !== version) {
    stderr(
      `${BIN_NAME}: dsh reported success, but the ${PROFILE_NAME} profile still has ${PACKAGE_NAME}@${installed ?? 'an unreadable version'} (expected ${version}).\n`,
    )
    return false
  }
  return true
}

export function helpText(): string {
  return [
    `Usage: ${BIN_NAME} [dsh-app-args...]`,
    '',
    `Start the ${BIN_NAME} frontend in the dedicated "${PROFILE_NAME}" DSH profile.`,
    'Arguments are forwarded to:',
    '',
    `  dsh --profile ${PROFILE_NAME} [args...]`,
    '',
    'On first run, the profile is initialized through:',
    '',
    `  dsh plugin --profile ${PROFILE_NAME} add ${PACKAGE_NAME}@<version>`,
    '',
    'When the installed profile package version differs from the launcher version,',
    `starting the launcher automatically synchronizes the ${PROFILE_NAME} package`,
    "to the launcher version without modifying the profile's cordis.patch.yml or user settings.",
    'The dsh plugin command above is only needed for manual installation or recovery.',
    '',
    'This requires dsh in PATH; first-run setup also requires pnpm.',
    '',
    'Options:',
    '  -h, --help       Show this help and exit',
    '  -V, --version    Show the launcher version and exit',
    '',
  ].join('\n')
}

/**
 * Boot the dedicated DSH profile, initializing it on first run when needed.
 * All non-launcher arguments are handed to `dsh --profile dsh-jing-tui`.
 */
export async function runLauncher(argv: readonly string[], deps: LauncherDeps = {}): Promise<LauncherOutcome> {
  const stdout = deps.stdout ?? ((text: string) => process.stdout.write(text))
  const stderr = deps.stderr ?? ((text: string) => process.stderr.write(text))
  const readVersion = deps.readVersion ?? (() => readPackageVersion(new URL('../../package.json', import.meta.url)))
  const version = readVersion()

  if (argv[0] === '-h' || argv[0] === '--help') {
    stdout(helpText())
    return { kind: 'exit', code: 0 }
  }
  if (argv[0] === '-V' || argv[0] === '--version') {
    stdout(`${BIN_NAME} ${version ?? 'unknown'}\n`)
    return { kind: 'exit', code: 0 }
  }

  const env = deps.env ?? process.env
  const paths = resolveProfilePaths(env, deps.homeDir)
  const run = deps.run ?? spawnProcess

  const profileReady = isProfileReady(paths, deps)
  const installedVersion = profileReady ? readInstalledVersion(paths, deps) : undefined
  const isUpdate = profileReady && version !== undefined && installedVersion !== version

  if (!profileReady || isUpdate) {
    const action = isUpdate ? 'update' : 'initialize'
    const spec = `${PACKAGE_NAME}@${version ?? 'latest'}`
    stdout(`${BIN_NAME}: ${isUpdate ? 'updating' : 'setting up'} the ${PROFILE_NAME} profile (${spec})…\n`)
    if (!(await installProfilePackage(action, spec, run, stdout, stderr))) {
      return { kind: 'exit', code: 1 }
    }
    if (!verifyInstalledProfile(version, paths, deps, stderr)) {
      return { kind: 'exit', code: 1 }
    }
  }

  const result = await run('dsh', launchArgs(argv), 'inherit')
  if (result.error !== undefined) {
    stderr(`${describeDshFailure(result.error)}\n`)
    return { kind: 'exit', code: 1 }
  }
  if (result.signal !== null) {
    return { kind: 'signal', signal: result.signal }
  }
  return { kind: 'exit', code: result.code ?? 1 }
}
