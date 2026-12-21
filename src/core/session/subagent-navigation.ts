/** Pure subagent navigation frames and ancestry resolution. */

/** Normalized subagent capability mode; anything unrecognized is read-only. */
export type SubagentMode = 'continuable' | 'one-shot' | 'unknown'

/** One catalog row relevant to resolving a subagent ancestry chain. */
export interface SubagentCatalogRow {
  readonly kind?: 'child' | 'diagnostic'
  readonly id: string
  readonly parentId?: string
  readonly mode?: string
  readonly path?: string
  readonly name?: string
  readonly label?: string
}

/** One entered subagent layer from the current root toward the bound child. */
export interface SubagentFrame {
  readonly sessionId: string
  readonly parentId: string
  readonly mode: SubagentMode
  readonly path: string
  readonly name?: string
  readonly label?: string
}

/** Normalize a DSH catalog mode; external and missing modes stay read-only. */
export function normalizeSubagentMode(mode: string | undefined): SubagentMode {
  return mode === 'continuable' || mode === 'one-shot' ? mode : 'unknown'
}

/** Only continuable children accept follow-up prompts. */
export function isSubagentReadOnly(mode: SubagentMode): boolean {
  return mode !== 'continuable'
}

/**
 * Resolve the ancestor chain ending at `targetId` from one catalog listing.
 *
 * The listing is rooted at `currentSessionId` (the session whose `/bg`
 * Subagents tab produced the rows). Rows without `parentId` are treated as
 * direct children for older hosts and test doubles. A missing intermediate
 * parent or a cycle returns undefined instead of guessing ancestry.
 */
export function resolveSubagentFrames(options: {
  readonly rows: readonly SubagentCatalogRow[]
  readonly targetId: string
  readonly currentSessionId: string
  readonly basePath?: string
}): SubagentFrame[] | undefined {
  const byId = new Map<string, SubagentCatalogRow>()
  for (const row of options.rows) {
    if (row.kind === 'diagnostic') continue
    if (!byId.has(row.id)) byId.set(row.id, row)
  }
  const target = byId.get(options.targetId)
  if (target === undefined) return undefined

  const chain: SubagentCatalogRow[] = [target]
  const seen = new Set<string>([target.id])
  let cursor = target
  for (;;) {
    const parentId = cursor.parentId
    if (parentId === undefined || parentId === options.currentSessionId) break
    if (seen.has(parentId)) return undefined
    const parent = byId.get(parentId)
    if (parent === undefined) return undefined
    seen.add(parentId)
    chain.unshift(parent)
    cursor = parent
  }

  const basePath = options.basePath ?? ''
  return chain.map((row, index) => {
    const parentId = index === 0 ? options.currentSessionId : (chain[index - 1]?.id ?? options.currentSessionId)
    const segment = row.path ?? row.name ?? row.label ?? row.id
    const path = basePath === '' ? segment : `${basePath}/${segment}`
    const frame: SubagentFrame = {
      sessionId: row.id,
      parentId,
      mode: normalizeSubagentMode(row.mode),
      path,
      ...(row.name === undefined ? {} : { name: row.name }),
      ...(row.label === undefined ? {} : { label: row.label }),
    }
    return frame
  })
}
