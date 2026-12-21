import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { DockGroups } from '../src/core/session/dock.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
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
  workspace: 'dsh-jing-tui',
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

  const sparse = renderDockGroup('jobs', { completed: 0, running: 2, failed: 0, total: 2 }, i18n, theme)
  assert.equal(plain(sparse), 'jobs(●:2)')
})

test('groups with no known row are not turned into segments', () => {
  assert.deepEqual(dockGroupSegments(undefined, i18n, theme), [])
  assert.deepEqual(dockGroupSegments({}, i18n, theme), [])
  assert.deepEqual(dockGroupSegments({ sessions: { completed: 0, running: 0, failed: 0, total: 0 } }, i18n, theme), [])
})

test('narrow layouts drop jobs, then subagents, and never split a group', () => {
  const segments = dockGroupSegments(groups, i18n, theme)
  assert.deepEqual(
    segments.map((segment) => segment.key),
    ['sessions', 'subagents', 'jobs'],
  )
  assert.equal(plain(joinDockGroups(segments)), segments.map((segment) => plain(segment.text)).join(' · '))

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
    [],
    'the sessions group goes last when the row is too narrow',
  )
})

test('120 columns shows all three groups on row two and the session detail on row one', () => {
  const bar = new StatusBar(i18n, theme, barData)
  const lines = bar.render(120)
  assert.equal(lines.length, 2)
  assert.equal(visibleWidth(lines[1]!), 120)
  const first = plain(lines[0]!)
  assert.match(first, /^dsh-jing-tui · fix the login page · main/)
  assert.match(first, /workspace-write · standard$/)
  assert.ok(lines[0]?.includes(theme.accent('dsh-jing-tui')), 'workspace keeps the theme accent')
  const second = plain(lines[1]!)
  assert.match(second, /^sessions\(●:1\|●:1\|●:1\) · subagents\(●:1\|●:1\) · jobs\(●:1\)/)
  assert.match(second, /deepseek-flash · high · ctx 12% \(123k\/1M\) · -- tok\/s$/)
})

test('100 columns drops jobs and keeps whole groups joined by a muted separator', () => {
  const bar = new StatusBar(i18n, theme, barData)
  const at100Row = bar.render(100)[1]!
  const at100 = plain(at100Row)
  assert.equal(visibleWidth(at100Row), 100)
  assert.match(at100, /^sessions\(●:1\|●:1\|●:1\) · subagents\(●:1\|●:1\)/)
  assert.doesNotMatch(at100, /jobs\(/)
  assert.match(at100, /deepseek-flash · high · ctx 12% \(123k\/1M\) · -- tok\/s$/)
  assert.ok(at100Row.includes(theme.muted(' · ')), 'the group separator uses the muted theme')

  const at80 = plain(bar.render(80)[1]!)
  assert.equal(visibleWidth(at80), 80)
  assert.match(at80, /^sessions\(●:1\|●:1\|●:1\)/)
  assert.doesNotMatch(at80, /subagents\(|jobs\(/)

  const at70 = plain(bar.render(70)[1]!)
  assert.equal(visibleWidth(at70), 70)
  assert.doesNotMatch(at70, /sessions\(|subagents\(|jobs\(/)
  assert.match(at70, /deepseek-flash · high · ctx 12% \(123k\/1M\) · -- tok\/s$/)

  const at50 = plain(bar.render(50)[1]!)
  assert.equal(visibleWidth(at50), 50)
  assert.doesNotMatch(at50, /sessions\(|subagents\(|jobs\(|tok\/s/)
  assert.match(at50, /deepseek-flash · high · ctx 12% \(123k\/1M\)$/)
})

test('row one truncates the session name but never the preset at narrow widths', () => {
  const bar = new StatusBar(i18n, theme, {
    ...barData,
    permission: undefined,
    gitBranch: undefined,
    sessionName: 'a very long session title that describes the whole task in detail',
  })
  for (const width of [40, 50]) {
    const firstRow = bar.render(width)[0]!
    const first = plain(firstRow)
    assert.equal(visibleWidth(firstRow), width)
    assert.match(first, /…/)
    assert.match(first, /standard$/)
  }
})

test('an extremely narrow row hides every group and trims the model field', () => {
  const bar = new StatusBar(i18n, theme, barData)
  const second = plain(bar.render(24)[1]!)
  assert.equal(visibleWidth(second), 24)
  assert.doesNotMatch(second, /sessions\(|subagents\(|jobs\(/)
  assert.equal(second.trim(), 'deepseek-flash')
})

test('groups render no ANSI when colors are off', () => {
  const bar = new StatusBar(i18n, createTheme('256color', false), barData)
  for (const line of bar.render(120)) assert.doesNotMatch(line, /\u001b|\x1b/)
})
