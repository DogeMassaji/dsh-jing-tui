import type { StepsViewSetting } from '../preferences/settings.js'
import type { TranscriptState } from './types.js'

export interface StepSummary {
  turn: number
  count: number
  expanded: boolean
  /** The latest settled turn carries the ctrl+e hint. */
  latest: boolean
}

export interface StepPlan {
  hiddenTools: ReadonlySet<string>
  hiddenThinking: ReadonlySet<string>
  summaries: ReadonlyMap<number, StepSummary>
  /** Assistant entries that share the preceding visible assistant block's label. */
  assistantContinuations: ReadonlySet<string>
  /** Changes whenever the set of visible steps changes. */
  signature: string
}

interface TurnSteps {
  tools: Array<{ key: string; seq: number; running: boolean }>
  thinking: Array<{ key: string; seq: number }>
  settled: boolean
}

function groupSteps(state: TranscriptState): Map<number, TurnSteps> {
  const groups = new Map<number, TurnSteps>()
  const group = (turn: number): TurnSteps => {
    const existing = groups.get(turn)
    if (existing !== undefined) return existing
    const created: TurnSteps = { tools: [], thinking: [], settled: false }
    groups.set(turn, created)
    return created
  }

  for (const entry of state.entries) {
    const turn = state.turnIndexByKey.get(entry.key)
    if (turn === undefined) continue
    const steps = group(turn)
    if (entry.kind === 'tool') {
      steps.tools.push({ key: entry.key, seq: entry.seq, running: entry.tool.status === 'running' })
    } else if (entry.kind === 'assistant' && entry.thinking.trim() !== '') {
      steps.thinking.push({ key: entry.key, seq: entry.seq })
    } else if (entry.kind === 'turn') {
      steps.settled = true
    }
  }
  return groups
}

function latestStep(steps: TurnSteps): string | undefined {
  const running = steps.tools.filter((tool) => tool.running).sort((a, b) => b.seq - a.seq)[0]
  if (running !== undefined) return running.key
  const all: Array<{ key: string; seq: number }> = [...steps.tools, ...steps.thinking]
  return all.sort((a, b) => b.seq - a.seq)[0]?.key
}

function stepCount(steps: TurnSteps): number {
  return steps.tools.length + steps.thinking.length
}

/**
 * Decide which tool cards / thinking blocks a turn shows.
 *
 * - `expand`: everything always visible.
 * - settled turn: hidden unless its turn was explicitly revealed; a summary row
 *   is inserted before the footer in either case.
 * - running turn in `afterTurn`: everything visible.
 * - running turn in `fold`: only the newest running step, else the newest step.
 *   While a streaming draft is visible, every step of that turn is hidden so
 *   the draft is the only live content.
 */
export function buildStepPlan(
  state: TranscriptState | undefined,
  stepsView: StepsViewSetting,
  revealedTurns: ReadonlySet<number>,
  draftVisible = false,
): StepPlan {
  if (state === undefined) {
    return {
      hiddenTools: new Set(),
      hiddenThinking: new Set(),
      summaries: new Map(),
      assistantContinuations: new Set(),
      signature: `${stepsView}|empty`,
    }
  }

  const groups = groupSteps(state)
  const turns = [...groups.keys()].sort((a, b) => a - b)
  const latestSettled = [...turns]
    .filter((turn) => groups.get(turn)?.settled === true && stepCount(groups.get(turn) as TurnSteps) > 0)
    .at(-1)

  const hiddenTools = new Set<string>()
  const hiddenThinking = new Set<string>()
  const summaries = new Map<number, StepSummary>()
  const collapsedTurns = new Set<number>()
  const signature: string[] = [stepsView, ...[...revealedTurns].sort((a, b) => a - b).join(',')]

  for (const turn of turns) {
    const steps = groups.get(turn) as TurnSteps
    const count = stepCount(steps)
    if (count === 0) continue
    const expanded = revealedTurns.has(turn)

    if (stepsView === 'expand') {
      signature.push(`${turn}:all`)
      continue
    }

    if (steps.settled) {
      summaries.set(turn, { turn, count, expanded, latest: turn === latestSettled })
      if (expanded) {
        signature.push(`${turn}:open:${count}`)
      } else {
        for (const tool of steps.tools) hiddenTools.add(tool.key)
        for (const thought of steps.thinking) hiddenThinking.add(thought.key)
        collapsedTurns.add(turn)
        signature.push(`${turn}:closed:${count}`)
      }
      continue
    }

    if (stepsView === 'afterTurn' || expanded) {
      signature.push(`${turn}:live:all`)
      continue
    }

    if (draftVisible) {
      for (const tool of steps.tools) hiddenTools.add(tool.key)
      for (const thought of steps.thinking) hiddenThinking.add(thought.key)
      collapsedTurns.add(turn)
      signature.push(`${turn}:live:draft:${count}`)
      continue
    }

    const live = latestStep(steps)
    let hiddenAny = false
    for (const tool of steps.tools) {
      if (tool.key === live) continue
      hiddenTools.add(tool.key)
      hiddenAny = true
    }
    for (const thought of steps.thinking) {
      if (thought.key === live) continue
      hiddenThinking.add(thought.key)
      hiddenAny = true
    }
    if (hiddenAny) collapsedTurns.add(turn)
    signature.push(`${turn}:live:${live ?? ''}:${count}`)
  }

  const assistantContinuations = new Set<string>()
  let previousAssistantTurn: number | undefined
  for (const entry of state.entries) {
    const turn = state.turnIndexByKey.get(entry.key)
    if (entry.kind === 'assistant') {
      const hasText = entry.text.trim() !== ''
      // Thinking is never part of an Assistant label group: a visible thinking
      // block breaks adjacency, and a thinking-only entry is not an output.
      const visibleThinking = !hiddenThinking.has(entry.key) && entry.thinking.trim() !== ''
      if (visibleThinking) previousAssistantTurn = undefined
      if (hasText) {
        if (turn !== undefined && previousAssistantTurn === turn && collapsedTurns.has(turn)) {
          assistantContinuations.add(entry.key)
        }
        previousAssistantTurn = turn
        if (entry.interrupted) previousAssistantTurn = undefined
      } else if (entry.interrupted) {
        previousAssistantTurn = undefined
      }
      continue
    }
    if (entry.kind === 'tool' && hiddenTools.has(entry.key)) continue
    previousAssistantTurn = undefined
  }
  if (assistantContinuations.size > 0) {
    signature.push(`assistant:${[...assistantContinuations].sort().join(',')}`)
  }

  return {
    hiddenTools,
    hiddenThinking,
    summaries,
    assistantContinuations,
    signature: signature.join('|'),
  }
}
