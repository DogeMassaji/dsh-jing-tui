import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, resolve } from 'node:path'

/** How many parent directories `readGitBranch` inspects before giving up. */
const MAX_DEPTH = 32

/**
 * Branch name from the contents of a `.git/HEAD` file.
 *
 * A symbolic ref yields the name after `refs/heads/` (branches may contain
 * slashes, e.g. `feature/login`); any other ref yields its last segment
 * (`refs/tags/v1` → `v1`). A detached HEAD — a bare object id — yields the
 * seven-character short form, which is what a terminal normally shows.
 */
export function parseGitHead(head: string): string | undefined {
  const value = head.trim()
  if (value === '') return undefined
  if (value.startsWith('ref:')) {
    const ref = value.slice('ref:'.length).trim()
    if (ref === '') return undefined
    if (ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length) || undefined
    return basename(ref)
  }
  if (/^[0-9a-f]{7,40}$/iu.test(value)) return value.slice(0, 7).toLowerCase()
  return undefined
}

/**
 * Current branch of the repository containing `cwd`, or undefined when the
 * directory is not inside a work tree.
 *
 * The lookup walks up to the filesystem root because a session workspace is
 * often a subdirectory of the repository. Both `.git` shapes are supported: a
 * directory (ordinary clone) and a file (`gitdir: …`, used by linked worktrees
 * and submodules). Every read is best effort — an unreadable or malformed
 * repository degrades to undefined instead of breaking the status bar.
 */
export function readGitBranch(cwd: string): string | undefined {
  let directory = resolve(cwd)
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const branch = branchAt(directory)
    if (branch !== undefined) return branch
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
  return undefined
}

function branchAt(directory: string): string | undefined {
  const gitPath = resolve(directory, '.git')
  try {
    const stat = statSync(gitPath)
    if (stat.isDirectory()) return parseGitHead(readText(resolve(gitPath, 'HEAD')))
    if (stat.isFile()) {
      const gitDir = parseGitDir(readText(gitPath), directory)
      return gitDir === undefined ? undefined : parseGitHead(readText(resolve(gitDir, 'HEAD')))
    }
    return undefined
  } catch {
    return undefined
  }
}

/** Resolve the `gitdir: <path>` pointer of a `.git` file, relative to the work tree. */
function parseGitDir(contents: string, workTree: string): string | undefined {
  const match = /^gitdir:\s*(.+)$/u.exec(contents.trim())
  if (match?.[1] === undefined) return undefined
  const target = match[1].trim()
  if (target === '') return undefined
  return isAbsolute(target) ? target : resolve(workTree, target)
}

function readText(path: string): string {
  return readFileSync(path, 'utf8')
}
