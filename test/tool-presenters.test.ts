import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { createToolResolvers } from '../src/dsh/tool-presenters.js'
import type { ToolCardData } from '../src/dsh/types.js'
import { renderToolCard } from '../src/ui/tool-card-view.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plain = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line).trimEnd())

function tool(patch: Partial<ToolCardData> = {}): ToolCardData {
  return {
    callId: 'call-1',
    name: 'read',
    rawArguments: '{"path":"README.md"}',
    argumentsValue: { path: 'README.md' },
    status: 'ok',
    startedAt: 1_000,
    endedAt: 1_250,
    ...patch,
  }
}

test('tool presenters fall back when the registry, presenter or call throws', () => {
  const definitions = new Map<string, ToolDefinition>()
  definitions.set('read', {
    name: 'read',
    presentCall: () => ({ card: 'generic', title: 'Read README.md' }),
    presentResult: () => ({ card: 'read', path: 'README.md', offset: 1, lines: [{ number: 1, text: 'hi' }], totalLines: 1 }),
  } as unknown as ToolDefinition)
  definitions.set('broken', {
    name: 'broken',
    presentCall: () => { throw new Error('boom') },
  } as unknown as ToolDefinition)

  const resolvers = createToolResolvers({ get: (name) => definitions.get(name) }, {})
  assert.equal(resolvers.call?.('read', '{"path":"README.md"}')?.card, 'generic')
  assert.equal(resolvers.call?.('broken', '{}'), undefined)
  assert.equal(resolvers.call?.('missing', '{}'), undefined)
  assert.equal(
    resolvers.result?.('read', '{}', { content: [{ type: 'text', text: 'hi' }], isError: false })?.card,
    'read',
  )
  assert.equal(createToolResolvers(undefined, {}).call, undefined)
})

test('renders a terminal failure with error and exit code, and stays width-bounded', () => {
  const lines = renderToolCard(
    tool({
      name: 'bash',
      status: 'failed',
      callView: { card: 'terminal', title: 'npm test' },
      resultView: { card: 'terminal', output: 'line one\nline two', exitCode: 2 },
      error: 'command failed',
    }),
    48,
    i18n,
    theme,
    2_000,
  )
  const text = plain(lines).join('\n')
  assert.match(text, /\$ npm test/)
  assert.match(text, /failed/)
  assert.match(text, /command failed/)
  assert.match(text, /exit 2/)
  for (const line of lines) assert.ok(visibleWidth(line) <= 48, `line too wide: ${visibleWidth(line)}`)
})

test('renders diff additions and deletions with signs', () => {
  const lines = renderToolCard(
    tool({
      name: 'edit',
      callView: { card: 'generic', title: 'Edit a.ts' },
      resultView: {
        card: 'diff',
        diffs: [{ path: 'a.ts', oldText: 'const a = 1', newText: 'const a = 2' }],
      },
    }),
    52,
    i18n,
    theme,
  )
  const text = plain(lines).join('\n')
  assert.match(text, /a\.ts/)
  assert.match(text, /- const a = 1/)
  assert.match(text, /\+ const a = 2/)
})

test('renders read, search and web result cards', () => {
  const read = plain(
    renderToolCard(
      tool({
        resultView: { card: 'read', path: 'src/a.ts', offset: 10, lines: [{ number: 10, text: 'const x = 1' }], totalLines: 20 },
      }),
      60,
      i18n,
      theme,
    ),
  ).join('\n')
  assert.match(read, /src\/a\.ts/)
  assert.match(read, /10 const x = 1/)

  const search = plain(
    renderToolCard(
      tool({
        name: 'grep',
        resultView: { card: 'search', shape: 'paths', paths: ['src/a.ts', 'src/b.ts'], truncated: false, total: 2 },
      }),
      60,
      i18n,
      theme,
    ),
  ).join('\n')
  assert.match(search, /src\/a\.ts/)
  assert.match(search, /2 matches/)

  const web = plain(
    renderToolCard(
      tool({
        name: 'web_search',
        resultView: {
          card: 'web',
          kind: 'search',
          sources: [{ title: 'Docs', url: 'https://example.com' }],
          truncated: false,
        },
      }),
      60,
      i18n,
      theme,
    ),
  ).join('\n')
  assert.match(web, /Docs/)
  assert.match(web, /https:\/\/example\.com/)
})

