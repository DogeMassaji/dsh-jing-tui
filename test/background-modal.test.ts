import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { BackgroundData, BackgroundTab } from '../src/adapters/dsh/background.js'
import type { SessionStatusSource } from '../src/adapters/dsh/session-status.js'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import {
  BackgroundModal,
  type BackgroundSubagentOpenActions,
  type BackgroundWorkspaceActions,
} from '../src/app/background-modal.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function assertSelectedWithDot(line: string, dot: string, message?: string): void {
  const plain = stripTerminalSequences(line).slice(1)
  const dotIndex = plain.indexOf('●')
  assert.ok(dotIndex >= 0, `row has a status dot: ${JSON.stringify(plain)}`)
  assert.equal(
    line.slice(1),
    `${theme.selected(plain.slice(0, dotIndex))}${dot}${theme.selected(plain.slice(dotIndex + 1))}`,
    message,
  )
}

interface Fixture {
  workspace: BackgroundData
  jobs: BackgroundData
  team: BackgroundData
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
        [
          'id:w1',
          [
            { id: 's1', title: 'Fix login page', createdAt: 2900, current: true, archived: false, pinned: true },
            { id: 's2', title: 'Write docs', createdAt: 2800, current: false, archived: false, pinned: false },
            { id: 's4', title: 'Old notes', createdAt: 2700, current: false, archived: true, pinned: false },
          ],
        ],
        ['id:w2', [{ id: 's3', title: 'Other work', createdAt: 3000, current: false, archived: false, pinned: false }]],
      ]),
      managed: true,
    },
  },
  jobs: {
    kind: 'jobs',
    items: [
      { id: 'bash-1', label: 'npm test', status: 'running', progress: '3/10' },
      { id: 'bash-2', label: 'build', status: 'failed', detail: 'exit code: 1' },
    ],
  },
  team: {
    kind: 'team',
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

function harness(
  options: {
    tab?: BackgroundTab
    data?: Partial<Fixture>
    load?: (tab: BackgroundTab, signal?: AbortSignal) => Promise<BackgroundData>
    actions?: Partial<BackgroundWorkspaceActions>
    subagentOpenActions?: BackgroundSubagentOpenActions
    maxRows?: () => number
    maxVisible?: number
    status?: SessionStatusSource
    now?: () => number
    refreshIntervalMs?: number
    color?: boolean
  } = {},
): Harness {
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
  const log = (name: string): void => {
    actions.push(name)
  }
  state.modal = new BackgroundModal({
    tab: options.tab ?? 'workspace',
    i18n,
    theme: options.color === false ? createTheme('256color', false) : theme,
    home: '/home/me',
    now: options.now ?? (() => 3000),
    ...(options.refreshIntervalMs === undefined ? {} : { refreshIntervalMs: options.refreshIntervalMs }),
    ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
    ...(options.maxVisible === undefined ? {} : { maxVisible: options.maxVisible }),
    ...(options.status === undefined ? {} : { status: options.status }),
    load: async (tab, signal) => {
      calls.push(tab)
      signals.push(signal)
      return options.load === undefined ? data[tab] : options.load(tab, signal)
    },
    onChange: () => {
      state.renders += 1
    },
    notify: (key) => {
      notices.push(key)
    },
    actions: {
      renameWorkspace: (row) => {
        log(`renameWorkspace:${row.title}`)
      },
      createWorkspace: () => {
        log('createWorkspace')
        return undefined
      },
      deleteWorkspace: (row) => {
        log(`deleteWorkspace:${row.title}`)
      },
      newSession: (path) => {
        log(`newSession:${path}`)
      },
      openSession: (row) => {
        log(`openSession:${row.id}`)
      },
      renameSession: (row) => {
        log(`renameSession:${row.id}`)
      },
      archiveSession: (row) => {
        log(`archiveSession:${row.id}`)
      },
      unarchiveSession: (row) => {
        log(`unarchiveSession:${row.id}`)
      },
      togglePin: (row) => {
        log(`togglePin:${row.id}`)
      },
      ...options.actions,
    },
    ...(options.subagentOpenActions === undefined ? {} : { subagentOpenActions: options.subagentOpenActions }),
    onCancel: () => {
      state.cancels += 1
    },
  })
  return state
}

function screen(modal: BackgroundModal, width = 120): string {
  return stripTerminalSequences(modal.render(width).join('\n'))
}

function selectedLine(modal: BackgroundModal, width = 120): string {
  const line = modal.render(width).find((candidate) => stripTerminalSequences(candidate).includes('❯'))
  assert.ok(line !== undefined, 'a row is selected')
  return stripTerminalSequences(line)
}

type TestSession = {
  id: string
  title: string
  createdAt: number
  current: boolean
  archived: boolean
  pinned: boolean
}

function sequenceSessions(count: number, options: { currentIndex?: number; titlePrefix?: string } = {}): TestSession[] {
  const currentIndex = options.currentIndex ?? 0
  return Array.from({ length: count }, (_, index) => ({
    id: `s${index + 1}`,
    title: `${options.titlePrefix ?? 'session'} ${String(index + 1).padStart(2, '0')}`,
    createdAt: 10_000 - index,
    current: index === currentIndex,
    archived: false,
    pinned: false,
  }))
}

function workspaceFixture(sessions: readonly TestSession[], title = 'Alpha workspace'): BackgroundData {
  const visible = sessions.filter((session) => !session.archived).length
  return {
    kind: 'workspace',
    board: {
      workspaces: [
        { id: 'w1', path: '/home/me/project', title, sessionCount: visible, current: true, synthetic: false },
      ],
      sessions: new Map<string, readonly TestSession[]>([['id:w1', sessions]]),
      managed: true,
    },
  }
}

function moveToWorkspaceRow(h: Harness, title: string, width = 120): string {
  for (let step = 0; step < 300; step += 1) {
    const line = selectedLine(h.modal, width)
    if (line.includes(title)) return line
    h.modal.handleInput('\u001b[A')
  }
  assert.fail(`workspace row ${title} was not reachable`)
}

function moveToShowMore(h: Harness, remaining: number, width = 120): string {
  for (let step = 0; step < 300; step += 1) {
    const line = selectedLine(h.modal, width)
    if (line.includes(`Show more (${remaining} remaining)`)) return line
    h.modal.handleInput('\u001b[B')
  }
  assert.fail(`Show more (${remaining} remaining) row was not reachable`)
}

function hintBlock(modal: BackgroundModal, width = 120): string {
  const lines = screen(modal, width)
    .split('\n')
    .filter((line) => line.trim() !== '')
  return lines.slice(-2).join('\n')
}

function fullscreenOf(modal: BackgroundModal): boolean | undefined {
  return (modal as unknown as { readonly fullscreen?: boolean }).fullscreen
}

function searchLine(modal: BackgroundModal, width = 120): string | undefined {
  return screen(modal, width)
    .split('\n')
    .find((line) => line.trimStart().startsWith('> '))
    ?.trim()
}

test('workspace renders one collapsible tree and hides archived sessions by default', async () => {
  const h = harness()
  await tick()
  const raw = h.modal.render(120).join('\n')
  const text = screen(h.modal)
  assert.ok(raw.includes(theme.selected(' Workspace ')), 'the initial tab is highlighted')
  assert.doesNotMatch(text.split('\n').slice(2).join('\n'), /│/u, 'the two-pane separator is gone')
  assert.match(text, /▾\s+project \[current\] · ~\/project\s+2 sessions/u)
  assert.match(text, /▸\s+other · \/srv\/other\s+1 session/u)
  assert.match(text, /❯\s+★ Fix login page \[current\]/u)
  const nested = text.split('\n').find((line) => line.includes('Write docs'))
  assert.match(nested ?? '', /^\s{9}Write docs/u, `session row is indented: ${nested}`)
  assert.match(text, /\[current\]/u)
  assert.doesNotMatch(text, /Old notes/u, 'archived rows stay hidden until asked for')
  for (const key of ['enter open', 'ctrl+r rename', 'ctrl+d archive', 'ctrl+p pin', 'ctrl+n new session']) {
    assert.ok(text.includes(key), `session hint keeps ${key}`)
  }
  assert.match(text, /↑\/↓ move/u)
  assert.match(text, /→ expand/u)
  assert.match(text, /tab switch/u)
  assert.match(text, /esc close/u)
  assert.deepEqual(h.calls, ['workspace'])
})

test('the workspace hint follows the row and stays two lines', async () => {
  const h = harness()
  await tick()
  for (const width of [120, 80]) {
    const text = screen(h.modal, width)
    assert.match(text, /↑\/↓ move/u, `navigation keys stay visible at ${width}`)
    assert.match(text, /→ expand/u, `expand key stays visible at ${width}`)
    assert.match(text, /← collapse/u, `collapse key stays visible at ${width}`)
    assert.match(text, /enter open/u, `open key stays visible at ${width}`)
    assert.doesNotMatch(text, /alt\+n add workspace/u, `workspace keys stay off the session row at ${width}`)
    assert.doesNotMatch(text, /\^[A-Z]/u, 'shortcuts spell out Ctrl instead of caret notation')
    if (width === 120) {
      assert.match(text, /tab switch/u, 'the tab key fits at 120')
      assert.match(text, /esc close/u, 'the close key fits at 120')
      for (const key of ['enter open', 'ctrl+r rename', 'ctrl+d archive', 'ctrl+p pin', 'ctrl+n new session']) {
        assert.ok(text.includes(key), `the session row shows ${key} at 120`)
      }
    }
  }

  h.modal.handleInput('\u001b[D')
  for (const width of [120, 80]) {
    const text = screen(h.modal, width)
    assert.match(text, /alt\+n add workspace/u, `add workspace key at ${width}`)
    if (width === 120) {
      assert.match(text, /alt\+d remove workspace/u, 'the remove key fits at 120')
      assert.match(text, /alt\+a show archived/u, 'the archived key fits at 120')
    } else {
      assert.match(text, /…/u, 'the long workspace hint line is truncated, never wrapped')
    }
    assert.doesNotMatch(text, /enter open · ctrl\+r rename · ctrl\+d archive/u, `row keys moved at ${width}`)
  }
  for (const key of [
    'ctrl+n new session',
    'ctrl+r rename',
    'alt+n add workspace',
    'alt+d remove workspace',
    'alt+a show archived',
  ]) {
    assert.ok(screen(h.modal, 120).includes(key), `workspace hint keeps ${key}`)
  }
})

test('session and workspace rows show live status dots with the worst child', async () => {
  const status = new SessionStatusStore()
  status.set('s1', 'completed')
  status.set('s2', 'failed')
  status.set('s3', 'running')
  const h = harness({ status })
  await tick()

  const find = (needle: string): string => {
    const line = h.modal.render(120).find((candidate) => stripTerminalSequences(candidate).includes(needle))
    assert.ok(line !== undefined, `missing row: ${needle}`)
    return line
  }
  const project = find('2 sessions')
  assert.ok(project.includes(theme.error('●')), 'project aggregates completed + failed to red')
  const other = find('1 session')
  assert.ok(other.includes(theme.warning('●')), 'other aggregates its running child to yellow')
  assert.ok(find('Write docs').includes(theme.error('●')), 'unselected failed session is red')
  const selectedLogin = find('Fix login page')
  const loginPlain = stripTerminalSequences(selectedLogin).slice(1)
  const loginDot = loginPlain.indexOf('●')
  assert.equal(
    selectedLogin.slice(1),
    `${theme.selected(loginPlain.slice(0, loginDot))}${theme.success('●')}${theme.selected(loginPlain.slice(loginDot + 1))}`,
    'the selected session row keeps its green status dot and selects the rest',
  )
  assert.doesNotMatch(selectedLogin, /\u001b\[38;5;111m●/u, 'the selected dot never becomes accent blue')

  h.modal.handleInput('\u001b[B')
  const selectedWrite = h.modal.render(120).find((line) => stripTerminalSequences(line).includes('Write docs'))
  assert.ok(selectedWrite !== undefined)
  assert.ok(selectedWrite.includes(theme.error('●')), 'selected failed session dot keeps its red outcome')
  assert.equal(selectedWrite.includes(theme.selected('●')), false, 'the selected dot is not accent blue')
  assert.ok(find('Fix login page').includes(theme.success('●')), 'completed unselected session is green')

  h.modal.handleInput('\u001ba') // alt+a reveals the archived row
  const cold = find('Old notes')
  assert.doesNotMatch(stripTerminalSequences(cold), /●/u, 'an unmarked session keeps the slot empty')

  status.set('s4', 'failed')
  assert.ok(find('Old notes').includes(theme.error('●')), 'an archived row keeps its status color')

  h.modal.handleInput('Other work')
  const revealed = h.modal.render(120).find((line) => {
    const plain = stripTerminalSequences(line)
    return plain.includes('Other work') && plain.includes('·')
  })
  assert.ok(revealed?.includes(theme.warning('●')) ?? false, 'the revealed running session is yellow')
})

test('the current synthetic workspace keeps both tags at narrow widths', async () => {
  const h = harness({
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [{ path: '/b', title: 'b', sessionCount: 1, current: true, synthetic: true }],
          sessions: new Map([
            ['cwd:/b', [{ id: 's1', title: 'One', createdAt: 1, current: true, archived: false, pinned: false }]],
          ]),
          managed: true,
        },
      },
    },
  })
  await tick()
  h.modal.handleInput('\u001b[D')
  assert.match(screen(h.modal), /alt\+n add workspace/u)
  assert.match(screen(h.modal), /alt\+a show archived/u)
  assert.doesNotMatch(screen(h.modal), /alt\+d remove workspace/u, 'a synthetic workspace cannot be removed')
  for (const width of [80, 120]) {
    const text = screen(h.modal, width)
    assert.match(text, /b \[current\] \(unregistered\) · \/b\s+1 session/u)
    for (const line of h.modal.render(width)) {
      assert.ok(visibleWidth(stripTerminalSequences(line)) <= width)
    }
  }
})

