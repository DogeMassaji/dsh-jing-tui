import assert from 'node:assert/strict'
import test from 'node:test'
import { type Component, stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createLayout } from '../src/ui/layout.js'
import { alignStatusRow, StatusBar, truncateHead } from '../src/ui/status-bar.js'
import { createTheme } from '../src/ui/theme.js'
import { spinnerFrame } from '../src/ui/tool-card-view.js'
import { WorkingLabel } from '../src/ui/working-label.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plain = (line: string): string => stripTerminalSequences(line).trimEnd()

function text(value: string): Component {
  return {
    render: () => [value],
    invalidate: () => {},
  }
}

test('status bar renders environment/session on row one and model/context/rate on row two', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: 'dsh-jing-tui',
    permission: 'danger-full-access',
    gitBranch: 'main',
    effort: 'high',
    preset: 'standard',
    sessionName: 'fix the login page',
    snapshot: {
      phase: 'running',
      elapsedMs: 3_000,
      model: 'deepseek-v3',
      contextPercent: 12,
      contextTokens: 123_456,
      contextWindow: 1_000_000,
      tokenRate: 42,
    },
  })
  const lines = bar.render(120)
  assert.equal(lines.length, 2)
  const [first, second] = lines.map(plain)
  assert.equal(visibleWidth(lines[0]), 120)
  assert.equal(visibleWidth(lines[1]), 120)
  assert.equal(
    first,
    'dsh-jing-tui · fix the login page · main'.padEnd(120 - 'danger-full-access · standard'.length) +
      'danger-full-access · standard',
  )
  assert.equal(second, 'deepseek-v3 · high · ctx 12% (123k/1M) · 42 tok/s'.padStart(120))
  assert.ok(lines[0]?.includes(theme.accent('dsh-jing-tui')), 'workspace uses the theme blue accent')
  assert.ok(lines[0]?.includes(theme.text('fix the login page')), 'session uses the normal text colour')
  assert.ok(lines[0]?.includes(theme.muted('main')), 'branch uses the muted colour')
  assert.ok(lines[0]?.includes(theme.warning('danger-full-access')), 'full access keeps the warning colour')
  assert.ok(lines[0]?.includes(theme.muted('standard')), 'preset uses the muted colour')
})

test('a long session title at 80 columns keeps the preset on row one and context/rate on row two', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: 'dsh-jing-tui',
    permission: 'workspace-write',
    gitBranch: 'main',
    effort: 'high',
    preset: 'standard',
    sessionName: 'a very long session title that describes the whole task in detail',
    snapshot: {
      phase: 'running',
      elapsedMs: 0,
      model: 'deepseek-flash',
      contextPercent: 12,
      contextTokens: 123_000,
      contextWindow: 1_000_000,
      tokenRate: 42,
    },
  })
  const [firstRow, secondRow] = bar.render(80)
  const first = plain(firstRow ?? '')
  const second = plain(secondRow ?? '')
  assert.equal(visibleWidth(firstRow ?? ''), 80)
  assert.equal(visibleWidth(secondRow ?? ''), 80)
  assert.match(first, /… · main\s+workspace-write · standard$/)
  assert.match(first, /a very long session/)
  assert.match(first, /…/)
  assert.doesNotMatch(first, /dsh-jing-tui/)
  assert.doesNotMatch(first, /deepseek-flash|ctx 12%/)
  assert.match(second, /deepseek-flash · high · ctx 12% \(123k\/1M\) · 42 tok\/s$/)
})

test('status bar stays bounded at 80 and 120 columns with long workspace and session names', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: 'a-very-long-workspace-name-for-testing-tail',
    permission: 'workspace-write',
    gitBranch: 'feature/a-long-branch-name',
    effort: 'high',
    preset: 'standard',
    sessionName: 'a session with a rather long title',
    snapshot: {
      phase: 'idle',
      elapsedMs: 0,
      model: 'deepseek-v3',
      contextPercent: 12,
      contextTokens: 1_000,
      contextWindow: 1_000,
    },
  })
  for (const width of [80, 120]) {
    const lines = bar.render(width)
    assert.equal(lines.length, 2)
    for (const line of lines) assert.ok(visibleWidth(line) <= width)
  }
})

