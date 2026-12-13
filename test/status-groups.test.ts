import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { DockGroups } from '../src/dsh/dock-status.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { StatusBar } from '../src/ui/status-bar.js'
import {
  dockGroupSegments,
  fitDockGroups,
  groupWidth,
  joinDockGroups,
  renderDockGroup,
} from '../src/ui/status-groups.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plain = (line: string): string => stripTerminalSequences(line)

const groups: DockGroups = {
  sessions: { completed: 1, running: 1, failed: 1, total: 3 },
  subagents: { completed: 1, running: 1, failed: 0, total: 2 },
  jobs: { completed: 0, running: 1, failed: 0, total: 1 },
}

const barData = {
  workspace: '~/workspace/dsh-jing-tui',
  permission: 'workspace-write',
  gitBranch: 'main',
  effort: 'high',
  preset: 'standard',
  sessionName: 'fix the login page',
  snapshot: {
    phase: 'running' as const,
    elapsedMs: 0,
    model: 'deepseek-flash',
    contextPercent: 12,
    contextTokens: 123_000,
    contextWindow: 1_000_000,
  },
  groups,
}

test('a group renders the non-zero buckets in green / yellow / red order', () => {
  const rendered = renderDockGroup('sessions', groups.sessions!, i18n, theme)
  assert.equal(plain(rendered), 'sessions(●:1|●:1|●:1)')
  assert.ok(rendered.includes(`${theme.success('●')}${theme.muted(':1')}`))
  assert.ok(rendered.includes(`${theme.warning('●')}${theme.muted(':1')}`))
  assert.ok(rendered.includes(`${theme.error('●')}${theme.muted(':1')}`))

  const sparse = renderDockGroup(
    'jobs',
    { completed: 0, running: 2, failed: 0, total: 2 },
    i18n,
    theme,
  )
  assert.equal(plain(sparse), 'jobs(●:2)')
})

test('groups with no known row are not turned into segments', () => {
  assert.deepEqual(dockGroupSegments(undefined, i18n, theme), [])
  assert.deepEqual(dockGroupSegments({}, i18n, theme), [])
  assert.deepEqual(
    dockGroupSegments({ sessions: { completed: 0, running: 0, failed: 0, total: 0 } }, i18n, theme),
    [],
  )
})

test('narrow layouts drop jobs, then subagents, and never split a group', () => {
  const segments = dockGroupSegments(groups, i18n, theme)
  assert.deepEqual(segments.map((segment) => segment.key), ['sessions', 'subagents', 'jobs'])
  assert.equal(
    plain(joinDockGroups(segments)),
    segments.map((segment) => plain(segment.text)).join('  '),
  )

  const full = groupWidth(segments)
  assert.deepEqual(fitDockGroups(segments, 0, full + 1), segments, 'everything fits exactly')
  assert.deepEqual(
    fitDockGroups(segments, 0, full - 1).map((segment) => segment.key),
    ['sessions', 'subagents'],
    'jobs goes first',
  )
  const withoutJobs = segments.slice(0, 2)
  assert.deepEqual(
    fitDockGroups(segments, 0, groupWidth(withoutJobs) - 1).map((segment) => segment.key),
    ['sessions'],
    'subagents goes next',
  )
  assert.deepEqual(
    fitDockGroups(segments, 0, 1).map((segment) => segment.key),
    ['sessions'],
    'the fitter leaves the final decision to the StatusBar',
  )
})

test('120 columns shows all three groups and the right session detail', () => {
  const bar = new StatusBar(i18n, theme, barData)
  const lines = bar.render(120)
  assert.equal(lines.length, 2)
  assert.equal(visibleWidth(lines[1]!), 120)
  const second = plain(lines[1]!)
  assert.match(second, /^sessions\(●:1\|●:1\|●:1\)  subagents\(●:1\|●:1\)  jobs\(●:1\)/)
  assert.match(second, /fix the login page · ctx 12% \(123k\/1M\)$/)
})

test('80 columns drops jobs then subagents and keeps whole groups', () => {
  const bar = new StatusBar(i18n, theme, barData)
  const at80 = plain(bar.render(80)[1]!)
  assert.equal(visibleWidth(at80), 80)
  assert.match(at80, /^sessions\(●:1\|●:1\|●:1\)  subagents\(●:1\|●:1\)/)
  assert.doesNotMatch(at80, /jobs\(/)
  assert.match(at80, /ctx 12% \(123k\/1M\)/)

  const at79 = plain(bar.render(79)[1]!)
  assert.equal(visibleWidth(at79), 79)
  assert.match(at79, /^sessions\(●:1\|●:1\|●:1\)/)
  assert.doesNotMatch(at79, /subagents\(|jobs\(/)
  assert.match(at79, /ctx 12% \(123k\/1M\)/)
})

test('a narrower row truncates the session name but never the context detail', () => {
  const bar = new StatusBar(i18n, theme, {
    ...barData,
    sessionName: 'a very long session title that describes the whole task in detail',
  })
  for (const width of [60, 70]) {
    const second = plain(bar.render(width)[1]!)
    assert.equal(visibleWidth(second), width)
    assert.match(second, /^sessions\(/)
    assert.match(second, /…/)
    assert.match(second, /ctx 12% \(123k\/1M\)$/)
  }
})

test('an extremely narrow row hides every group and falls back to the right side', () => {
  const bar = new StatusBar(i18n, theme, barData)
  const second = plain(bar.render(24)[1]!)
  assert.equal(visibleWidth(second), 24)
  assert.doesNotMatch(second, /sessions\(|subagents\(|jobs\(/)
  assert.ok(second.trim().length > 0)
})

test('groups render no ANSI when colors are off', () => {
  const bar = new StatusBar(i18n, createTheme('256color', false), barData)
  for (const line of bar.render(120)) assert.doesNotMatch(line, /\u001b|\x1b/)
})