test('a live status change repaints the tree without reloading it', async () => {
  const status = new SessionStatusStore()
  status.set('s1', 'completed')
  const h = harness({ status })
  await tick()
  const renders = h.renders
  const calls = [...h.calls]

  status.set('s1', 'failed')
  assert.equal(h.renders, renders + 1, 'the modal repaints on a status event')
  assert.deepEqual(h.calls, calls, 'a status event never re-reads the board')
  const project = h.modal.render(120).find((line) => stripTerminalSequences(line).includes('2 sessions'))
  assert.ok(project?.includes(theme.error('●')) ?? false, 'the workspace dot follows its child')

  h.modal.handleInput('\u001b')
  const afterCancel = h.renders
  status.set('s1', 'running')
  assert.equal(h.renders, afterCancel, 'closing the modal releases the status subscription')
})

test('Tab and Shift+Tab cycle the tabs and reload each one', async () => {
  const h = harness()
  await tick()

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'jobs'])
  assert.match(screen(h.modal), /bash-1\s+·\s+running\s+·\s+npm test/u)

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'jobs', 'subagents'])
  assert.match(screen(h.modal), /reviewer\/checker\s+·\s+continuable\s+·\s+running/u)

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'jobs', 'subagents', 'team'])
  assert.match(screen(h.modal), /T1\s+·\s+in progress\s+·\s+Fix the flaky test/u)

  h.modal.handleInput('\t')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'jobs', 'subagents', 'team', 'workspace'])

  h.modal.handleInput('\u001b[Z')
  await tick()
  assert.deepEqual(h.calls, ['workspace', 'jobs', 'subagents', 'team', 'workspace', 'team'])
})

test('the current workspace opens expanded with its current session selected', async () => {
  const old = Array.from({ length: 12 }, (_, index) => ({
    id: `old${index}`,
    title: `old ${index}`,
    createdAt: index + 1,
    current: false,
    archived: false,
    pinned: false,
  }))
  const h = harness({
    maxRows: () => 24,
    maxVisible: 10,
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            { id: 'w1', path: '/a', title: 'first', sessionCount: 3, current: false, synthetic: false },
            { id: 'w2', path: '/b', title: 'CURRENT', sessionCount: 13, current: true, synthetic: false },
          ],
          sessions: new Map([
            [
              'id:w1',
              [
                {
                  id: 's1',
                  title: 'old work',
                  createdAt: 1,
                  current: false,
                  archived: false,
                  pinned: false,
                },
              ],
            ],
            [
              'id:w2',
              [
                ...old,
                {
                  id: 's-new',
                  title: 'NEW SESSION',
                  createdAt: 99,
                  current: true,
                  archived: false,
                  pinned: false,
                },
              ],
            ],
          ]),
          managed: true,
        },
      },
    },
  })
  await tick()
  const text = screen(h.modal)
  assert.match(text, /❯\s+NEW SESSION \[current\]/u)
  assert.match(text, /\(15\/15\)/u, 'the pager keeps the current row inside the window')
})

test('only the current workspace starts expanded', async () => {
  const h = harness({
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            { id: 'w1', path: '/a', title: 'first', sessionCount: 1, current: false, synthetic: false },
            { id: 'w2', path: '/b', title: 'CURRENT', sessionCount: 1, current: true, synthetic: false },
          ],
          sessions: new Map([
            [
              'id:w1',
              [
                {
                  id: 's1',
                  title: 'first session',
                  createdAt: 1,
                  current: false,
                  archived: false,
                  pinned: false,
                },
              ],
            ],
            [
              'id:w2',
              [
                {
                  id: 's2',
                  title: 'NEW SESSION',
                  createdAt: 2,
                  current: true,
                  archived: false,
                  pinned: false,
                },
              ],
            ],
          ]),
          managed: true,
        },
      },
    },
  })
  await tick()
  const text = screen(h.modal)
  assert.match(text, /▸\s+first/u)
  assert.match(text, /▾\s+CURRENT \[current\]/u)
  assert.match(text, /❯\s+NEW SESSION \[current\]/u)
  assert.doesNotMatch(text, /first session/u)
})

test('right expands and enters the first session, left collapses and returns to the parent', async () => {
  const h = harness()
  await tick()

  // Start on the current session; left returns to the parent row.
  h.modal.handleInput('\u001b[D')
  assert.match(screen(h.modal), /❯ ▾\s+project \[current\]/u)
  h.modal.handleInput('\r')
  assert.deepEqual(h.actions, [], 'Enter on a workspace row is inert')

  // Left collapses; right re-expands and then enters the first child.
  h.modal.handleInput('\u001b[D')
  assert.match(screen(h.modal), /▸\s+project \[current\]/u)
  h.modal.handleInput('\u001b[C')
  assert.match(screen(h.modal), /▾\s+project \[current\]/u)
  h.modal.handleInput('\u001b[C')
  assert.match(screen(h.modal), /❯\s+★ Fix login page/u)

  // Down to the second session, Enter opens it; the current row is a no-op.
  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\r')
  await tick()
  assert.deepEqual(h.actions, ['openSession:s2'])
  h.modal.handleInput('\u001b[A')
  h.modal.handleInput('\r')
  await tick()
  assert.deepEqual(h.actions, ['openSession:s2'])
})

test('search matches session titles only and restores the fold state', async () => {
  const h = harness()
  await tick()

  // Session hit: the parent header plus only the matching session.
  h.modal.handleInput('docs')
  let text = screen(h.modal)
  assert.match(text, /project \[current\]/u)
  assert.match(text, /Write docs/u)
  assert.doesNotMatch(text, /Fix login page/u)
  assert.doesNotMatch(text, /Old notes/u)

  // A workspace title/path hit no longer matches on its own.
  for (let step = 0; step < 4; step += 1) h.modal.handleInput('\u007f')
  h.modal.handleInput('project')
  text = screen(h.modal)
  assert.match(text, /No matches\./u)
  assert.doesNotMatch(text, /project \[current\]/u)

  // Clearing restores the expanded current workspace and the pre-search cursor.
  for (let step = 0; step < 7; step += 1) h.modal.handleInput('\u007f')
  text = screen(h.modal)
  assert.match(text, /▾\s+project \[current\]/u)
  assert.match(text, /❯\s+★ Fix login page/u)

  // Session ids are not names, so they no longer match; titles stay case-insensitive.
  h.modal.handleInput('S2')
  assert.match(screen(h.modal), /No matches\./u)
  h.modal.handleInput('\u007f')
  h.modal.handleInput('\u007f')
  h.modal.handleInput('OTHER')
  text = screen(h.modal)
  assert.match(text, /other · \/srv\/other/u)
  assert.match(text, /Other work/u)
  assert.doesNotMatch(text, /Fix login page/u)
  for (let step = 0; step < 5; step += 1) h.modal.handleInput('\u007f')
  assert.match(screen(h.modal), /Fix login page/u)
})