test('status bar keeps both rows exactly width-bounded at every width from 1 to 120', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: 'w'.repeat(30),
    permission: 'danger-full-access',
    gitBranch: `feature/${'b'.repeat(40)}`,
    sessionName: 's'.repeat(50),
    preset: 'standard',
    effort: 'high',
    snapshot: {
      phase: 'running',
      elapsedMs: 0,
      model: 'm'.repeat(30),
      contextPercent: 12,
      contextTokens: 1_000,
      contextWindow: 2_000,
      tokenRate: 42,
    },
    groups: { sessions: { completed: 1, running: 1, failed: 1, total: 3 } },
  })
  for (let width = 1; width <= 120; width += 1) {
    const lines = bar.render(width)
    assert.equal(lines.length, 2)
    for (const line of lines) assert.equal(visibleWidth(line), width, `width ${width}`)
  }
})

test('status bar degrades every unknown field to a placeholder on its new row', () => {
  const bar = new StatusBar(i18n, theme, { workspace: '~/w/x' })
  const lines = bar.render(60).map(plain)
  assert.equal(lines.length, 2)
  assert.ok(lines[0]?.startsWith('~/w/x · -- · --'))
  assert.ok(lines[0]?.endsWith('-- · --'))
  assert.ok(lines[1]?.endsWith('-- · -- · ctx -- · -- tok/s'))
})

test('status bar emits no ANSI when colors are off', () => {
  const plainTheme = createTheme('256color', false)
  const bar = new StatusBar(i18n, plainTheme, {
    workspace: 'x',
    permission: 'read-only',
    gitBranch: 'main',
    effort: 'low',
    preset: 'minimal',
    sessionName: 'session',
    snapshot: {
      phase: 'running',
      elapsedMs: 0,
      model: 'm',
      contextPercent: 1,
      contextTokens: 1,
      contextWindow: 2,
      tokenRate: 12,
    },
  })
  for (const line of bar.render(100)) assert.doesNotMatch(line, /\u001b|\x1b/)
})

test('status bar sanitizes external fields before rendering', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: '~/w/\u001b[2Jspoof',
    permission: 'workspace-write\u001b[31m',
    gitBranch: 'main\nsecond',
    effort: 'high\twide',
    preset: 'standard',
    sessionName: 'title\u001b]52;c;ZWNoZXM=\u0007',
    snapshot: {
      phase: 'running',
      elapsedMs: 0,
      model: 'model\u001b[2J\nspoof',
      contextPercent: 12,
      contextTokens: 1_000,
      contextWindow: 1_000,
      tokenRate: 42,
    },
  })
  const lines = bar.render(120)
  assert.equal(lines.length, 2)
  for (const line of lines) {
    assert.equal(visibleWidth(line), 120)
    assert.doesNotMatch(line, /\n|\r/) // no row break
    // Only SGR sequences survive; cursor/erase/OSC must be stripped.
    for (const sequence of line.match(/\u001b[^m]*?m|\u001b[^m]/gu) ?? []) assert.match(sequence, /^\u001b\[[0-9;]*m$/)
  }
  assert.match(stripTerminalSequences(lines.join('\n')), /main second/)
})

test('truncateHead keeps graphemes intact', () => {
  assert.equal(truncateHead('e\u0301e\u0301e\u0301', 2), '…e\u0301')
  assert.equal(truncateHead('👩‍👩‍👧‍👦x', 2), '…x')
  assert.equal(visibleWidth(truncateHead('👩‍👩‍👧‍👦x', 2)), 2)
})

test('truncateHead keeps the leaf directory and never exceeds the budget', () => {
  assert.equal(truncateHead('~/workspace/dsh-jing-tui', 40), '~/workspace/dsh-jing-tui')
  assert.equal(truncateHead('~/workspace/dsh-jing-tui', 9), '…jing-tui')
  assert.equal(visibleWidth(truncateHead('~/workspace/dsh-jing-tui', 15)), 15)
  assert.equal(truncateHead('x', 1), 'x')
  assert.equal(truncateHead('long/path/leaf', 1), '…')
  assert.equal(truncateHead('long/path/leaf', 0), '')
})

