import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth, type Component } from '@earendil-works/pi-tui'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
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

test('status bar renders environment, model, session and context rows', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: '~/workspace/dsh-jing-tui',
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
    },
  })
  const lines = bar.render(120)
  assert.equal(lines.length, 2)
  const [first, second] = lines.map(plain)
  assert.equal(visibleWidth(lines[0]), 120)
  assert.equal(visibleWidth(lines[1]), 120)
  assert.ok(first.startsWith('~/workspace/dsh-jing-tui · danger-full-access · main'))
  assert.ok(first.endsWith('deepseek-v3 · high · standard'))
  assert.ok(second.trimStart().startsWith('fix the login page · ctx 12% (123k/1M)'))
})

test('a long session title at 80 columns keeps the context detail visible', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: '~/workspace/dsh-jing-tui',
    permission: 'workspace-write',
    gitBranch: 'main',
    effort: 'high',
    preset: 'standard',
    sessionName: 'a very long session title that describes the whole task in detail',
    snapshot: { phase: 'running', elapsedMs: 0, model: 'deepseek-flash', contextPercent: 12, contextTokens: 123_000, contextWindow: 1_000_000 },
  })
  const second = plain(bar.render(80)[1] ?? '')
  assert.equal(visibleWidth(second), 80)
  assert.match(second, /ctx 12% \(123k\/1M\)/)
  assert.match(second, /a very long session/)
  assert.match(second, /…/)
})

test('status bar stays bounded at 80 and 120 columns while truncating first', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: '~/workspace/a-rather-long-workspace-name/dsh-jing-tui',
    permission: 'workspace-write',
    gitBranch: 'feature/a-long-branch-name',
    effort: 'high',
    preset: 'standard',
    sessionName: 'a session with a rather long title',
    snapshot: { phase: 'idle', elapsedMs: 0, model: 'deepseek-v3', contextPercent: 12, contextTokens: 1_000, contextWindow: 1_000 },
  })
  for (const width of [80, 120]) {
    const lines = bar.render(width)
    assert.equal(lines.length, 2)
    for (const line of lines) assert.ok(visibleWidth(line) <= width)
  }
})

test('status bar degrades every unknown field to a placeholder', () => {
  const bar = new StatusBar(i18n, theme, { workspace: '~/w/x' })
  const lines = bar.render(60).map(plain)
  assert.equal(lines.length, 2)
  assert.ok(lines[0]?.startsWith('~/w/x · -- · --'))
  assert.ok(lines[0]?.endsWith('-- · -- · --'))
  assert.ok(lines[1]?.endsWith('-- · ctx --'))
})

