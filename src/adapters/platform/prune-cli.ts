/**
 * Manual cleanup for the zero-turn sessions jing used to leave behind.
 *
 * Dry-run by default: it lists candidates and only deletes with `--yes`.
 * Deletion is skipped whenever the writer lock cannot be proven free, so a
 * running TUI or web process never loses a session under its feet.
 *
 * Kept in the adapter layer so the CLI is type-checked and testable; the
 * `scripts/` entry point only wires process streams into {@link runPrune}.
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
} from './session-prune.js'

/** Process seams for the script and for tests. */
export interface PruneCliIo {
  out(text: string): void
  err(text: string): void
  env: Readonly<Record<string, string | undefined>>
  cwd: string
  probeLock: (lockPath: string) => Promise<boolean | undefined>
}

export const PRUNE_USAGE = `用法：npm run prune -- [选项]

列出并删除空会话（零轮对话、未命名、未被写锁持有）。默认只列出。

选项：
  --yes          真正删除（默认 dry-run）
  --all          扫描全部 workspace（默认只看 --cwd 或当前目录）
  --cwd <path>   指定 workspace 路径
  --dry-run      只列出（默认）
  -h, --help     显示本帮助`

interface Args {
  yes: boolean
  all: boolean
  cwd?: string
  help: boolean
}

const REASONS: Record<PruneSkipReason, string> = {
  subagent: '子代理会话，不处理',
  'cwd-mismatch': '不属于当前 workspace',
  'id-mismatch': '目录名与 header id 不一致',
  'no-log': '没有会话日志',
  'extra-files': '目录里有额外文件',
  named: '已命名（/rename 过的会话）',
  'has-messages': '已有消息',
  'has-turns': '已有轮次',
  'has-events': '包含不可识别的非空事件',
  locked: '写锁被占用',
  'lock-unknown': '无法确认写锁状态',
  unreadable: '日志无法读取',
  'outside-root': '路径不在会话根目录内',
  'remove-failed': '删除失败',
}

function parseArgs(argv: readonly string[]): Args {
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
        if (next === undefined) throw new Error('--cwd 缺少路径')
        args.cwd = next
        index += 1
        break
      }
      default:
        if (arg.startsWith('--cwd=')) {
          const value = arg.slice('--cwd='.length)
          if (value === '') throw new Error('--cwd 缺少路径')
          args.cwd = value
        } else {
          throw new Error(`未知参数：${arg}`)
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
    io.out('没有可删除的空会话。')
    return
  }
  io.out(`可删除的空会话：${candidates.length} 个`)
  for (const candidate of candidates) {
    io.out(
      `  - ${safeText(candidate.id)}  ${safeText(candidate.cwd ?? '--')}  ${formatTime(candidate.createdAt)}  ${formatBytes(candidate.bytes)}`,
    )
  }
}

function printSkips(io: PruneCliIo, skipped: readonly PruneSkip[]): void {
  if (skipped.length === 0) return
  io.out(`跳过：${skipped.length} 个`)
  for (const skip of skipped) {
    const detail = skip.detail === undefined ? '' : `（${skip.detail}）`
    io.out(`  - ${safeText(skip.id ?? skip.dir)}  ${REASONS[skip.reason]}${safeText(detail)}`)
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
    ...overrides,
  }
  let args: Args
  try {
    args = parseArgs(argv)
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error))
    io.err(PRUNE_USAGE)
    return 2
  }
  if (args.help) {
    io.out(PRUNE_USAGE)
    return 0
  }

  const home = io.env.DSH_HOME ?? join(homedir(), '.dsh')
  const root = join(home, 'sessions')
  const cwd = resolve(args.cwd ?? io.cwd)

  io.out(`会话根目录：${safeText(root)}`)
  io.out(args.all ? '范围：全部 workspace' : `范围：${safeText(cwd)}`)

  let scan: PruneScanResult
  try {
    scan = await findEmptySessions({
      root,
      ...(args.all ? { all: true } : { cwd }),
      probeLock: io.probeLock,
    })
  } catch (error) {
    io.err(`读取会话目录失败：${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  printCandidates(io, scan.candidates)
  // A scoped run reads the whole corpus to filter by header cwd; every other
  // workspace is simply out of scope, not an actionable skip.
  const shown = args.all ? scan.skipped : scan.skipped.filter((skip) => skip.reason !== 'cwd-mismatch')
  const outOfScope = scan.skipped.length - shown.length
  printSkips(io, shown)
  if (outOfScope > 0) {
    io.out(`另有 ${outOfScope} 个其他 workspace 的会话未列出（加 --all 可查看）。`)
  }

  if (!args.yes) {
    io.out('dry-run：未删除任何文件。加 --yes 执行删除。')
    return 0
  }
  if (scan.candidates.length === 0) return 0

  let result: PruneRemoveResult
  try {
    result = await removeEmptySessions(scan.candidates, { root, probeLock: io.probeLock })
  } catch (error) {
    io.err(`删除会话失败：${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  if (result.removed.length > 0) {
    io.out(`已删除：${result.removed.length} 个`)
    for (const dir of result.removed) io.out(`  - ${safeText(dir)}`)
  } else {
    io.out('没有文件被删除。')
  }
  printSkips(io, result.skipped)
  return 0
}
