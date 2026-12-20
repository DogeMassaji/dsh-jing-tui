/**
 * Cold-session activity clock.
 *
 * The live `SessionStatusStore` knows every session this process observed, but
 * `/resume` and the workspace board also list sessions loaded from disk. Their
 * only cheap timestamp is the materialized log's mtime, exposed by the optional
 * `sessionPersistence` service as `location.path`. This module resolves those
 * paths with a bounded number of `stat` calls, caching per `id + revision` so a
 * repaint does not touch the filesystem again.
 *
 * The persistence service is optional; a missing service, missing location or
 * failed stat simply leaves that row without a value so the caller can fall
 * back to `createdAt`.
 *
 * @module dsh/last-activity
 */
import { stat } from 'node:fs/promises'
import type { SessionPersistenceLike, SessionPersistenceSnapshotLike } from './services.js'

export interface LastActivityOptions {
  /** Late-bound probe: the host service may mount after the TUI starts. */
  persistence?: () => SessionPersistenceLike | undefined
  /** Injected for tests; defaults to `fs.promises.stat(path).mtimeMs`. */
  statFile?: (path: string) => Promise<{ mtimeMs: number }>
  /** Parallel stat calls per resolve; defaults to 8. */
  concurrency?: number
  /** Maximum cached `id + revision` mtimes; defaults to 1024. */
  maxEntries?: number
}

export const DEFAULT_LAST_ACTIVITY_CACHE_ENTRIES = 1024

interface CacheEntry {
  readonly revision: string
  readonly mtime: number
}

/** Resolve persisted session activity without reading a single event log. */
export class LastActivityIndex {
  private readonly cache = new Map<string, CacheEntry>()
  /** Persistence instance whose revisions the cache entries came from. */
  private service: SessionPersistenceLike | undefined
  private readonly statFile: (path: string) => Promise<{ mtimeMs: number }>
  private readonly concurrency: number
  private readonly maxEntries: number

  constructor(private readonly options: LastActivityOptions = {}) {
    this.statFile = options.statFile ?? ((path) => stat(path))
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? 8))
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_LAST_ACTIVITY_CACHE_ENTRIES))
  }

  /** Number of cached mtime rows retained (diagnostic/test seam). */
  get cachedCount(): number {
    return this.cache.size
  }

  /**
   * Map each requested id to its artifact mtime. Ids without a snapshot, a
   * materialized path or a usable mtime are omitted.
   */
  async resolve(ids: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const result = new Map<string, number>()
    if (ids.length === 0) return result
    const service = this.options.persistence?.()
    if (service === undefined) return result
    // Revisions are only comparable inside one persistence instance.
    if (this.service !== service) {
      this.cache.clear()
      this.service = service
    }

    const snapshots = await this.snapshots(service, ids)
    const pending: Array<{ id: string; snapshot: SessionPersistenceSnapshotLike }> = []
    for (const id of ids) {
      const snapshot = snapshots.get(id)
      if (snapshot === undefined) continue
      const revision = String(snapshot.revision)
      const cached = this.cache.get(id)
      if (cached !== undefined && cached.revision === revision) {
        this.cache.delete(id)
        this.cache.set(id, cached)
        result.set(id, cached.mtime)
        continue
      }
      if (snapshot.location?.path === undefined) continue
      pending.push({ id, snapshot })
    }

    await runPool(pending, this.concurrency, async ({ id, snapshot }) => {
      const path = snapshot.location?.path
      if (path === undefined) return
      try {
        const { mtimeMs } = await this.statFile(path)
        if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) return
        const revision = String(snapshot.revision)
        this.cache.delete(id)
        this.cache.set(id, { revision, mtime: mtimeMs })
        while (this.cache.size > this.maxEntries) {
          const oldest = this.cache.keys().next().value
          if (oldest === undefined) break
          this.cache.delete(oldest)
        }
        result.set(id, mtimeMs)
      } catch {
        // A missing or unreadable artifact keeps the createdAt fallback.
      }
    })

    return result
  }

  /** Drop every cached mtime, for example after a profile switch. */
  clear(): void {
    this.cache.clear()
  }

  private async snapshots(
    service: SessionPersistenceLike,
    ids: readonly string[],
  ): Promise<Map<string, SessionPersistenceSnapshotLike>> {
    const snapshots = new Map<string, SessionPersistenceSnapshotLike>()
    if (service.list !== undefined) {
      try {
        for (const snapshot of await service.list()) {
          snapshots.set(String(snapshot.header.id), snapshot)
        }
      } catch {
        // Fall through to per-id stat when the listing itself is unavailable.
      }
    }
    const missing = ids.filter((id) => !snapshots.has(id))
    if (missing.length > 0 && service.stat !== undefined) {
      const stat = service.stat.bind(service)
      await runPool(missing, this.concurrency, async (id) => {
        try {
          const snapshot = await stat(id)
          if (snapshot !== undefined) snapshots.set(id, snapshot)
        } catch {
          // One unreadable snapshot must not hide the rest.
        }
      })
    }
    return snapshots
  }
}

async function runPool<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  const workers = Math.max(1, Math.min(limit, items.length))
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (true) {
        const index = cursor
        cursor += 1
        const item = items[index]
        if (item === undefined) return
        await worker(item)
      }
    }),
  )
}
