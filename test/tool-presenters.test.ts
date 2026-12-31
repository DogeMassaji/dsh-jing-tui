import assert from 'node:assert/strict'
import test from 'node:test'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { createToolResolvers } from '../src/adapters/dsh/tool-presenters.js'
import type { ToolCardData } from '../src/core/transcript/types.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { renderToolCard, toolCardSummary } from '../src/ui/tool-card-view.js'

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
    presentResult: () => ({
      card: 'read',
      path: 'README.md',
      offset: 1,
      lines: [{ number: 1, text: 'hi' }],
      totalLines: 1,
    }),
  } as unknown as ToolDefinition)
  definitions.set('broken', {
    name: 'broken',
    presentCall: () => {
      throw new Error('boom')
    },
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
    true,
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
    2_000,
    true,
  )
  const text = plain(lines).join('\n')
  assert.match(text, /a\.ts/)
  assert.match(text, /- const a = 1/)
  assert.match(text, /\+ const a = 2/)
})

test('passes host-shaped apply_patch diff views through and renders their diff lines', () => {
  const diff = { path: 'src/app.ts', oldText: 'const a = 1', newText: 'const a = 2' }
  const definitions = new Map<string, ToolDefinition>()
  definitions.set('apply_patch', {
    name: 'apply_patch',
    presentCall: () => ({
      card: 'diff',
      title: 'Apply patch (1 file)',
      diffs: [diff],
      locations: [{ path: diff.path }],
    }),
    presentResult: () => ({
      card: 'diff',
      title: 'Apply patch',
      diffs: [diff],
    }),
  } as unknown as ToolDefinition)

  const resolvers = createToolResolvers({ get: (name) => definitions.get(name) }, {})
  const rawArguments =
    '{"patch":"*** Begin Patch\\n*** Update File: src/app.ts\\n@@\\n-const a = 1\\n+const a = 2\\n*** End Patch"}'

  const callView = resolvers.call?.('apply_patch', rawArguments)
  assert.ok(callView !== undefined, 'apply_patch call view is resolved')
  assert.equal(callView.card, 'diff', 'apply_patch call uses a diff card')
  if (callView.card !== 'diff') throw new Error('expected a diff call view')
  assert.equal(callView.title, 'Apply patch (1 file)')
  assert.deepEqual(callView.diffs, [diff])
  assert.deepEqual(callView.locations, [{ path: 'src/app.ts' }])

  const resultView = resolvers.result?.('apply_patch', rawArguments, {
    content: [{ type: 'text', text: 'Applied patch' }],
    isError: false,
    meta: { diffs: [diff] },
  })
  assert.ok(resultView !== undefined, 'apply_patch result view is resolved')
  assert.equal(resultView.card, 'diff', 'apply_patch result uses a diff card')
  if (resultView.card !== 'diff') throw new Error('expected a diff result view')
  assert.equal(resultView.title, 'Apply patch')
  assert.deepEqual(resultView.diffs, [diff])

  const lines = renderToolCard(
    tool({
      name: 'apply_patch',
      callView,
      resultView,
      rawArguments,
      argumentsValue: { patch: '*** Begin Patch' },
    }),
    80,
    i18n,
    theme,
    2_000,
    true,
  )
  const text = plain(lines).join('\n')
  assert.match(text, /Apply patch/)
  assert.match(text, /src\/app\.ts/)
  assert.match(text, /- const a = 1/)
  assert.match(text, /\+ const a = 2/)
  for (const line of lines) assert.ok(visibleWidth(line) <= 80, `line too wide: ${visibleWidth(line)}`)
})