test('workspace search reports no matches and never rewrites fold state', async () => {
  const h = harness()
  await tick()

  // A collapsed non-current workspace shows a session hit only while searching.
  h.modal.handleInput('Other work')
  let text = screen(h.modal)
  assert.match(text, /other · \/srv\/other/u)
  assert.match(text, /Other work/u)
  assert.doesNotMatch(text, /project \[current\]/u)
  assert.doesNotMatch(text, /Fix login page/u)

  for (let step = 0; step < 10; step += 1) h.modal.handleInput('\u007f')
  text = screen(h.modal)
  assert.match(text, /▸\s+other · \/srv\/other/u, 'the search expansion was temporary')

  h.modal.handleInput('zzz')
  assert.match(screen(h.modal), /No matches\./u)
})

test('a degraded board filters workspaces by session title and reports no matches', async () => {
  const h = harness({
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            { path: '/a', title: 'alpha', sessionCount: 1, current: false, synthetic: false },
            { path: '/b', title: 'beta', sessionCount: 1, current: true, synthetic: false },
          ],
          sessions: new Map([
            ['cwd:/a', [{ id: 's1', title: 'One', createdAt: 1, current: false, archived: false, pinned: false }]],
            ['cwd:/b', [{ id: 's2', title: 'Two', createdAt: 2, current: true, archived: false, pinned: false }]],
          ]),
          managed: false,
        },
      },
    },
  })
  await tick()
  h.modal.handleInput('two')
  const text = screen(h.modal)
  assert.match(text, /beta \[current\]/u)
  assert.doesNotMatch(text, /alpha/u)
  for (let step = 0; step < 3; step += 1) h.modal.handleInput('\u007f')
  h.modal.handleInput('beta')
  assert.match(screen(h.modal), /No matches\./u, 'workspace names no longer match')
  for (let step = 0; step < 4; step += 1) h.modal.handleInput('\u007f')
  h.modal.handleInput('zzz')
  assert.match(screen(h.modal), /No matches\./u)
})

test('workspace actions dispatch from the row under the cursor', async () => {
  const h = harness()
  await tick()

  // Session row: rename the current session.
  h.modal.handleInput('\u0012') // ctrl+r
  await tick()
  assert.deepEqual(h.actions, ['renameSession:s1'])

  // Parent workspace row: rename, create workspace and new session.
  h.modal.handleInput('\u001b[D')
  h.modal.handleInput('\u0012')
  await tick()
  h.modal.handleInput('\u001bn')
  await tick()
  h.modal.handleInput('\u000e')
  await tick()
  assert.deepEqual(h.actions.slice(-3), ['renameWorkspace:project', 'createWorkspace', 'newSession:/home/me/project'])
  h.modal.handleInput('\u001bd')
  await tick()
  assert.equal(h.actions.at(-1), 'deleteWorkspace:project')
  h.modal.handleInput('\r')
  assert.equal(h.actions.at(-1), 'deleteWorkspace:project', 'Enter on a workspace row stays inert')

  // Session rows: pin, archive and open the second session.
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

test('an action reload keeps the list visible instead of collapsing to loading', async () => {
  let release: ((data: BackgroundData) => void) | undefined
  let loads = 0
  const h = harness({
    load: (tab) => {
      loads += 1
      if (loads === 1) return Promise.resolve(fixture[tab])
      return new Promise<BackgroundData>((resolve) => {
        release = resolve
      })
    },
  })
  await tick()

  h.modal.handleInput('\u0010') // ctrl+p on the current session
  await tick()
  const during = screen(h.modal)
  assert.match(during, /Fix login page/u)
  assert.doesNotMatch(during, /Loading/u, 'the old rows stay up while the reload runs')

  release?.(fixture.workspace)
  await tick()
  await tick()
  assert.match(screen(h.modal), /Fix login page/u)
  assert.deepEqual(h.actions, ['togglePin:s1'])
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
  assert.match(screen(h.modal), /ctrl\+d unarchive/u)
  assert.doesNotMatch(screen(h.modal), /ctrl\+d archive/u)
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
          workspaces: [
            {
              id: 'w1',
              path: '/home/me/project\u001b[2J',
              title: 'A\nB\u001b[2JC',
              sessionCount: 1,
              current: true,
              synthetic: false,
            },
          ],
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

test('unselected rows keep the tree prefix muted without the pointer or highlight', async () => {
  const h = harness()
  await tick()
  const raw = h.modal.render(120).find((line) => stripTerminalSequences(line).includes('other · /srv/other'))
  assert.ok(raw !== undefined)
  assert.ok(raw.includes(theme.muted('  ▸ ')), 'unselected workspace label is muted')
  assert.ok(!raw.includes(theme.selected('❯')), 'unselected row is not highlighted')
})

test('selecting a workspace makes the whole row selected including fold marker and tags', async () => {
  const h = harness()
  await tick()
  h.modal.handleInput('\u001b[D')
  const raw = h.modal.render(120).find((line) => stripTerminalSequences(line).includes('❯ ▾'))
  assert.ok(raw !== undefined)
  const plain = stripTerminalSequences(raw).slice(1)
  assert.match(plain, /^❯ ▾   project \[current\] · ~\/project\s+2 sessions$/u)
  assert.ok(raw.includes(theme.selected(plain)), 'the whole selected workspace row is one selected span')
  assert.equal(raw.includes(theme.muted('▾ ')), false, 'the fold marker enters selected style')
  assert.equal(raw.includes(theme.muted(' [current]')), false, 'tags enter selected style')
  assert.equal(raw.includes('\u001b[7m'), false)
  assert.equal(raw.includes('\u001b[48;'), false)
})

test('a degraded board renders a read-only tree without session rows', async () => {
  const h = harness({
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [{ path: '/a', title: 'a', sessionCount: 1, current: true, synthetic: false }],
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
  assert.doesNotMatch(text.split('\n').slice(2).join('\n'), /│/u)
  assert.match(text, /Read-only/u)
  assert.match(text, /a \[current\] · \/a/u)
  assert.doesNotMatch(text, /One/u, 'a degraded board has no session children')
  h.modal.handleInput('\u001b[C')
  h.modal.handleInput('\r')
  await tick()
  assert.deepEqual(h.actions, [])
  assert.deepEqual(h.calls, ['workspace'])
})

test('narrow widths keep the single tree bounded', async () => {
  const h = harness()
  await tick()
  for (const width of [40, 80]) {
    const text = screen(h.modal, width)
    assert.doesNotMatch(text.split('\n').slice(2).join('\n'), /│/u, 'only the title separator uses a rule')
    assert.match(text, /Fix lo/u)
    for (const line of h.modal.render(width)) {
      assert.ok(
        visibleWidth(stripTerminalSequences(line)) <= width,
        `line exceeds ${width}: ${stripTerminalSequences(line)}`,
      )
    }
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
          workspaces: [{ path: '/a', title: 'a', sessionCount: 1, current: true, synthetic: false }],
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
  h.modal.handleInput('\u001bd') // alt+d
  h.modal.handleInput('\u000e') // ctrl+n
  h.modal.handleInput('\u001b[C')
  h.modal.handleInput('\u0004') // ctrl+d
  await tick()
  assert.deepEqual(h.actions, [])
  assert.equal(h.notices.length >= 4, true)
  assert.ok(h.notices.every((key) => key === 'command.bg.serviceMissing'))
})

test('empty, unavailable and error states are per tab', async () => {
  const empty = harness({ tab: 'team', data: { team: { kind: 'team', items: [] } } })
  await tick()
  assert.match(screen(empty.modal), /No Team tasks in this session\./u)

  const service = harness({ tab: 'team', data: { team: { kind: 'unavailable', reason: 'service' } } })
  await tick()
  assert.match(screen(service.modal), /The Team service is not available\./u)

  const jobs = harness({ tab: 'jobs', data: { jobs: { kind: 'unavailable', reason: 'service' } } })
  await tick()
  assert.match(screen(jobs.modal), /The background job service is not available\./u)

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
    tab: 'team',
    maxRows: () => 10,
    data: {
      team: {
        kind: 'team',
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

test('the workspace tree fits the row budget and keeps the current row visible', async () => {
  const long = 'x'.repeat(200)
  const sessions = Array.from({ length: 13 }, (_, index) => ({
    id: `s${index}`,
    title: index === 12 ? 'NEW SESSION' : long,
    createdAt: index + 1,
    current: index === 12,
    archived: false,
    pinned: index === 11,
  }))
  const h = harness({
    maxRows: () => 10,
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
          sessions: new Map([['id:w1', sessions]]),
          managed: true,
        },
      },
    },
  })
  await tick()
  for (const width of [80, 120]) {
    const lines = h.modal.render(width)
    assert.ok(lines.length <= 10, `modal fits the budget at ${width}: ${lines.length}`)
    assert.match(screen(h.modal, width), /❯\s+NEW SESSION/u)
    assert.match(screen(h.modal, width), /\(14\/14\)/u, 'the pager survives the smallest budget')
    for (const line of lines) {
      assert.ok(
        visibleWidth(stripTerminalSequences(line)) <= width,
        `line exceeds ${width}: ${stripTerminalSequences(line)}`,
      )
    }
  }
})

test('maxVisible caps the workspace list and PgUp/PgDn move by one page', async () => {
  const sessions = Array.from({ length: 40 }, (_, index) => ({
    id: `s${index}`,
    title: `session ${index}`,
    createdAt: index + 1,
    current: index === 39,
    archived: false,
    pinned: false,
  }))
  const h = harness({
    maxRows: () => 40,
    maxVisible: 5,
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            {
              id: 'w1',
              path: '/a',
              title: 'project',
              sessionCount: 40,
              current: true,
              synthetic: false,
            },
          ],
          sessions: new Map([['id:w1', sessions]]),
          managed: true,
        },
      },
    },
  })
  await tick()
  const capped = h.modal.render(120)
  assert.ok(capped.length <= 16, `maxVisible caps the list: ${capped.length}`)
  assert.match(selectedLine(h.modal), /project/u, 'the current session past twenty leaves the cursor on the workspace')
  assert.match(screen(h.modal), /\(1\/22\)/u, 'the pager counts the workspace, twenty sessions and one Show more row')

  h.modal.handleInput('\u001b[6~') // page down
  await tick()
  const paged = screen(h.modal)
  assert.match(paged, /\(6\/22\)/u)
  assert.doesNotMatch(paged, /session 39/u)

  h.modal.handleInput('\u001b[5~') // page up
  await tick()
  assert.match(screen(h.modal), /\(1\/22\)/u)
})

test('workspace sessions page at twenty with Show more and keep the total count', async () => {
  const visible = sequenceSessions(25)
  const archived = Array.from({ length: 2 }, (_, index) => ({
    id: `a${index + 1}`,
    title: `archived ${index + 1}`,
    createdAt: 1,
    current: false,
    archived: true,
    pinned: false,
  }))
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture([...visible, ...archived]) } })
  await tick()
  const text = screen(h.modal)
  assert.match(text, /Alpha workspace \[current\].*25 sessions/u)
  assert.match(text, /session 01/u)
  assert.match(text, /session 20/u)
  assert.doesNotMatch(text, /session 21/u)
  assert.doesNotMatch(text, /archived 1/u)
  assert.match(text, /Show more \(5 remaining\)/u)

  const lines = text.split('\n')
  const sessionLine = lines.find((line) => line.includes('session 20'))
  const moreLine = lines.find((line) => line.includes('Show more (5 remaining)'))
  assert.ok(sessionLine !== undefined && moreLine !== undefined)
  assert.ok(lines.indexOf(sessionLine) < lines.indexOf(moreLine), 'Show more follows the twentieth session')
  const indent = (line: string): number => line.length - line.trimStart().length
  assert.equal(indent(moreLine), indent(sessionLine), 'Show more aligns with session rows')
  assert.doesNotMatch(moreLine, /●|·/u, 'Show more has no status dot or timestamp')

  h.modal.handleInput('\u001ba') // alt+a reveals archived sessions
  await tick()
  assert.match(screen(h.modal), /Show more \(7 remaining\)/u, 'archived sessions join the paging count once shown')
  assert.match(screen(h.modal), /25 sessions/u, 'the workspace count stays the unarchived total')
})

test('Right on Show more reveals ten more sessions and keeps the cursor on the row', async () => {
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture(sequenceSessions(45)) } })
  await tick()
  assert.match(screen(h.modal), /Show more \(25 remaining\)/u)
  assert.doesNotMatch(screen(h.modal), /session 21/u)

  moveToShowMore(h, 25)
  assert.match(selectedLine(h.modal), /Show more \(25 remaining\)/u)
  h.modal.handleInput('\u001b[C')
  assert.match(screen(h.modal), /Show more \(15 remaining\)/u)
  assert.match(screen(h.modal), /session 30/u)
  assert.doesNotMatch(screen(h.modal), /session 31/u)
  assert.match(selectedLine(h.modal), /Show more \(15 remaining\)/u)

  h.modal.handleInput('\u001b[C')
  assert.match(screen(h.modal), /Show more \(5 remaining\)/u)
  assert.match(screen(h.modal), /session 40/u)
  assert.doesNotMatch(screen(h.modal), /session 41/u)
  assert.match(selectedLine(h.modal), /Show more \(5 remaining\)/u)

  h.modal.handleInput('\u001b[C')
  assert.doesNotMatch(screen(h.modal), /Show more/u)
  assert.match(screen(h.modal), /session 45/u)
  assert.match(selectedLine(h.modal), /session 45/u, 'the last batch lands the cursor on the last new session')
})

