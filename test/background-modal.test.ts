import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { BackgroundData, BackgroundTab } from '../src/dsh/background.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { BackgroundModal, type BackgroundWorkspaceActions } from '../src/ui/background-modal.js'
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
          { id: 's1', title: 'Fix login page', createdAt: 2900, current: true, archived: false, pinned: true },
          { id: 's2', title: 'Write docs', createdAt: 2800, current: false, archived: false, pinned: false },
          { id: 's4', title: 'Old notes', createdAt: 2700, current: false, archived: true, pinned: false },
        ]],
        ['id:w2', [
          { id: 's3', title: 'Other work', createdAt: 3000, current: false, archived: false, pinned: false },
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

type ActionLog = string[]

interface Harness {
  modal: BackgroundModal
  calls: BackgroundTab[]
  signals: Array<AbortSignal | undefined>
  actions: ActionLog
  notices: string[]
  cancels: number
  renders: number
}

function harness(options: {
  tab?: BackgroundTab
  data?: Partial<Fixture>
  load?: (tab: BackgroundTab, signal?: AbortSignal) => Promise<BackgroundData>
  actions?: Partial<BackgroundWorkspaceActions>
  maxRows?: () => number
  maxVisible?: number
} = {}): Harness {
  const calls: BackgroundTab[] = []
  const signals: Array<AbortSignal | undefined> = []
  const actions: ActionLog = []
  const notices: string[] = []
  const state: Harness = {
    modal: undefined as never,
    calls,
    signals,
    actions,
    notices,
    cancels: 0,
    renders: 0,
  }
  const data = { ...fixture, ...options.data }
  const log = (name: string): void => { actions.push(name) }
  state.modal = new BackgroundModal({
    tab: options.tab ?? 'workspace',
    i18n,
    theme,
    home: '/home/me',
    now: () => 3000,
    ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
    ...(options.maxVisible === undefined ? {} : { maxVisible: options.maxVisible }),
    load: async (tab, signal) => {
      calls.push(tab)
      signals.push(signal)
      return options.load === undefined ? data[tab] : options.load(tab, signal)
    },
    onChange: () => { state.renders += 1 },
    notify: (key) => { notices.push(key) },
    actions: {
      renameWorkspace: (row) => { log(`renameWorkspace:${row.title}`) },
      createWorkspace: () => { log('createWorkspace') },
      deleteWorkspace: (row) => { log(`deleteWorkspace:${row.title}`) },
      newSession: (path) => { log(`newSession:${path}`) },
      openSession: (row) => { log(`openSession:${row.id}`) },
      renameSession: (row) => { log(`renameSession:${row.id}`) },
      archiveSession: (row) => { log(`archiveSession:${row.id}`) },
      unarchiveSession: (row) => { log(`unarchiveSession:${row.id}`) },
      togglePin: (row) => { log(`togglePin:${row.id}`) },
      ...options.actions,
    },
    onCancel: () => { state.cancels += 1 },
  })
  return state
}

function screen(modal: BackgroundModal, width = 120): string {
  return stripTerminalSequences(modal.render(width).join('\n'))
}

test('workspace renders two panes and hides archived sessions by default', async () => {
  const h = harness()
  await tick()
  const raw = h.modal.render(120).join('\n')
  assert.ok(raw.includes(theme.selected(' workspace ')), 'the initial tab is highlighted')
  const text = screen(h.modal)
  assert.match(text, /workspace\s+tasks\s+subagents/u)
  assert.match(text, /workspaces 2/u)
  assert.match(text, /sessions · project · \/home\/me\/project/u)
  assert.match(text, /project\s+·\s+2/u)
  assert.match(text, /other\s+·\s+1/u)
  assert.match(text, /Fix login page/u)
  assert.match(text, /\[current\]/u)
  assert.doesNotMatch(text, /Old notes/u, 'archived rows stay hidden until asked for')
  assert.match(text, /Tab switch · ←\/→ pane/u)
  assert.deepEqual(h.calls, ['workspace'])
})

test('Tab and Shift+Tab cycle the tabs and reload each one', async () => {
  const h = harness()
  await tick()

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'tasks'])
  assert.match(screen(h.modal), /T1\s+·\s+in progress\s+·\s+Fix the flaky test/u)

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'tasks', 'subagents'])
  assert.match(screen(h.modal), /reviewer\/checker\s+·\s+continuable\s+·\s+running/u)

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'tasks', 'subagents', 'workspace'])

  h.modal.handleInput('\u001b[Z')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'tasks', 'subagents', 'workspace', 'subagents'])
})