test('passes host-shaped document generic views through and renders their titles within bounds', () => {
  const cases = [
    {
      name: 'document_render',
      title: 'Render report.docx',
      kind: 'read',
      rawArguments: '{"input":"report.docx"}',
      argumentsValue: { input: 'report.docx' },
    },
    {
      name: 'document_convert',
      title: 'Convert report.docx to pdf',
      kind: 'other',
      rawArguments: '{"input":"report.docx","format":"pdf"}',
      argumentsValue: { input: 'report.docx', format: 'pdf' },
    },
    {
      name: 'document_recalculate',
      title: 'Recalculate sheet.xlsx',
      kind: 'other',
      rawArguments: '{"input":"sheet.xlsx","format":"xlsx"}',
      argumentsValue: { input: 'sheet.xlsx', format: 'xlsx' },
    },
  ] as const
  const definitions = new Map<string, ToolDefinition>()
  for (const entry of cases) {
    definitions.set(entry.name, {
      name: entry.name,
      presentCall: () => ({
        card: 'generic',
        title: entry.title,
        kind: entry.kind,
        locations: [{ path: entry.argumentsValue.input }],
      }),
    } as unknown as ToolDefinition)
  }
  const resolvers = createToolResolvers({ get: (name) => definitions.get(name) }, {})

  for (const entry of cases) {
    const callView = resolvers.call?.(entry.name, entry.rawArguments)
    assert.ok(callView !== undefined, `${entry.name} call view is resolved`)
    assert.equal(callView.card, 'generic', `${entry.name} uses a generic call card`)
    if (callView.card !== 'generic') throw new Error(`${entry.name} must be a generic call view`)
    assert.equal(callView.title, entry.title)
    assert.equal(callView.kind, entry.kind)
    assert.deepEqual(callView.locations, [{ path: entry.argumentsValue.input }])

    for (const width of [80, 120]) {
      const lines = renderToolCard(
        tool({
          name: entry.name,
          callView,
          rawArguments: entry.rawArguments,
          argumentsValue: entry.argumentsValue,
        }),
        width,
        i18n,
        theme,
        2_000,
        true,
      )
      const text = plain(lines).join('\n')
      assert.ok(text.includes(entry.title), `${entry.name} shows its presenter title at ${width}`)
      for (const line of lines) {
        assert.ok(visibleWidth(line) <= width, `${entry.name} line too wide at ${width}: ${visibleWidth(line)}`)
      }
    }
  }
})

test('prefers the terminal description and puts the command below when expanded', () => {
  const card = tool({
    name: 'bash',
    callView: { card: 'terminal', title: 'git status --short', description: 'Check branch and changes' },
    argumentsValue: { command: 'git status --short', description: 'Check branch and changes', workdir: '/repo' },
    resultView: { card: 'terminal', output: ' M src/a.ts' },
  })
  const foldedLines = plain(renderToolCard(card, 60, i18n, theme))
  const folded = foldedLines.join('\n')
  assert.match(folded, /Check branch and changes/)
  assert.doesNotMatch(folded, /\$ git status/)
  assert.doesNotMatch(folded, /src\/a\.ts/)
  assert.equal(foldedLines.filter((line) => line.trim() !== '').length, 1)

  const expanded = plain(renderToolCard(card, 60, i18n, theme, 2_000, true)).join('\n')
  assert.match(expanded, /Check branch and changes/)
  assert.match(expanded, /\$ git status --short/)
  assert.match(expanded, /workdir: \/repo/)
  assert.match(expanded, /M src\/a\.ts/)
  assert.doesNotMatch(expanded, /description: Check branch/)
})

test('moves presenter-titled arguments into the expanded body', () => {
  const card = tool({
    name: 'read',
    callView: { card: 'generic', title: 'Read README.md' },
    argumentsValue: { path: 'README.md', offset: 10, limit: 20 },
    resultView: { card: 'read', path: 'README.md', offset: 10, lines: [{ number: 10, text: 'x' }], totalLines: 30 },
  })
  const folded = plain(renderToolCard(card, 60, i18n, theme)).join('\n')
  assert.doesNotMatch(folded, /offset=|limit=/)
  const expanded = plain(renderToolCard(card, 60, i18n, theme, 2_000, true)).join('\n')
  assert.match(expanded, /offset: 10/)
  assert.match(expanded, /limit: 20/)
  assert.doesNotMatch(expanded, /path: README/)
})

