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
  assert.match(text, /tool · bash/)
  assert.match(text, /npm test/)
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

test('collapses long successful output and keeps failed output expanded-ish', () => {
  const output = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n')
  const ok = plain(
    renderToolCard(
      tool({ resultView: { card: 'terminal', output }, callView: { card: 'terminal', title: 'run' } }),
      60,
      i18n,
      theme,
    ),
  ).join('\n')
  assert.match(ok, /line 8/)
  assert.match(ok, /… 12 more lines/)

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
  assert.match(failed, /line 19/)
  assert.match(failed, /1 more line/)
})

test('truncates a very long header instead of overflowing the card', () => {
  const lines = renderToolCard(tool({ name: 'x'.repeat(200), status: 'ok' }), 32, i18n, theme)
  for (const line of lines) assert.ok(visibleWidth(line) <= 32, `${visibleWidth(line)} > 32`)
})

test('keeps the top border styled after a coloured status', () => {
  const truecolor = createTheme('truecolor')
  const line = renderToolCard(tool({ status: 'ok' }), 60, i18n, truecolor)[0] ?? ''
  assert.match(line, /ok\u001b\[39m\u001b\[38;2;59;66;97m ─/)
})
