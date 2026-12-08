import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { BackgroundData, BackgroundTab } from '../src/dsh/background.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { BackgroundModal } from '../src/ui/background-modal.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

interface Fixture {
  workspace: BackgroundData
  tasks: BackgroundData
  subagents: BackgroundData
}

const fixture: Fixture = {
  workspace: {
    kind: 'workspace',
    board: {
      workspaces: [
        { id: 'w1', path: '/home/me/project', title: 'project', sessionCount: 2, current: true, synthetic: false },
        { id: 'w2', path: '/srv/other', title: 'other', sessionCount: 1, current: false, synthetic: false },
      ],
      sessions: new Map([
        ['id:w1', [
          { id: 's1', title: 'Fix login page', createdAt: 2, current: true, archived: false, pinned: false },
          { id: 's2', title: 'Write docs', createdAt: 1, current: false, archived: false, pinned: false },
        ]],
      ]),
      managed: true,
    },
  },
  tasks: {
    kind: 'tasks',
    items: [
      { id: 'T1', status: 'in_progress', subject: 'Fix the flaky test' },
      { id: 'T2', status: 'pending', subject: 'Write docs' },
    ],
  },
  subagents: {
    kind: 'subagents',
    items: [
      { kind: 'child', id: 'c1', path: 'reviewer/checker', mode: 'continuable', activity: 'running' },
      { kind: 'diagnostic', id: 'c2', reason: 'corrupt' },
    ],
  },
}

interface Harness {
  modal: BackgroundModal
  calls: BackgroundTab[]
  signals: Array<AbortSignal | undefined>
  cancels: number
  renders: number
}

function harness(options: {
  tab?: BackgroundTab
  data?: Partial<Fixture>
  load?: (tab: BackgroundTab, signal?: AbortSignal) => Promise<BackgroundData>
  maxRows?: () => number
  maxVisible?: number
} = {}): Harness {
  const calls: BackgroundTab[] = []
  const signals: Array<AbortSignal | undefined> = []
  const state: Harness = {
    modal: undefined as never,
    calls,
    signals,
    cancels: 0,
    renders: 0,
  }
  const data = { ...fixture, ...options.data }
  state.modal = new BackgroundModal({
    tab: options.tab ?? 'workspace',
    i18n,
    theme,
    home: '/home/me',
    ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
    ...(options.maxVisible === undefined ? {} : { maxVisible: options.maxVisible }),
    load: async (tab, signal) => {
      calls.push(tab)
      signals.push(signal)
      return options.load === undefined ? data[tab] : options.load(tab, signal)
    },
    onChange: () => {
      state.renders += 1
    },
    onCancel: () => {
      state.cancels += 1
    },
  })
  return state
}

function screen(modal: BackgroundModal, width = 80): string {
  return stripTerminalSequences(modal.render(width).join('\n'))
}

test('background modal renders three tabs, the active tab and workspace rows', async () => {
  const h = harness()
  await tick()
  const raw = h.modal.render(80).join('\n')
  assert.ok(raw.includes(theme.selected(' workspace ')), 'the initial tab is highlighted')
  assert.match(screen(h.modal), /workspace\s+tasks\s+subagents/u)
  const text = screen(h.modal)
  assert.match(text, /Background/u)
  assert.match(text, /project\s+·\s+2/u)
  assert.match(text, /other\s+·\s+1/u)
  assert.match(text, /Tab\/Shift\+Tab switch/u)
  assert.deepEqual(h.calls, ['workspace'])
  assert.ok(h.renders > 0, 'a settled read repaints the dock')
})

test('Tab and Shift+Tab cycle the tabs and reload each one', async () => {
  const h = harness()
  await tick()

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'tasks'])
  assert.match(screen(h.modal), /T1\s+·\s+in progress\s+·\s+Fix the flaky test/u)
  assert.match(screen(h.modal), /T2\s+·\s+pending\s+·\s+Write docs/u)

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'tasks', 'subagents'])
  assert.match(screen(h.modal), /reviewer\/checker\s+·\s+continuable\s+·\s+running/u)
  assert.match(screen(h.modal), /corrupt/u)

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'tasks', 'subagents', 'workspace'])

  h.modal.handleInput('\u001b[Z')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'tasks', 'subagents', 'workspace', 'subagents'])

  h.modal.handleInput('\u001b[Z')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'tasks', 'subagents', 'workspace', 'subagents', 'tasks'])
})

test('switching tabs resets the filter so the new view starts whole', async () => {
  const h = harness({ tab: 'tasks' })
  await tick()
  h.modal.handleInput('docs')
  assert.match(screen(h.modal), /Write docs/u)
  assert.doesNotMatch(screen(h.modal), /flaky test/u)

  h.modal.handleInput('\t')
  await tick()
  h.modal.handleInput('\u001b[Z')
  await tick()
  const text = screen(h.modal)
  assert.match(text, /flaky test/u)
  assert.match(text, /Write docs/u)
})

