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
  type PruneRemoveResult,
  type PruneScanOptions,
  type PruneSkipReason,
} from './session-prune.js'

/** What happened to one reclaim attempt. */
export type ReclaimStatus = 'removed' | 'kept' | 'failed'

export interface ReclaimResult {
  readonly status: ReclaimStatus
  /** Why a reclaim failed or was declined; for the runtime's diagnostic line. */
  readonly reason?: string
}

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
 * The caller has already disposed the only write handle it owns, so this
 * process cannot still hold the writer lock. Windows has no `flock` probe at
 * all (`probeWriterLock` returns undefined there), and refusing on
 * `lock-unknown` would make reclaim a POSIX-only feature. The cross-process
 * guarantee on Windows is weaker: a concurrent writer is only caught by the
 * filesystem refusing the delete, which then reports `failed`.
 */
export async function postDisposeProbe(lockPath: string): Promise<boolean | undefined> {
  if (process.platform === 'win32') return false
  return probeWriterLock(lockPath)
}

/** Skip reasons that mean "cannot determine whether this is ours" — a failure. */
function isUndecidable(reason: PruneSkipReason): boolean {
  return reason === 'unreadable' || reason === 'outside-root'
}

/** Skip reasons that mean the delete itself could not happen. */
function isRemovalFailure(result: PruneRemoveResult): string | undefined {
  const failure = result.skipped.find(
    (row) => row.reason === 'remove-failed' || row.reason === 'unreadable' || row.reason === 'outside-root',
  )
  return failure?.reason
}

/**
 * Delete one session if it is still empty by the prune rules.
 *
 * @returns `removed` when the log directory was deleted, `kept` when the
 * session contains user content or a live writer, and `failed` when discovery
 * or deletion could not be completed; `reason` carries the diagnostic.
 */
export async function reclaimUnusedSession(
  sessionId: string,
  options: ReclaimOptions,
): Promise<ReclaimResult> {
  const probeLock = options.probeLock ?? postDisposeProbe
  try {
    const scan = await (options.scan ?? findEmptySessions)({
      root: options.root,
      all: true,
      sessionId,
      probeLock,
    })
    const candidate = scan.candidates.find((row) => row.id === sessionId)
    if (candidate === undefined) {
      const skipped = scan.skipped.find((row) => row.id === sessionId)
      if (skipped !== undefined && isUndecidable(skipped.reason)) {
        return { status: 'failed', reason: skipped.reason }
      }
      return { status: 'kept', ...(skipped === undefined ? {} : { reason: skipped.reason }) }
    }
    const result = await (options.remove ?? removeEmptySessions)([candidate], {
      root: options.root,
      probeLock,
    })
    if (result.removed.length > 0) return { status: 'removed' }
    const failure = isRemovalFailure(result)
    if (failure !== undefined) return { status: 'failed', reason: failure }
    const skipped = result.skipped[0]
    return { status: 'kept', ...(skipped === undefined ? {} : { reason: skipped.reason }) }
  } catch (error) {
    return { status: 'failed', reason: error instanceof Error ? error.message : String(error) }
  }
}
