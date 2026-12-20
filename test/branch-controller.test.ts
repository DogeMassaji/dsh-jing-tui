import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { DialogHost } from '../src/app/dialog-host.js'
import { NoticeService } from '../src/app/notice-service.js'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import type { TranscriptState } from '../src/core/transcript/types.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { BranchController, type BranchForkInput, type BranchForkOutcome } from '../src/app/branch-controller.js'
import type { TreeRow, TreeTarget } from '../src/ui/session-tree.js'
import { createTheme } from '../src/ui/theme.js'
import { assistantMessage, resetFixtureSeq, userMessage } from './fixtures/events.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

interface HarnessOptions {
  state?: TranscriptState
  outcome?: BranchForkOutcome
  forkImpl?: (input: BranchForkInput) => Promise<BranchForkOutcome>
  reveal?: boolean
  overrides?: {
    started?: boolean
    quitting?: boolean
    running?: boolean
    pendingSubmissions?: boolean
    pendingImages?: boolean
    editorText?: boolean
    busy?: boolean
  }
}

function buildState(title?: string): TranscriptState {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('run tests'))
  state = applySessionEvent(state, assistantMessage('done'))
  return title === undefined ? state : { ...state, title }
}

function branchRow(overrides: Partial<TreeRow> = {}): TreeRow {
  return {
    id: 'row-1',
    kind: 'user',
    depth: 0,
    seq: 5,
    label: 'user',
    text: 'run tests',
    foldable: false,
    expanded: false,
    muted: false,
    ...overrides,
  }
}

function harness(options: HarnessOptions = {}) {
  const host = new DialogHost()
  const notices: Array<{ level: string; key: string; params?: Readonly<Record<string, string | number>> }> = []
  const state = options.state ?? buildState()
  const forkInputs: BranchForkInput[] = []
  const editorTexts: string[] = []
  const reveals: TreeTarget[] = []
  const scrolls: number[] = []
  const transcript = {
    reveals: 0,
    renders: 0,
    line: 7 as number | undefined,
  }
  let refocus = 0
  let requests = 0
  const o = options.overrides ?? {}
  const controller = new BranchController({
    dialogs: host,
    notices: new NoticeService({
      notice: (level, key, params) => notices.push({ level, key, ...(params === undefined ? {} : { params }) }),
      output: () => {},
    }),
    i18n,
    theme,
    modalMaxRows: () => 20,
    view: {
      isStarted: () => o.started ?? true,
      isQuitting: () => o.quitting ?? false,
      isRunning: () => o.running ?? false,
      hasPendingSubmissions: () => o.pendingSubmissions ?? false,
      hasPendingImages: () => o.pendingImages ?? false,
      editorHasText: () => o.editorText ?? false,
      transcriptState: () => state,
      viewState: () => state,
    },
    session: {
      busy: () => o.busy ?? false,
      fork: async (input) => {
        forkInputs.push(input)
        if (options.forkImpl !== undefined) return options.forkImpl(input)
        return options.outcome ?? 'committed'
      },
    },
    editorSetText: (text) => editorTexts.push(text),
    refocus: () => {
      refocus += 1
    },
    transcript: {
      reveal: (target) => {
        transcript.reveals += 1
        reveals.push(target)
        return options.reveal ?? true
      },
      renderNow: () => {
        transcript.renders += 1
      },
      lineOf: () => transcript.line,
      scrollToLine: (line) => scrolls.push(line),
      requestRender: () => {
        requests += 1
      },
    },
  })
  return {
    controller,
    host,
    notices,
    forkInputs,
    editorTexts,
    reveals,
    scrolls,
    transcript,
    refocus: () => refocus,
    requests: () => requests,
    state,
  }
}

function topText(host: DialogHost): string {
  const view = host.top?.view
  return view === undefined ? '' : stripTerminalSequences(view.render(80).join('\n'))
}

test('canBranch requires an idle started session with no modal or unsent input', () => {
  assert.equal(harness().controller.canBranch(), true)
  assert.equal(harness({ overrides: { started: false } }).controller.canBranch(), false)
  assert.equal(harness({ overrides: { quitting: true } }).controller.canBranch(), false)
  assert.equal(harness({ overrides: { busy: true } }).controller.canBranch(), false)
  assert.equal(harness({ overrides: { running: true } }).controller.canBranch(), false)
  assert.equal(harness({ overrides: { pendingSubmissions: true } }).controller.canBranch(), false)
  assert.equal(harness({ overrides: { pendingImages: true } }).controller.canBranch(), false)
  const h = harness()
  h.controller.showTree()
  assert.equal(h.controller.canBranch(), false)
})

test('showBranch opens the picker and branchFromRow derives the cut, title and refill', async () => {
  const h = harness({ state: buildState() })
  const userEntry = h.state.entries.find((entry) => entry.kind === 'user')
  assert.ok(userEntry !== undefined)
  const row = branchRow({ kind: 'user', seq: 5, target: { entryKey: userEntry.key } })
  h.controller.showBranch()
  assert.equal(h.host.size, 1)
  assert.match(topText(h.host), /Branch session/u)

  await h.controller.branchFromRow(row)
  assert.deepEqual(h.forkInputs, [{ boundary: 4, title: 'Fork: run tests' }])
  assert.deepEqual(h.editorTexts, ['run tests'])
  assert.equal(h.host.size, 0, 'a committed fork closes the picker')
  assert.equal(h.refocus(), 1)
})

