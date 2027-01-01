import type { PendingSubmission } from '../core/ports/session.js'
import { type LocalTranscriptEntry, mergeLocalEntries } from '../core/transcript/overlay.js'
import type { StatusSnapshot } from '../core/transcript/status.js'
import type { StreamDraft } from '../core/transcript/stream-draft.js'
import type { NoticeMessageKey, TranscriptEntry, TranscriptState } from '../core/transcript/types.js'
import type { NoticeLevel } from './notice-service.js'

/** Immutable read-only presentation selector returned by the store. */
export interface SessionPresentationSnapshot {
  readonly baseState: TranscriptState | undefined
  /** Committed base state merged with local notice/pending overlay. */
  readonly state: TranscriptState | undefined
  readonly draft: StreamDraft | undefined
  readonly status: StatusSnapshot | undefined
  readonly pending: readonly PendingSubmission[]
  readonly overlayVersion: number
  readonly baseVersion: number
  readonly version: number
  readonly runningToolCount: number
}

export interface SessionPresentationStats {
  /** Number of overlay/base merges performed since construction. */
  readonly mergeCount: number
  /** Number of overlay sort passes performed since construction. */
  readonly overlaySortCount: number
  /** Number of base turn-index scans performed since construction. */
  readonly turnIndexBuildCount: number
}

export interface SessionPresentationStoreOptions {
  /** Called once the first durable content signal for a session is observed. */
  readonly markUsed?: (sessionId: string) => void
  /** Maximum local notice/pending overlay rows retained; defaults to 256. */
  readonly maxLocalEntries?: number
  /** Maximum session ids remembered for the one-shot used signal; defaults to 1024. */
  readonly maxUsedSessions?: number
}

export interface ContentSignal {
  readonly sessionId: string
  readonly hasContent: boolean
}

interface TurnAnchor {
  readonly seq: number
  readonly turn: number
}

function samePendingList(a: readonly PendingSubmission[], b: readonly PendingSubmission[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index]
    const right = b[index]
    if (left === right) continue
    if (
      left === undefined ||
      right === undefined ||
      left.messageId !== right.messageId ||
      left.mode !== right.mode ||
      left.text !== right.text ||
      left.time !== right.time ||
      left.images.length !== right.images.length
    ) {
      return false
    }
  }
  return true
}

/**
 * Owner of the active session's presentation state.
 *
 * The store keeps the committed transcript base separate from the local
 * notice/pending overlay, stream draft and status snapshot. Merged states are
 * cached by `(baseState, overlayVersion)`, so draft/status updates or an
 * unchanged streaming frame never re-sort or re-merge the overlay. Running
 * animation is answered from the fold's running-tool count and the draft
 * thinking state without scanning transcript entries.
 */
export class SessionPresentationStore {
  private base: TranscriptState | undefined
  private draftValue: StreamDraft | undefined
  private statusValue: StatusSnapshot | undefined
  private localEntriesValue: LocalTranscriptEntry[] = []
  private readonly pendingEntries = new Map<string, LocalTranscriptEntry>()
  private pending: PendingSubmission[] = []
  private localSeq = 0
  private baseVersionValue = 0
  private overlayVersionValue = 0
  private localVersion = 0
  private versionValue = 0
  private readonly markUsed: ((sessionId: string) => void) | undefined
  private readonly maxLocalEntries: number
  private readonly maxUsedSessions: number
  private readonly usedSessions = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private sortedLocalsCache: { localVersion: number; locals: LocalTranscriptEntry[] } | undefined
  private turnAnchorsCache: { base: TranscriptState; anchors: readonly TurnAnchor[] } | undefined
  private mergeCache: { base: TranscriptState; overlayVersion: number; state: TranscriptState } | undefined
  private snapshotCache: { version: number; snapshot: SessionPresentationSnapshot } | undefined
  private runningToolCache: { base: TranscriptState; count: number } | undefined
  private mergeCount = 0
  private overlaySortCount = 0
  private turnIndexBuildCount = 0

  constructor(options: SessionPresentationStoreOptions = {}) {
    this.markUsed = options.markUsed
    this.maxLocalEntries = Math.max(1, Math.floor(options.maxLocalEntries ?? DEFAULT_MAX_LOCAL_ENTRIES))
    this.maxUsedSessions = Math.max(1, Math.floor(options.maxUsedSessions ?? DEFAULT_MAX_USED_SESSIONS))
  }

  get baseState(): TranscriptState | undefined {
    return this.base
  }