test('filtering is case-insensitive and reports no matches', async () => {
  const h = harness({ tab: 'tasks' })
  await tick()
  h.modal.handleInput('DOCS')
  assert.match(screen(h.modal), /Write docs/u)
  assert.doesNotMatch(screen(h.modal), /flaky test/u)

  h.modal.handleInput('zzz')
  assert.match(screen(h.modal), /No matches\./u)
})

test('empty, unavailable and error states are per tab', async () => {
  const empty = harness({ tab: 'tasks', data: { tasks: { kind: 'tasks', items: [] } } })
  await tick()
  assert.match(screen(empty.modal), /No Team tasks in this session\./u)

  const service = harness({ tab: 'tasks', data: { tasks: { kind: 'unavailable', reason: 'service' } } })
  await tick()
  assert.match(screen(service.modal), /The Team service is not available\./u)

  const noSession = harness({
    tab: 'subagents',
    data: { subagents: { kind: 'unavailable', reason: 'noSession' } },
  })
  await tick()
  assert.match(screen(noSession.modal), /No live session yet\./u)

  const failed = harness({
    tab: 'subagents',
    load: async (tab) => {
      if (tab === 'subagents') {
        throw new Error('boom\nsecond line \u001b[2J cleared')
      }
      return fixture[tab]
    },
  })
  await tick()
  const failedLines = failed.modal.render(80)
  assert.match(screen(failed.modal), /Could not read this view: boom second line\s+cleared/u)
  for (const line of failedLines) {
    assert.ok(!line.includes('\n'), 'one physical row per rendered line')
    assert.ok(!line.includes('\u001b[2J'), 'erase sequences are stripped')
  }

  // The failed tab can still be left for a healthy one.
  failed.modal.handleInput('\t')
  await tick()
  assert.match(screen(failed.modal), /project/u)
})

test('the list scrolls, pages and renders the pager within the row budget', async () => {
  const many = harness({
    tab: 'tasks',
    maxRows: () => 10,
    data: {
      tasks: {
        kind: 'tasks',
        items: Array.from({ length: 20 }, (_, index) => ({
          id: `T${index + 1}`,
          status: 'pending',
          subject: `Task ${index + 1}`,
        })),
      },
    },
  })
  await tick()
  const lines = many.modal.render(80)
  assert.ok(lines.length <= 10, `modal fits the budget: ${lines.length}`)
  assert.match(screen(many.modal), /T1\s+·\s+pending\s+·\s+Task 1/u)
  assert.match(screen(many.modal), /\(1\/20\)/u)

  many.modal.handleInput('\u001b[6~')
  await tick()
  assert.match(screen(many.modal), /\(9\/20\)/u)
})

test('80 and 120 columns never overflow, even with long titles', async () => {
  const long = 'x'.repeat(200)
  for (const width of [80, 120]) {
    const h = harness({
      data: {
        workspace: {
          kind: 'workspace',
          board: {
            workspaces: [{
              id: 'w1',
              path: `/very/long/workspace/${'y'.repeat(60)}`,
              title: long,
              sessionCount: 1234,
              current: true,
              synthetic: false,
            }],
            sessions: new Map(),
            managed: true,
          },
        },
      },
    })
    await tick()
    for (const line of h.modal.render(width)) {
      assert.ok(
        visibleWidth(stripTerminalSequences(line)) <= width,
        `line exceeds ${width}: ${stripTerminalSequences(line)}`,
      )
    }
    h.modal.handleInput('\t')
    await tick()
    h.modal.handleInput('\t')
    await tick()
    for (const line of h.modal.render(width)) {
      assert.ok(
        visibleWidth(stripTerminalSequences(line)) <= width,
        `line exceeds ${width}: ${stripTerminalSequences(line)}`,
      )
    }
  }
})

test('a slow tab cannot overwrite the tab the user switched to', async () => {
  let resolveWorkspace: ((data: BackgroundData) => void) | undefined
  const pending = new Promise<BackgroundData>((resolve) => {
    resolveWorkspace = resolve
  })
  const h = harness({
    load: async (tab) => (tab === 'workspace' ? pending : fixture[tab]),
  })
  await tick()

  // Leave the still-loading workspace tab before its read resolves.
  h.modal.handleInput('\t')
  await tick()
  assert.match(screen(h.modal), /Write docs/u)
  assert.equal(h.signals[0]?.aborted, true, 'the stale read is cancelled')

  resolveWorkspace?.(fixture.workspace)
  await tick()
  assert.match(screen(h.modal), /Write docs/u)
  assert.doesNotMatch(screen(h.modal), /Fix login page/u)
})

test('Enter is inert in a read-only view and Esc cancels', async () => {
  const h = harness({ tab: 'tasks' })
  await tick()
  const loads = h.calls.length
  h.modal.handleInput('\r')
  h.modal.handleInput(' ')
  await tick()
  assert.equal(h.calls.length, loads, 'Enter does not reload or activate')
  assert.equal(h.cancels, 0)

  h.modal.handleInput('\u001b')
  assert.equal(h.cancels, 1)
  assert.equal(h.signals.at(-1)?.aborted, true, 'closing cancels the in-flight read')
})