test('Enter on Show more pages the same way to the final session', async () => {
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture(sequenceSessions(45)) } })
  await tick()
  moveToShowMore(h, 25)

  h.modal.handleInput('\r')
  assert.match(screen(h.modal), /Show more \(15 remaining\)/u)
  assert.match(screen(h.modal), /session 30/u)
  assert.doesNotMatch(screen(h.modal), /session 31/u)
  assert.match(selectedLine(h.modal), /Show more \(15 remaining\)/u)

  h.modal.handleInput('\r')
  assert.match(screen(h.modal), /Show more \(5 remaining\)/u)
  assert.match(screen(h.modal), /session 40/u)
  assert.doesNotMatch(screen(h.modal), /session 41/u)
  assert.match(selectedLine(h.modal), /Show more \(5 remaining\)/u)

  h.modal.handleInput('\r')
  assert.doesNotMatch(screen(h.modal), /Show more/u)
  assert.match(screen(h.modal), /session 45/u)
  assert.match(selectedLine(h.modal), /session 45/u)
})

test('pagination resets on collapse, reopen and tab switch', async () => {
  const workspace = workspaceFixture(sequenceSessions(45))
  const h = harness({ maxVisible: 100, data: { workspace } })
  await tick()
  moveToShowMore(h, 25)
  h.modal.handleInput('\u001b[C')
  assert.match(screen(h.modal), /Show more \(15 remaining\)/u)

  moveToWorkspaceRow(h, 'Alpha workspace')
  h.modal.handleInput('\u001b[D')
  assert.doesNotMatch(screen(h.modal), /session 01/u)
  h.modal.handleInput('\u001b[C')
  assert.match(screen(h.modal), /Show more \(25 remaining\)/u)
  assert.doesNotMatch(screen(h.modal), /session 30/u)

  moveToShowMore(h, 25)
  h.modal.handleInput('\r')
  assert.match(screen(h.modal), /Show more \(15 remaining\)/u)
  assert.match(screen(h.modal), /session 30/u)

  h.modal.handleInput('\t')
  await tick()
  h.modal.handleInput('\u001b[Z')
  await tick()
  assert.match(screen(h.modal), /Alpha workspace/u)
  assert.match(screen(h.modal), /Show more \(25 remaining\)/u)
  assert.doesNotMatch(screen(h.modal), /session 30/u)

  const reopened = harness({ maxVisible: 100, data: { workspace } })
  await tick()
  assert.match(screen(reopened.modal), /Show more \(25 remaining\)/u)
  assert.doesNotMatch(screen(reopened.modal), /session 30/u)
})

test('moving the cursor to another workspace does not reset pagination', async () => {
  const sessions = sequenceSessions(45)
  const workspace: BackgroundData = {
    kind: 'workspace',
    board: {
      workspaces: [
        {
          id: 'w1',
          path: '/home/me/project',
          title: 'Alpha workspace',
          sessionCount: 45,
          current: true,
          synthetic: false,
        },
        {
          id: 'w2',
          path: '/home/me/other',
          title: 'Beta workspace',
          sessionCount: 1,
          current: false,
          synthetic: false,
        },
      ],
      sessions: new Map<string, readonly TestSession[]>([
        ['id:w1', sessions],
        [
          'id:w2',
          [{ id: 'other', title: 'other session', createdAt: 1, current: false, archived: false, pinned: false }],
        ],
      ]),
      managed: true,
    },
  }
  const h = harness({ maxVisible: 100, data: { workspace } })
  await tick()
  moveToShowMore(h, 25)
  h.modal.handleInput('\u001b[C')
  assert.match(screen(h.modal), /Show more \(15 remaining\)/u)

  for (let step = 0; step < 100; step += 1) h.modal.handleInput('\u001b[B')
  assert.match(selectedLine(h.modal), /Beta workspace/u)
  for (let step = 0; step < 100; step += 1) h.modal.handleInput('\u001b[A')
  assert.match(selectedLine(h.modal), /Alpha workspace/u)
  assert.match(screen(h.modal), /Show more \(15 remaining\)/u)
  assert.match(screen(h.modal), /session 30/u)
  assert.doesNotMatch(screen(h.modal), /session 31/u)
})

test('Ctrl+A toggles all sessions and the twenty-session page from workspace, session and Show more rows', async () => {
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture(sequenceSessions(45)) } })
  await tick()

  assert.match(selectedLine(h.modal), /session 01/u)
  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /session 45/u)
  assert.doesNotMatch(screen(h.modal), /Show more/u)
  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /Show more \(25 remaining\)/u)
  assert.doesNotMatch(screen(h.modal), /session 21/u)

  moveToWorkspaceRow(h, 'Alpha workspace')
  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /session 45/u)
  assert.doesNotMatch(screen(h.modal), /Show more/u)
  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /Show more \(25 remaining\)/u)
  assert.match(screen(h.modal), /▾\s+Alpha workspace/u, 'Ctrl+A collapse keeps the workspace expanded')

  moveToShowMore(h, 25)
  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /session 45/u)
  assert.doesNotMatch(screen(h.modal), /Show more/u)
  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /Show more \(25 remaining\)/u)
  assert.doesNotMatch(screen(h.modal), /session 21/u)
})

test('Ctrl+A returns focus to the workspace when its session row becomes hidden', async () => {
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture(sequenceSessions(45)) } })
  await tick()
  moveToWorkspaceRow(h, 'Alpha workspace')
  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /session 45/u)

  let found = false
  for (let step = 0; step < 100; step += 1) {
    if (selectedLine(h.modal).includes('session 30')) {
      found = true
      break
    }
    h.modal.handleInput('\u001b[B')
  }
  assert.equal(found, true, 'session 30 is reachable while all sessions are shown')

  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /Show more \(25 remaining\)/u)
  assert.match(selectedLine(h.modal), /Alpha workspace/u, 'a hidden focused session falls back to its workspace row')
})

test('Ctrl+A on a collapsed workspace expands it to all sessions', async () => {
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture(sequenceSessions(25)) } })
  await tick()
  moveToWorkspaceRow(h, 'Alpha workspace')
  h.modal.handleInput('\u001b[D')
  assert.doesNotMatch(screen(h.modal), /session 01/u)

  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /▾\s+Alpha workspace/u)
  assert.match(screen(h.modal), /session 25/u)
  assert.doesNotMatch(screen(h.modal), /Show more/u)
})

test('Ctrl+A leaves a workspace with twenty or fewer sessions intact', async () => {
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture(sequenceSessions(15)) } })
  await tick()
  assert.match(screen(h.modal), /session 15/u)
  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /session 15/u)
  assert.doesNotMatch(screen(h.modal), /Show more/u)
  h.modal.handleInput('\u0001')
  assert.match(screen(h.modal), /session 01/u)
  assert.match(screen(h.modal), /session 15/u)
  assert.doesNotMatch(screen(h.modal), /Show more/u)
})