test('the left pane drives the right pane and Enter opens a session', async () => {
  const h = harness()
  await tick()

  // Feed the left pane: the right pane follows the selected workspace.
  h.modal.handleInput('\u001b[B')
  await tick()
  assert.match(screen(h.modal), /Other work/u)
  assert.doesNotMatch(screen(h.modal), /Write docs/u)
  assert.match(screen(h.modal), /sessions · other · \/srv\/other/u)

  h.modal.handleInput('\u001b[A')
  await tick()
  assert.match(screen(h.modal), /Write docs/u)

  // ←/→ moves focus; moving in the left pane never switches the App session.
  h.modal.handleInput('\u001b[C')
  await tick()
  assert.deepEqual(h.calls, ['workspace'])
  assert.deepEqual(h.actions, [])

  // Focus starts on the first session (the current one); Enter is a no-op.
  h.modal.handleInput('\r')
  await tick()
  assert.deepEqual(h.actions, [])

  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\r')
  await tick()
  assert.deepEqual(h.actions, ['openSession:s2'])
})

test('switching panes clears the pane filter', async () => {
  const h = harness()
  await tick()
  h.modal.handleInput('proj')
  assert.match(screen(h.modal), /project\s+·\s+2/u)
  assert.doesNotMatch(screen(h.modal), /other\s+·\s+1/u)

  h.modal.handleInput('\u001b[C')
  await tick()
  const text = screen(h.modal)
  assert.match(text, /Fix login page/u)
  assert.match(text, /Write docs/u)
  assert.match(text, /other\s+·\s+1/u, 'the left filter is cleared')
})

test('workspace actions dispatch to the App', async () => {
  const h = harness()
  await tick()

  h.modal.handleInput('\u0012') // ctrl+r
  await tick()
  assert.deepEqual(h.actions, ['renameWorkspace:project'])

  h.modal.handleInput('\u001bn') // alt+n
  await tick()
  assert.deepEqual(h.actions, ['renameWorkspace:project', 'createWorkspace'])

  h.modal.handleInput('\u000e') // ctrl+n
  await tick()
  assert.deepEqual(h.actions.slice(0, 3), [
    'renameWorkspace:project',
    'createWorkspace',
    'newSession:/home/me/project',
  ])

  h.modal.handleInput('\u001bw') // alt+w
  await tick()
  assert.equal(h.actions.at(-1), 'deleteWorkspace:project')

  // Session pane: pin, archive and open.
  h.modal.handleInput('\u001b[C')
  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\u0010') // ctrl+p
  await tick()
  assert.equal(h.actions.at(-1), 'togglePin:s2')

  h.modal.handleInput('\u0004') // ctrl+d
  await tick()
  assert.equal(h.actions.at(-1), 'archiveSession:s2')

  h.modal.handleInput('\r')
  await tick()
  assert.equal(h.actions.at(-1), 'openSession:s2')
})

test('archived rows can be shown and unarchived', async () => {
  const h = harness()
  await tick()
  h.modal.handleInput('\u001ba') // alt+a
  await tick()
  assert.match(screen(h.modal), /Old notes/u)
  assert.match(screen(h.modal), /\[archived\]/u)

  // Sessions order is the board order: s1, s2, s4.
  h.modal.handleInput('\u001b[C')
  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\u0004') // ctrl+d on the archived row
  await tick()
  assert.equal(h.actions.at(-1), 'unarchiveSession:s4')
})

test('workspace headers and rows sanitize registry text and show the path', async () => {
  const h = harness({
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [{
            id: 'w1',
            path: '/home/me/project\u001b[2J',
            title: 'A\nB\u001b[2JC',
            sessionCount: 1,
            current: true,
            synthetic: false,
          }],
          sessions: new Map([
            ['id:w1', [{ id: 's1', title: 'One', createdAt: 1, current: true, archived: false, pinned: false }]],
          ]),
          managed: true,
        },
      },
    },
  })
  await tick()
  const lines = h.modal.render(120)
  for (const line of lines) {
    assert.ok(!line.includes('\u001b[2J'), 'erase sequences are stripped')
    assert.ok(!line.includes('\n'), 'one physical row per rendered line')
  }
  const text = screen(h.modal)
  assert.match(text, /A BC/u)
  assert.match(text, /~\/project/u)
})

test('the non-focused pane keeps its pointer without the highlight', async () => {
  const h = harness()
  await tick()
  const text = screen(h.modal)
  const sessionLine = text.split('\n').find((line) => line.includes('Fix login page'))
  assert.ok(sessionLine !== undefined)
  assert.match(sessionLine, /❯ ★ Fix login page/u)
  assert.ok(!sessionLine.includes(theme.selected('❯')))
})

test('a degraded board renders one read-only column and Enter is inert', async () => {
  const h = harness({
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            { path: '/a', title: 'a', sessionCount: 1, current: true, synthetic: false },
          ],
          sessions: new Map([
            ['cwd:/a', [{ id: 's1', title: 'One', createdAt: 1, current: true, archived: false, pinned: false }]],
          ]),
          managed: false,
        },
      },
    },
  })
  await tick()
  const text = screen(h.modal)
  assert.doesNotMatch(text, /│/u)
  assert.match(text, /Read-only/u)
  assert.match(text, /a\s+·\s+1/u)
  h.modal.handleInput('\u001b[C')
  h.modal.handleInput('\r')
  await tick()
  assert.deepEqual(h.actions, [])
  assert.deepEqual(h.calls, ['workspace'])
})