test('collapses long output to ten rows with a ctrl+o hint', () => {
  const output = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n')
  const collapsed = plain(
    renderToolCard(
      tool({ resultView: { card: 'terminal', output }, callView: { card: 'terminal', title: 'run' } }),
      60,
      i18n,
      theme,
    ),
  ).join('\n')
  assert.match(collapsed, /line 10/)
  assert.doesNotMatch(collapsed, /line 11/)
  assert.match(collapsed, /\(10 more lines, ctrl\+o to expand\)/)

  const expanded = plain(
    renderToolCard(
      tool({ resultView: { card: 'terminal', output }, callView: { card: 'terminal', title: 'run' } }),
      60,
      i18n,
      theme,
      2_000,
      true,
    ),
  ).join('\n')
  assert.match(expanded, /line 20/)
  assert.doesNotMatch(expanded, /ctrl\+o to expand/)

  // Failures collapse the same way; the error text and the hint stay visible.
  const failed = plain(
    renderToolCard(
      tool({
        status: 'failed',
        error: 'boom',
        resultView: { card: 'terminal', output },
        callView: { card: 'terminal', title: 'run' },
      }),
      60,
      i18n,
      theme,
    ),
  ).join('\n')
  assert.match(failed, /boom/)
  assert.match(failed, /line 9/)
  assert.doesNotMatch(failed, /line 12/)
  assert.match(failed, /ctrl\+o to expand/)
})