test('the twenty-session cap wins over selecting a current session at row forty', async () => {
  const h = harness({
    maxVisible: 100,
    data: { workspace: workspaceFixture(sequenceSessions(40, { currentIndex: 39 })) },
  })
  await tick()
  const initial = screen(h.modal)
  assert.match(initial, /Alpha workspace \[current\].*40 sessions/u)
  assert.match(initial, /session 01/u)
  assert.match(initial, /session 20/u)
  assert.doesNotMatch(initial, /session 21/u)
  assert.doesNotMatch(initial, /session 40/u)
  assert.match(initial, /Show more \(20 remaining\)/u)
  assert.match(selectedLine(h.modal), /Alpha workspace/u)

  moveToShowMore(h, 20)
  h.modal.handleInput('\u001b[C')
  assert.match(screen(h.modal), /session 30/u)
  assert.doesNotMatch(screen(h.modal), /session 31/u)
  assert.doesNotMatch(screen(h.modal), /session 40/u)
  assert.match(screen(h.modal), /Show more \(10 remaining\)/u)
  assert.match(selectedLine(h.modal), /Show more \(10 remaining\)/u)

  h.modal.handleInput('\r')
  assert.match(screen(h.modal), /session 40/u)
  assert.doesNotMatch(screen(h.modal), /Show more/u)
  assert.match(selectedLine(h.modal), /session 40/u)
})

test('search lists every matching session without paging and clearing restores the prior page and cursor', async () => {
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture(sequenceSessions(45)) } })
  await tick()
  assert.match(selectedLine(h.modal), /session 01/u)

  h.modal.handleInput('session')
  assert.match(screen(h.modal), /session 21/u)
  assert.match(screen(h.modal), /session 45/u)
  assert.doesNotMatch(screen(h.modal), /Show more/u)
  for (let step = 0; step < 7; step += 1) h.modal.handleInput('\u007f')
  assert.match(screen(h.modal), /Show more \(25 remaining\)/u)
  assert.doesNotMatch(screen(h.modal), /session 21/u)
  assert.match(selectedLine(h.modal), /session 01/u)

  moveToShowMore(h, 25)
  h.modal.handleInput('\u001b[C')
  assert.match(selectedLine(h.modal), /Show more \(15 remaining\)/u)
  h.modal.handleInput('session')
  assert.match(screen(h.modal), /session 45/u)
  assert.doesNotMatch(screen(h.modal), /Show more/u)
  for (let step = 0; step < 7; step += 1) h.modal.handleInput('\u007f')
  assert.match(screen(h.modal), /Show more \(15 remaining\)/u)
  assert.match(screen(h.modal), /session 30/u)
  assert.doesNotMatch(screen(h.modal), /session 31/u)
  assert.match(selectedLine(h.modal), /Show more \(15 remaining\)/u)
})

test('workspace hint advertises Ctrl+A and the Show more row changes the contextual hint', async () => {
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture(sequenceSessions(25)) } })
  await tick()
  assert.match(hintBlock(h.modal), /ctrl\+a/u, 'the workspace hint mentions Ctrl+A')
  const sessionHint = hintBlock(h.modal).split('\n').at(-1) ?? ''
  moveToShowMore(h, 5)
  const showMoreHint = hintBlock(h.modal).split('\n').at(-1) ?? ''
  assert.match(showMoreHint, /enter/u)
  assert.match(showMoreHint, /ctrl\+a/u)
  assert.notEqual(showMoreHint, sessionHint, 'Show more shows its own contextual keys')
})

test('Ctrl+A with workspace search text moves the search cursor instead of toggling paging', async () => {
  const h = harness({
    maxVisible: 100,
    data: { workspace: workspaceFixture(sequenceSessions(25, { titlePrefix: 'docs' })) },
  })
  await tick()
  assert.match(screen(h.modal), /Show more \(5 remaining\)/u)

  h.modal.handleInput('docs')
  assert.equal(searchLine(h.modal), '> docs')
  assert.doesNotMatch(screen(h.modal), /Show more/u)

  h.modal.handleInput('\u0001')
  h.modal.handleInput('x')
  assert.equal(searchLine(h.modal), '> xdocs', 'Ctrl+A moves the search cursor to the line start')

  h.modal.handleInput('\u0005') // ctrl+e returns the cursor to the line end before clearing
  for (let step = 0; step < 5; step += 1) h.modal.handleInput('\u007f')
  assert.match(screen(h.modal), /Show more \(5 remaining\)/u, 'Ctrl+A during search leaves paging untouched')
  assert.match(screen(h.modal), /docs 20/u)
  assert.doesNotMatch(screen(h.modal), /docs 21/u)
})

test('Ctrl+Z toggles fullscreen on every tab without changing tab, search or selection', async () => {
  const cases: Array<{
    tab: BackgroundTab
    setup: (h: Harness) => void
    expected: RegExp
  }> = [
    {
      tab: 'workspace',
      setup: (h) => h.modal.handleInput('docs'),
      expected: /Write docs/u,
    },
    {
      tab: 'jobs',
      setup: (h) => h.modal.handleInput('\u001b[B'),
      expected: /bash-2/u,
    },
    {
      tab: 'subagents',
      setup: (h) => h.modal.handleInput('\u001b[B'),
      expected: /corrupt/u,
    },
    {
      tab: 'team',
      setup: (h) => h.modal.handleInput('docs'),
      expected: /Write docs/u,
    },
  ]
  for (const entry of cases) {
    const h = harness({ tab: entry.tab })
    await tick()
    assert.equal(fullscreenOf(h.modal), false, `${entry.tab}: starts in normal modal mode`)
    entry.setup(h)
    const beforeSelected = selectedLine(h.modal)
    const beforeSearch = searchLine(h.modal)
    assert.match(screen(h.modal), entry.expected, `${entry.tab}: setup shows the expected content`)
    const renders = h.renders

    h.modal.handleInput('\u001a')
    assert.equal(fullscreenOf(h.modal), true, `${entry.tab}: Ctrl+Z enters fullscreen`)
    assert.ok(h.renders > renders, `${entry.tab}: entering fullscreen requests a repaint`)
    assert.equal(selectedLine(h.modal), beforeSelected, `${entry.tab}: selection survives fullscreen`)
    assert.equal(searchLine(h.modal), beforeSearch, `${entry.tab}: search text survives fullscreen`)
    assert.match(screen(h.modal), entry.expected, `${entry.tab}: tab content survives fullscreen`)
    assert.doesNotMatch(screen(h.modal), /\u001a/u)

    h.modal.handleInput('\u001a')
    assert.equal(fullscreenOf(h.modal), false, `${entry.tab}: Ctrl+Z returns to normal modal`)
    assert.equal(selectedLine(h.modal), beforeSelected, `${entry.tab}: selection survives returning`)
    assert.equal(searchLine(h.modal), beforeSearch, `${entry.tab}: search text survives returning`)
    assert.match(screen(h.modal), entry.expected)
  }
})

test('Ctrl+Z toggles fullscreen in loading, failed and empty states', async () => {
  const loading = harness({
    load: async () => new Promise<BackgroundData>(() => {}),
  })
  await tick()
  assert.match(screen(loading.modal), /Loading/u)
  assert.equal(fullscreenOf(loading.modal), false)
  loading.modal.handleInput('\u001a')
  assert.equal(fullscreenOf(loading.modal), true)
  assert.match(screen(loading.modal), /Loading/u)
  loading.modal.handleInput('\u001a')
  assert.equal(fullscreenOf(loading.modal), false)
  loading.modal.handleInput('\u001b')

  const failed = harness({
    load: async () => {
      throw new Error('boom')
    },
  })
  await tick()
  assert.match(screen(failed.modal), /Could not read this view: boom/u)
  failed.modal.handleInput('\u001a')
  assert.equal(fullscreenOf(failed.modal), true)
  assert.match(screen(failed.modal), /Could not read this view: boom/u)
  failed.modal.handleInput('\u001a')
  assert.equal(fullscreenOf(failed.modal), false)
  failed.modal.handleInput('\u001b')

  const empty = harness({ tab: 'team', data: { team: { kind: 'team', items: [] } } })
  await tick()
  assert.match(screen(empty.modal), /No Team tasks in this session\./u)
  empty.modal.handleInput('\u001a')
  assert.equal(fullscreenOf(empty.modal), true)
  assert.match(screen(empty.modal), /No Team tasks in this session\./u)
  empty.modal.handleInput('\u001a')
  assert.equal(fullscreenOf(empty.modal), false)
})

test('Ctrl+Z preserves workspace expansion, pagination and cursor', async () => {
  const h = harness({ maxVisible: 100, data: { workspace: workspaceFixture(sequenceSessions(45)) } })
  await tick()
  moveToShowMore(h, 25)
  h.modal.handleInput('\u001b[C')
  assert.match(selectedLine(h.modal), /Show more \(15 remaining\)/u)
  assert.match(screen(h.modal), /session 30/u)

  h.modal.handleInput('\u001a')
  assert.equal(fullscreenOf(h.modal), true)
  assert.match(selectedLine(h.modal), /Show more \(15 remaining\)/u)
  assert.match(screen(h.modal), /session 30/u)
  assert.doesNotMatch(screen(h.modal), /session 31/u)

  h.modal.handleInput('\u001a')
  assert.equal(fullscreenOf(h.modal), false)
  assert.match(selectedLine(h.modal), /Show more \(15 remaining\)/u)
  assert.match(screen(h.modal), /session 30/u)
  assert.doesNotMatch(screen(h.modal), /session 31/u)
})