test('status bar emits no ANSI when colors are off', () => {
  const plainTheme = createTheme('256color', false)
  const bar = new StatusBar(i18n, plainTheme, {
    workspace: '~/w/x',
    permission: 'read-only',
    gitBranch: 'main',
    effort: 'low',
    preset: 'minimal',
    sessionName: 'session',
    snapshot: { phase: 'idle', elapsedMs: 0, model: 'm', contextPercent: 1, contextTokens: 1, contextWindow: 2 },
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
    snapshot: { phase: 'running', elapsedMs: 0, model: 'model\u001b[2J\nspoof', contextPercent: 12, contextTokens: 1_000, contextWindow: 1_000 },
  })
  const lines = bar.render(120)
  assert.equal(lines.length, 2)
  for (const line of lines) {
    assert.equal(visibleWidth(line), 120)
    assert.doesNotMatch(line, /\n|\r/)  // no row break
    // Only SGR sequences survive; cursor/erase/OSC must be stripped.
    for (const escape of line.match(/\u001b[^m]*?m|\u001b[^m]/gu) ?? []) assert.match(escape, /^\u001b\[[0-9;]*m$/)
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

test('a narrow row shortens the workspace before the permission or branch', () => {
  const bar = new StatusBar(i18n, theme, {
    workspace: '~/workspace/dsh-jing-tui',
    permission: 'workspace-write',
    gitBranch: 'main',
    effort: 'high',
    preset: 'standard',
    sessionName: 'fix the login page',
    snapshot: { phase: 'running', elapsedMs: 0, model: 'deepseek-flash' },
  })
  const first = plain(bar.render(80)[0] ?? '')
  assert.equal(visibleWidth(first), 80)
  assert.match(first, /workspace-write/)
  assert.match(first, /main/)
  assert.match(first, /deepseek-flash/)
  assert.match(first, /…/)
})

test('alignStatusRow caps the right at 55% then truncates the left', () => {
  assert.equal(alignStatusRow('left', 'right', 12), 'left   right')
  assert.equal(alignStatusRow('', 'right', 8), '   right')
  const wide = alignStatusRow('L'.repeat(30), 'R'.repeat(30), 40)
  assert.equal(visibleWidth(wide), 40)
  const [leftPart, rightPart] = plain(wide).split(/ (?=R)/u)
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
  assert.equal(idle.some((line) => line.includes('Working…')), false)
  assert.ok(idle.some((line) => line.includes(i18n.t('status.idleHints'))), 'idle shows its shortcut row')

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
  assert.match(plain(idle), /ctrl\+o tools/u)
  assert.equal(visibleWidth(idle), 40)

  label.setTransient('DSH starting…', 'warning')
  assert.deepEqual(label.render(40), [` ${theme.warning('DSH starting…')}`])
  assert.doesNotMatch(plain(label.render(40)[0] ?? ''), /ctrl\+o tools/u, 'transient rows carry no hints')

  // A running turn owns the row; the transient notice waits behind it.
  label.setIndicator('working')
  const runningRow = label.render(40)[0] ?? ''
  assert.match(plain(runningRow), /^ ⠋ Working…/u)
  assert.match(plain(runningRow), /ctrl\+o tools/u)
  assert.ok(visibleWidth(runningRow) <= 40)

  label.setIndicator('idle')
  label.setTransient('DSH started.', 'success')
  assert.deepEqual(label.render(40), [` ${theme.success('DSH started.')}`])

  label.setTransient(undefined)
  assert.match(plain(label.render(40)[0] ?? ''), /ctrl\+o tools/u)
})

test('working label shows the running shortcuts right-aligned within the dock width', () => {
  const label = new WorkingLabel(i18n, theme, () => 0)
  label.setIndicator('working')
  const hint = i18n.t('status.workingHints')
  for (const width of [80, 120]) {
    const line = label.render(width)[0] ?? ''
    const rendered = plain(line)
    assert.match(rendered, /^ ⠋ Working…/u)
    assert.ok(rendered.endsWith(hint), 'hint sits at the right edge')
    assert.equal(rendered.indexOf(hint), width - visibleWidth(hint))
    assert.equal(visibleWidth(line), width)
  }

  // Idle keeps the row but swaps in the idle hint set and drops the label.
  label.setIndicator('idle')
  const idle = plain(label.render(80)[0] ?? '')
  assert.doesNotMatch(idle, /Working…/u)
  assert.match(idle, /ctrl\+d quit/u)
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
  assert.match(compacting, /ctrl\+o tools/u)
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
  assert.match(rendered, /^ Interrupted/u)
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
  assert.match(plain(label.render(80)[0] ?? ''), /Interrupted/u)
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

  // At 40 columns the label still identifies the state and shortens with the
  // existing ellipsis rule instead of disappearing behind the hint.
  label.setIndicator('compacting')
  const narrowCompacting = plain(label.render(40)[0] ?? '')
  assert.match(narrowCompacting, /^ ⠋ Compacting/u)
  assert.match(narrowCompacting, /…/u)

  label.setIndicator('interrupted')
  const narrowInterrupted = plain(label.render(40)[0] ?? '')
  assert.match(narrowInterrupted, /^ Interrupted/u)
  assert.match(narrowInterrupted, /…/u, 'the right hint truncates before the label')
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
