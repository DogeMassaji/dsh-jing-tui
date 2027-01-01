import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import type { ToolCardData } from '../src/core/transcript/types.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { renderToolCard } from '../src/ui/tool-card-view.js'
import { ptcDispatch, ptcStart, resetFixtureSeq, toolCall, toolResult } from './fixtures/events.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const NOW = 2_000

const plain = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line).trimEnd())
const normalize = (text: string): string => text.replace(/\s+/gu, ' ').trim()

/** Host English copy from PLAN.md Shared Contract 1. */
const ERROR_SUMMARIES = [
  {
    code: 'WEB_FETCH_DNS_FAILED',
    summary: "Couldn't resolve the host name. Check your network, proxy, or DNS settings.",
  },
  {
    code: 'WEB_FETCH_CONNECTION_REFUSED',
    summary: 'Connection refused. Check the address, port, or proxy.',
  },
  {
    code: 'WEB_FETCH_CONNECTION_TIMEOUT',
    summary: 'Connection timed out. Check your network or proxy, then retry.',
  },
  {
    code: 'WEB_FETCH_CERTIFICATE_INVALID',
    summary: 'Certificate verification failed. Check the system clock, proxy, or certificates.',
  },
  {
    code: 'WEB_FETCH_CONNECTION_INTERRUPTED',
    summary: 'Connection interrupted. Try again later.',
  },
  {
    code: 'WEB_FETCH_NETWORK_UNREACHABLE',
    summary: 'Network or host unreachable. Check your network connection or proxy.',
  },
  {
    code: 'WEB_FETCH_NETWORK_ERROR',
    summary: 'Network request failed. See the output for details.',
  },
] as const

const WEB_FETCH_ARGS = JSON.stringify({ url: 'https://example.invalid' })

function foldTool(
  name: string,
  args: string,
  resultText: string,
  options: { code?: string; reason?: string; isError?: boolean } = {},
): ToolCardData {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('call-1', name, args))
  state = applySessionEvent(
    state,
    toolResult('call-1', resultText, {
      isError: options.isError ?? options.code !== undefined,
      ...(options.code === undefined ? {} : { code: options.code }),
      ...(options.reason === undefined ? {} : { reason: options.reason }),
    }),
  )
  const entry = state.entries.find((item) => item.kind === 'tool')
  if (entry?.kind !== 'tool') throw new Error(`expected a folded tool card for ${name}`)
  return entry.tool
}

function foldWebFetchFailure(code: string, options: { reason?: string } = {}): ToolCardData {
  return foldTool('web_fetch', WEB_FETCH_ARGS, 'failed output', {
    isError: true,
    code,
    ...(options.reason === undefined ? {} : { reason: options.reason }),
  })
}

function hasErrorStyledSummary(header: string, summary: string): boolean {
  return header.includes(theme.error(summary)) || header.includes(theme.error(` · ${summary}`))
}

function summaryFor(code: string): string {
  const entry = ERROR_SUMMARIES.find((item) => item.code === code)
  assert.ok(entry !== undefined, `missing fixture summary for ${code}`)
  return entry.summary
}

function assertNoLocalizedSummary(card: ToolCardData, label: string): void {
  for (const width of [80, 120, 200]) {
    for (const expanded of [false, true]) {
      const text = normalize(plain(renderToolCard(card, width, i18n, theme, NOW, expanded)).join(' '))
      for (const { code, summary } of ERROR_SUMMARIES) {
        assert.equal(
          text.includes(summary),
          false,
          `${label} must not show the localized summary for ${code} at ${width} (expanded: ${expanded})`,
        )
      }
    }
  }
}