test('indents PTC children under an expanded parent', () => {
  const child = tool({
    name: 'read',
    callId: 'sub-1',
    callView: { card: 'generic', title: 'Read a.ts' },
    argumentsValue: { path: 'a.ts' },
    resultView: { card: 'read', path: 'a.ts', offset: 1, lines: [{ number: 1, text: 'const x = 1' }], totalLines: 1 },
  })
  const parent = tool({
    name: 'run_code',
    callId: 'root',
    callView: { card: 'generic', title: 'Run code' },
    argumentsValue: {},
    resultText: 'done',
    subCalls: [child],
  })
  const folded = plain(renderToolCard(parent, 60, i18n, theme)).join('\n')
  assert.doesNotMatch(folded, /Read a\.ts/)
  assert.doesNotMatch(folded, /│/)

  const expandedRows = renderToolCard(parent, 60, i18n, theme, 2_000, true)
  const expanded = plain(expandedRows).join('\n')
  assert.match(expanded, /│ .*Read a\.ts/)
  assert.match(expanded, /const x = 1/)
  for (const row of expandedRows) assert.ok(visibleWidth(row) <= 60)
})

test('renders the PTC gutter without a card background', () => {
  const child = tool({
    name: 'read',
    callId: 'sub',
    status: 'ok',
    callView: { card: 'generic', title: 'Read a.ts' },
    resultText: 'x',
  })
  const parent = tool({
    name: 'run_code',
    callId: 'root',
    status: 'failed',
    callView: { card: 'generic', title: 'Run code' },
    resultText: 'boom',
    subCalls: [child],
  })
  const rows = renderToolCard(parent, 60, i18n, theme, 2_000, true)
  const gutterRow = rows.find((row) => stripTerminalSequences(row).includes('│'))
  assert.ok(gutterRow !== undefined)
  assert.doesNotMatch(gutterRow, /\u001b\[48;/u, 'the gutter is plain text, not a band')
  assert.match(stripTerminalSequences(gutterRow), / │ .*Read a\.ts/u)
})

test('nests the PTC gutter for deeper children', () => {
  const grandchild = tool({
    name: 'glob',
    callId: 'g',
    callView: { card: 'generic', title: 'Glob *.ts' },
    argumentsValue: { pattern: '*.ts' },
    resultText: 'a.ts',
  })
  const child = tool({
    name: 'grep',
    callId: 'c',
    callView: { card: 'generic', title: 'Grep x' },
    argumentsValue: { pattern: 'x' },
    resultText: 'hit',
    subCalls: [grandchild],
  })
  const parent = tool({
    name: 'run_code',
    callId: 'r',
    callView: { card: 'generic', title: 'Run code' },
    argumentsValue: {},
    resultText: 'ok',
    subCalls: [child],
  })
  for (const width of [80, 120]) {
    const rows = renderToolCard(parent, width, i18n, theme, 2_000, true)
    const text = plain(rows).join('\n')
    assert.match(text, /│ .*Grep x/)
    assert.match(text, /│ │ .*Glob \*\.ts/)
    for (const row of rows) assert.ok(visibleWidth(row) <= width)
  }
})

test('renders read, search and web result cards', () => {
  const read = plain(
    renderToolCard(
      tool({
        resultView: {
          card: 'read',
          path: 'src/a.ts',
          offset: 10,
          lines: [{ number: 10, text: 'const x = 1' }],
          totalLines: 20,
        },
      }),
      60,
      i18n,
      theme,
      2_000,
      true,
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
      2_000,
      true,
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
      2_000,
      true,
    ),
  ).join('\n')
  assert.match(web, /Docs/)
  assert.match(web, /https:\/\/example\.com/)
})

test('folds to the title row and expands to every output row', () => {
  const output = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n')
  const folded = plain(
    renderToolCard(
      tool({ resultView: { card: 'terminal', output }, callView: { card: 'terminal', title: 'run' } }),
      60,
      i18n,
      theme,
    ),
  ).join('\n')
  assert.equal(folded.trim().split('\n').length, 1, 'fold keeps only the title row')
  assert.match(folded, /\$ run/)
  assert.doesNotMatch(folded, /line 1\b/)
  assert.match(folded, / · ctrl\+o$/u)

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
  assert.match(expanded, /line 1\b/)
  assert.match(expanded, / · ctrl\+o$/mu)
  assert.match(expanded, /line 20/)

  // A failed card hides the reason when folded and shows it when expanded.
  const failedCard = tool({
    status: 'failed',
    error: 'boom',
    resultView: { card: 'terminal', output },
    callView: { card: 'terminal', title: 'run' },
  })
  const failed = plain(renderToolCard(failedCard, 60, i18n, theme)).join('\n')
  assert.doesNotMatch(failed, /boom/)
  const failedExpanded = plain(renderToolCard(failedCard, 60, i18n, theme, 2_000, true)).join('\n')
  assert.match(failedExpanded, /boom/)
  assert.match(failedExpanded, /line 3/)
})

test('renders status as a prefix and coloured word without a background', () => {
  const cases = [
    { status: 'ok' as const, icon: '✓', paint: theme.success },
    { status: 'failed' as const, icon: '✗', paint: theme.error },
    { status: 'rejected' as const, icon: '✗', paint: theme.error },
    { status: 'running' as const, icon: '⠋', paint: theme.muted },
    { status: 'cancelled' as const, icon: '⊘', paint: theme.muted },
  ]
  for (const item of cases) {
    const lines = renderToolCard(
      tool({ status: item.status, callView: { card: 'terminal', title: 'run' } }),
      60,
      i18n,
      theme,
    )
    assert.equal(lines.length, 1, `${item.status} folded card is one row`)
    const line = lines[0] ?? ''
    assert.doesNotMatch(line, /\u001b\[48;/u, `${item.status} must not paint a background`)
    assert.ok(line.includes(item.icon), `${item.status} uses ${item.icon}`)
    assert.ok(line.includes(item.paint(item.status === 'ok' ? 'ok' : item.status)), `${item.status} word is coloured`)
    assert.doesNotMatch(line, /[╭╮╰╯│]/u, `${item.status} card must not draw a border`)
  }
})

test('renders the provided spinner frame and a plain tree summary', () => {
  const running = renderToolCard(
    tool({ status: 'running', callView: { card: 'generic', title: 'Run tests' } }),
    60,
    i18n,
    theme,
    2_000,
    false,
    0,
    undefined,
    '⠹',
  )
  assert.match(stripTerminalSequences(running[0] ?? ''), /^ ⠹ Run tests/u)
  assert.equal(toolCardSummary(tool({ callView: { card: 'generic', title: 'Grep x' } })), 'Grep x')
  assert.equal(toolCardSummary(tool()), 'read path="README.md"')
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
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
  }
})

test('deduplicates arguments when the presenter already titles the card', () => {
  const text = plain(renderToolCard(tool({ callView: { card: 'terminal', title: 'npm test' } }), 60, i18n, theme)).join(
    '\n',
  )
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
  const lines = renderToolCard(tool({ resultText: 'one\ntwo' }), 40, i18n, plainTheme, 2_000, true)
  const text = lines.join('\n')
  assert.match(stripTerminalSequences(text), /one/)
  assert.doesNotMatch(text, /\u001b\[[0-9;]*m/)
})

test('keeps a folded card to one width-bounded title row', () => {
  for (const width of [20, 30, 40]) {
    const lines = renderToolCard(tool({ resultText: 'line 1\nline 2' }), width, i18n, theme)
    assert.equal(lines.length, 1, 'folded cards are one row')
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} at ${width}`)
  }
})

test('folds one endless output line down to the title row', () => {
  const long = 'x'.repeat(4_000)
  const lines = renderToolCard(tool({ resultText: long }), 60, i18n, theme)
  assert.equal(lines.length, 1)
  assert.equal(plain(lines).join('\n').split('x').length - 1, 0, 'folded cards carry no output')
  for (const line of lines) assert.ok(visibleWidth(line) <= 60)

  const expanded = renderToolCard(tool({ resultText: long }), 60, i18n, theme, 2_000, true)
  assert.ok(expanded.length > lines.length)
  assert.equal(expanded.join('').split('x').length - 1, 4_000)
})

test('keeps the ellipsis in the title row without a background', () => {
  const rows = renderToolCard(tool({ name: 'x'.repeat(200), status: 'ok' }), 40, i18n, theme)
  const header = rows[0] ?? ''
  assert.match(stripTerminalSequences(header), /…/)
  assert.doesNotMatch(header, /\u001b\[48;/u)
})

test('root tool card titles end with a muted ctrl+o hint while PTC children stay bare', () => {
  const card = tool({ name: 'bash', callView: { card: 'terminal', title: 'npm test' } })
  const foldedRows = renderToolCard(card, 60, i18n, theme)
  const folded = plain(foldedRows)[0] ?? ''
  assert.match(folded, / · ctrl\+o$/u)
  assert.ok(foldedRows[0]?.includes(theme.muted(' · ctrl+o')), 'the hint uses the muted tail style')

  const expandedRows = renderToolCard(card, 60, i18n, theme, 2_000, true)
  assert.match(plain(expandedRows).join('\n'), /npm test[^\n]* · ctrl\+o/u)

  const longHeader = plain(renderToolCard(tool({ name: 'x'.repeat(200), status: 'ok' }), 40, i18n, theme))[0] ?? ''
  assert.match(longHeader, /… · ctrl\+o$/u, 'a long title truncates before the hint')

  const child = tool({
    name: 'read',
    callId: 'sub-1',
    callView: { card: 'generic', title: 'Read a.ts' },
    resultText: 'x',
  })
  const parent = tool({
    name: 'run_code',
    callId: 'root',
    callView: { card: 'generic', title: 'Run code' },
    resultText: 'done',
    subCalls: [child],
  })
  const rows = plain(renderToolCard(parent, 60, i18n, theme, 2_000, true))
  const childRows = rows.filter((row) => row.includes('│'))
  assert.ok(childRows.length > 0)
  for (const row of childRows) assert.doesNotMatch(row, /ctrl\+o/u)
})

test('shows result summary rows only when expanded', () => {
  const matches = Array.from({ length: 14 }, (_, index) => ({ lineNumber: index + 1, line: `hit ${index + 1}` }))
  const search = plain(
    renderToolCard(
      tool({
        name: 'grep',
        resultView: {
          card: 'search',
          shape: 'matches',
          files: [{ path: 'src/a.ts', matches }],
          truncated: false,
          total: 42,
        },
      }),
      60,
      i18n,
      theme,
      2_000,
      true,
    ),
  ).join('\n')
  assert.match(search, /42 matches/)

  const foldedSearch = plain(
    renderToolCard(
      tool({
        name: 'grep',
        resultView: {
          card: 'search',
          shape: 'matches',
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
  assert.doesNotMatch(foldedSearch, /42 matches/)

  const output = Array.from({ length: 15 }, (_, index) => `row ${index + 1}`).join('\n')
  const terminal = plain(
    renderToolCard(tool({ resultView: { card: 'terminal', output, exitCode: 2 } }), 60, i18n, theme, 2_000, true),
  ).join('\n')
  assert.match(terminal, /exit 2/)
})

test('keeps a presenter-titled card to its title when folded', () => {
  const card = tool({
    name: 'todo_write',
    callView: { card: 'generic', title: 'Update todos' },
    argumentsValue: { todos: [{ content: 'ship P2', status: 'in_progress' }] },
  })
  const lines = plain(renderToolCard(card, 70, i18n, theme))
  const header = lines[0] ?? ''
  assert.match(header, /Update todos/)
  assert.doesNotMatch(lines.join('\n'), /todos=/)

  const expanded = plain(renderToolCard(card, 70, i18n, theme, 2_000, true)).join('\n')
  assert.match(expanded, /todos: \[/)
  assert.match(expanded, /"ship P2"/)
})

test('does not repeat arguments the presenter title already spells out', () => {
  const card = tool({
    name: 'grep',
    callView: { card: 'generic', title: 'Grep foo in /tmp (*.ts)' },
    argumentsValue: { pattern: 'foo', path: '/tmp', include: '*.ts' },
  })
  const header = plain(renderToolCard(card, 120, i18n, theme))[0] ?? ''
  assert.match(header, /Grep foo in \/tmp \(\*\.ts\)/)
  assert.doesNotMatch(header, /pattern=|path=|include=/)
  const expanded = plain(renderToolCard(card, 120, i18n, theme, 2_000, true)).join('\n')
  assert.doesNotMatch(expanded, /pattern:|path:|include:/)
})

test('never emits terminal control characters that would overflow the band', () => {
  const output = ['name\tvalue\tmore', ' carriage\rreturn', 'bell\u0007here', `${'x'.repeat(30)}\tend`].join('\n')
  for (const width of [80, 40]) {
    const lines = renderToolCard(tool({ resultText: output }), width, i18n, theme, 2_000, true)
    for (const line of lines) {
      assert.doesNotMatch(line, /[\t\r\u0007]/u, 'rendered rows must not contain tabs or control characters')
      assert.ok(visibleWidth(line) <= width)
    }
  }
})

test('renders search result lines in the weak output colour', () => {
  const rows = renderToolCard(
    tool({
      name: 'grep',
      callView: { card: 'generic', title: 'Grep x in src' },
      resultView: {
        card: 'search',
        shape: 'matches',
        truncated: false,
        total: 2,
        files: [{ path: 'src/a.ts', matches: [{ lineNumber: 12, line: 'const x = 1' }] }],
      },
    }),
    80,
    i18n,
    theme,
    2_000,
    true,
  )
  const line = rows.find((row) => stripTerminalSequences(row).includes('const x = 1'))
  assert.ok(line !== undefined)
  const muted = /^\u001b\[[0-9;]+m/u.exec(theme.muted('x'))?.[0]
  const text = /^\u001b\[[0-9;]+m/u.exec(theme.text('x'))?.[0]
  assert.ok(muted !== undefined && text !== undefined)
  const segments = line.split(muted)
  assert.ok(segments.length >= 3, 'line number and match text are both weak')
  assert.match(segments[2] ?? '', /^const x = 1/u)
  assert.ok(!line.includes(text), 'match text must not use the bright text colour')
})

test('renders read and web output in the weak output colour', () => {
  const textPrefix = /^\u001b\[[0-9;]+m/u.exec(theme.text('x'))?.[0]
  assert.ok(textPrefix !== undefined)

  const read = renderToolCard(
    tool({
      resultView: {
        card: 'read',
        path: 'src/a.ts',
        offset: 1,
        lines: [{ number: 1, text: 'const x = 1' }],
        totalLines: 1,
      },
    }),
    80,
    i18n,
    theme,
    2_000,
    true,
  )
  const readLine = read.find((row) => stripTerminalSequences(row).includes('const x = 1'))
  assert.ok(readLine !== undefined)
  assert.ok(!readLine.includes(textPrefix), 'read content must be weak')

  const web = renderToolCard(
    tool({
      name: 'web_search',
      resultView: {
        card: 'web',
        kind: 'search',
        sources: [{ title: 'Docs', url: 'https://example.com', snippet: 'snippet text' }],
        truncated: false,
      },
    }),
    80,
    i18n,
    theme,
    2_000,
    true,
  )
  const snippetLine = web.find((row) => stripTerminalSequences(row).includes('snippet text'))
  assert.ok(snippetLine !== undefined)
  assert.ok(!snippetLine.includes(textPrefix), 'web snippet must be weak')
})

test('tool card headers use bold muted titles, output stays muted, errors use error, and diff signs keep diff colours', () => {
  const card = tool({
    name: 'bash',
    status: 'failed',
    callView: { card: 'terminal', title: 'npm test', description: 'Run the tests' },
    argumentsValue: { command: 'npm test' },
    resultView: { card: 'terminal', output: 'line one\nline two', exitCode: 2 },
    error: 'command failed',
  })
  const rows = renderToolCard(card, 80, i18n, theme, 2_000, true)
  const header = rows[0] ?? ''
  assert.ok(header.includes(theme.bold(theme.muted('Run the tests'))), 'header combines bold and muted')
  assert.ok(header.includes('\u001b[1m'), 'header is bold')
  assert.ok(header.includes('\u001b[38;5;67m'), 'header uses the theme muted colour')
  assert.equal(header.includes('\u001b[38;5;153m'), false, 'header no longer uses the theme text colour')
  const output = rows.find((row) => stripTerminalSequences(row).includes('line one'))
  assert.ok(output !== undefined)
  assert.ok(output.includes(theme.muted('line one')), 'output body is muted')
  const error = rows.find((row) => stripTerminalSequences(row).includes('command failed'))
  assert.ok(error !== undefined)
  assert.ok(error.includes(theme.error('command failed')), 'error body uses the error colour')

  const diffRows = renderToolCard(
    tool({
      name: 'edit',
      callView: { card: 'generic', title: 'Edit a.ts' },
      resultView: {
        card: 'diff',
        diffs: [{ path: 'a.ts', oldText: 'const a = 1', newText: 'const a = 2' }],
      },
    }),
    80,
    i18n,
    theme,
    2_000,
    true,
  )
  const diffText = diffRows.join('\n')
  assert.ok(diffText.includes(theme.diffAdd('+ const a = 2')), 'added lines use diffAdd')
  assert.ok(diffText.includes(theme.diffDel('- const a = 1')), 'removed lines use diffDel')
})

test('diff, read and search path headers use normal text without bold', () => {
  const diffRows = renderToolCard(
    tool({
      name: 'edit',
      callView: { card: 'generic', title: 'Edit src/a.ts' },
      resultView: { card: 'diff', diffs: [{ path: 'src/a.ts', oldText: 'a', newText: 'b' }] },
    }),
    80,
    i18n,
    theme,
    2_000,
    true,
  )
  const diffPath = diffRows.find((row) => stripTerminalSequences(row).trim() === 'src/a.ts')
  assert.ok(diffPath !== undefined)
  assert.ok(diffPath.includes(theme.text('src/a.ts')), 'diff path uses normal text')
  assert.equal(diffPath.includes('\u001b[1m'), false, 'diff path is not bold')

  const readRows = renderToolCard(
    tool({
      resultView: {
        card: 'read',
        path: 'src/b.ts',
        offset: 1,
        lines: [{ number: 1, text: 'const y = 2' }],
        totalLines: 1,
      },
    }),
    80,
    i18n,
    theme,
    2_000,
    true,
  )
  const readPath = readRows.find((row) => stripTerminalSequences(row).trim() === 'src/b.ts')
  assert.ok(readPath !== undefined)
  assert.ok(readPath.includes(theme.text('src/b.ts')), 'read path uses normal text')
  assert.equal(readPath.includes('\u001b[1m'), false, 'read path is not bold')
  const readContent = readRows.find((row) => stripTerminalSequences(row).includes('const y = 2'))
  assert.ok(readContent !== undefined)
  assert.ok(readContent.includes(theme.muted('   1 const y = 2')), 'read content stays muted')

  for (const shape of ['paths', 'matches'] as const) {
    const searchRows = renderToolCard(
      tool({
        name: 'grep',
        resultView:
          shape === 'paths'
            ? { card: 'search', shape, paths: ['src/c.ts'], truncated: false, total: 1 }
            : {
                card: 'search',
                shape,
                files: [{ path: 'src/c.ts', matches: [{ lineNumber: 1, line: 'hit' }] }],
                truncated: false,
                total: 1,
              },
      }),
      80,
      i18n,
      theme,
      2_000,
      true,
    )
    const searchPath = searchRows.find((row) => stripTerminalSequences(row).trim() === 'src/c.ts')
    assert.ok(searchPath !== undefined, `search ${shape} path row exists`)
    assert.ok(searchPath.includes(theme.text('src/c.ts')), `search ${shape} path uses normal text`)
    assert.equal(searchPath.includes('\u001b[1m'), false, `search ${shape} path is not bold`)
  }
})

test('collapsed fallback arguments truncate with a single ellipsis and stay width-bounded', () => {
  const card = tool({
    name: 'grep',
    status: 'ok',
    argumentsValue: { pattern: '~'.repeat(160) },
  })
  for (const width of [80, 120]) {
    const rows = renderToolCard(card, width, i18n, theme)
    assert.equal(rows.length, 1)
    const line = plain(rows)[0] ?? ''
    assert.match(line, /…/u)
    assert.doesNotMatch(line, /\.\.\./u)
    assert.ok(visibleWidth(rows[0] ?? '') <= width)
  }
})

test('tool cards emit no ANSI when colours are disabled at 80, 120 and narrow widths', () => {
  const plainTheme = createTheme('256color', false)
  const cards = [
    tool({ name: 'bash', status: 'failed', callView: { card: 'terminal', title: 'npm test' }, error: 'boom' }),
    tool({
      name: 'grep',
      resultView: {
        card: 'search',
        shape: 'matches',
        files: [{ path: 'src/a.ts', matches: [{ lineNumber: 1, line: 'hit' }] }],
        truncated: false,
        total: 1,
      },
    }),
    tool({
      resultView: {
        card: 'read',
        path: 'src/b.ts',
        offset: 1,
        lines: [{ number: 1, text: 'const y = 2' }],
        totalLines: 1,
      },
    }),
    tool({
      name: 'edit',
      callView: { card: 'generic', title: 'Edit a.ts' },
      resultView: { card: 'diff', diffs: [{ path: 'a.ts', oldText: 'a', newText: 'b' }] },
    }),
  ]
  for (const width of [20, 80, 120]) {
    for (const card of cards) {
      const rows = renderToolCard(card, width, i18n, plainTheme, 2_000, true)
      assert.equal(rows.join('\n').includes('\u001b'), false, `no ANSI at ${width}`)
      for (const row of rows) assert.ok(visibleWidth(row) <= width, `${visibleWidth(row)} > ${width}`)
    }
  }
})

test('keeps result rows free of bold so only the call line stands out', () => {
  const cases = [
    {
      label: 'search path',
      card: tool({
        name: 'grep',
        callView: { card: 'generic', title: 'Grep x in src' },
        resultView: {
          card: 'search',
          shape: 'matches',
          truncated: false,
          total: 1,
          files: [{ path: 'src/a.ts', matches: [{ lineNumber: 1, line: 'const x = 1' }] }],
        },
      }),
      needle: 'src/a.ts',
    },
    {
      label: 'read path',
      card: tool({
        resultView: {
          card: 'read',
          path: 'src/b.ts',
          offset: 1,
          lines: [{ number: 1, text: 'const y = 2' }],
          totalLines: 1,
        },
      }),
      needle: 'src/b.ts',
    },
    {
      label: 'web source title',
      card: tool({
        name: 'web_search',
        resultView: {
          card: 'web',
          kind: 'search',
          sources: [{ title: 'Docs', url: 'https://example.com' }],
          truncated: false,
        },
      }),
      needle: 'Docs',
    },
    {
      label: 'diff path',
      card: tool({
        name: 'edit',
        callView: {
          card: 'diff',
          title: 'Edit src/other.ts',
          diffs: [{ path: 'src/other.ts', oldText: 'a', newText: 'b' }],
        },
        resultView: { card: 'diff', diffs: [{ path: 'src/c.ts', oldText: 'a', newText: 'b' }] },
      }),
      needle: 'src/c.ts',
    },
  ]
  for (const entry of cases) {
    const rows = renderToolCard(entry.card, 80, i18n, theme, 2_000, true)
    const row = rows.find((line) => stripTerminalSequences(line).includes(entry.needle))
    assert.ok(row !== undefined, `${entry.label} row missing`)
    assert.ok(!row.includes('\u001b[1m'), `${entry.label} must not be bold`)
  }
})

test('shows the whole call line when expanded instead of truncating it', () => {
  const title = `Grep ${'pattern-'.repeat(20)}in /tmp`
  const card = tool({
    name: 'grep',
    callView: { card: 'generic', title },
    argumentsValue: { pattern: 'pattern-', path: '/tmp' },
  })
  const collapsed = plain(renderToolCard(card, 40, i18n, theme)).join('\n')
  assert.match(collapsed, /…/)

  const expandedLines = renderToolCard(card, 40, i18n, theme, 2_000, true)
  for (const row of expandedLines) assert.ok(visibleWidth(row) <= 40)
  const expanded = plain(expandedLines).join('\n')
  assert.doesNotMatch(expanded, /…/)
  assert.ok(expanded.replace(/\s+/gu, '').includes(title.replace(/\s+/gu, '')))
})
