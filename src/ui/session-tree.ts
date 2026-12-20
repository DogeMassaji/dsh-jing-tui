import type { TranscriptEntry, TranscriptState } from '../core/transcript/types.js'
import type { I18n } from '../i18n/index.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import { toolCardSummary } from './tool-card-view.js'

export type TreeRowKind = 'user' | 'assistant' | 'thinking' | 'tool' | 'notice' | 'turn'

export interface TreeTarget {
  entryKey: string
  /** Assistant sub-part; omitted means the whole entry / its text. */
  part?: 'thinking' | 'text'
}

export interface TreeRow {
  id: string
  kind: TreeRowKind
  /** 0 = top-level; 1 = inside a user group. */
  depth: 0 | 1
  /** Turn used for fold state; absent on orphan top-level notices. */
  turn?: number
  /** Source event sequence; top-level groups are ordered by it. */
  seq?: number
  label: string
  text: string
  target?: TreeTarget
  foldable: boolean
  expanded: boolean
  muted: boolean
}

function firstLine(value: string): string {
  for (const line of value.split('\n')) {
    const clean = sanitizeLine(line).trim()
    if (clean !== '') return clean
  }
  return ''
}

function noticeText(entry: Extract<TranscriptEntry, { kind: 'notice' }>, i18n: I18n): string {
  if (entry.text !== undefined) return entry.text
  return entry.messageKey === undefined ? '' : i18n.t(entry.messageKey, entry.params)
}

function rowId(turn: number, kind: TreeRowKind, key: string, suffix = ''): string {
  return `${turn}:${kind}:${key}${suffix}`
}

/**
 * Build the current session's display tree. The default (all groups collapsed)
 * only yields user rows and assistant text rows; expanding a user row adds its
 * thinking/tool/notice children.
 */