  get state(): TranscriptState | undefined {
    const base = this.base
    if (base === undefined) return undefined
    const overlayVersion = this.overlayVersionValue
    if (
      this.mergeCache !== undefined &&
      this.mergeCache.base === base &&
      this.mergeCache.overlayVersion === overlayVersion
    ) {
      return this.mergeCache.state
    }
    this.mergeCount += 1
    let state: TranscriptState
    if (this.localEntriesValue.length === 0 && this.pendingEntries.size === 0) {
      // No overlay: the committed base is already the final view state.
      state = base
    } else {
      const locals = this.sortedLocals()
      const entries = mergeLocalEntries(base.entries, locals)
      if (base.turnCount > 0) {
        const turnIndexByKey = new Map(base.turnIndexByKey)
        const anchors = this.turnAnchors(base)
        for (const local of locals) {
          // Pending rows are not part of a durable turn; assigning one would
          // group an unsent prompt under the previous turn in /tree.
          if (local.entry.key.startsWith('pending:')) continue
          if (turnIndexByKey.has(local.entry.key)) continue
          let turn: number | undefined
          for (const anchor of anchors) {
            if (anchor.seq > local.afterSeq) break
            turn = anchor.turn
          }
          if (turn !== undefined) turnIndexByKey.set(local.entry.key, turn)
        }
        state = { ...base, entries, turnIndexByKey }
      } else {
        state = { ...base, entries }
      }
    }
    this.mergeCache = { base, overlayVersion, state }
    return state
  }

  get draft(): StreamDraft | undefined {
    return this.draftValue
  }

  get status(): StatusSnapshot | undefined {
    return this.statusValue
  }

  get pendingSubmissions(): readonly PendingSubmission[] {
    return this.pending
  }

  get localEntries(): readonly LocalTranscriptEntry[] {
    return this.localEntriesValue
  }

  get overlayVersion(): number {
    return this.overlayVersionValue
  }

  get baseVersion(): number {
    return this.baseVersionValue
  }

  get version(): number {
    return this.versionValue
  }

  get runningToolCount(): number {
    const base = this.base
    if (base === undefined) return 0
    if (this.runningToolCache?.base === base) return this.runningToolCache.count
    const count = base.runningToolCount
    this.runningToolCache = { base, count }
    return count
  }

  get needsAnimationTick(): boolean {
    const draft = this.draftValue
    if (draft !== undefined && draft.thinking.trim() !== '' && draft.text.trim() === '') return true
    return this.runningToolCount > 0
  }

  get stats(): SessionPresentationStats {
    return {
      mergeCount: this.mergeCount,
      overlaySortCount: this.overlaySortCount,
      turnIndexBuildCount: this.turnIndexBuildCount,
    }
  }

  /** Update the committed transcript base (stream/live fold output). */
  setBaseState(state: TranscriptState | undefined, content?: ContentSignal): void {
    if (content !== undefined) this.noteContentSignal(content.sessionId, content.hasContent)
    if (state === this.base) return
    this.base = state
    this.baseVersionValue += 1
    this.mergeCache = undefined
    this.runningToolCache = undefined
    this.turnAnchorsCache = undefined
    this.bumpVersion()
  }

  setDraft(draft: StreamDraft | undefined): void {
    if (draft === this.draftValue) return
    this.draftValue = draft
    this.bumpVersion()
  }

  setStatus(status: StatusSnapshot | undefined): void {
    if (status === this.statusValue) return
    this.statusValue = status
    this.bumpVersion()
  }

  /** Append one local notice row pinned at the current fold point. */
  appendNotice(
    level: NoticeLevel,
    messageKey: NoticeMessageKey,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    this.localSeq += 1
    this.appendLocal({
      kind: 'notice',
      key: `app-notice:${this.localSeq}`,
      seq: -this.localSeq,
      level,
      messageKey,
      ...(params === undefined ? {} : { params }),
    })
  }

  /** Append one pre-rendered local output row pinned at the current fold point. */
  appendTextNotice(text: string): void {
    this.localSeq += 1
    this.appendLocal({
      kind: 'notice',
      key: `app-notice:${this.localSeq}`,
      seq: -this.localSeq,
      level: 'info',
      text,
    })
  }

  /** Replace the view-only pending rows from the adapter projection. */
  syncPending(nextInput: readonly PendingSubmission[]): void {
    const next =
      nextInput.length > this.maxLocalEntries ? nextInput.slice(nextInput.length - this.maxLocalEntries) : nextInput
    const ids = new Set(next.map((pending) => String(pending.messageId)))
    let changed = false
    for (const id of [...this.pendingEntries.keys()]) {
      if (!ids.has(id)) {
        this.pendingEntries.delete(id)
        changed = true
      }
    }
    for (const pending of next) {
      const id = String(pending.messageId)
      if (this.pendingEntries.has(id)) continue
      this.localSeq += 1
      const entry: TranscriptEntry = {
        kind: 'user',
        key: `pending:${id}`,
        seq: -this.localSeq,
        text: pending.text,
        time: pending.time,
        ...(pending.images.length === 0 ? {} : { images: pending.images }),
        pending: { mode: pending.mode },
      }
      this.pendingEntries.set(id, {
        entry,
        afterSeq: this.base?.lastSeq ?? 0,
      })
      changed = true
    }
    while (this.pendingEntries.size > this.maxLocalEntries) {
      const oldest = this.pendingEntries.keys().next().value
      if (oldest === undefined) break
      this.pendingEntries.delete(oldest)
      changed = true
    }
    if (!samePendingList(this.pending, next)) {
      this.pending = [...next]
      changed = true
    }
    if (this.trimLocalEntriesToBudget()) changed = true
    if (changed) {
      this.localVersion += 1
      this.overlayVersionValue += 1
      this.bumpVersion()
    }
  }