test('shows every web_fetch transport failure summary in the collapsed and expanded header', () => {
  for (const { code, summary } of ERROR_SUMMARIES) {
    for (const reason of [`raw diagnostic for ${code}`, undefined] as const) {
      const card = foldWebFetchFailure(code, reason === undefined ? {} : { reason })

      const foldedRows = renderToolCard(card, 200, i18n, theme, NOW)
      const foldedHeader = foldedRows[0] ?? ''
      const foldedText = plain(foldedRows).join('\n')
      assert.ok(
        foldedText.includes(`failed · ${summary}`),
        `${code}: collapsed header must show the summary after failed with the separator`,
      )
      assert.ok(hasErrorStyledSummary(foldedHeader, summary), `${code}: the summary must use the error colour`)

      const expandedRows = renderToolCard(card, 80, i18n, theme, NOW, true)
      const expandedText = normalize(plain(expandedRows).join(' '))
      assert.ok(expandedText.includes(summary), `${code}: expanded header at 80 columns must show the full summary`)

      if (reason === undefined) {
        assert.ok(expandedText.includes('ToolError'), `${code}: raw ToolError name remains visible`)
        assert.ok(expandedText.includes(code), `${code}: raw error code remains visible`)
      } else {
        assert.ok(expandedText.includes(reason), `${code}: raw error reason remains visible`)
      }

      for (const width of [80, 120]) {
        for (const expanded of [false, true]) {
          const rows = renderToolCard(card, width, i18n, theme, NOW, expanded)
          for (const row of rows) {
            assert.ok(visibleWidth(row) <= width, `${code}: row of ${visibleWidth(row)} exceeds ${width}`)
          }
        }
      }
    }
  }
})

test('does not render a double separator in expanded failed web_fetch headers at 80 columns', () => {
  for (const code of ['WEB_FETCH_DNS_FAILED', 'WEB_FETCH_CERTIFICATE_INVALID']) {
    const summary = summaryFor(code)
    const card = foldWebFetchFailure(code, { reason: `raw ${code}` })
    const rows = renderToolCard(card, 80, i18n, theme, NOW, true)
    const plainRows = plain(rows)
    const text = normalize(plainRows.join(' '))
    assert.equal(text.includes('· ·'), false, `${code}: expanded header must not contain a double separator`)
    assert.ok(text.includes(summary), `${code}: expanded header still shows the full summary`)
    assert.ok(text.includes('ctrl+o'), `${code}: expanded header still shows the ctrl+o toggle hint`)
    for (const row of rows) {
      assert.ok(visibleWidth(row) <= 80, `${code}: row of ${visibleWidth(row)} exceeds 80`)
    }
  }
})

test('does not show the localized summary for a non-web_fetch tool with the same error code', () => {
  const card = foldTool('read', JSON.stringify({ path: 'README.md' }), 'failed output', {
    isError: true,
    code: 'WEB_FETCH_DNS_FAILED',
    reason: 'read failed',
  })
  assert.equal(card.status, 'failed')
  assertNoLocalizedSummary(card, 'read tool')
})

test('does not show a localized summary for unknown web_fetch error codes', () => {
  for (const code of ['WEB_PROVIDER_ERROR', 'WEB_FETCH_TIMEOUT']) {
    const card = foldWebFetchFailure(code, { reason: `raw ${code}` })
    assert.equal(card.status, 'failed')
    assertNoLocalizedSummary(card, `web_fetch with ${code}`)
  }
})

test('does not leak prototype-key unknown error codes as web_fetch failure summaries', () => {
  for (const code of ['constructor', 'toString', '__proto__']) {
    const card = foldTool('web_fetch', WEB_FETCH_ARGS, 'failed output', {
      isError: true,
      code,
      reason: 'raw',
    })
    assert.equal(card.status, 'failed')
    assertNoLocalizedSummary(card, `web_fetch with ${code}`)
    for (const width of [80, 120, 200]) {
      for (const expanded of [false, true]) {
        const text = normalize(plain(renderToolCard(card, width, i18n, theme, NOW, expanded)).join(' '))
        assert.equal(
          text.includes('[native code]'),
          false,
          `web_fetch with ${code} must not leak a native function at ${width} (expanded: ${expanded})`,
        )
        assert.equal(
          text.includes('[object Object]'),
          false,
          `web_fetch with ${code} must not leak a prototype object at ${width} (expanded: ${expanded})`,
        )
      }
    }
  }
})

test('does not show a localized summary for a failed web_fetch without an error code', () => {
  const card = foldTool('web_fetch', WEB_FETCH_ARGS, 'failed output', { isError: true })
  assert.equal(card.status, 'failed')
  assertNoLocalizedSummary(card, 'web_fetch without an error code')
  const expanded = normalize(plain(renderToolCard(card, 80, i18n, theme, NOW, true)).join(' '))
  assert.ok(expanded.includes('failed output'), 'the raw result text remains visible when expanded')
})