export function buildSessionTree(
  state: TranscriptState | undefined,
  expandedTurns: ReadonlySet<number>,
  i18n: I18n,
): TreeRow[] {
  if (state === undefined) return []
  const byTurn = new Map<number, TranscriptEntry[]>()
  const orphans: TranscriptEntry[] = []
  for (const entry of state.entries) {
    const turn = state.turnIndexByKey.get(entry.key)
    if (turn === undefined) {
      if (entry.kind === 'notice') orphans.push(entry)
      continue
    }
    const list = byTurn.get(turn)
    if (list === undefined) byTurn.set(turn, [entry])
    else list.push(entry)
  }

  const groups: TreeRow[][] = []
  for (const turn of [...byTurn.keys()].sort((a, b) => a - b)) {
    const group: TreeRow[] = []
    const entries = byTurn.get(turn) as TranscriptEntry[]
    const users = entries.filter((entry) => entry.kind === 'user')
    const assistants = entries
      .filter(
        (entry): entry is Extract<TranscriptEntry, { kind: 'assistant' }> =>
          entry.kind === 'assistant' && entry.text.trim() !== '',
      )
      .sort((a, b) => a.seq - b.seq)
    const children: TreeRow[] = []
    for (const entry of entries) {
      if (entry.kind === 'tool') {
        const summary = sanitizeLine(toolCardSummary(entry.tool))
        const prefix = `${entry.tool.name} `
        children.push({
          id: rowId(turn, 'tool', entry.key),
          kind: 'tool',
          depth: 1,
          turn,
          seq: entry.seq,
          label: entry.tool.name,
          text: summary === entry.tool.name ? '' : summary.startsWith(prefix) ? summary.slice(prefix.length) : summary,
          target: { entryKey: entry.key },
          foldable: false,
          expanded: false,
          muted: true,
        })
      } else if (entry.kind === 'assistant' && entry.thinking.trim() !== '') {
        children.push({
          id: rowId(turn, 'thinking', entry.key, ':thinking'),
          kind: 'thinking',
          depth: 1,
          turn,
          seq: entry.seq,
          label: i18n.t('modal.tree.thinking'),
          text: firstLine(entry.thinking) || i18n.t('transcript.thinkingCollapsed'),
          target: { entryKey: entry.key, part: 'thinking' },
          foldable: false,
          expanded: false,
          muted: true,
        })
      } else if (entry.kind === 'notice') {
        children.push({
          id: rowId(turn, 'notice', entry.key),
          kind: 'notice',
          depth: 1,
          turn,
          seq: entry.seq,
          label: i18n.t('modal.tree.notice'),
          text: firstLine(noticeText(entry, i18n)),
          target: { entryKey: entry.key },
          foldable: false,
          expanded: false,
          muted: true,
        })
      }
    }
    const assistantRows: TreeRow[] = assistants.map((entry) => ({
      id: rowId(turn, 'assistant', entry.key, ':text'),
      kind: 'assistant',
      depth: 0,
      turn,
      seq: entry.seq,
      label: i18n.t('modal.tree.assistant'),
      text: firstLine(entry.text),
      target: { entryKey: entry.key, part: 'text' },
      foldable: false,
      expanded: false,
      muted: false,
    }))

    if (users.length === 0) {
      if (children.length > 0) {
        const expanded = expandedTurns.has(turn)
        group.push({
          id: rowId(turn, 'turn', `turn:${turn}`),
          kind: 'turn',
          depth: 0,
          turn,
          seq: entries[0]?.seq ?? 0,
          label: i18n.t('modal.tree.turn', { index: turn }),
          text: '',
          foldable: true,
          expanded,
          muted: true,
        })
        if (expanded) group.push(...children)
      }
      group.push(...assistantRows)
      groups.push(group)
      continue
    }

    const first = users[0] as Extract<TranscriptEntry, { kind: 'user' }>
    const expanded = expandedTurns.has(turn)
    const text = firstLine(first.text) || (first.images?.length ? i18n.t('modal.tree.image') : '')
    group.push({
      id: rowId(turn, 'user', first.key),
      kind: 'user',
      depth: 0,
      turn,
      seq: first.seq,
      label: i18n.t('modal.tree.user'),
      text,
      target: { entryKey: first.key },
      foldable: children.length > 0,
      expanded: children.length > 0 && expanded,
      muted: false,
    })
    if (expanded) group.push(...children)
    for (const entry of users.slice(1) as Array<Extract<TranscriptEntry, { kind: 'user' }>>) {
      group.push({
        id: rowId(turn, 'user', entry.key),
        kind: 'user',
        depth: 0,
        turn,
        seq: entry.seq,
        label: i18n.t('modal.tree.user'),
        text: firstLine(entry.text) || (entry.images?.length ? i18n.t('modal.tree.image') : ''),
        target: { entryKey: entry.key },
        foldable: false,
        expanded: false,
        muted: false,
      })
    }
    group.push(...assistantRows)
    groups.push(group)
  }

  for (const entry of orphans as Array<Extract<TranscriptEntry, { kind: 'notice' }>>) {
    groups.push([
      {
        id: rowId(0, 'notice', entry.key),
        kind: 'notice',
        depth: 0,
        seq: entry.seq,
        label: i18n.t('modal.tree.notice'),
        text: firstLine(noticeText(entry, i18n)),
        target: { entryKey: entry.key },
        foldable: false,
        expanded: false,
        muted: true,
      },
    ])
  }
  groups.sort((a, b) => (a[0]?.seq ?? 0) - (b[0]?.seq ?? 0))
  return groups.flat()
}

/**
 * Flat branch points for the shared fork / rewind modal: user entries and
 * assistant text only. Steps, tool calls, thinking and notice rows are
 * deliberately absent — they cannot be refilled and are not useful branch
 * points for the user.
 */
export function buildBranchRows(state: TranscriptState | undefined, i18n: I18n): TreeRow[] {
  if (state === undefined) return []
  return state.entries
    .filter((entry) => entry.kind === 'user' || entry.kind === 'assistant')
    .filter((entry) => entry.kind === 'user' || entry.text.trim() !== '')
    .slice()
    .sort((left, right) => left.seq - right.seq)
    .map((entry) => {
      const user = entry.kind === 'user'
      const text = firstLine(entry.text) || (user && (entry.images?.length ?? 0) > 0 ? i18n.t('modal.tree.image') : '')
      return {
        id: `branch:${entry.seq}:${entry.kind}:${entry.key}`,
        kind: entry.kind,
        depth: 0 as const,
        seq: entry.seq,
        label: i18n.t(user ? 'modal.tree.user' : 'modal.tree.assistant'),
        text,
        target: { entryKey: entry.key },
        foldable: false,
        expanded: false,
        muted: false,
      }
    })
}