  /** Record a temporary expand/fold overlay change from the transcript view. */
  noteTemporaryExpansionChange(): void {
    this.overlayVersionValue += 1
    this.bumpVersion()
  }

  /**
   * Clear the local notice/pending overlay for a committed session switch.
   * The committed view itself is replaced by the coordinator's one reset.
   */
  clearOverlay(): void {
    this.localEntriesValue = []
    this.pendingEntries.clear()
    this.pending = []
    this.sortedLocalsCache = undefined
    this.localVersion += 1
    this.overlayVersionValue += 1
    this.mergeCache = undefined
    this.bumpVersion()
  }

  /** Content signal reported by the session layer; marks created sessions used once. */
  noteContentSignal(sessionId: string, hasContent: boolean): void {
    if (!hasContent || sessionId === '' || this.usedSessions.has(sessionId)) return
    this.usedSessions.add(sessionId)
    while (this.usedSessions.size > this.maxUsedSessions) {
      const oldest = this.usedSessions.values().next().value
      if (oldest === undefined) break
      this.usedSessions.delete(oldest)
    }
    this.markUsed?.(sessionId)
  }

  /** Subscribe to presentation version bumps (selector invalidation). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Coherent read-only selector snapshot for the current version. */
  snapshot(): SessionPresentationSnapshot {
    if (this.snapshotCache?.version === this.versionValue) return this.snapshotCache.snapshot
    const snapshot: SessionPresentationSnapshot = {
      baseState: this.base,
      state: this.state,
      draft: this.draftValue,
      status: this.statusValue,
      pending: this.pending,
      overlayVersion: this.overlayVersionValue,
      baseVersion: this.baseVersionValue,
      version: this.versionValue,
      runningToolCount: this.runningToolCount,
    }
    this.snapshotCache = { version: this.versionValue, snapshot }
    return snapshot
  }

  private appendLocal(entry: TranscriptEntry): void {
    this.localEntriesValue.push({ entry, afterSeq: this.base?.lastSeq ?? 0 })
    this.trimLocalEntriesToBudget()
    this.localVersion += 1
    this.overlayVersionValue += 1
    this.bumpVersion()
  }

  /** Notices share one overlay budget with pending rows; pending rows keep priority. */
  private trimLocalEntriesToBudget(): boolean {
    const allowed = Math.max(0, this.maxLocalEntries - this.pendingEntries.size)
    if (this.localEntriesValue.length <= allowed) return false
    this.localEntriesValue.splice(0, this.localEntriesValue.length - allowed)
    return true
  }

  private sortedLocals(): LocalTranscriptEntry[] {
    if (this.sortedLocalsCache?.localVersion === this.localVersion) return this.sortedLocalsCache.locals
    this.overlaySortCount += 1
    const locals = [...this.localEntriesValue, ...this.pendingEntries.values()].sort(
      // seq = -localSeq, so descending seq keeps same-fold rows in creation order.
      (a, b) => a.afterSeq - b.afterSeq || b.entry.seq - a.entry.seq,
    )
    this.sortedLocalsCache = { localVersion: this.localVersion, locals }
    return locals
  }

  private turnAnchors(base: TranscriptState): readonly TurnAnchor[] {
    if (this.turnAnchorsCache?.base === base) return this.turnAnchorsCache.anchors
    this.turnIndexBuildCount += 1
    const anchors: TurnAnchor[] = []
    for (const entry of base.entries) {
      const turn = base.turnIndexByKey.get(entry.key)
      if (turn !== undefined) anchors.push({ seq: entry.seq, turn })
    }
    anchors.sort((a, b) => a.seq - b.seq)
    this.turnAnchorsCache = { base, anchors }
    return anchors
  }

  private bumpVersion(): void {
    this.versionValue += 1
    this.snapshotCache = undefined
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A selector subscriber must not break presentation updates.
      }
    }
  }

  /** Release all retained presentation state on teardown. */
  dispose(): void {
    this.base = undefined
    this.draftValue = undefined
    this.statusValue = undefined
    this.localEntriesValue = []
    this.pendingEntries.clear()
    this.pending = []
    this.sortedLocalsCache = undefined
    this.turnAnchorsCache = undefined
    this.mergeCache = undefined
    this.snapshotCache = undefined
    this.runningToolCache = undefined
    this.usedSessions.clear()
    this.listeners.clear()
  }
}

const DEFAULT_MAX_LOCAL_ENTRIES = 256
const DEFAULT_MAX_USED_SESSIONS = 1024