test('row one truncates the workspace name from the head before touching the session name', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: 'a-very-long-workspace-name-for-testing-tail',
    permission: 'workspace-write',
    gitBranch: 'main',
    effort: 'high',
    preset: 'standard',
    sessionName: 'fix the login page',
    snapshot: {
      phase: 'running',
      elapsedMs: 0,
      model: 'deepseek-flash',
      contextPercent: 12,
      contextTokens: 123_000,
      contextWindow: 1_000_000,
      tokenRate: 42,
    },
  })
  const first = plain(bar.render(80)[0] ?? '')
  assert.equal(visibleWidth(first), 80)
  assert.match(first, /^….*testing-tail · fix the login page · main /u)
  assert.match(first, /workspace-write · standard$/)
  assert.doesNotMatch(first, /deepseek-flash|ctx 12%/)
})

test('row one truncates the session name only after the workspace is gone and keeps preset', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: 'project',
    permission: 'workspace-write',
    gitBranch: 'main',
    preset: 'standard',
    sessionName: 'a very long session title that describes the whole task in detail',
    snapshot: {
      phase: 'running',
      elapsedMs: 0,
      model: 'deepseek-flash',
      contextPercent: 12,
      contextTokens: 123_000,
      contextWindow: 1_000_000,
    },
  })
  const first = plain(bar.render(80)[0] ?? '')
  assert.equal(visibleWidth(first), 80)
  assert.match(first, /^a very long session/)
  assert.doesNotMatch(first, /project/)
  assert.match(first, /… · main\s+workspace-write · standard$/)
})

test('row one shortens the branch while keeping session and the right column', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: 'w',
    permission: 'read-only',
    gitBranch: 'feature/a-very-long-branch-name',
    preset: 'standard',
    sessionName: 's',
  })
  const firstRow = bar.render(30)[0] ?? ''
  assert.equal(visibleWidth(firstRow), 30)
  const first = plain(firstRow)
  assert.match(first, /^s · feat… read-only · standard$/)
})

