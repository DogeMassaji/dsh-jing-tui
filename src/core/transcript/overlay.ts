import type { TranscriptEntry } from './types.js'

/**
 * A UI-owned transcript row (command output, local failure) pinned to the fold
 * point it belongs to. `afterSeq` is the last durable event folded when the
 * row was pushed; merging by it keeps command output next to the events that
 * produced it instead of letting every later event stream past it.
 */
export interface LocalTranscriptEntry {
  entry: TranscriptEntry
  afterSeq: number
}

/**
 * Interleave UI-owned rows into the folded transcript without re-sorting the
 * durable entries, whose order the fold already guarantees.
 */
export function mergeLocalEntries(
  entries: readonly TranscriptEntry[],
  locals: readonly LocalTranscriptEntry[],
): TranscriptEntry[] {
  if (locals.length === 0) return [...entries]
  const merged: TranscriptEntry[] = []
  let cursor = 0
  for (const local of locals) {
    let entry = entries[cursor]
    while (entry !== undefined && entry.seq <= local.afterSeq) {
      merged.push(entry)
      cursor += 1
      entry = entries[cursor]
    }
    merged.push(local.entry)
  }
  for (let index = cursor; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry !== undefined) merged.push(entry)
  }
  return merged
}