test('every background tab hint advertises the Ctrl+Z fullscreen toggle', async () => {
  for (const tab of ['workspace', 'jobs', 'subagents', 'team'] as const) {
    const h = harness({ tab })
    await tick()
    assert.match(screen(h.modal), /ctrl\+z[^\n]*(?:full|max|modal|screen)/iu, `${tab} hint mentions ctrl+z fullscreen`)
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
  assert.match(screen(h.modal), /npm test/u)
  assert.equal(h.signals[0]?.aborted, true, 'the stale read is cancelled')

  resolveWorkspace?.(fixture.workspace)
  await tick()
  assert.match(screen(h.modal), /npm test/u)
  assert.doesNotMatch(screen(h.modal), /Fix login page/u)
})

test('Enter is inert on a read-only tab and Esc cancels', async () => {
  const h = harness({ tab: 'jobs' })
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
  const h = harness({ tab: 'team' })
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
  const h = harness({ tab: 'team' })
  await tick()
  h.modal.handleInput('DOCS')
  assert.match(screen(h.modal), /Write docs/u)
  assert.doesNotMatch(screen(h.modal), /flaky test/u)

  h.modal.handleInput('zzz')
  assert.match(screen(h.modal), /No matches\./u)
})

test('all four tabs put one static status dot before the row text', async () => {
  const h = harness({
    data: {
      subagents: {
        kind: 'subagents',
        items: [
          { kind: 'child', id: 'done', path: 'done', mode: 'continuable', activity: 'inactive', outcome: 'completed' },
          { kind: 'child', id: 'bad', path: 'bad', mode: 'continuable', activity: 'inactive', outcome: 'failed' },
          { kind: 'child', id: 'run', path: 'run', mode: 'continuable', activity: 'running' },
          { kind: 'diagnostic', id: 'diag', reason: 'corrupt' },
        ],
      },
    },
  })
  await tick()

  const lineWith = (needle: string): string => {
    const line = h.modal.render(120).find((candidate) => stripTerminalSequences(candidate).includes(needle))
    assert.ok(line !== undefined, `missing row: ${needle}`)
    return line
  }

  h.modal.handleInput('\t') // jobs
  await tick()
  const selectedJob = lineWith('bash-1')
  assertSelectedWithDot(
    selectedJob,
    theme.warning('●'),
    'the selected job row keeps its yellow dot and selects the rest',
  )
  assert.ok(lineWith('bash-2').includes(theme.error('●')), 'failed unselected job is red')
  h.modal.handleInput('\u001b[B')
  assert.ok(lineWith('bash-1').includes(theme.warning('●')), 'running unselected job is yellow')

  h.modal.handleInput('\t') // subagents
  await tick()
  assert.ok(lineWith('bad').includes(theme.error('●')), 'failed unselected subagent is red')
  assert.ok(lineWith('run').includes(theme.warning('●')), 'running unselected subagent is yellow')
  assert.doesNotMatch(stripTerminalSequences(lineWith('diag')), /●/u, 'a diagnostic stays blank')
  h.modal.handleInput('\u001b[B')
  assert.ok(lineWith('done').includes(theme.success('●')), 'completed unselected subagent is green')

  h.modal.handleInput('\t') // team
  await tick()
  assert.ok(lineWith('T2').includes(theme.warning('●')), 'pending is static yellow')
  h.modal.handleInput('\u001b[B')
  assert.ok(lineWith('T1').includes(theme.warning('●')), 'in-progress is static yellow')
  assertSelectedWithDot(
    lineWith('T2'),
    theme.warning('●'),
    'the selected team row keeps its yellow dot and selects the rest',
  )
})

test('the four tabs sit on the title row in the new order and leave the body alone', async () => {
  const h = harness()
  await tick()
  for (const width of [80, 120]) {
    const lines = h.modal.render(width)
    const title = stripTerminalSequences(lines[1] ?? '')
    assert.match(title, /^ Background │ Workspace\s+Jobs\s+Subagents\s+Team\s*$/u)
    assert.ok(title.indexOf('Background') < title.indexOf('Workspace'))
    assert.ok(title.indexOf('Workspace') < title.indexOf('Jobs'))
    assert.ok(title.indexOf('Jobs') < title.indexOf('Subagents'))
    assert.ok(title.indexOf('Subagents') < title.indexOf('Team'))
    assert.match(lines[1] ?? '', /\u001b\[1m/u, 'the selected tab keeps bold')
    assert.doesNotMatch(stripTerminalSequences(lines[3] ?? ''), /Workspace\s+Jobs/u, 'no second tab row')
    for (const line of lines) {
      assert.ok(visibleWidth(stripTerminalSequences(line)) <= width, `width ${width}`)
    }
  }
})

test('F1 no longer hides hints and does not pollute the search box', async () => {
  const h = harness()
  await tick()
  const visible = h.modal.render(120)
  assert.match(screen(h.modal), /↑\/↓ move/u)
  assert.match(screen(h.modal), /enter open/u)
  assert.match(screen(h.modal), /ctrl\+r rename/u)

  h.modal.handleInput('\x1bOP')
  const afterF1 = h.modal.render(120)
  assert.match(screen(h.modal), /↑\/↓ move/u)
  assert.match(screen(h.modal), /enter open/u)
  assert.match(screen(h.modal), /ctrl\+r rename/u)
  assert.deepEqual(afterF1, visible, 'F1 leaves the modal unchanged')

  h.modal.handleInput('zzz')
  h.modal.handleInput('\u007f')
  const search = stripTerminalSequences(h.modal.render(120)[3] ?? '')
  assert.match(search, /zz/u)
  assert.doesNotMatch(search, /zzz/u)
})

test('hints stay within the row budget at every width', async () => {
  const h = harness({ maxRows: () => 20, maxVisible: 3 })
  await tick()
  for (const width of [80, 120]) {
    const lines = h.modal.render(width)
    assert.ok(lines.length <= 20, `modal fits ${width}`)
    assert.match(screen(h.modal, width), /↑\/↓ move/u)
    assert.match(screen(h.modal, width), /enter open/u)
    assert.match(screen(h.modal, width), /ctrl\+r rename/u)
    for (const line of lines) {
      assert.ok(visibleWidth(stripTerminalSequences(line)) <= width)
    }
  }
})

test('job rows carry a weak right-edge time label and interrupted stays red', async () => {
  const now = new Date(2026, 11, 14, 12, 0, 0).getTime()
  const jobs: BackgroundData = {
    kind: 'jobs',
    items: [
      { id: 'bash-live', label: 'npm test', status: 'running', startedAt: now - 65_000 },
      {
        id: 'bash-done',
        label: 'build',
        status: 'completed',
        startedAt: now - 3_600_000,
        finishedAt: now - 120_000,
      },
      {
        id: 'bash-old',
        label: 'old run',
        status: 'failed',
        startedAt: now - 86_400_000,
        finishedAt: new Date(2026, 11, 13, 23, 0, 0).getTime(),
      },
      { id: 'bash-crash', label: 'crashed', status: 'interrupted', startedAt: now - 5_000 },
    ],
  }
  const h = harness({ tab: 'jobs', data: { jobs }, now: () => now })
  await tick()
  const text = screen(h.modal, 80)
  const line = (id: string): string | undefined => text.split('\n').find((candidate) => candidate.includes(id))
  assert.ok(line('bash-live')?.trimEnd().endsWith('1:05') ?? false, 'running shows elapsed time')
  assert.ok(line('bash-done')?.trimEnd().endsWith('11:58') ?? false, 'settled shows completion time')
  assert.ok(line('bash-old')?.trimEnd().endsWith('12-13 23:00') ?? false, 'cross-day keeps the date')
  assert.ok(line('bash-crash')?.trimEnd().endsWith('11:59') ?? false, 'interrupted shows its start time')
  assert.match(line('bash-crash') ?? '', /interrupted/u)
  const raw = h.modal.render(80)
  const rawLine = (id: string): string | undefined =>
    raw.find((candidate) => stripTerminalSequences(candidate).includes(id))
  assert.ok(rawLine('bash-crash')?.includes(theme.error('●')) ?? false, 'interrupted is red')
  assert.ok(
    raw.some((candidate) => candidate.includes(theme.muted('11:58'))),
    'unselected time is weak-colored',
  )
  assertSelectedWithDot(
    rawLine('bash-live') ?? '',
    theme.warning('●'),
    'the selected job row and its time enter selected style around the kept dot',
  )
  for (const candidate of raw) {
    assert.ok(visibleWidth(candidate) <= 80, 'the labeled row never overflows')
  }
})

test('jobs and subagents render no search box and ignore typed text', async () => {
  for (const tab of ['jobs', 'subagents'] as const) {
    const h = harness({ tab })
    await tick()
    const before = screen(h.modal)
    assert.doesNotMatch(before, /Search this view/u)
    h.modal.handleInput('some text')
    h.modal.handleInput('\u007f')
    assert.equal(screen(h.modal), before, `${tab}: typed keys change nothing`)
    assert.match(before, tab === 'jobs' ? /bash-1/u : /reviewer\/checker/u)
  }

  const team = harness({ tab: 'team' })
  await tick()
  assert.match(screen(team.modal), /Search this view/u)
  team.modal.handleInput('docs')
  assert.match(screen(team.modal), /Write docs/u)
  assert.doesNotMatch(screen(team.modal), /flaky test/u)
})

test('a running row elapsed label follows the injected clock on refresh', async (t) => {
  const base = new Date(2026, 11, 14, 12, 0, 0).getTime()
  let now = base
  let loads = 0
  const h = harness({
    tab: 'jobs',
    now: () => now,
    refreshIntervalMs: 25,
    load: async () => {
      loads += 1
      return {
        kind: 'jobs',
        items: [{ id: 'bash-1', label: 'npm test', status: 'running', startedAt: base }],
      }
    },
  })
  t.mock.timers.enable({ apis: ['setInterval'] })
  await tick()
  assert.match(screen(h.modal), /0:00/u)

  now += 65_000
  t.mock.timers.tick(25)
  await tick()
  assert.equal(loads, 2)
  assert.match(screen(h.modal), /1:05/u, 'the elapsed label advances with the clock')
  h.modal.handleInput('\u001b')
})

test('a refresh keeps the cursor on the same job id even when rows reorder', async (t) => {
  const base = new Date(2026, 11, 14, 12, 0, 0).getTime()
  let loads = 0
  const jobs = (ids: readonly string[]): BackgroundData => ({
    kind: 'jobs',
    items: ids.map((id, index) => ({
      id,
      label: id,
      status: 'running',
      startedAt: base + index * 1_000,
    })),
  })
  const h = harness({
    tab: 'jobs',
    refreshIntervalMs: 25,
    load: async () => {
      loads += 1
      if (loads === 1) return jobs(['bash-a', 'bash-b', 'bash-c'])
      if (loads === 2) return jobs(['bash-c', 'bash-b', 'bash-a'])
      return jobs(['bash-b', 'bash-a'])
    },
  })
  t.mock.timers.enable({ apis: ['setInterval'] })
  await tick()
  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\u001b[B')
  const selectedId = (): string | undefined =>
    screen(h.modal)
      .split('\n')
      .find((line) => line.includes('❯'))
      ?.match(/bash-[a-z]/u)?.[0]
  assert.equal(selectedId(), 'bash-c')

  t.mock.timers.tick(25)
  await tick()
  assert.equal(selectedId(), 'bash-c', 'the cursor follows its job across the reorder')

  t.mock.timers.tick(25)
  await tick()
  assert.equal(selectedId(), 'bash-b', 'a vanished row falls back to the clamped index')
  h.modal.handleInput('\u001b')
})

test('a thousand job rows are all retained and paged to the end', async () => {
  const now = new Date(2026, 11, 14, 12, 0, 0).getTime()
  const items = Array.from({ length: 1000 }, (_, index) => ({
    id: `bash-${String(index).padStart(4, '0')}`,
    label: `task ${index}`,
    status: 'completed',
    startedAt: now - index * 1_000,
    finishedAt: now - index * 1_000 + 500,
  }))
  const h = harness({ tab: 'jobs', data: { jobs: { kind: 'jobs', items } }, now: () => now })
  await tick()
  assert.match(screen(h.modal), /\(1\/1000\)/u)
  assert.match(screen(h.modal), /bash-0000/u)
  for (let page = 0; page < 200; page += 1) h.modal.handleInput('\u001b[6~')
  const text = screen(h.modal)
  assert.match(text, /\(1000\/1000\)/u)
  assert.match(text, /bash-0999/u, 'the last row is reachable')
  for (const line of h.modal.render(80)) {
    assert.ok(visibleWidth(stripTerminalSequences(line)) <= 80)
  }
})

test('a running read-only tab re-reads until the dot settles and then stops', async (t) => {
  let loads = 0
  const h = harness({
    tab: 'jobs',
    refreshIntervalMs: 25,
    load: async () => {
      loads += 1
      return {
        kind: 'jobs',
        items: [{ id: 'bash-1', label: 'npm test', status: loads === 1 ? 'running' : 'completed' }],
      }
    },
  })
  t.mock.timers.enable({ apis: ['setInterval'] })
  await tick()
  assert.equal(loads, 1)
  const firstJob = h.modal.render(120).find((line) => stripTerminalSequences(line).includes('bash-1')) ?? ''
  assertSelectedWithDot(firstJob, theme.warning('●'), 'the single selected job row enters selected style')

  t.mock.timers.tick(25)
  await tick()
  assert.equal(loads, 2, 'the running tab re-reads')
  const settledJob = h.modal.render(120).find((line) => stripTerminalSequences(line).includes('bash-1')) ?? ''
  assert.match(stripTerminalSequences(settledJob), /bash-1 · completed · npm test/u)
  assertSelectedWithDot(
    settledJob,
    theme.success('●'),
    'the completed snapshot keeps the row selected around its green dot',
  )

  t.mock.timers.tick(100)
  await tick()
  assert.equal(loads, 2, 'a settled tab stops the refresh timer')
  h.modal.handleInput('\u001b')
})

test('session rows indent two columns past their workspace row', async () => {
  const status = new SessionStatusStore()
  status.set('s1', 'completed')
  status.set('s2', 'failed')
  const h = harness({ status })
  await tick()
  const raw = h.modal.render(120)
  const workspace = raw.find((line) => stripTerminalSequences(line).includes('2 sessions'))
  const session = raw.find((line) => stripTerminalSequences(line).includes('Fix login page'))
  assert.ok(workspace !== undefined && session !== undefined)
  const workspacePlain = stripTerminalSequences(workspace)
  const sessionPlain = stripTerminalSequences(session)
  assert.equal(sessionPlain.indexOf('●'), workspacePlain.indexOf('●') + 2, 'sessions indent two columns')
  assert.equal(sessionPlain.indexOf('★'), workspacePlain.indexOf('project') + 2, 'the body follows the indent')
  assert.doesNotMatch(workspacePlain, /\bworkspace\b/u)
  assert.doesNotMatch(sessionPlain, /\bsession\b/u)
  assertSelectedWithDot(
    session,
    theme.success('●'),
    `the selected session row keeps its dot: ${JSON.stringify(session)}`,
  )
})

test('selecting a workspace keeps its aggregated status dot colour', async () => {
  const status = new SessionStatusStore()
  status.set('s1', 'completed')
  status.set('s2', 'failed')
  const h = harness({ status })
  await tick()
  h.modal.handleInput('\u001b[D')
  const selected = h.modal.render(120).find((line) => stripTerminalSequences(line).includes('❯ ▾')) ?? ''
  assertSelectedWithDot(selected, theme.error('●'), 'the selected workspace keeps its red aggregated dot')
})

test('workspace hints stay rendered and keep the list budget', async () => {
  const sessions = Array.from({ length: 20 }, (_, index) => ({
    id: `s${index}`,
    title: `session ${index}`,
    createdAt: index + 1,
    current: index === 19,
    archived: false,
    pinned: false,
  }))
  const h = harness({
    maxRows: () => 24,
    maxVisible: 8,
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            {
              id: 'w1',
              path: '/a',
              title: 'project',
              sessionCount: 20,
              current: true,
              synthetic: false,
            },
          ],
          sessions: new Map([['id:w1', sessions]]),
          managed: true,
        },
      },
    },
  })
  await tick()
  const listRows = (): number =>
    h.modal.render(120).filter((line) => /session \d+/u.test(stripTerminalSequences(line))).length
  const before = listRows()
  const visible = h.modal.render(120)
  assert.match(screen(h.modal), /↑\/↓ move/u)
  h.modal.handleInput('\x1bOP')
  assert.equal(listRows(), before, 'F1 leaves the list budget unchanged')
  assert.deepEqual(h.modal.render(120), visible, 'F1 leaves the modal unchanged')
  assert.ok(h.modal.render(120).length <= 24)
})