test('row two drops groups jobs then subagents then sessions before trimming model fields', () => {
  const groups = {
    sessions: { completed: 1, running: 1, failed: 1, total: 3 },
    subagents: { completed: 1, running: 1, failed: 0, total: 2 },
    jobs: { completed: 0, running: 1, failed: 0, total: 1 },
  }
  const bar = new StatusBar(i18n, theme, {
    workspace: 'dsh-jing-tui',
    permission: 'workspace-write',
    gitBranch: 'main',
    effort: 'high',
    preset: 'standard',
    sessionName: 'fix the login page',
    snapshot: {
      phase: 'running',
      elapsedMs: 0,
      model: 'deepseek-v3',
      contextPercent: 12,
      contextTokens: 123_000,
      contextWindow: 1_000_000,
      tokenRate: 42,
    },
    groups,
  })
  const at = (width: number): string => {
    const row = bar.render(width)[1] ?? ''
    assert.ok(visibleWidth(row) <= width)
    return plain(row)
  }
  const full = at(120)
  assert.match(full, /^sessions\(●:1\|●:1\|●:1\) · subagents\(●:1\|●:1\) · jobs\(●:1\)/)
  assert.match(full, /deepseek-v3 · high · ctx 12% \(123k\/1M\) · 42 tok\/s$/)

  const sessionsAndSubagents = at(100)
  assert.match(sessionsAndSubagents, /^sessions\(/)
  assert.match(sessionsAndSubagents, / · subagents\(/)
  assert.doesNotMatch(sessionsAndSubagents, /jobs\(/)
  assert.match(sessionsAndSubagents, /deepseek-v3 · high · ctx 12% \(123k\/1M\) · 42 tok\/s$/)

  const sessionsOnly = at(80)
  assert.match(sessionsOnly, /^sessions\(/)
  assert.doesNotMatch(sessionsOnly, /subagents\(|jobs\(/)
  assert.match(sessionsOnly, /deepseek-v3 · high · ctx 12% \(123k\/1M\) · 42 tok\/s$/)

  const fieldsOnly = at(60)
  assert.doesNotMatch(fieldsOnly, /sessions\(|subagents\(|jobs\(/)
  assert.match(fieldsOnly, /deepseek-v3 · high · ctx 12% \(123k\/1M\) · 42 tok\/s$/)
})

test('row two drops rate then effort then ctx before truncating the model field', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: 'dsh-jing-tui',
    permission: 'workspace-write',
    gitBranch: 'main',
    effort: 'high',
    preset: 'standard',
    sessionName: 'fix the login page',
    snapshot: {
      phase: 'running',
      elapsedMs: 0,
      model: 'deepseek-v3',
      contextPercent: 12,
      contextTokens: 123_000,
      contextWindow: 1_000_000,
      tokenRate: 42,
    },
  })
  const at = (width: number): string => {
    const row = bar.render(width)[1] ?? ''
    assert.ok(visibleWidth(row) <= width)
    return plain(row)
  }
  assert.match(at(48), /deepseek-v3 · high · ctx 12% \(123k\/1M\)$/)
  assert.match(at(37), /deepseek-v3 · ctx 12% \(123k\/1M\)$/)
  assert.match(at(30), /deepseek-v3$/)
  const truncated = at(8)
  assert.match(truncated, /^deepsee…$/)
  assert.equal(visibleWidth(truncated), 8)
})

test('the modelPending warning stays with the model field on row two', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: 'dsh-jing-tui',
    permission: 'workspace-write',
    gitBranch: 'main',
    effort: 'high',
    preset: 'standard',
    sessionName: 'fix the login page',
    snapshot: { phase: 'running', elapsedMs: 0, model: 'deepseek-v3', modelPending: true },
  })
  const at = (width: number): string => plain(bar.render(width)[1] ?? '')
  assert.match(at(60), /deepseek-v3 next request · high · ctx -- · -- tok\/s$/)
  assert.match(at(35), /deepseek-v3 next request · ctx --$/)
  assert.match(at(24), /deepseek-v3 next request$/)
  const narrow = at(20)
  assert.match(narrow, /^deepseek-v3/)
  assert.match(narrow, /…$/)
})

test('row two formats the live token rate and falls back to the unknown placeholder', () => {
  const base = {
    workspace: 'w',
    permission: 'read-only',
    gitBranch: 'main',
    effort: 'high',
    preset: 'standard',
    sessionName: 's',
    snapshot: {
      phase: 'running' as const,
      elapsedMs: 0,
      model: 'm',
      contextPercent: 12,
      contextTokens: 123_000,
      contextWindow: 1_000_000,
    },
  }
  const withRate = new StatusBar(i18n, theme, { ...base, snapshot: { ...base.snapshot, tokenRate: 4.5 } })
  assert.match(plain(withRate.render(120)[1] ?? ''), / · 4\.5 tok\/s$/)
  const withoutRate = new StatusBar(i18n, theme, base)
  assert.match(plain(withoutRate.render(120)[1] ?? ''), / · -- tok\/s$/)
})

test('alignStatusRow caps the right at 55% then truncates the left', () => {
  assert.equal(alignStatusRow('left', 'right', 12), 'left   right')
  assert.equal(alignStatusRow('', 'right', 8), '   right')
  const wide = alignStatusRow('L'.repeat(30), 'R'.repeat(30), 40)
  assert.equal(visibleWidth(wide), 40)
  const [, rightPart] = plain(wide).split(/ (?=R)/u)
  assert.equal(visibleWidth(rightPart ?? ''), 22)
  assert.ok(plain(wide).endsWith('…'))
  for (const width of [1, 2, 3, 4, 5, 6]) {
    assert.ok(visibleWidth(alignStatusRow('left', 'right', width)) <= width)
  }
})

function createStatusLayout(working: Component = empty()): ReturnType<typeof createLayout> {
  return createLayout({
    transcript: text('TRANSCRIPT'),
    working,
    editor: text('EDITOR'),
    statusBar: text('STATUS'),
  })
}

function empty(): Component {
  return { render: () => [], invalidate: () => {} }
}

test('layout composes transcript, working label, editor and status', () => {
  const root = createStatusLayout(text('WORKING'))
  const rendered = root.render(60).map(plain).join('\n')
  assert.match(rendered, /TRANSCRIPT/)
  assert.match(rendered, /WORKING/)
  assert.match(rendered, /EDITOR/)
  assert.match(rendered, /STATUS/)
})

test('working label keeps one row in idle and running states', () => {
  const working = new WorkingLabel(i18n, theme)
  const layout = createStatusLayout(working)
  const idle = layout.render(80).map(plain)
  assert.equal(
    idle.some((line) => line.includes('Working…')),
    false,
  )
  assert.ok(
    idle.some((line) => line.includes(i18n.t('status.idleHints'))),
    'idle shows its shortcut row',
  )

  working.setIndicator('working')
  const running = layout.render(80).map(plain)
  assert.equal(running.length, idle.length, 'the row does not add height when a turn starts')
  const workingRow = running.findIndex((line) => line.includes('Working…'))
  const editorRow = running.findIndex((line) => line.trim() === 'EDITOR')
  assert.ok(workingRow >= 0)
  assert.equal(editorRow, workingRow + 1)
})

test('a dock modal hides the editor, working label and status bar', () => {
  const working = new WorkingLabel(i18n, theme)
  working.setIndicator('working')
  const layout = createStatusLayout(working)
  const lines = (): string[] => layout.render(80).map(plain)
  assert.equal(layout.modal, undefined)

  const modal: Component = {
    render: () => ['╭─ dock modal ─╮', '│ choice      │', '╰─────────────╯'],
    invalidate: () => {},
  }
  layout.setModal(modal)
  assert.equal(layout.modal, modal)
  const open = lines()
  const openText = open.join('\n')
  assert.match(openText, /dock modal/)
  assert.doesNotMatch(openText, /EDITOR|STATUS|Working…/)
  assert.match(openText, /TRANSCRIPT/)

  layout.setModal(undefined)
  const closed = lines().join('\n')
  assert.match(closed, /EDITOR/)
  assert.match(closed, /STATUS/)
  assert.match(closed, /Working…/)
  assert.doesNotMatch(closed, /dock modal/)
})

test('a fullscreen dock modal hides the transcript and restores it when it leaves fullscreen', () => {
  const layout = createStatusLayout(text('WORKING'))
  const modal: Component & { fullscreen?: boolean } = {
    render: () => ['╭─ fullscreen modal ─╮', '│ body              │', '╰───────────────────╯'],
    invalidate: () => {},
    fullscreen: false,
  }
  layout.setModal(modal)
  const normal = layout.render(80).map(plain).join('\n')
  assert.match(normal, /fullscreen modal/u)
  assert.match(normal, /TRANSCRIPT/u)
  assert.doesNotMatch(normal, /EDITOR|STATUS|WORKING/u)

  modal.fullscreen = true
  const full = layout.render(80).map(plain).join('\n')
  assert.match(full, /fullscreen modal/u)
  assert.doesNotMatch(full, /TRANSCRIPT/u)
  assert.doesNotMatch(full, /EDITOR|STATUS|WORKING/u)

  modal.fullscreen = false
  const restored = layout.render(80).map(plain).join('\n')
  assert.match(restored, /fullscreen modal/u)
  assert.match(restored, /TRANSCRIPT/u)
  assert.doesNotMatch(restored, /EDITOR|STATUS|WORKING/u)

  layout.setModal(undefined)
  const closed = layout.render(80).map(plain).join('\n')
  assert.match(closed, /TRANSCRIPT/u)
  assert.match(closed, /EDITOR/u)
  assert.match(closed, /STATUS/u)
  assert.doesNotMatch(closed, /fullscreen modal/u)
})

test('dock modal stays width-bounded at 80 and 120 columns', () => {
  const layout = createStatusLayout()
  layout.setModal({
    render: (width) => [`MODAL ${width}`, 'x'.repeat(width)],
    invalidate: () => {},
  })
  for (const width of [80, 120]) {
    for (const line of layout.render(width)) assert.ok(visibleWidth(line) <= width)
  }
})

test('working label shows a transient startup notice and yields to a running turn', () => {
  const label = new WorkingLabel(i18n, theme, () => 0)
  const idle = label.render(40)[0] ?? ''
  assert.match(plain(idle), /ctrl\+c clear · ctrl\+d quit/u)
  assert.doesNotMatch(plain(idle), /ctrl\+o|ctrl\+t/u)
  assert.equal(visibleWidth(idle), 40)

  label.setTransient('DSH starting…', 'warning')
  assert.deepEqual(label.render(40), [` ${theme.warning('DSH starting…')}`])
  assert.doesNotMatch(plain(label.render(40)[0] ?? ''), /ctrl\+c clear/u, 'transient rows carry no hints')

  // A running turn owns the row; the transient notice waits behind it.
  label.setIndicator('working')
  const runningRow = label.render(40)[0] ?? ''
  assert.match(plain(runningRow), /^ ⠋ Working…/u)
  assert.match(plain(runningRow), /esc interrupt/u)
  assert.doesNotMatch(plain(runningRow), /ctrl\+o|ctrl\+t/u)
  assert.ok(visibleWidth(runningRow) <= 40)

  label.setIndicator('idle')
  label.setTransient('DSH started.', 'success')
  assert.deepEqual(label.render(40), [` ${theme.success('DSH started.')}`])

  label.setTransient(undefined)
  assert.match(plain(label.render(40)[0] ?? ''), /ctrl\+c clear · ctrl\+d quit/u)
})

test('working label places running shortcuts after the status label and idle hints leftmost', () => {
  const label = new WorkingLabel(i18n, theme, () => 0)
  label.setIndicator('working')
  const hint = i18n.t('status.workingHints')
  for (const width of [80, 120]) {
    const line = label.render(width)[0] ?? ''
    const rendered = plain(line)
    assert.equal(rendered, ` ⠋ Working… · ${hint}`, 'hint sits after the status label separated by a middle dot')
    assert.ok(
      line.includes(`${theme.success('Working…')}${theme.muted(' · ')}${theme.muted(hint)}`),
      'the separator between label and hint is muted',
    )
    assert.equal(visibleWidth(line), width)
  }

  // Idle keeps the row, drops the label, and starts the hint at the left edge.
  label.setIndicator('idle')
  const idleLine = label.render(80)[0] ?? ''
  const idle = plain(idleLine)
  assert.doesNotMatch(idle, /Working…/u)
  assert.equal(idle, i18n.t('status.idleHints'))
  assert.ok(idleLine.startsWith(theme.muted(i18n.t('status.idleHints')), 0))
  assert.equal(visibleWidth(idleLine), 80)
})

test('working and compacting rows animate with the thinking cadence', () => {
  let now = 0
  const label = new WorkingLabel(i18n, theme, () => now)
  label.setIndicator('working')
  const working = label.render(80)[0] ?? ''
  assert.match(plain(working), /^ ⠋ Working…/u)
  assert.ok(working.includes(theme.success('Working…')))
  assert.ok(working.includes(theme.success(spinnerFrame(now))))
  assert.equal(label.needsAnimationTick, true)

  now = 80
  assert.match(plain(label.render(80)[0] ?? ''), /^ ⠙ Working…/u)

  label.setIndicator('compacting')
  now = 160
  const compactingLine = label.render(80)[0] ?? ''
  const compacting = plain(compactingLine)
  assert.match(compacting, /^ ⠹ Compacting context…/u)
  assert.match(compacting, /esc interrupt/u)
  assert.doesNotMatch(compacting, /ctrl\+o|ctrl\+t/u)
  assert.doesNotMatch(compacting, /Working…/u)
  assert.ok(compactingLine.includes(theme.accent('Compacting context…')))
  assert.ok(compactingLine.includes(theme.accent(spinnerFrame(now))))
  assert.equal(label.needsAnimationTick, true)
})

test('interrupted is a settled warning row without a spinner', () => {
  const label = new WorkingLabel(i18n, theme)
  label.setIndicator('interrupted')
  const line = label.render(80)[0] ?? ''
  const rendered = plain(line)
  assert.match(rendered, /^ interrupted/u)
  assert.match(rendered, /ctrl\+d quit/u)
  assert.doesNotMatch(rendered, /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/u)
  assert.ok(line.includes(theme.warning(i18n.t('status.interrupted'))))
  assert.equal(label.needsAnimationTick, false)
})

test('transient notices defer to busy rows but not to interrupted', () => {
  const label = new WorkingLabel(i18n, theme)
  label.setIndicator('interrupted')
  label.setTransient('DSH started.', 'success')
  assert.match(plain(label.render(80)[0] ?? ''), /DSH started\./u)

  label.setIndicator('working')
  assert.doesNotMatch(plain(label.render(80)[0] ?? ''), /DSH started\./u)
  assert.match(plain(label.render(80)[0] ?? ''), /Working…/u)

  label.setIndicator('interrupted')
  label.setTransient(undefined)
  assert.match(plain(label.render(80)[0] ?? ''), /interrupted/u)
})

test('working, compacting and interrupted rows fit 40, 80 and 120 columns', () => {
  const label = new WorkingLabel(i18n, theme, () => 0)
  for (const indicator of ['working', 'compacting', 'interrupted'] as const) {
    label.setIndicator(indicator)
    for (const width of [40, 80, 120]) {
      const line = label.render(width)[0] ?? ''
      assert.ok(visibleWidth(line) <= width, `${indicator} at ${width} columns`)
    }
  }

  // At 40 columns the shortened hints still fit beside the state label.
  label.setIndicator('compacting')
  const narrowCompacting = plain(label.render(40)[0] ?? '')
  assert.match(narrowCompacting, /^ ⠋ Compacting/u)
  assert.match(narrowCompacting, /esc interrupt/u)

  label.setIndicator('interrupted')
  const narrowinterrupted = plain(label.render(40)[0] ?? '')
  assert.match(narrowinterrupted, /^ interrupted/u)
  assert.match(narrowinterrupted, /ctrl\+c clear · ctrl\+d/u)
})

test('idle and transient rows do not request animation frames', () => {
  const label = new WorkingLabel(i18n, theme)
  label.setIndicator('idle')
  assert.equal(label.needsAnimationTick, false)

  label.setTransient('DSH starting…', 'warning')
  assert.equal(label.needsAnimationTick, false)

  label.setIndicator('interrupted')
  assert.equal(label.needsAnimationTick, false)
  label.setTransient('DSH started.', 'success')
  assert.equal(label.needsAnimationTick, false)
})

test('working label renders every middle-dot separator muted', () => {
  const label = new WorkingLabel(i18n, theme, () => 0)
  label.setIndicator('working')
  label.setContext({ path: 'reviewer/checker', readOnly: false })
  const contextText = theme.muted(i18n.t('status.subagent.context', { path: 'reviewer/checker' }))
  const separator = theme.muted(' · ')
  const hintText = `${i18n.t('status.subagent.hint')} · ${i18n.t('status.workingHints')}`

  const working = label.render(120)[0] ?? ''
  assert.ok(working.includes(`${theme.success('Working…')}${separator}${contextText}`))
  assert.ok(working.includes(`${contextText}${separator}${theme.muted(hintText)}`))

  label.setIndicator('interrupted')
  const interrupted = label.render(120)[0] ?? ''
  assert.ok(
    interrupted.includes(`${theme.warning(i18n.t('status.interrupted'))}${separator}${contextText}`),
    'interrupted label and context share one muted dot',
  )
  assert.ok(interrupted.includes(`${contextText}${separator}${theme.muted(i18n.t('status.subagent.hint'))}`))

  label.setIndicator('idle')
  const idle = label.render(120)[0] ?? ''
  assert.ok(
    idle.includes(
      `${theme.text(i18n.t('status.subagent.context', { path: 'reviewer/checker' }))}${separator}${theme.muted(i18n.t('status.subagent.hint'))}`,
    ),
    'idle subagent context and hint share one muted dot',
  )
})

test('working label shows subagent identity, read-only marker and ctrl+q hint within width', () => {
  const label = new WorkingLabel(i18n, theme, () => 0)
  label.setContext({ path: 'reviewer/checker', readOnly: false })
  const idle = plain(label.render(120)[0] ?? '')
  assert.match(idle, /↳ reviewer\/checker/u)
  assert.match(idle, /ctrl\+q parent · \/parent/u)
  assert.doesNotMatch(idle, /read-only/u)

  label.setContext({ path: 'reviewer/\u001b[2Jone\u001b]0;shot\u0007', readOnly: true })
  const readOnly = plain(label.render(120)[0] ?? '')
  assert.match(readOnly, /reviewer\/one/u)
  assert.match(readOnly, /read-only/u)
  assert.doesNotMatch(readOnly, /\[2J|\]0;/u)
  assert.ok(visibleWidth(label.render(120)[0] ?? '') <= 120)

  for (const indicator of ['working', 'compacting', 'interrupted'] as const) {
    label.setIndicator(indicator)
    for (const width of [40, 80, 120]) {
      const line = label.render(width)[0] ?? ''
      const rendered = plain(line)
      assert.ok(visibleWidth(line) <= width, `${indicator} with subagent context at ${width}`)
      assert.match(rendered, /ctrl\+q/u, `${indicator} keeps the parent shortcut at ${width}`)
      if (width >= 80) {
        assert.match(rendered, /ctrl\+q parent · \/parent/u, `${indicator} hint at ${width}`)
        assert.match(rendered, /↳/u)
      }
      if (width >= 120) assert.match(rendered, /reviewer\//u)
    }
  }
  label.setIndicator('idle')
  label.setContext(undefined)
  assert.match(plain(label.render(80)[0] ?? ''), /ctrl\+d quit/u)
  assert.doesNotMatch(plain(label.render(80)[0] ?? ''), /↳|ctrl\+q parent/u)
})

test('working label renders an armed exit confirmation in the hint slot', () => {
  const label = new WorkingLabel(i18n, theme, () => 0)

  label.setExitConfirm({ key: 'ctrl+d', input: true, working: false })
  for (const width of [40, 80, 120]) {
    const line = label.render(width)[0] ?? ''
    assert.ok(visibleWidth(line) <= width)
    const rendered = plain(line)
    if (width >= 80) assert.ok(rendered.endsWith('input present · press ctrl+d again to quit'))
  }

  label.setExitConfirm({ key: 'ctrl+d', input: true, working: true })
  assert.ok(plain(label.render(120)[0] ?? '').endsWith('input present · agent working · press ctrl+d again to quit'))

  label.setIndicator('working')
  label.setExitConfirm({ key: 'ctrl+c', input: false, working: true })
  const working = label.render(120)[0] ?? ''
  assert.match(plain(working), /^ ⠋ Working…/u)
  assert.ok(plain(working).endsWith('agent working · press ctrl+c again to quit'))

  label.setExitConfirm(undefined)
  assert.match(plain(label.render(120)[0] ?? ''), /esc interrupt/u)

  label.setIndicator('idle')
  label.setContext({ path: 'reviewer/checker', readOnly: false })
  label.setExitConfirm({ key: 'ctrl+d', input: false, working: true })
  const context = label.render(120)[0] ?? ''
  assert.match(plain(context), /↳ reviewer\/checker/u)
  assert.doesNotMatch(plain(context), /ctrl\+q parent/u)
  assert.ok(plain(context).endsWith('agent working · press ctrl+d again to quit'))
  label.setExitConfirm(undefined)
  assert.match(plain(label.render(120)[0] ?? ''), /ctrl\+q parent · \/parent/u)

  label.setContext(undefined)
  label.setTransient('DSH started.', 'success')
  assert.deepEqual(label.render(40), [` ${theme.success('DSH started.')}`])
  label.setExitConfirm({ key: 'ctrl+d', input: true, working: false })
  assert.ok(plain(label.render(80)[0] ?? '').endsWith('input present · press ctrl+d again to quit'))
})