test('does not show a failure summary for a successful web_fetch', () => {
  const card = foldTool('web_fetch', JSON.stringify({ url: 'https://example.com' }), 'page contents', {
    isError: false,
  })
  assert.equal(card.status, 'ok')
  assertNoLocalizedSummary(card, 'successful web_fetch')
})

test('renders failed web_fetch cards without ANSI when colours are disabled', () => {
  const plainTheme = createTheme('256color', false)
  for (const { code } of ERROR_SUMMARIES) {
    const card = foldWebFetchFailure(code, { reason: `raw ${code}` })
    for (const width of [80, 120]) {
      for (const expanded of [false, true]) {
        const rows = renderToolCard(card, width, i18n, plainTheme, NOW, expanded)
        const text = rows.join('\n')
        assert.equal(
          text.includes('\u001b'),
          false,
          `${code} must emit no ANSI at ${width} when colours are disabled (expanded: ${expanded})`,
        )
        for (const row of rows) {
          assert.ok(visibleWidth(row) <= width, `${code}: row of ${visibleWidth(row)} exceeds ${width}`)
        }
      }
    }
  }
})

test('shows the localized summary on a failed PTC web_fetch child and stays width-bounded', () => {
  resetFixtureSeq()
  const args = { url: 'https://example.invalid' }
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('root', 'run_code', '{}'))
  state = applySessionEvent(state, ptcStart('root', 'sub', 'web_fetch', args))
  state = applySessionEvent(
    state,
    ptcDispatch('root', 'sub', 'web_fetch', args, 'failed output', {
      isError: true,
      code: 'WEB_FETCH_DNS_FAILED',
    }),
  )
  const rootEntry = state.entries.find((item) => item.kind === 'tool')
  if (rootEntry?.kind !== 'tool') throw new Error('expected a root tool card')
  const summary = ERROR_SUMMARIES.find((item) => item.code === 'WEB_FETCH_DNS_FAILED')?.summary
  assert.ok(summary !== undefined)

  for (const width of [80, 120]) {
    const rows = renderToolCard(rootEntry.tool, width, i18n, theme, NOW, true)
    const childRows = plain(rows).filter((row) => row.includes('│'))
    assert.ok(childRows.length > 0, `child rows are rendered at ${width}`)
    const childText = normalize(childRows.join(' '))
    assert.ok(childText.includes(summary), `PTC child must show the localized summary at ${width}`)
    for (const row of rows) {
      assert.ok(visibleWidth(row) <= width, `PTC row of ${visibleWidth(row)} exceeds ${width}`)
    }
  }
})

test('does not render a double separator in an expanded PTC web_fetch child at 80 columns', () => {
  resetFixtureSeq()
  const args = { url: 'https://example.invalid' }
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('root', 'run_code', '{}'))
  state = applySessionEvent(state, ptcStart('root', 'sub', 'web_fetch', args))
  state = applySessionEvent(
    state,
    ptcDispatch('root', 'sub', 'web_fetch', args, 'failed output', {
      isError: true,
      code: 'WEB_FETCH_DNS_FAILED',
    }),
  )
  const rootEntry = state.entries.find((item) => item.kind === 'tool')
  if (rootEntry?.kind !== 'tool') throw new Error('expected a root tool card')
  const summary = summaryFor('WEB_FETCH_DNS_FAILED')
  const rows = renderToolCard(rootEntry.tool, 80, i18n, theme, NOW, true)
  const childRows = plain(rows).filter((row) => row.includes('│'))
  assert.ok(childRows.length > 0, 'child rows are rendered at 80')
  const childText = normalize(childRows.join(' '))
  assert.equal(childText.includes('· ·'), false, 'PTC child expanded header must not contain a double separator')
  assert.ok(childText.includes(summary), 'PTC child still shows the full summary at 80')
  for (const row of rows) {
    assert.ok(visibleWidth(row) <= 80, `PTC row of ${visibleWidth(row)} exceeds 80`)
  }
})