test('session rows prefer the live store, then the loaded value, then createdAt', async () => {
  const status = new SessionStatusStore()
  const h = harness({
    now: () => 3_600_000,
    status,
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            {
              id: 'w1',
              path: '/a',
              title: 'project',
              sessionCount: 4,
              current: true,
              synthetic: false,
            },
          ],
          sessions: new Map([
            [
              'id:w1',
              [
                {
                  id: 'live',
                  title: 'Live',
                  createdAt: 1_000,
                  lastActivityAt: 1_000,
                  current: true,
                  archived: false,
                  pinned: false,
                },
                {
                  id: 'cold',
                  title: 'Cold',
                  createdAt: 1_000,
                  lastActivityAt: 1_800_000,
                  current: false,
                  archived: false,
                  pinned: false,
                },
                {
                  id: 'fallback',
                  title: 'Fallback',
                  createdAt: 1_000,
                  current: false,
                  archived: false,
                  pinned: false,
                },
                {
                  id: 'broken',
                  title: 'Broken',
                  createdAt: 3_599_000,
                  lastActivityAt: Number.NaN,
                  current: false,
                  archived: false,
                  pinned: false,
                },
              ],
            ],
          ]),
          managed: true,
        },
      },
    },
  })
  status.applySessionEvent('live', {
    type: 'user/message',
    seq: 1,
    time: 3_599_000,
    data: {},
  } as never)
  await tick()
  const line = (needle: string): string => {
    const found = h.modal
      .render(120)
      .map((value) => stripTerminalSequences(value))
      .find((value) => value.includes(needle))
    assert.ok(found !== undefined, `missing ${needle}`)
    return found
  }
  assert.match(line('Live'), /just now/u)
  assert.match(line('Cold'), /30m ago/u)
  assert.match(line('Fallback'), /59m ago/u)
  assert.match(line('Broken'), /just now/u, 'an unusable value falls back to createdAt without NaN')
})

test('a running workspace row repaints without reloading the board', async (t) => {
  const status = new SessionStatusStore()
  status.set('s1', 'running')
  const h = harness({ status, refreshIntervalMs: 25, now: () => 3_000 })
  t.mock.timers.enable({ apis: ['setInterval'] })
  await tick()
  const renders = h.renders
  const calls = [...h.calls]

  t.mock.timers.tick(25)
  await tick()
  assert.ok(h.renders > renders, 'the relative time repaints')
  assert.deepEqual(h.calls, calls, 'the workspace timer never re-reads the board')

  status.set('s1', 'completed')
  const settled = h.renders
  t.mock.timers.tick(25)
  await tick()
  assert.equal(h.renders, settled, 'the timer stops once nothing is running')
  t.mock.timers.tick(100)
  await tick()
  assert.equal(h.renders, settled)
  h.modal.handleInput('\u001b')
})

