import assert from 'node:assert/strict'
import test from 'node:test'
import { localCommand, parseSlashCommand } from '../src/core/command/commands.js'
import {
  applyFileCompletion,
  findFileToken,
  rankFileEntries,
  scoreFileEntry,
} from '../src/core/completion/completion.js'
import { emptinessOf } from '../src/core/session/empty-session.js'
import {
  aggregateStatus,
  statusFromReasonKind,
  statusFromTranscript,
  statusFromTurnEnd,
} from '../src/core/session/status.js'
import { subagentIsLive } from '../src/core/session/subagent.js'
import { decidePark } from '../src/core/session/park-decision.js'
import { forkSessionTitle, validateSessionTitle } from '../src/core/session/title.js'
import { resolveNewSessionContext } from '../src/core/session/new-session-context.js'
import {
  jobRunState,
  summarizeJobs,
  summarizeSubagents,
  summarizeTasks,
  taskRunState,
} from '../src/core/session/background.js'
import { isLiveJobStatus, mergeJobRows } from '../src/core/session/jobs.js'
import {
  filterSessionRows,
  nextResumeSession,
  orderResumeRows,
  sessionLabel,
  workspaceLabel,
} from '../src/core/session/catalog.js'
import { dockWorkspaceName, workspaceKey, workspaceName } from '../src/core/session/workspaces.js'
import { emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { DEFAULT_SETTINGS, normalizeResumeHistory, readSettings, requireId } from '../src/core/preferences/settings.js'

test('new-session cwd resolves all five entry points without falling back to process cwd', () => {
  assert.equal(resolveNewSessionContext({ entry: 'startup', configCwd: '/cfg', startupCwd: '/start' }), '/cfg')
  assert.equal(resolveNewSessionContext({ entry: 'startup', startupCwd: '/start' }), '/start')
  assert.equal(resolveNewSessionContext({ entry: 'new', currentSessionCwd: '/live', fallbackCwd: '/fb' }), '/live')
  assert.equal(resolveNewSessionContext({ entry: 'new', currentSessionCwd: ' ', fallbackCwd: '/fb' }), '/fb')
  assert.equal(resolveNewSessionContext({ entry: 'workspace', workspaceCwd: '/ws' }), '/ws')
  assert.equal(resolveNewSessionContext({ entry: 'fork', parentSessionCwd: '/parent', fallbackCwd: '/fb' }), '/parent')
  assert.equal(resolveNewSessionContext({ entry: 'fork', fallbackCwd: '/fb' }), '/fb')
  assert.equal(resolveNewSessionContext({ entry: 'resume', sessionCwd: '/saved', fallbackCwd: '/fb' }), '/saved')
  assert.throws(() => resolveNewSessionContext({ entry: 'workspace', workspaceCwd: ' ' }), /workspace cwd is required/u)
})

test('empty-session predicate keeps messages, turns, names and unknown events', () => {
  assert.equal(emptinessOf([]), undefined)
  assert.equal(emptinessOf(['permission/preset', 'sandbox/mode', 'agent-preset/selected']), undefined)
  assert.equal(emptinessOf(['session/title']), 'named')
  assert.equal(emptinessOf(['user/message']), 'has-messages')
  assert.equal(emptinessOf(['turn/start']), 'has-turns')
  assert.equal(emptinessOf(['tool/call']), 'has-events')
})

test('session title validation and fork titles stay pure and byte-capped', () => {
  assert.deepEqual(validateSessionTitle('  Fix login  '), { ok: true, title: 'Fix login' })
  assert.deepEqual(validateSessionTitle('   '), { ok: false, messageKey: 'command.rename.empty' })
  assert.deepEqual(validateSessionTitle('a\u0000b'), { ok: false, messageKey: 'command.rename.control' })
  assert.equal(validateSessionTitle('字'.repeat(140)).ok, false)
  assert.equal(forkSessionTitle('Fix login'), 'Fork: Fix login')
  assert.equal(forkSessionTitle('Fork: Fix login'), 'Fork: Fix login')
  assert.equal(forkSessionTitle(undefined), undefined)
  assert.ok((forkSessionTitle('x'.repeat(500)) ?? '').length <= 400)
})

test('park decision is conservative on errors and live work', () => {
  const base = {
    agentStatus: 'idle',
    openTurn: 'closed' as const,
    queuedNextTurn: 0,
    queuedNextStep: 0,
    jobs: { kind: 'ok' as const, sessionId: 's', jobs: [] },
    subagents: { kind: 'ok' as const, sessionId: 's', rows: [] },
  }
  assert.deepEqual(decidePark(base), { park: false, diagnostics: [] })
  assert.equal(decidePark({ ...base, agentStatus: 'running' }).park, true)
  assert.equal(decidePark({ ...base, openTurn: 'open' }).park, true)
  assert.equal(decidePark({ ...base, queuedNextTurn: 1 }).park, true)
  assert.equal(decidePark({ ...base, jobs: { kind: 'error', sessionId: 's', message: 'boom' } }).park, true)
  assert.equal(
    decidePark({
      ...base,
      jobs: { kind: 'ok', sessionId: 's', jobs: [{ id: 'j', label: 'j', status: 'running', owner: 's' }] },
    }).park,
    true,
  )
  assert.equal(decidePark({ ...base, subagents: { kind: 'error', sessionId: 's', message: 'boom' } }).park, true)
  const diagnostic = decidePark({
    ...base,
    subagents: {
      kind: 'ok',
      sessionId: 's',
      rows: [{ kind: 'diagnostic', id: 'd1', reason: 'unreadable' }],
    },
  })
  assert.equal(diagnostic.park, true)
  assert.match(diagnostic.diagnostics[0] ?? '', /unreadable subagent branch/u)
})

test('status rules map turn outcomes, transcript seeds and worst-child aggregation', () => {
  assert.equal(statusFromTurnEnd({ kind: 'completed' }), 'completed')
  assert.equal(statusFromTurnEnd({ kind: 'forked' }), undefined)
  assert.equal(statusFromTurnEnd({ kind: 'aborted' }), 'failed')
  assert.equal(statusFromReasonKind(undefined, 'stopped'), 'failed')
  const empty = emptyTranscriptState()
  assert.equal(statusFromTranscript(empty), undefined)
  assert.equal(statusFromTranscript({ ...empty, turnOpen: true }), 'running')
  assert.equal(
    statusFromTranscript({
      ...empty,
      entries: [{ kind: 'turn', key: 't', seq: 1, outcome: 'completed', reasonKind: 'completed' }],
    }),
    'completed',
  )
  assert.equal(aggregateStatus(['completed', undefined, 'running', 'failed', 'completed']), 'failed')
})

test('subagent liveness prefers observed status over catalog activity', () => {
  assert.equal(subagentIsLive({ id: 'a', activity: 'running' }, undefined), true)
  assert.equal(subagentIsLive({ id: 'a', activity: 'inactive' }, undefined), false)
  assert.equal(subagentIsLive({ id: 'a', activity: 'inactive' }, { get: () => 'running' }), true)
  assert.equal(subagentIsLive({ id: 'a', activity: 'running' }, { get: () => 'completed' }), false)
})

test('slash command parsing recognizes local commands and raw input', () => {
  assert.deepEqual(parseSlashCommand(' /Rename  My Title '), { name: 'rename', rawInput: 'My Title' })
  assert.deepEqual(parseSlashCommand('/new'), { name: 'new', rawInput: '' })
  assert.equal(parseSlashCommand('plain'), undefined)
  assert.equal(localCommand('settings'), true)
  assert.equal(localCommand('compact'), true)
  assert.equal(localCommand('remote'), false)
})

test('file completion tokens, ranking and insertion are pure and quoted correctly', () => {
  assert.deepEqual(findFileToken('look @src/main', 14), { start: 5, query: 'src/main' })
  assert.deepEqual(findFileToken('@"my file"', 9), { start: 0, query: 'my file', quoted: true })
  assert.equal(findFileToken('mail@host', 9), undefined)
  assert.ok(scoreFileEntry('src/main.ts', 'main') < scoreFileEntry('docs/sub/main.md', 'main'))
  const ranked = rankFileEntries(
    [
      { path: 'src', type: 'directory' },
      { path: 'src/main.ts', type: 'file' },
      { path: 'other', type: 'other' },
    ],
    'sr',
  )
  assert.deepEqual(
    ranked.map((row) => row.value),
    ['src/', 'src/main.ts'],
  )
  const inserted = applyFileCompletion(['@my'], 0, 3, 'my dir/')
  assert.equal(inserted.lines[0], '@"my dir/')
  assert.equal(inserted.cursorCol, '@"my dir/'.length)
  const file = applyFileCompletion(['@sr'], 0, 3, 'src/main.ts')
  assert.equal(file.lines[0], '@src/main.ts ')
})

test('session catalog filtering and labels stay pure', () => {
  const rows = [
    { id: 'b', cwd: '/w', createdAt: 1, live: false, title: 'Beta' },
    { id: 'a', cwd: '/w', createdAt: 2, live: true },
  ]
  assert.deepEqual(
    filterSessionRows(rows, { cwd: '/w', query: 'beta' }).map((row) => row.id),
    ['b'],
  )
  assert.equal(workspaceLabel('/home/me/p', '/home/me'), '~/p')
  assert.equal(sessionLabel({ ...rows[0]!, title: ' \u001b[31mClean\u001b[0m\n title ' }), 'Clean title')
})

test('resume ordering groups by displayed workspace title then fixes session order', () => {
  const rows = [
    { id: 'z-new', cwd: '/w/z/repo', createdAt: 10, live: false },
    { id: 'a-old', cwd: '/w/a/repo', createdAt: 1, live: false },
    { id: 'z-old', cwd: '/w/z/repo', createdAt: 2, live: false },
    { id: 'a-new', cwd: '/w/a/repo', createdAt: 9, live: false },
    { id: 'a-tie-b', cwd: '/w/a/repo', createdAt: 9, live: false },
    { id: 'm1', cwd: '/w/m/other', createdAt: 5, live: false },
    { id: 'unvisited', cwd: '/w/a/repo', createdAt: 100, live: false },
    { id: 'a-old', cwd: '/w/a/repo', createdAt: 1, live: false },
  ]
  const titles: Record<string, string> = {
    '/w/a/repo': 'Alpha',
    '/w/m/other': 'Alpha',
    '/w/z/repo': 'Zeta',
  }
  const ordered = orderResumeRows(
    rows,
    ['z-new', 'a-old', 'z-old', 'a-tie-b', 'm1', 'missing'],
    'a-new',
    { workspaceTitleOf: (cwd) => titles[cwd] },
  )
  assert.deepEqual(
    ordered.map((row) => row.id),
    ['a-new', 'a-tie-b', 'a-old', 'm1', 'z-new', 'z-old'],
  )
  assert.deepEqual(
    orderResumeRows(rows, ['z-new'], undefined, { workspaceTitleOf: () => '   ' }).map((row) => row.id),
    ['z-new'],
  )
  assert.deepEqual(
    orderResumeRows(rows, [], undefined, { workspaceTitleOf: () => undefined }).map((row) => row.id),
    [],
  )
})

test('workspace title fallback and blank titles sort deterministically', () => {
  const rows = [
    { id: 'repo-b', cwd: '/w/b/repo', createdAt: 1, live: false },
    { id: 'repo-a', cwd: '/w/a/repo', createdAt: 1, live: false },
    { id: 'throwing', cwd: '/w/c/repo', createdAt: 1, live: false },
  ]
  const ordered = orderResumeRows(rows, ['repo-b', 'repo-a', 'throwing'], undefined, {
    workspaceTitleOf: (cwd) => {
      if (cwd === '/w/c/repo') throw new Error('broken registry')
      if (cwd === '/w/b/repo') return ' \n '
      return 'Repo'
    },
  })
  assert.deepEqual(
    ordered.map((row) => row.id),
    ['repo-a', 'repo-b', 'throwing'],
  )
})

test('nextResumeSession skips the current session and wraps in both directions', () => {
  const rows = [
    { id: 'a', cwd: '/w', createdAt: 1, live: false },
    { id: 'b', cwd: '/w', createdAt: 2, live: false },
    { id: 'c', cwd: '/w', createdAt: 3, live: false },
  ]
  assert.equal(nextResumeSession(rows, 'b', 1)?.id, 'c')
  assert.equal(nextResumeSession(rows, 'b', -1)?.id, 'a')
  assert.equal(nextResumeSession(rows, 'c', 1)?.id, 'a')
  assert.equal(nextResumeSession(rows, 'a', -1)?.id, 'c')
  assert.equal(nextResumeSession([rows[1]!], 'b', 1), undefined)
  assert.equal(nextResumeSession(rows, 'missing', 1)?.id, 'a')
  assert.equal(nextResumeSession(rows, 'missing', -1)?.id, 'c')
  assert.equal(nextResumeSession([rows[0]!], 'missing', 1)?.id, 'a')
  assert.equal(nextResumeSession([], 'a', 1), undefined)
})

test('workspace naming and dock labels remain stable', () => {
  assert.equal(workspaceName('/home/me/project'), 'project')
  assert.equal(workspaceName('/'), '/')
  assert.equal(workspaceKey({ path: '/p' }), 'cwd:/p')
  assert.equal(workspaceKey({ id: 'w', path: '/p' }), 'id:w')
  assert.equal(dockWorkspaceName('/p', ' Title '), 'Title')
  assert.equal(dockWorkspaceName(''), '--')
})

test('background/job DTO summaries and merge rules stay pure', () => {
  assert.equal(isLiveJobStatus('running'), true)
  assert.equal(isLiveJobStatus('stopping'), true)
  assert.equal(isLiveJobStatus('completed'), false)
  assert.equal(jobRunState('failed'), 'failed')
  assert.equal(taskRunState('in_progress'), 'running')
  assert.deepEqual(summarizeTasks([{ id: 't', subject: 'Do', status: 'pending' }]), [
    { id: 't', subject: 'Do', status: 'pending' },
  ])
  assert.deepEqual(summarizeJobs([{ id: 'j', label: 'Job', status: 'running', progress: '1/2' }]), [
    { id: 'j', label: 'Job', status: 'running', progress: '1/2' },
  ])
  assert.deepEqual(summarizeSubagents([{ kind: 'child', id: 'c', activity: 'running' }], new Map([['c', 'failed']])), [
    { kind: 'child', id: 'c', activity: 'running', outcome: 'failed' },
  ])
  const merged = mergeJobRows(
    [{ id: 'live', label: 'Live', status: 'running', startedAt: 2 }],
    [
      { id: 'old', owner: 's', label: 'Old', status: 'completed', startedAt: 1, finishedAt: 3 },
      { id: 'ghost', owner: 's', label: 'Ghost', status: 'running', startedAt: 1 },
    ],
    true,
  )
  assert.deepEqual(
    merged.map((row) => `${row.id}:${row.status}`),
    ['live:running', 'old:completed', 'ghost:interrupted'],
  )
})

test('settings schema normalization degrades field by field and caps resume history', () => {
  assert.deepEqual(readSettings({ settings: { stepsView: 'bogus', toolsView: 'expand' } }), {
    settings: { ...DEFAULT_SETTINGS, toolsView: 'expand' },
  })
  assert.deepEqual(readSettings({}), {})
  assert.deepEqual(
    normalizeResumeHistory([' a ', 'a', '', 7, 'b', ...Array.from({ length: 30 }, (_, i) => `s${i}`)]).slice(0, 4),
    ['a', 'b', 's0', 's1'],
  )
  assert.equal(normalizeResumeHistory(Array.from({ length: 30 }, (_, i) => `s${i}`)).length, 20)
  assert.equal(requireId('  id  '), 'id')
  assert.throws(() => requireId('  '), /must not be empty/u)
})
