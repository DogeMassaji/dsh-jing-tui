import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'

export interface StreamDraft {
  attemptId: string
  revision: number
  turn: number
  step: number
  text: string
  thinking: string
  active: boolean
  settled: boolean
  indexes: ReadonlySet<number>
}

export function createStreamDraft(): StreamDraft {
  return {
    attemptId: '',
    revision: -1,
    turn: -1,
    step: -1,
    text: '',
    thinking: '',
    active: false,
    settled: false,
    indexes: new Set<number>(),
  }
}

export function applyStreamFrame(draft: StreamDraft, frame: AssistantStreamFrame): StreamDraft {
  switch (frame.type) {
    case 'start':
      if (frame.revision < draft.revision) return draft
      return {
        attemptId: frame.attemptId,
        revision: frame.revision,
        turn: frame.turn,
        step: frame.step,
        text: '',
        thinking: '',
        active: true,
        settled: false,
        indexes: new Set<number>(),
      }

    case 'chunk': {
      if (!draft.active || draft.settled) return draft
      if (frame.attemptId !== draft.attemptId) return draft
      // Revisions are monotone across every start/chunk/end frame of an
      // attempt, so a later chunk must be strictly newer — not equal.
      if (frame.revision <= draft.revision) return draft
      if (draft.indexes.has(frame.index)) return draft
      if (frame.index !== draft.indexes.size) return draft

      const indexes = new Set(draft.indexes)
      indexes.add(frame.index)
      if (frame.chunk.type === 'text-delta') {
        return { ...draft, revision: frame.revision, text: draft.text + frame.chunk.text, indexes }
      }
      if (frame.chunk.type === 'reasoning-delta') {
        return { ...draft, revision: frame.revision, thinking: draft.thinking + frame.chunk.text, indexes }
      }
      return { ...draft, revision: frame.revision, indexes }
    }

    case 'end':
      if (frame.attemptId !== draft.attemptId || frame.revision <= draft.revision) return draft
      if (frame.outcome.kind === 'abandoned') {
        return { ...createStreamDraft(), turn: draft.turn, step: draft.step }
      }
      return { ...draft, revision: frame.revision, active: false, settled: true }
  }
}

export function draftSettled(draft: StreamDraft, turn: number, step: number): StreamDraft {
  if (draft.turn !== turn || draft.step !== step) return draft
  return createStreamDraft()
}

export function hasVisibleDraft(draft: StreamDraft): boolean {
  return draft.text !== '' || draft.thinking !== ''
}
