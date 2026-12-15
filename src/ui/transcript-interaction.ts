import type { StepPlan } from './step-view.js'
import type { StreamDraft } from '../dsh/stream-draft.js'
import type { TranscriptState } from '../dsh/types.js'

/** One copyable label: You or the assistant label that introduces one or more text blocks. */
export interface LabelCopyPayload {
  labelId: string
  turn: number
  kind: 'user' | 'assistant'
  text: string
}

/** Synthetic label id for the streaming assistant draft. */
export const DRAFT_LABEL_ID = '__draft__'

export type TranscriptHitTarget =
  | { kind: 'steps'; turn: number }
  | { kind: 'thinking'; entryKey: string }
  | { kind: 'tool'; entryKey: string }
  | { kind: 'copy'; labelId: string; labelKind: 'user' | 'assistant'; turn: number }

/** One horizontal clickable span on a flat transcript row. */
export interface TranscriptHitRegion {
  y: number
  /** Inclusive zero-based column. */
  xStart: number
  /** Exclusive zero-based column. */
  xEnd: number
  target: TranscriptHitTarget
}

export interface TranscriptMouseLike {
  type: string
  button: string
  x: number
  y: number
}

const COPY_ESCAPE_SEQUENCE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][\s\S]*?(?:\u0007|\u001b\\|$)|_[\s\S]*?(?:\u001b\\|$)|[@-_])/g
const COPY_CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g

/**
 * Plain text for the clipboard: strip every terminal escape (including SGR),
 * normalize line endings, keep real newlines, and fold other C0/C1 controls
 * into spaces like the render boundary does.
 */
export function sanitizeCopyText(value: string): string {
  return value
    .replace(COPY_ESCAPE_SEQUENCE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '   ')
    .replace(COPY_CONTROL_CHARACTERS, ' ')
}

/**
 * Collect every visible label's copy payload from source entries.
 *
 * You labels copy their own source text. Assistant labels copy their own text
 * plus adjacent continuation blocks that share the label when steps are
 * collapsed, joined with one blank line; thinking, tools, notices and the
 * interrupted marker are never part of the text.
 */
export function collectLabelCopyCandidates(
  state: TranscriptState | undefined,
  plan: StepPlan | undefined,
): LabelCopyPayload[] {
  if (state === undefined) return []
  const hiddenTools = plan?.hiddenTools
  const hiddenThinking = plan?.hiddenThinking
  const continuations = plan?.assistantContinuations
  const candidates: LabelCopyPayload[] = []
  let activeAssistant: LabelCopyPayload | undefined

  for (const entry of state.entries) {
    const turn = state.turnIndexByKey.get(entry.key) ?? 0
    if (entry.kind === 'user') {
      candidates.push({
        labelId: entry.key,
        turn,
        kind: 'user',
        text: sanitizeCopyText(entry.text),
      })
      activeAssistant = undefined
      continue
    }
    if (entry.kind === 'assistant') {
      const visibleThinking =
        (hiddenThinking === undefined || !hiddenThinking.has(entry.key))
        && entry.thinking.trim() !== ''
      if (visibleThinking) activeAssistant = undefined
      const text = sanitizeCopyText(entry.text)
      if (text.trim() !== '') {
        if (
          continuations?.has(entry.key) === true
          && activeAssistant !== undefined
          && activeAssistant.turn === turn
        ) {
          activeAssistant.text =
            activeAssistant.text === '' ? text : `${activeAssistant.text}\n\n${text}`
        } else {
          activeAssistant = { labelId: entry.key, turn, kind: 'assistant', text }
          candidates.push(activeAssistant)
        }
        if (entry.interrupted) activeAssistant = undefined
      } else if (entry.interrupted) {
        activeAssistant = undefined
      }
      continue
    }
    if (entry.kind === 'tool' && hiddenTools?.has(entry.key) === true) continue
    activeAssistant = undefined
  }
  return candidates
}

/** Resolve one label id to its current pure-text payload. */
export function resolveLabelCopyPayload(
  state: TranscriptState | undefined,
  plan: StepPlan | undefined,
  labelId: string,
  kind?: 'user' | 'assistant',
): LabelCopyPayload | undefined {
  const candidate = collectLabelCopyCandidates(state, plan).find(
    (item) => item.labelId === labelId && (kind === undefined || item.kind === kind),
  )
  return candidate === undefined ? undefined : { ...candidate }
}

/** Resolve the current streaming assistant draft snapshot, if it has text. */
export function resolveDraftLabelCopyPayload(draft: StreamDraft | undefined): LabelCopyPayload | undefined {
  if (draft === undefined) return undefined
  const text = sanitizeCopyText(draft.text)
  if (text.trim() === '') return undefined
  return { labelId: DRAFT_LABEL_ID, turn: draft.turn, kind: 'assistant', text }
}

/**
 * Hit-test a mouse event against clickable transcript regions. Only an
 * unmodified left click activates a target, and copy buttons win when spans
 * overlap.
 */
export function hitTestTranscriptMouse(
  regions: readonly TranscriptHitRegion[],
  event: TranscriptMouseLike,
): TranscriptHitTarget | undefined {
  if (event.type !== 'click' || event.button !== 'left') return undefined
  let fallback: TranscriptHitTarget | undefined
  for (const region of regions) {
    if (event.y !== region.y) continue
    if (event.x < region.xStart || event.x >= region.xEnd) continue
    if (region.target.kind === 'copy') return region.target
    fallback ??= region.target
  }
  return fallback
}