test('assistant rows include the assistant message and leave the editor empty', async () => {
  const h = harness()
  await h.controller.branchFromRow(branchRow({ kind: 'assistant', seq: 8, target: undefined }))
  assert.deepEqual(h.forkInputs, [{ boundary: 8, title: 'Fork: run tests' }])
  assert.deepEqual(h.editorTexts, [])
})

test('the first user message forks before it at boundary null and refills the text', async () => {
  const h = harness()
  const userEntry = h.state.entries.find((entry) => entry.kind === 'user')
  assert.ok(userEntry !== undefined)
  await h.controller.branchFromRow(branchRow({ kind: 'user', seq: 0, target: { entryKey: userEntry.key } }))
  assert.deepEqual(h.forkInputs, [{ boundary: null, title: 'Fork: run tests' }])
  assert.deepEqual(h.editorTexts, ['run tests'])
})

test('the parent title wins over the first user line for fork naming', async () => {
  const h = harness({ state: buildState('Named parent') })
  await h.controller.branchFromRow(branchRow({ kind: 'assistant', seq: 8 }))
  assert.deepEqual(h.forkInputs, [{ boundary: 8, title: 'Fork: Named parent' }])
})

test('failed branches keep the picker open and report the error', async () => {
  const h = harness({
    forkImpl: async () => {
      throw new Error('disk full')
    },
  })
  h.controller.showBranch()
  await h.controller.branchFromRow(branchRow())
  assert.deepEqual(h.notices.at(-1), {
    level: 'error',
    key: 'error.fork',
    params: { reason: 'disk full' },
  })
  assert.equal(h.host.size, 1, 'the picker stays open on failure')
  assert.equal(h.refocus(), 1)
})

test('busy branches warn without opening the picker or calling fork', async () => {
  const h = harness({ overrides: { running: true } })
  h.controller.showBranch()
  assert.equal(h.host.size, 0)
  assert.deepEqual(h.notices.at(-1), { level: 'warn', key: 'notice.branch.busy' })

  await h.controller.branchFromRow(branchRow())
  assert.deepEqual(h.forkInputs, [])
  assert.deepEqual(h.notices.at(-1), { level: 'warn', key: 'notice.branch.busy' })
})

test('a row without a sequence point is ignored', async () => {
  const h = harness()
  await h.controller.branchFromRow(branchRow({ seq: undefined }))
  assert.deepEqual(h.forkInputs, [])
  assert.deepEqual(h.editorTexts, [])
})

test('double Esc opens branch only on an empty editor inside the window', () => {
  const h = harness()
  assert.equal(h.controller.handleEditorEscape(1_000), 'pass')
  assert.equal(h.host.size, 0)
  assert.equal(h.controller.handleEditorEscape(1_100), 'consume')
  assert.equal(h.host.size, 1)
  assert.match(topText(h.host), /Branch session/u)
  h.host.top?.view.handleInput('\u001b')
  assert.equal(h.host.size, 0)

  // Outside the window the second Esc starts a new pair.
  assert.equal(h.controller.handleEditorEscape(2_000), 'pass')
  assert.equal(h.controller.handleEditorEscape(2_500), 'pass')
  assert.equal(h.host.size, 0)
  assert.equal(h.controller.handleEditorEscape(2_600), 'consume')

  // Text in the editor clears the pair.
  const typed = harness({ overrides: { editorText: true } })
  assert.equal(typed.controller.handleEditorEscape(1_000), 'pass')
  assert.equal(typed.controller.handleEditorEscape(1_100), 'pass')
  assert.equal(typed.host.size, 0)
})

test('double Esc warns when branching is busy', () => {
  const h = harness({ overrides: { running: true } })
  assert.equal(h.controller.handleEditorEscape(1_000), 'pass')
  assert.equal(h.controller.handleEditorEscape(1_100), 'consume')
  assert.deepEqual(h.notices.at(-1), { level: 'warn', key: 'notice.branch.busy' })
  assert.equal(h.host.size, 0)
})

test('showTree jumps to the selected target and reports missing entries', () => {
  const h = harness()
  h.controller.showTree()
  assert.equal(h.host.size, 1)
  assert.match(topText(h.host), /Session tree/u)
  h.host.top?.view.handleInput('\r')
  assert.equal(h.host.size, 0)
  assert.equal(h.reveals.length, 1)
  assert.equal(h.transcript.reveals, 1)
  assert.equal(h.transcript.renders, 1)
  assert.deepEqual(h.scrolls, [7])
  assert.equal(h.requests(), 1)

  const missing = harness({ reveal: false })
  missing.controller.showTree()
  missing.host.top?.view.handleInput('\r')
  assert.deepEqual(missing.notices.at(-1), { level: 'warn', key: 'modal.tree.gone' })
  assert.equal(missing.transcript.renders, 0)
  assert.equal(missing.requests(), 0)
})

test('a cancelled fork closes or keeps the picker according to outcome', async () => {
  const h = harness({ outcome: 'cancelled' })
  h.controller.showBranch()
  await h.controller.branchFromRow(branchRow())
  assert.equal(h.host.size, 1, 'cancelled fork leaves the picker open')
  assert.deepEqual(h.editorTexts, [])
})