test('background modal search row, tab bar, row roles and colourless output follow the style rules', async () => {
  const h = harness()
  await tick()
  const rawRows = h.modal.render(120)
  const plainRows = rawRows.map((line) => stripTerminalSequences(line))
  const title = plainRows[1] ?? ''
  assert.match(title, /^ Background │ Workspace\s+Jobs\s+Subagents\s+Team\s*$/u)
  assert.ok((rawRows[1] ?? '').includes(theme.selected(' Workspace ')), 'the active tab is one selected span')
  assert.ok((rawRows[1] ?? '').includes(theme.muted(' Jobs ')), 'inactive tabs stay muted')
  assert.ok((rawRows[1] ?? '').includes(theme.muted(' Subagents ')))
  assert.ok((rawRows[1] ?? '').includes(theme.muted(' Team ')))

  const searchRow = rawRows.find((line) => stripTerminalSequences(line).trimStart().startsWith('> ')) ?? ''
  assert.ok(searchRow.startsWith(` ${theme.muted('> ')}`), 'search prompt is muted')
  assert.ok(searchRow.includes(theme.muted('S')), 'search placeholder is muted')
  assert.match(stripTerminalSequences(searchRow), /^ > Search this view\s*$/u)

  const workspaceSelected = rawRows.find((line) => stripTerminalSequences(line).includes('Fix login page')) ?? ''
  const workspaceSelectedPlain = stripTerminalSequences(workspaceSelected).slice(1)
  assert.ok(workspaceSelected.includes(theme.selected(workspaceSelectedPlain)), 'selected session row is one span') // no status source -> blank dot cell
  assert.match(workspaceSelectedPlain, /\[current\]/u)
  const workspaceUnselected = rawRows.find((line) => stripTerminalSequences(line).includes('Write docs')) ?? ''
  assert.ok(workspaceUnselected.includes(theme.text('Write docs')), 'unselected session title uses theme.text')
  assert.ok(workspaceUnselected.includes(theme.muted(' · ')), 'separator is muted')
  assert.ok(workspaceUnselected.includes(theme.muted('just now')), 'unselected time is muted')

  h.modal.handleInput('pro')
  const typedSearch =
    h.modal.render(120).find((line) => stripTerminalSequences(line).trimStart().startsWith('> ')) ?? ''
  assert.match(stripTerminalSequences(typedSearch), /^ > pro\s*$/u)
  assert.ok(typedSearch.startsWith(` ${theme.muted('> ')}${theme.text('x').split('x')[0]}`), 'query uses theme.text')

  // Jobs: selected whole row; unselected main word text, metadata and separators muted.
  const jobs = harness({ tab: 'jobs' })
  await tick()
  const jobRows = jobs.modal.render(120)
  const jobPlain = jobRows.map((line) => stripTerminalSequences(line)).join('\n')
  assert.match(jobPlain, /bash-1 · running · npm test/u)
  assert.match(jobPlain, /bash-2 · failed · build/u)
  assert.doesNotMatch(jobPlain, /  ·  /u)
  const selectedJob = jobRows.find((line) => stripTerminalSequences(line).includes('bash-1')) ?? ''
  const selectedJobPlain = stripTerminalSequences(selectedJob).slice(1)
  const jobDot = selectedJobPlain.indexOf('●')
  assert.equal(
    selectedJob.slice(1),
    `${theme.selected(selectedJobPlain.slice(0, jobDot))}${theme.warning('●')}${theme.selected(selectedJobPlain.slice(jobDot + 1))}`,
    'selected job row keeps its yellow status dot and selects the rest',
  )
  assert.equal(selectedJob.includes(theme.selected('●')), false, 'the selected dot is not accent blue')
  const unselectedJob = jobRows.find((line) => stripTerminalSequences(line).includes('bash-2')) ?? ''
  assert.ok(unselectedJob.includes(theme.error('●')), 'unselected failed job dot keeps its colour')
  assert.ok(unselectedJob.includes(theme.text('build')), 'unselected job label is the main word in theme.text')
  assert.ok(unselectedJob.includes(theme.muted('bash-2')), 'job id is muted')
  assert.ok(unselectedJob.includes(theme.muted('failed')), 'job status is muted')
  assert.ok(unselectedJob.includes(theme.muted(' · ')), 'job separators are muted')
  assert.ok(unselectedJob.includes(theme.muted('exit code: 1')), 'job detail is muted')

  // Subagents: the diagnostic is muted; unselected child keeps only its name as text.
  const subagents = harness({ tab: 'subagents' })
  await tick()
  const subagentRows = subagents.modal.render(120)
  const diagnostic = subagentRows.find((line) => stripTerminalSequences(line).includes('⚠ c2')) ?? ''
  assert.ok(diagnostic.includes(theme.muted('⚠ c2 · corrupt')), 'diagnostic row is muted')
  subagents.modal.handleInput('\u001b[B')
  const child =
    subagents.modal.render(120).find((line) => stripTerminalSequences(line).includes('reviewer/checker')) ?? ''
  assert.ok(child.includes(theme.text('reviewer/checker')), 'subagent name is the main word')
  assert.ok(child.includes(theme.muted('continuable')), 'subagent mode is muted')
  assert.ok(child.includes(theme.muted('running')), 'subagent activity is muted')
  assert.ok(child.includes(theme.muted(' · ')), 'subagent separators are muted')

  // Colourless renders stay ANSI-free and within 80/120 and extreme narrow widths.
  const colourless = harness({ color: false })
  colourless.modal.focused = false
  await tick()
  for (const width of [20, 80, 120]) {
    for (const line of colourless.modal.render(width)) {
      assert.equal(line.includes('\u001b'), false, `background colourless at ${width}`)
      assert.ok(visibleWidth(line) <= width, `background width ${width}: ${visibleWidth(line)}`)
    }
    for (const line of h.modal.render(width)) {
      assert.ok(visibleWidth(line) <= width, `background width ${width}: ${visibleWidth(line)}`)
    }
  }
  const narrow = colourless.modal.render(20)
  const narrowRow = narrow.find((line) => stripTerminalSequences(line).includes('Fix')) ?? narrow.at(-1) ?? ''
  assert.ok(visibleWidth(narrowRow) <= 20)
  assert.equal(narrowRow.includes('\u001b'), false)
})

test('truncated workspace hints stay ANSI-free when color is disabled', async () => {
  const h = harness({ color: false })
  await tick()
  h.modal.handleInput('\u001b[D')
  for (const width of [80, 120]) {
    const lines = h.modal.render(width)
    const hintLines = lines.filter((line) => line.includes('↑/↓ move') || line.includes('ctrl+n new session'))
    assert.equal(hintLines.length, 2, `both hint lines render at ${width}`)
    for (const line of hintLines) {
      assert.ok(!line.includes('\u001b'), `hint has no escape sequences at ${width}: ${JSON.stringify(line)}`)
    }
    assert.match(hintLines.join('\n'), /…|alt\+a show archived/u)
  }
})

test('the workspace repaint timer stops on close and on tab switch', async (t) => {
  const status = new SessionStatusStore()
  status.set('s1', 'running')
  t.mock.timers.enable({ apis: ['setInterval'] })

  const closing = harness({ status, refreshIntervalMs: 25 })
  await tick()
  closing.modal.handleInput('\u001b')
  const closedRenders = closing.renders
  t.mock.timers.tick(100)
  await tick()
  assert.equal(closing.renders, closedRenders, 'a closed modal never repaints')

  const switching = harness({
    status,
    refreshIntervalMs: 25,
    data: {
      jobs: { kind: 'jobs', items: [{ id: 'done', label: 'build', status: 'completed' }] },
    },
  })
  await tick()
  switching.modal.handleInput('\t')
  await tick()
  const callsAfterSwitch = [...switching.calls]
  const rendersAfterSwitch = switching.renders
  t.mock.timers.tick(100)
  await tick()
  assert.deepEqual(switching.calls, callsAfterSwitch, 'a settled jobs tab does not reload')
  assert.equal(switching.renders, rendersAfterSwitch, 'the workspace timer does not survive the switch')
  switching.modal.handleInput('\u001b')
})

test('filtering out the only running row pauses the repaint timer until it is visible again', async (t) => {
  const status = new SessionStatusStore()
  status.set('s1', 'running')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const h = harness({ status, refreshIntervalMs: 25, now: () => 3_000 })
  await tick()
  const calls = [...h.calls]

  h.modal.handleInput('other')
  await tick()
  const quiet = h.renders
  t.mock.timers.tick(100)
  await tick()
  assert.equal(h.renders, quiet, 'a filtered-out running row does not keep repainting')

  for (let step = 0; step < 5; step += 1) h.modal.handleInput('\u007f')
  await tick()
  const resumed = h.renders
  t.mock.timers.tick(25)
  await tick()
  assert.ok(h.renders > resumed, 'the timer resumes once the running row is visible')
  assert.deepEqual(h.calls, calls, 'repainting still never reloads the board')
  h.modal.handleInput('\u001b')
})

test('archiving a session lands the cursor on the row above it', async () => {
  const sessions = [
    { id: 's1', title: 'Fix login', createdAt: 1, current: true, archived: false, pinned: false },
    { id: 's2', title: 'Write docs', createdAt: 2, current: false, archived: false, pinned: false },
    { id: 's3', title: 'Third', createdAt: 3, current: false, archived: false, pinned: false },
  ]
  const h = harness({
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            {
              id: 'w1',
              path: '/a',
              title: 'project',
              sessionCount: 3,
              current: true,
              synthetic: false,
            },
          ],
          sessions: new Map([['id:w1', sessions]]),
          managed: true,
        },
      },
    },
    actions: {
      archiveSession: (row) => {
        row.archived = true
      },
    },
  })
  await tick()
  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\u001b[B')
  assert.match(screen(h.modal), /❯\s+Third/u)

  h.modal.handleInput('\u0004')
  await tick()
  const text = screen(h.modal)
  assert.doesNotMatch(text, /Third/u, 'the archived row leaves the default list')
  assert.match(text, /❯\s+Write docs/u, 'the cursor stays on the row above it')
})

test('workspace session counts are right-aligned with singular and zero labels', async () => {
  const h = harness({
    data: {
      workspace: {
        kind: 'workspace',
        board: {
          workspaces: [
            { id: 'w1', path: '/a', title: 'project', sessionCount: 1, current: true, synthetic: false },
            { id: 'w2', path: '/b', title: 'quiet', sessionCount: 0, current: false, synthetic: false },
          ],
          sessions: new Map([
            ['id:w1', [{ id: 's1', title: 'Only', createdAt: 1, current: true, archived: false, pinned: false }]],
            ['id:w2', []],
          ]),
          managed: true,
        },
      },
    },
  })
  await tick()
  for (const width of [80, 120]) {
    const lines = h.modal.render(width).map((line) => stripTerminalSequences(line))
    const project = lines.find((line) => line.includes('project'))
    const quiet = lines.find((line) => line.includes('quiet'))
    assert.ok(project !== undefined && quiet !== undefined)
    assert.match(project, /project \[current\] · \/a\s+1 session$/u)
    assert.match(quiet, /quiet · \/b\s+0 sessions$/u)
    assert.equal(visibleWidth(project), width - 1, 'the count ends at the row edge')
    assert.equal(visibleWidth(quiet), width - 1)
  }
})

test('workspace rows strip forged pi-tui cursor markers from external titles', async () => {
  const workspace: BackgroundData = {
    kind: 'workspace',
    board: {
      managed: true,
      workspaces: [
        {
          id: 'w1',
          path: '/home/me/project',
          title: 'project\u001b_pi:c\u0007spoof\u001b_pi:fc\u0007host\u001b_pi:/fc\u0007',
          sessionCount: 1,
          current: true,
          synthetic: false,
        },
      ],
      sessions: new Map([
        [
          'id:w1',
          [
            {
              id: 's1',
              title: 'session\u001b_pi:c\u0007',
              createdAt: 2900,
              current: true,
              archived: false,
              pinned: false,
            },
          ],
        ],
      ]),
    },
  }
  const h = harness({ data: { workspace } })
  await tick()
  const raw = h.modal.render(120).join('\n')
  assert.equal(raw.split('\u001b_pi:c\u0007').length - 1, 1, 'only the real input cursor marker remains')
  assert.equal(raw.split('\u001b_pi:fc\u0007').length - 1, 1, 'only the real input fake-cursor start remains')
  assert.equal(raw.split('\u001b_pi:/fc\u0007').length - 1, 1, 'only the real input fake-cursor end remains')
  const text = screen(h.modal)
  assert.match(text, /projectspoofhost/u)
  assert.match(text, /session/u)
})

test('subagents tab Enter opens a readable child row with the loaded catalog rows', async () => {
  const opened: Array<{ id: string; rows: string[] }> = []
  const h = harness({
    tab: 'subagents',
    subagentOpenActions: {
      openSubagent: (row, rows) => {
        opened.push({ id: row.id, rows: rows.map((item) => item.id) })
      },
    },
  })
  await tick()
  h.modal.handleInput('\r')
  await tick()
  assert.deepEqual(opened, [{ id: 'c1', rows: ['c1', 'c2'] }])
  h.modal.handleInput('\u001b[B')
  h.modal.handleInput('\r')
  await tick()
  assert.equal(opened.length, 1)
  assert.deepEqual(h.notices, ['command.bg.cannotEnterSubagent'])
})