test('below 50 columns only the focused pane is rendered', async () => {
  const h = harness()
  await tick()
  h.modal.handleInput('\u001b[C')
  await tick()
  const text = screen(h.modal, 40)
  assert.doesNotMatch(text, /│/u)
  assert.match(text, /Fix login page/u)
  for (const line of h.modal.render(40)) {
    assert.ok(
      visibleWidth(stripTerminalSequences(line)) <= 40,
      `line exceeds 40: ${stripTerminalSequences(line)}`,
    )
  }
})

test('a created workspace becomes the selected row after the reload', async () => {
  let board = fixture.workspace
  if (board.kind !== 'workspace') throw new Error('fixture')
  const original = board.board
  const h = harness({
    load: async (tab) => (tab === 'workspace' ? board : fixture[tab]),
    actions: {
      createWorkspace: () => {
        board = {
          kind: 'workspace',
          board: {
            workspaces: [
              { id: 'w9', path: '/tmp/new', title: 'new', sessionCount: 0, current: false, synthetic: false },
              ...original.workspaces,
            ],
            sessions: new Map(original.sessions),
            managed: true,
          },
        }
        return 'id:w9'
      },
    },
  })
  await tick()
  h.modal.handleInput('\u001bn')
  await tick()
  const text = screen(h.modal)
  const selected = text.split('\n').find((line) => line.includes('❯'))
  assert.ok(selected?.includes('new') ?? false, `new workspace selected: ${selected}`)
})

test('a degraded board refuses registry actions with one notice', async () => {
  const h = harness({
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            { path: '/a', title: 'a', sessionCount: 1, current: true, synthetic: false },
          ],
          sessions: new Map([
            ['cwd:/a', [{ id: 's1', title: 'One', createdAt: 1, current: true, archived: false, pinned: false }]],
          ]),
          managed: false,
        },
      },
    },
  })
  await tick()
  h.modal.handleInput('\u0012') // ctrl+r
  h.modal.handleInput('\u001bn') // alt+n
  h.modal.handleInput('\u001bw') // alt+w
  h.modal.handleInput('\u000e') // ctrl+n
  h.modal.handleInput('\u001b[C')
  h.modal.handleInput('\u0004') // ctrl+d
  await tick()
  assert.deepEqual(h.actions, [])
  assert.equal(h.notices.length >= 4, true)
  assert.ok(h.notices.every((key) => key === 'command.bg.serviceMissing'))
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
      if (tab === 'subagents') throw new Error('boom\nsecond line \u001b[2J cleared')
      return fixture[tab]
    },
  })
  await tick()
  const failedLines = failed.modal.render(120)
  assert.match(screen(failed.modal), /Could not read this view: boom second line\s+cleared/u)
  for (const line of failedLines) {
    assert.ok(!line.includes('\n'), 'one physical row per rendered line')
    assert.ok(!line.includes('\u001b[2J'), 'erase sequences are stripped')
  }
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
  const lines = many.modal.render(120)
  assert.ok(lines.length <= 10, `modal fits the budget: ${lines.length}`)
  assert.match(screen(many.modal), /T1\s+·\s+pending\s+·\s+Task 1/u)
  assert.match(screen(many.modal), /\(1\/20\)/u)

  many.modal.handleInput('\u001b[6~')
  await tick()
  assert.match(screen(many.modal), /\(9\/20\)/u)
})

test('the workspace panes fit 80/120 columns and the row budget', async () => {
  const long = 'x'.repeat(200)
  const h = harness({
    maxRows: () => 12,
    maxVisible: 3,
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            {
              id: 'w1',
              path: `/home/me/${'y'.repeat(60)}`,
              title: long,
              sessionCount: 13,
              current: true,
              synthetic: false,
            },
          ],
          sessions: new Map([
            ['id:w1', [{ id: 's1', title: long, createdAt: 1, current: true, archived: false, pinned: true }]],
          ]),
          managed: true,
        },
      },
    },
  })
  await tick()
  for (const width of [80, 120]) {
    const lines = h.modal.render(width)
    assert.ok(lines.length <= 12, `modal fits the budget at ${width}: ${lines.length}`)
    for (const line of lines) {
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

  h.modal.handleInput('\t')
  await tick()
  assert.match(screen(h.modal), /Write docs/u)
  assert.equal(h.signals[0]?.aborted, true, 'the stale read is cancelled')

  resolveWorkspace?.(fixture.workspace)
  await tick()
  assert.match(screen(h.modal), /Write docs/u)
  assert.doesNotMatch(screen(h.modal), /Fix login page/u)
})

test('Enter is inert on a read-only tab and Esc cancels', async () => {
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
