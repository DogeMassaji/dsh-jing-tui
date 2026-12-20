/**
 * Manual cleanup for the zero-turn sessions jing used to leave behind.
 *
 * Dry-run by default: it lists candidates and only deletes with `--yes`.
 * Deletion is skipped whenever the writer lock cannot be proven free, so a
 * running TUI or web process never loses a session under its feet.
 *
 * The CLI lives in the repository scripts so it can use the shared English
 * message catalog; session scanning and quarantine deletion stay in the
 * type-checked platform adapter.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  findEmptySessions,
  type PruneCandidate,
  type PruneRemoveResult,
  type PruneScanResult,
  type PruneSkip,
  type PruneSkipReason,
  probeWriterLock,
  removeEmptySessions,
} from '../src/adapters/platform/session-prune.js'
import { en } from '../src/i18n/en.js'
import { I18n, type MessageKey } from '../src/i18n/index.js'

/** Process seams for the script and for tests. */
export interface PruneCliIo {
  out(text: string): void
  err(text: string): void
  env: Readonly<Record<string, string | undefined>>
  cwd: string
  probeLock: (lockPath: string) => Promise<boolean | undefined>
  i18n: I18n
}

interface Args {
  yes: boolean
  all: boolean
  cwd?: string
  help: boolean
}

const FAILURE_REASONS: ReadonlySet<PruneSkipReason> = new Set(['remove-failed', 'unreadable', 'outside-root'])

function hasFailures(skipped: readonly PruneSkip[]): boolean {
  return skipped.some((skip) => FAILURE_REASONS.has(skip.reason))
}

const REASONS: Record<PruneSkipReason, MessageKey> = {
  subagent: 'prune.reason.subagent',
  'cwd-mismatch': 'prune.reason.cwdMismatch',
  'id-mismatch': 'prune.reason.idMismatch',
  'no-log': 'prune.reason.noLog',
  'extra-files': 'prune.reason.extraFiles',
  named: 'prune.reason.named',
  'has-messages': 'prune.reason.hasMessages',
  'has-turns': 'prune.reason.hasTurns',
  'has-events': 'prune.reason.hasEvents',
  locked: 'prune.reason.locked',
  'lock-unknown': 'prune.reason.lockUnknown',
  unreadable: 'prune.reason.unreadable',
  'outside-root': 'prune.reason.outsideRoot',
  'remove-failed': 'prune.reason.removeFailed',
}

function parseArgs(argv: readonly string[], i18n: I18n): Args {
  const args: Args = { yes: false, all: false, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) continue
    switch (arg) {
      case '--yes':
      case '-y':
        args.yes = true
        break
      case '--all':
        args.all = true
        break
      case '--dry-run':
        args.yes = false
        break
      case '--help':
      case '-h':
        args.help = true
        break
      case '--cwd': {
        const next = argv[index + 1]
        if (next === undefined) throw new Error(i18n.t('prune.error.cwdMissing'))
        args.cwd = next
        index += 1
        break
      }
      default:
        if (arg.startsWith('--cwd=')) {
          const value = arg.slice('--cwd='.length)
          if (value === '') throw new Error(i18n.t('prune.error.cwdMissing'))
          args.cwd = value
        } else {
          throw new Error(i18n.t('prune.error.unknownArg', { arg }))
        }
    }
  }
  return args
}

/** Strip terminal control sequences from on-disk strings before echoing them. */
function safeText(text: string): string {
  return text
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatTime(createdAt: number | undefined): string {
  if (createdAt === undefined) return '--'
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return '--'
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function printCandidates(io: PruneCliIo, candidates: readonly PruneCandidate[]): void {
  if (candidates.length === 0) {
    io.out(io.i18n.t('prune.empty'))
    return
  }
  io.out(io.i18n.t('prune.candidates', { count: candidates.length }))
  for (const candidate of candidates) {
    io.out(
      `  - ${safeText(candidate.id)}  ${safeText(candidate.cwd ?? '--')}  ${formatTime(candidate.createdAt)}  ${formatBytes(candidate.bytes)}`,
    )
  }
}

function printSkips(io: PruneCliIo, skipped: readonly PruneSkip[]): void {
  if (skipped.length === 0) return
  io.out(io.i18n.t('prune.skipped', { count: skipped.length }))
  for (const skip of skipped) {
    const reason = io.i18n.t(REASONS[skip.reason])
    const detail = skip.detail === undefined || skip.detail === '' ? '' : ` (${safeText(skip.detail)})`
    io.out(`  - ${safeText(skip.id ?? skip.dir)}  ${reason}${detail}`)
  }
}

/** Run one CLI invocation; returns the process exit code. */
export async function runPrune(argv: readonly string[], overrides: Partial<PruneCliIo> = {}): Promise<number> {
  const io: PruneCliIo = {
    out: (text) => console.log(text),
    err: (text) => console.error(text),
    env: process.env,
    cwd: process.cwd(),
    probeLock: probeWriterLock,
    i18n: new I18n(en),
    ...overrides,
  }
  let args: Args
  try {
    args = parseArgs(argv, io.i18n)
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error))
    io.err(io.i18n.t('prune.usage'))
    return 2
  }
  if (args.help) {
    io.out(io.i18n.t('prune.usage'))
    return 0
  }

  const home = io.env.DSH_HOME ?? join(homedir(), '.dsh')
  const root = join(home, 'sessions')
  const cwd = resolve(args.cwd ?? io.cwd)

  io.out(io.i18n.t('prune.root', { root: safeText(root) }))
  io.out(args.all ? io.i18n.t('prune.scope.all') : io.i18n.t('prune.scope.cwd', { cwd: safeText(cwd) }))

  let scan: PruneScanResult
  try {
    scan = await findEmptySessions({
      root,
      ...(args.all ? { all: true } : { cwd }),
      probeLock: io.probeLock,
    })
  } catch (error) {
    io.err(io.i18n.t('prune.error.readFailed', { reason: error instanceof Error ? error.message : String(error) }))
    return 1
  }
  printCandidates(io, scan.candidates)
  // A scoped run reads the whole corpus to filter by header cwd; every other
  // workspace is simply out of scope, not an actionable skip.
  const shown = args.all ? scan.skipped : scan.skipped.filter((skip) => skip.reason !== 'cwd-mismatch')
  const outOfScope = scan.skipped.length - shown.length
  printSkips(io, shown)
  if (outOfScope > 0) io.out(io.i18n.t('prune.otherWorkspaces', { count: outOfScope }))
  const scanFailed = hasFailures(shown)

  if (!args.yes) {
    io.out(io.i18n.t('prune.dryRun'))
    return scanFailed ? 1 : 0
  }
  if (scan.candidates.length === 0) return scanFailed ? 1 : 0

  let result: PruneRemoveResult
  try {
    result = await removeEmptySessions(scan.candidates, { root, probeLock: io.probeLock })
  } catch (error) {
    io.err(io.i18n.t('prune.error.removeFailed', { reason: error instanceof Error ? error.message : String(error) }))
    return 1
  }
  if (result.removed.length > 0) {
    io.out(io.i18n.t('prune.removed', { count: result.removed.length }))
    for (const dir of result.removed) io.out(`  - ${safeText(dir)}`)
  } else {
    io.out(io.i18n.t('prune.noneRemoved'))
  }
  printSkips(io, result.skipped)
  return scanFailed || hasFailures(result.skipped) ? 1 : 0
}