test('paints each status as a full-width background band without a border', () => {
  const cases = [
    { status: 'ok' as const, band: theme.toolSuccessBg },
    { status: 'failed' as const, band: theme.toolErrorBg },
    { status: 'rejected' as const, band: theme.toolErrorBg },
    { status: 'running' as const, band: theme.toolPendingBg },
    { status: 'cancelled' as const, band: theme.toolPendingBg },
  ]
  for (const { status, band } of cases) {
    const lines = renderToolCard(tool({ status, callView: { card: 'terminal', title: 'run' } }), 60, i18n, theme)
    const expected = /^\u001b\[[0-9;]+m/u.exec(band('x'))?.[0]
    assert.ok(expected !== undefined)
    for (const line of lines) {
      assert.equal(visibleWidth(line), 60, `${status} band must span the full width`)
      assert.ok(line.startsWith(expected), `${status} line must use its status background`)
    }
    const text = plain(lines).join('\n')
    assert.doesNotMatch(text, /[╭╮╰╯│]/, `${status} card must not draw a border`)
    assert.match(text, new RegExp(`\\b${status === 'ok' ? 'ok' : status === 'running' ? 'running' : status}\\b`))
  }
})

test('expands to one row per argument when the presenter has no title', () => {
  const collapsed = plain(renderToolCard(tool(), 60, i18n, theme)).join('\n')
  assert.match(collapsed, /read path="README\.md"/)
  const expanded = plain(renderToolCard(tool(), 60, i18n, theme, 2_000, true)).join('\n')
  assert.match(expanded, /path: README\.md/)
  assert.doesNotMatch(expanded, /path="README\.md"/)
})

test('stays width-bounded at 80 and 120 columns with long arguments and output', () => {
  for (const width of [80, 120]) {
    const lines = renderToolCard(
      tool({
        resultText: `${'x'.repeat(400)}\nshort`,
        argumentsValue: { command: 'y'.repeat(300) },
      }),
      width,
      i18n,
      theme,
      2_000,
      true,
    )
    for (const line of lines) assert.ok(visibleWidth(line) === width, `${visibleWidth(line)} > ${width}`)
  }
})

test('deduplicates arguments when the presenter already titles the card', () => {
  const text = plain(
    renderToolCard(tool({ callView: { card: 'terminal', title: 'npm test' } }), 60, i18n, theme),
  ).join('\n')
  assert.match(text, /\$ npm test/)
  assert.doesNotMatch(text, /path="README\.md"/)
})

test('keeps narrow cards within the requested width', () => {
  for (const width of [5, 32]) {
    const lines = renderToolCard(tool({ name: 'x'.repeat(200), status: 'ok' }), width, i18n, theme)
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
  }
  assert.equal(renderToolCard(tool(), 5, i18n, theme).length, 1)
})

test('renders no ANSI when colours are disabled', () => {
  const plainTheme = createTheme('256color', false)
  const lines = renderToolCard(tool({ resultText: 'one\ntwo' }), 40, i18n, plainTheme)
  const text = lines.join('\n')
  assert.match(stripTerminalSequences(text), /one/)
  assert.doesNotMatch(text, /\u001b\[[0-9;]*m/)
})

test('never exceeds the width when the preview hint wraps a narrow terminal', () => {
  const output = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n')
  for (const width of [20, 30, 40]) {
    const lines = renderToolCard(tool({ resultText: output }), width, i18n, theme)
    for (const line of lines) assert.equal(visibleWidth(line), width, `${visibleWidth(line)} at ${width}`)
  }
})

test('counts output rows rather than wrapped rows in the preview', () => {
  const long = 'x'.repeat(200)
  const output = [long, ...Array.from({ length: 12 }, (_, index) => `line ${index + 2}`)].join('\n')
  const collapsed = plain(renderToolCard(tool({ resultText: output }), 40, i18n, theme)).join('\n')
  assert.match(collapsed, /\(3 more lines, ctrl\+o to expand\)/)

  const expanded = plain(renderToolCard(tool({ resultText: output }), 40, i18n, theme, 2_000, true)).join('\n')
  assert.match(expanded, /line 13/)
  assert.doesNotMatch(expanded, /more lines/)
})

test('keeps result summary rows visible when the output is collapsed', () => {
  const matches = Array.from({ length: 14 }, (_, index) => ({ lineNumber: index + 1, line: `hit ${index + 1}` }))
  const search = plain(
    renderToolCard(
      tool({
        name: 'grep',
        resultView: {
          card: 'search',
          shape: 'files',
          files: [{ path: 'src/a.ts', matches }],
          truncated: false,
          total: 42,
        },
      }),
      60,
      i18n,
      theme,
    ),
  ).join('\n')
  assert.match(search, /42 matches/)
  assert.match(search, /ctrl\+o to expand/)

  const output = Array.from({ length: 15 }, (_, index) => `row ${index + 1}`).join('\n')
  const terminal = plain(
    renderToolCard(
      tool({ resultView: { card: 'terminal', output, exitCode: 2 } }),
      60,
      i18n,
      theme,
    ),
  ).join('\n')
  assert.match(terminal, /exit 2/)
  assert.match(terminal, /ctrl\+o to expand/)
})

test('shows arguments in the body of a titled generic card', () => {
  const card = tool({
    name: 'todo_write',
    callView: { card: 'generic', title: 'Update todos' },
    argumentsValue: { todos: [{ content: 'ship P2', status: 'in_progress' }] },
  })
  const collapsed = plain(renderToolCard(card, 70, i18n, theme)).join('\n')
  assert.match(collapsed, /Update todos/)
  assert.match(collapsed, /todos=\[\{"content":"ship P2"/)

  const expanded = plain(renderToolCard(card, 70, i18n, theme, 2_000, true)).join('\n')
  assert.match(expanded, /todos: \[/)
  assert.match(expanded, /"ship P2"/)
})

test('never emits terminal control characters that would overflow the band', () => {
  const output = ['name\tvalue\tmore', ' carriage\rreturn', 'bell\u0007here', `${'x'.repeat(30)}\tend`].join('\n')
  for (const width of [80, 40]) {
    const lines = renderToolCard(tool({ resultText: output }), width, i18n, theme)
    for (const line of lines) {
      assert.doesNotMatch(line, /[\t\r\u0007]/u, 'rendered rows must not contain tabs or control characters')
      assert.equal(visibleWidth(line), width)
    }
  }
})
