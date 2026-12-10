/**
 * Reclaim one session that this process created but never used.
 *
 * A new DSH session cannot stay off disk: `dsh-permission-presets` pins the
 * initial permission preset on `agent/created`, and the first append
 * materializes the JSONL log. The reclaim path therefore deletes that log
 * again once its handle has been disposed — but only when the session is still
 * empty by the prune rules (no message, turn, title or unknown event).
 *
 * Deletion deliberately goes through {@link findEmptySessions} /
 * {@link removeEmptySessions} instead of rebuilding the
 * `<root>/<workspace>/<id>` layout here: those own the containment, symlink,
 * extra-file and header-identity checks.
 */
import {
  findEmptySessions,
  probeWriterLock,
  removeEmptySessions,
  type PruneScanOptions,
} from './session-prune.js'

/** What happened to one reclaim attempt. */
export type ReclaimOutcome = 'removed' | 'kept' | 'failed'

export interface ReclaimOptions {
  /** Session root, normally `$DSH_HOME/sessions`. */
  root: string
  /** Test seam; defaults to {@link postDisposeProbe}. */
  probeLock?: (lockPath: string) => Promise<boolean | undefined>
  /** Test seam over the scan. */
  scan?: (options: PruneScanOptions) => ReturnType<typeof findEmptySessions>
  /** Test seam over the removal. */
  remove?: typeof removeEmptySessions
}

/**
 * The caller has already disposed the only write handle it owns, so the
 * session cannot be locked by this process. Windows has no `flock` probe at
 * all (`probeWriterLock` returns undefined there), and refusing on
 * `lock-unknown` would make reclaim a POSIX-only feature. POSIX keeps the real
 * probe so a concurrently opened writer still wins.
 */
export async function postDisposeProbe(lockPath: string): Promise<boolean | undefined> {
  if (process.platform === 'win32') return false
  return probeWriterLock(lockPath)
}

/**
 * Delete one session if it is still empty by the prune rules.
 *
 * @returns `removed` when the log directory was deleted, `kept` when the
 * session no longer exists or contains user content, and `failed` when the
 * scan or removal threw.
 */
export async function reclaimUnusedSession(
  sessionId: string,
  options: ReclaimOptions,
): Promise<ReclaimOutcome> {
  const probeLock = options.probeLock ?? postDisposeProbe
  try {
    const scan = await (options.scan ?? findEmptySessions)({
      root: options.root,
      all: true,
      sessionId,
      probeLock,
    })
    const candidate = scan.candidates.find((row) => row.id === sessionId)
    if (candidate === undefined) return 'kept'
    const result = await (options.remove ?? removeEmptySessions)([candidate], {
      root: options.root,
      probeLock,
    })
    return result.removed.length > 0 ? 'removed' : 'kept'
  } catch {
    return 'failed'
  }
}
