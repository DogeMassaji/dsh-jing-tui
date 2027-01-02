import assert from 'node:assert/strict'
import test from 'node:test'
import type { LlmAttemptId } from '@deepseek-ai/dsh-llm'
import { stripTerminalSequences, type TuiMouseEvent, visibleWidth } from '@earendil-works/pi-tui'
import { applyStreamFrame, createStreamDraft } from '../src/core/transcript/stream-draft.js'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import {
  type CachedMarkdown,
  renderAssistantBlock,
  renderAssistantBlockDetailed,
  renderStepSummary,
  renderTurnDivider,
  renderTurnEntry,
  renderUserEntry,
} from '../src/ui/message-view.js'
import { createTheme } from '../src/ui/theme.js'
import { TranscriptView } from '../src/ui/transcript-view.js'
import { FakeScheduler } from './fake-scheduler.js'
import {
  assistantMessage,
  event,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const plain = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line).trimEnd())
const hasBand = (line: string): boolean => /\u001b\[48;/u.test(line)
const plainText = (line: string): string => stripTerminalSequences(line).trimEnd()
const MESSAGE_AT = new Date(2026, 11, 11, 20, 26, 1).getTime()
const NOW = new Date(2026, 11, 11, 21, 0, 0).getTime()

function stateWithMessages() {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('Read the project structure'), time: MESSAGE_AT })
  state = applySessionEvent(state, assistantMessage('Three layers:\n\n```ts\nconst x = 1\n```', 'inspect first'))
  state = applySessionEvent(state, event('session/title', { title: 'Demo' }))
  return state
}

test('renders user, assistant, thinking and markdown in order', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(stateWithMessages(), undefined)
  const lines = plain(view.render(80))
  const text = lines.join('\n')
  assert.match(text, /Read the project structure/)
  assert.match(text, /Thinking…/)
  assert.match(text, /```ts/)
  assert.match(text, /const x = 1/)
})

test('renders a YOU header for user messages and a yellow assistant badge for model output', () => {
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setState(stateWithMessages(), undefined)
  const lines = view.render(80)
  const text = plain(lines).join('\n')
  assert.match(text, /You/)
  const badge = lines.find((line) => plainText(line).trim() === 'Assistant [copy]')
  assert.ok(badge !== undefined, 'model output carries an assistant badge')
  assert.match(badge, /\u001b\[48;/, 'the assistant badge has a yellow background')
  assert.match(badge, /\u001b\[1m/, 'the assistant badge text is bold')
})

test('renders a You header and a one-column-indented user body without a bar', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('Read the project structure'), time: MESSAGE_AT })
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setState(state, undefined)
  const lines = view.render(40)
  assert.equal(lines.length, 8, 'divider + You header + blank row + one body row + four reserved trailing rows')
  assert.match(stripTerminalSequences(lines[0] ?? ''), /turn 1/u)
  assert.equal(plainText(lines[1]), '  You  20:26:01 [copy]', 'You aligns with the body text column')
  assert.equal(plainText(lines[2]), '')
  assert.equal(plainText(lines[3]), ' Read the project structure')
  assert.deepEqual(lines.slice(4), ['', '', '', ''], 'four reserved trailing blank rows after send')
  assert.doesNotMatch(lines.join('\n'), /▌/)
  assert.ok(hasBand(lines[1] ?? ''), 'the You badge keeps the theme blue')
  assert.doesNotMatch(lines[3] ?? '', /48;/, 'the body no longer paints a background band')
})

test('keeps one-column left padding on every wrapped user body row at 80 and 120 columns', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('中文 emoji 🚀 '.repeat(20)), time: MESSAGE_AT })
  for (const width of [80, 120]) {
    const view = new TranscriptView(i18n, theme, () => NOW)
    view.setState(state, undefined)
    const lines = view.render(width)
    assert.ok(lines.length > 8, 'divider, user header, wrapped body rows and four reserved trailing rows')
    assert.match(stripTerminalSequences(lines[0] ?? ''), /turn 1/u)
    assert.match(plainText(lines[1]).trim(), /^You  20:26:01 \[copy\]$/)
    assert.equal(plainText(lines[2]), '')
    assert.deepEqual(lines.slice(-4), ['', '', '', ''], 'four reserved trailing blank rows after send')
    const body = lines.slice(3, -4)
    assert.ok(body.length > 2)
    for (const line of body) {
      assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
      assert.match(plainText(line), /^ /u, 'wrap rows keep one column of left padding')
      assert.doesNotMatch(line, /▌/u)
      assert.doesNotMatch(line, /48;/, 'wrap rows have no background band')
    }
  }
})

test('empty lines in a user message carry no prefix or bar', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('first paragraph\n\nsecond paragraph'), time: MESSAGE_AT })
  const view = new TranscriptView(i18n, createTheme('256color', false), () => NOW)
  view.setState(state, undefined)
  const lines = view.render(80)
  const body = lines.slice(2).map((line) => plainText(line))
  assert.ok(
    body.some((line) => line === ''),
    'the paragraph gap is a truly empty line',
  )
  assert.ok(body.some((line) => line === ' first paragraph'))
  assert.ok(body.some((line) => line === ' second paragraph'))
  assert.doesNotMatch(lines.join('\n'), /▌/)
})

test('renders pending metadata on the You header', () => {
  const entry = {
    kind: 'user' as const,
    key: 'pending:msg-1',
    seq: -1,
    text: 'hold on a moment',
    time: MESSAGE_AT,
    pending: { mode: 'interject' as const },
  }
  for (const width of [80, 120]) {
    const lines = renderUserEntry(entry, width, theme, new Map(), NOW, undefined, i18n)
    assert.equal(plain(lines)[0]?.trim(), 'You  20:26:01 [copy] · Interjection · pending · esc undo')
    assert.ok(visibleWidth(lines[0] ?? '') <= width)
    assert.match(lines[0] ?? '', /\u001b\[48;/, 'the You badge has a background')
    assert.equal(plain(lines)[1], '')
    assert.equal(plain(lines)[2], ' hold on a moment')
  }
})

test('renders queued pending images below the You header and keeps colourless output plain', () => {
  const entry = {
    kind: 'user' as const,
    key: 'pending:msg-2',
    seq: -2,
    text: '',
    time: MESSAGE_AT,
    images: [{ attachmentId: 'img-1' as never, mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1 }],
    pending: { mode: 'queue' as const },
  }
  const noColor = createTheme('256color', false)
  const lines = renderUserEntry(entry, 80, noColor, new Map(), NOW, () => ['[image]'], i18n)
  assert.equal(plain(lines)[0]?.trim(), 'You  20:26:01 · Queued · pending · esc undo')
  assert.deepEqual(plain(lines).slice(1), ['', '[image]'])
  for (const line of lines) assert.doesNotMatch(line, /\u001b/u)
})

test('separates a pending You header from the block above with one blank row', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('answer above'))
  const pending = {
    kind: 'user' as const,
    key: 'pending:msg-3',
    seq: -3,
    text: 'hold on',
    time: MESSAGE_AT,
    pending: { mode: 'interject' as const },
  }
  state = { ...state, entries: [...state.entries, pending] }
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setState(state, undefined)
  const lines = plain(view.render(80))
  const header = lines.findIndex((line) => line.includes('Interjection'))
  assert.ok(header > 0)
  assert.equal(lines[header - 1], '')
  assert.equal(lines[header + 1], '')
  assert.equal(lines[header + 2], ' hold on')
})

test('assistant body renders with theme.text at 80 and 120 columns', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('plain answer'))
  for (const width of [80, 120]) {
    const view = new TranscriptView(i18n, theme)
    view.setState(state, undefined)
    const lines = view.render(width)
    const body = lines.find((line) => plainText(line).trim() === 'plain answer')
    assert.ok(body !== undefined, `assistant body is rendered at ${width}`)
    assert.ok(body.includes(theme.text('plain answer')), `assistant body uses theme.text at ${width}`)
    assert.ok(body.includes('\u001b[38;5;153m'), `assistant body uses the theme text colour at ${width}`)
    assert.doesNotMatch(body, /\u001b\[48;/, 'assistant body has no background band')
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
  }
})

test('assistant and thinking output add no ANSI when colours are disabled at 80 and 120 columns', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('plain answer', 'hidden reasoning'))
  const noColor = createTheme('256color', false)
  for (const width of [80, 120]) {
    const view = new TranscriptView(i18n, noColor, () => NOW)
    view.setThinkingExpanded(true)
    view.setState(state, undefined)
    const lines = view.render(width)
    const text = plain(lines).join('\n')
    assert.match(text, /Thinking…/u)
    assert.match(text, /hidden reasoning/u)
    assert.match(text, /plain answer/u)
    for (const line of lines) {
      assert.equal(line.includes('\u001b'), false, `colourless output has no ANSI escape at ${width}`)
      assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
    }
  }
})

test('the assistant body has no background band; only its badge does', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('plain answer'))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const lines = view.render(40)
  const badge = lines.find((line) => plainText(line).trim() === 'Assistant [copy]')
  assert.ok(badge !== undefined)
  for (const line of lines) {
    if (line === badge) continue
    assert.doesNotMatch(line, /\u001b\[48;/, 'only the assistant label row carries a background')
  }
})

function multiStepTurn() {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('do the work'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('step one'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, assistantMessage('step two'))
  state = applySessionEvent(state, toolCall('call-2', 'bash', '{"command":"npm run build"}'))
  state = applySessionEvent(state, toolResult('call-2', 'ok'))
  state = applySessionEvent(state, assistantMessage('step three'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  return state
}

const assistantBadgeCount = (lines: readonly string[]): number =>
  lines.filter((line) => {
    const text = plainText(line).trim()
    return text.startsWith('Assistant') && text.endsWith('[copy]')
  }).length

test('collapsed steps show one assistant badge for adjacent outputs without moving the outputs', () => {
  const state = multiStepTurn()
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const lines = view.render(100)
  const text = plain(lines).join('\n')
  assert.equal(assistantBadgeCount(lines), 1)
  assert.ok(text.indexOf('step one') < text.indexOf('step two'))
  assert.ok(text.indexOf('step two') < text.indexOf('step three'))
  assert.doesNotMatch(text, /npm test/)
  const one = plain(lines).findIndex((line) => line.trim() === 'step one')
  const two = plain(lines).findIndex((line) => line.trim() === 'step two')
  assert.equal(two, one + 2, 'the blocks stay separate with one blank row, only the extra badge is omitted')

  assert.equal(view.toggleLatestSteps(), true)
  const opened = view.render(100)
  assert.equal(assistantBadgeCount(opened), 3, 'expanding rebuilds the badges')
  assert.match(plain(opened).join('\n'), /npm test/)
  assert.equal(view.toggleLatestSteps(), true)
  assert.equal(assistantBadgeCount(view.render(100)), 1, 'collapsing restores the single badge')
})

test('expanded turn adds a bottom hide-steps row with the latest-turn hint', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(multiStepTurn(), undefined)
  assert.doesNotMatch(plain(view.render(100)).join('\n'), /▴ Hide steps/u)
  assert.equal(view.toggleLatestSteps(), true)
  const opened = plain(view.render(100)).join('\n')
  assert.match(opened, /▾ Hide steps \(2\) · ctrl\+e/u)
  assert.match(opened, /▴ Hide steps \(2\) · ctrl\+e/u)
  const bottom = opened.indexOf('▴ Hide steps')
  assert.ok(bottom > opened.indexOf('step three'))
  assert.ok(bottom < opened.indexOf('Completed in'), 'the bottom row sits above the turn footer')
  assert.equal((opened.match(/▴ Hide steps/gu) ?? []).length, 1, 'one bottom row per expanded turn')
})

test('expanded steps give every assistant output its own badge', () => {
  const state = multiStepTurn()
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('expand')
  view.setState(state, undefined)
  const lines = view.render(100)
  assert.equal(assistantBadgeCount(lines), 3)
  const text = plain(lines).join('\n')
  assert.match(text, /Assistant[^\n]*\n\n step one/)
  assert.match(text, /Assistant[^\n]*\n\n step two/)
  assert.match(text, /Assistant[^\n]*\n\n step three/)
})

test('a visible notice splits the collapsed assistant badge group', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('go'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('first'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"one"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, assistantMessage('second'))
  state = applySessionEvent(state, event('assistant/attempt', { turn: 1, step: 2, stream: [] }))
  state = applySessionEvent(state, toolCall('call-2', 'bash', '{"command":"two"}'))
  state = applySessionEvent(state, toolResult('call-2', 'ok'))
  state = applySessionEvent(state, assistantMessage('third'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const lines = view.render(100)
  assert.equal(assistantBadgeCount(lines), 2)
  const text = plain(lines).join('\n')
  assert.ok(text.indexOf('first') < text.indexOf('Assistant attempt ended'))
  assert.ok(text.indexOf('Assistant attempt ended') < text.indexOf('third'))
})

test('folds thinking into one italic weak line with a muted ctrl+t hint', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(stateWithMessages(), undefined)
  const lines = view.render(80)
  const text = plain(lines).join('\n')
  assert.match(text, /Thinking… · ctrl\+t/u)
  assert.doesNotMatch(text, /inspect first/)
  const thinkingLine = lines.find((line) => line.includes('Thinking'))
  assert.ok(thinkingLine !== undefined)
  assert.ok(thinkingLine.includes(theme.muted(' · ctrl+t')), 'the hint uses the muted tail style')
  assert.match(thinkingLine, /\u001b\[3m/, 'folded thinking is italic')
  assert.match(thinkingLine, /\u001b\[38;/, 'folded thinking uses the weak thinking colour')
  assert.doesNotMatch(thinkingLine, /\u001b\[48;/, 'folded thinking has no background')
})

test('expands thinking as a header plus italic body', () => {
  const view = new TranscriptView(i18n, theme)
  view.setState(stateWithMessages(), undefined)
  view.setThinkingExpanded(true)
  const lines = view.render(80)
  const text = plain(lines).join('\n')
  assert.match(text, /• Thinking… · ctrl\+t/u)
  assert.match(text, /inspect first/)
  const header = lines.find((line) => line.includes('Thinking'))
  assert.ok(header !== undefined)
  assert.match(header, /\u001b\[3m/, 'the thinking header stays italic')
  assert.match(header, /\u001b\[38;/, 'the thinking header uses the weak thinking colour')
  const reasoningLine = lines.find((line) => line.includes('inspect first'))
  assert.ok(reasoningLine !== undefined)
  assert.match(reasoningLine, /\u001b\[3m/, 'expanded thinking body is italic')
  assert.match(reasoningLine, /\u001b\[38;/, 'expanded thinking body uses the weak thinking colour')
  assert.doesNotMatch(reasoningLine, /\u001b\[48;/, 'expanded thinking has no background')
  assert.doesNotMatch(text, /inspect first\ninspect first/)
})

test('thinking header stays width-bounded and truncates its tail hint at narrow widths', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('answer', 'reasoning'))
  const view = new TranscriptView(i18n, theme)
  view.setThinkingExpanded(true)
  view.setState(state, undefined)
  for (const width of [12, 20, 40]) {
    const rows = view.render(width)
    for (const line of rows) assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
    const header = rows.find((line) => stripTerminalSequences(line).includes('Thinking'))
    assert.ok(header !== undefined)
    assert.ok(visibleWidth(header) <= width)
    if (width === 20) assert.match(stripTerminalSequences(header), /…/u, 'the tail truncates cleanly')
  }
})

test('separates thinking from the Assistant badge with exactly one blank line', () => {
  for (const expanded of [false, true]) {
    let state = emptyTranscriptState()
    state = applySessionEvent(state, assistantMessage('visible text', 'hidden reasoning'))
    const view = new TranscriptView(i18n, theme)
    view.setState(state, undefined)
    view.setThinkingExpanded(expanded)
    const lines = plain(view.render(60))
    const headerIndex = lines.findIndex((line) => line.includes('Thinking…'))
    assert.ok(headerIndex >= 0, `missing thinking header when expanded=${expanded}`)
    const bodyIndex = lines.indexOf(' hidden reasoning')
    if (expanded) assert.equal(bodyIndex, headerIndex + 1)
    else assert.equal(bodyIndex, -1)
    const textIndex = lines.indexOf(' visible text')
    assert.ok(textIndex > headerIndex)
    assert.equal(
      lines[textIndex - 2].trim(),
      'Assistant [copy]',
      `Assistant badge sits above the text when expanded=${expanded}`,
    )
    assert.equal(lines[textIndex - 1], '', `one blank line under the Assistant badge when expanded=${expanded}`)
    assert.equal(lines[textIndex - 3], '', `one blank line between thinking and the badge when expanded=${expanded}`)
    assert.equal(lines.filter((line) => line === '').length, 2, `two blank lines when expanded=${expanded}`)
  }
})

test('thinking stays outside the Assistant badge when steps and thinking are expanded', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('answer', 'reasoning'))
  const view = new TranscriptView(i18n, theme)
  view.setStepsView('expand')
  view.setThinkingExpanded(true)
  view.setState(state, undefined)
  const raw = view.render(80)
  const lines = plain(raw)
  const thinking = lines.findIndex((line) => line.includes('Thinking…'))
  const badge = lines.findIndex((line) => line.trim() === 'Assistant [copy]')
  const answer = lines.findIndex((line) => line.trim() === 'answer')
  assert.ok(thinking >= 0)
  assert.ok(badge > thinking, 'the Assistant badge comes after thinking')
  assert.equal(lines[badge + 1], '')
  assert.equal(answer, badge + 2)
  assert.equal(assistantBadgeCount(raw), 1)
})

test('a thinking-only assistant output never gets an Assistant badge', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('', 'reasoning only'))
  const expanded = new TranscriptView(i18n, theme)
  expanded.setStepsView('expand')
  expanded.setThinkingExpanded(true)
  expanded.setState(state, undefined)
  const expandedLines = expanded.render(80)
  assert.match(plain(expandedLines).join('\n'), /reasoning only/)
  assert.equal(assistantBadgeCount(expandedLines), 0)

  const collapsed = new TranscriptView(i18n, theme)
  collapsed.setState(state, undefined)
  assert.equal(assistantBadgeCount(collapsed.render(80)), 0)
})

test('markdown cache is bounded, cleared by reset and released on dispose', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  for (let index = 0; index < 520; index += 1) {
    state = applySessionEvent(state, userMessage(`message ${index}`))
  }
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setState(state, undefined)
  view.render(80)
  assert.ok(view.markdownCacheSize <= 512, `retained ${view.markdownCacheSize} markdown entries`)
  assert.ok(view.markdownCacheSize > 0)
  view.reset()
  assert.equal(view.markdownCacheSize, 0)
  view.setState(state, undefined)
  view.render(80)
  assert.ok(view.markdownCacheSize > 0)
  view.dispose()
  assert.equal(view.markdownCacheSize, 0)
})

test('reuses the user Markdown component until the text or width changes', () => {
  const cache = new Map<string, CachedMarkdown>()
  const entry = { kind: 'user' as const, key: 'u1', seq: 1, text: 'hello' }
  renderUserEntry(entry, 40, theme, cache, NOW)
  const first = cache.get('u:u1')?.component
  renderUserEntry(entry, 40, theme, cache, NOW)
  assert.equal(cache.get('u:u1')?.component, first)
  renderUserEntry({ ...entry, text: 'changed' }, 40, theme, cache, NOW)
  const afterText = cache.get('u:u1')?.component
  assert.notEqual(afterText, first)
  renderUserEntry({ ...entry, text: 'changed' }, 60, theme, cache, NOW)
  assert.notEqual(cache.get('u:u1')?.component, afterText)
})

test('reuses the assistant text and thinking components across renders', () => {
  const cache = new Map<string, CachedMarkdown>()
  const block = {
    key: 'a1',
    text: 'answer',
    thinking: 'reasoning',
    interrupted: false,
    width: 60,
    i18n,
    theme,
    thinkingExpanded: true,
    cache,
  }
  renderAssistantBlock(block)
  const textComponent = cache.get('a:a1')?.component
  const thinkingComponent = cache.get('t:a1')?.component
  assert.ok(textComponent !== undefined)
  assert.ok(thinkingComponent !== undefined)
  renderAssistantBlock(block)
  assert.equal(cache.get('a:a1')?.component, textComponent)
  assert.equal(cache.get('t:a1')?.component, thinkingComponent)
  assert.equal(cache.size, 2)
})

test('renders the You header and user body without ANSI when colours are disabled', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('Read the project structure'), time: MESSAGE_AT })
  const view = new TranscriptView(i18n, createTheme('256color', false), () => NOW)
  view.setState(state, undefined)
  const lines = view.render(40)
  const text = lines.join('\n')
  assert.match(stripTerminalSequences(text), /You/)
  assert.match(stripTerminalSequences(text), /20:26:01/)
  assert.ok(lines.map((line) => plainText(line)).includes(' Read the project structure'))
  assert.doesNotMatch(text, /▌/)
  assert.doesNotMatch(text, /\u001b\[[0-9;]*m/)
})

test('repaints user clocks when the local day rolls over', () => {
  let now = NOW
  let state = emptyTranscriptState()
  state = applySessionEvent(state, { ...userMessage('cross midnight'), time: MESSAGE_AT })
  const view = new TranscriptView(i18n, theme, () => now)
  view.setState(state, undefined)
  const sameDay = plain(view.render(60)).join('\n')
  assert.match(sameDay, /20:26:01/)
  assert.doesNotMatch(sameDay, /2026\/12\/11/)

  now = new Date(2026, 11, 12, 0, 0, 1).getTime()
  const nextDay = plain(view.render(60)).join('\n')
  assert.match(nextDay, /2026\/12\/11 20:26:01/)
  assert.ok(view.renderStats.renderedBlocks > 0, 'a day rollover rebuilds cached user blocks')
})

test('an interrupted assistant turn keeps its localized marker', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('partial answer', '', { interrupted: true }))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const text = plain(view.render(60)).join('\n')
  assert.match(text, /partial answer/)
  assert.match(text, /interrupted/)
})

test('renders the streaming draft at the tail', () => {
  let draft = createStreamDraft()
  draft = applyStreamFrame(draft, { type: 'start', attemptId: 'a' as LlmAttemptId, revision: 1, turn: 1, step: 1 })
  draft = applyStreamFrame(draft, {
    type: 'chunk',
    attemptId: 'a' as LlmAttemptId,
    revision: 2,
    index: 0,
    time: 1,
    chunk: { type: 'text-delta', index: 0, text: 'streaming now' },
  })
  const view = new TranscriptView(i18n, theme)
  view.setState(stateWithMessages(), draft)
  const raw = view.render(80)
  const lines = plain(raw)
  assert.match(lines.join('\n'), /streaming now/)
  assert.equal(lines.at(-1)?.trim(), 'streaming now')
  assert.equal(assistantBadgeCount(raw), 2, 'the streaming draft gets its own assistant badge')
})

test('stays width-bounded at 80 and 120 columns with wide characters', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('中文 emoji 🚀 and a very long line '.repeat(8)))
  state = applySessionEvent(state, assistantMessage('中文回答 '.repeat(30)))

  for (const width of [80, 120]) {
    const view = new TranscriptView(i18n, theme)
    view.setState(state, undefined)
    const lines = view.render(width)
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
  }
})

test('renders notices with localized keys', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, event('assistant/attempt', { turn: 1, step: 1, stream: [] }))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  assert.match(plain(view.render(80)).join('\n'), /Assistant attempt ended without a visible message/)
})

test('syntax-highlights fenced code without changing visible width', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(
    state,
    assistantMessage('```ts\nconst answer: number = 42\nfunction run() { return answer }\n```'),
  )
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const lines = view.render(80)
  const text = lines.join('\n')
  assert.match(stripTerminalSequences(text), /const answer: number = 42/)
  assert.ok(lines.some((line) => line.includes('\u001b[') && line.includes('const') && line.includes('answer')))
  for (const line of lines) assert.ok(visibleWidth(line) <= 80)
})

test('diff blocks keep + and - signs when colors are disabled', () => {
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('```diff\n- old line\n+ new line\n```'))
  const plainTheme = createTheme('256color', false)
  const view = new TranscriptView(i18n, plainTheme)
  view.setState(state, undefined)
  const text = view.render(80).join('\n')
  assert.match(stripTerminalSequences(text), /- old line/)
  assert.match(stripTerminalSequences(text), /\+ new line/)
  assert.doesNotMatch(text, /\u001b\[[0-9;]*m/)
})

test('expanding tools re-renders tool cards and collapses back', () => {
  const output = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n')
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"run"}'))
  state = applySessionEvent(state, toolResult('call-1', output, { meta: { output, exitCode: 0 } }))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)

  const folded = plain(view.render(80)).join('\n')
  assert.doesNotMatch(folded, /line 1\b/)
  assert.match(folded, /bash/)
  assert.match(folded, / · ctrl\+o$/mu)

  view.setToolsExpanded(true)
  const expanded = plain(view.render(80)).join('\n')
  assert.match(expanded, /line 1\b/)
  assert.match(expanded, /line 20/)
  assert.match(expanded, / · ctrl\+o$/mu)

  view.setToolsExpanded(false)
  assert.doesNotMatch(plain(view.render(80)).join('\n'), /line 1\b/)
})

test('reuses a tool card block while the expansion state is unchanged', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"run"}'))
  state = applySessionEvent(state, toolResult('call-1', 'done'))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  view.render(80)
  view.render(80)
  assert.equal(view.renderStats.renderedBlocks, 0)
})

test('separates a user header from the previous block with one blank row', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('answer'))
  state = applySessionEvent(state, { ...userMessage('next question'), time: MESSAGE_AT })
  const view = new TranscriptView(i18n, theme, () => NOW)
  view.setState(state, undefined)
  const lines = view.render(80)
  const textIndex = lines.findIndex((line) => plainText(line).includes('next question'))
  assert.ok(textIndex >= 3, 'user block is present')
  assert.equal(plainText(lines[textIndex] ?? ''), ' next question')
  assert.equal(plainText(lines[textIndex - 1] ?? ''), '')
  assert.match(plainText(lines[textIndex - 2] ?? ''), /You  20:26:01 \[copy\]/)
  assert.equal(plainText(lines[textIndex - 3] ?? ''), '', 'one blank row separates the header')
  assert.match(plainText(lines[textIndex - 4] ?? ''), /answer/)
  assert.doesNotMatch(lines[textIndex] ?? '', /48;/, 'the body has no background band')
})

test('separates consecutive tool cards with one blank row', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"one"}'))
  state = applySessionEvent(state, toolResult('call-1', 'done one'))
  state = applySessionEvent(state, toolCall('call-2', 'grep', '{"pattern":"two"}'))
  state = applySessionEvent(state, toolResult('call-2', 'done two'))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const lines = view.render(80)
  const first = lines.findIndex((line) => plainText(line).includes('bash command'))
  const second = lines.findIndex((line) => plainText(line).includes('grep pattern'))
  assert.ok(first >= 0 && second > first, 'both cards render')
  const between = lines.slice(first + 1, second)
  const uncolouredBlanks = between.filter((line) => plainText(line).trim() === '' && !hasBand(line))
  assert.equal(uncolouredBlanks.length, 1, `one gap row between the cards: ${JSON.stringify(between.map(plainText))}`)
})

test('separates a tool card from the assistant text after it', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"run"}'))
  state = applySessionEvent(state, toolResult('call-1', 'done'))
  state = applySessionEvent(state, assistantMessage('answer'))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const lines = view.render(80)
  const header = lines.findIndex((line) => plainText(line).includes('bash command'))
  const answer = lines.findIndex((line) => plainText(line).includes('answer'))
  const assistant = lines.findIndex((line) => plainText(line).trim() === 'Assistant [copy]')
  assert.ok(header >= 0 && assistant > header && answer > assistant)
  const betweenHeaderAndBadge = lines.slice(header + 1, assistant)
  assert.equal(betweenHeaderAndBadge.filter((line) => plainText(line).trim() === '' && !hasBand(line)).length, 1)
  assert.equal(plainText(lines[assistant + 1] ?? ''), '')
  assert.equal(answer, assistant + 2)
})

test('keeps a blank separator between blocks that are not bands', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('answer'))
  state = applySessionEvent(state, event('assistant/attempt', { turn: 1, step: 1, stream: [] }))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const lines = plain(view.render(80))
  const badge = lines.findIndex((line) => line.trim() === 'Assistant [copy]')
  const answer = lines.findIndex((line) => line.trim() === 'answer')
  const notice = lines.findIndex((line) => line.includes('Assistant attempt ended'))
  assert.ok(badge >= 0 && answer === badge + 2 && notice > answer)
  assert.equal(lines[badge + 1], '')
  assert.equal(lines.slice(answer + 1, notice).filter((line) => line === '').length, 1)
})

test('never lets a rendered row emit cursor-moving bytes', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, assistantMessage('answer'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"run"}'))
  state = applySessionEvent(state, toolResult('call-1', 'clean\u001b[2Jover\nrow two\twith tab\rrewind'))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  for (const line of view.render(60)) {
    assert.doesNotMatch(line, /[\n\r\t]/u, 'a row must stay on one terminal line')
    assert.doesNotMatch(line.replace(/\u001b\[[0-9;]*m/gu, ''), /\u001b/u, 'only SGR sequences may survive')
    if (line !== '') assert.ok(visibleWidth(line) <= 60)
  }
})

test('renders the startup banner once, before every entry', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('hello'))
  state = applySessionEvent(state, assistantMessage('answer'))
  const view = new TranscriptView(i18n, theme)
  view.setBanner({ version: '9.9.9', dshVersion: '0.2.2-rc.5' })
  view.setState(state, undefined)

  const banner = 'dsh-jing-tui v9.9.9 · DSH v0.2.2-rc.5'
  const intro = 'Terminal UI for DeepSeek Harness.'
  const count = (lines: readonly string[], text: string): number => lines.filter((line) => line.includes(text)).length

  const first = plain(view.render(80))
  assert.match(first[0] ?? '', /[▀▄█]/u, 'the wordmark shares the version row')
  assert.ok(first[0]?.includes(banner))
  assert.ok(first[1]?.includes(intro))
  assert.equal(count(first, banner), 1)

  // Re-render, entry growth and toggles must not duplicate the banner.
  view.render(80)
  const next = applySessionEvent(state, assistantMessage('follow-up'))
  view.setState(next, undefined)
  view.setThinkingExpanded(true)
  view.setThinkingExpanded(false)
  const grown = plain(view.render(80))
  assert.equal(count(grown, banner), 1)
  assert.ok(grown.findIndex((line) => line.includes('follow-up')) > 1)

  // Session switches call reset(); the banner belongs to the process, not the session.
  view.reset()
  const afterReset = plain(view.render(80))
  assert.equal(count(afterReset, banner), 1)

  // Wide to narrow rewraps in place instead of stacking a second copy.
  const narrow = plain(view.render(40))
  assert.equal(count(narrow, 'dsh-jing-tui'), 1)

  view.setBanner(undefined)
  assert.equal(count(plain(view.render(80)), 'dsh-jing-tui'), 0)
})

test('the startup banner is not part of the transcript entries or render stats', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('hello'))
  const view = new TranscriptView(i18n, theme)
  view.setBanner({ version: '9.9.9' })
  view.setState(state, undefined)
  view.render(80)
  assert.equal(state.entries.length, 1)
  assert.equal(view.renderStats.blocks, 1, 'banner must not count as a transcript block')
  assert.equal(
    state.entries.some((entry) => JSON.stringify(entry).includes('9.9.9')),
    false,
  )

  const empty = new TranscriptView(i18n, theme)
  empty.setBanner({ version: '9.9.9' })
  assert.ok(
    plain(empty.render(80))
      .find((line) => line.includes('dsh-jing-tui'))
      ?.endsWith('dsh-jing-tui v9.9.9 · DSH --'),
  )
})

test('an empty banner view keeps its banner when the first entry arrives', () => {
  resetFixtureSeq()
  const view = new TranscriptView(i18n, theme)
  view.setBanner({ version: '9.9.9' })
  const empty = plain(view.render(80))
  assert.equal(empty.length, 3)
  assert.match(empty[0] ?? '', /[▀▄█].*dsh-jing-tui v9\.9\.9 · DSH --/u)
  assert.match(empty[1] ?? '', /Terminal UI for DeepSeek Harness\./u)
  assert.match(empty[2] ?? '', /^ [▀▄█]/u)

  const next = applySessionEvent(emptyTranscriptState(), assistantMessage('first answer'))
  view.setState(next, undefined)
  const lines = plain(view.render(80))
  assert.ok(lines.find((line) => line.includes('dsh-jing-tui v9.9.9'))?.endsWith('dsh-jing-tui v9.9.9 · DSH --'))
  assert.equal(lines.filter((line) => line.includes('dsh-jing-tui v9.9.9')).length, 1)
  assert.ok(lines.findIndex((line) => line.includes('first answer')) > 1)
})

test('renders the turn footer with duration and outcome, width-bounded', () => {
  resetFixtureSeq()
  const completedAt = new Date(2026, 11, 15, 17, 42, 5).getTime()
  const now = new Date(2026, 11, 15, 18, 0, 0).getTime()
  let completed = emptyTranscriptState()
  completed = applySessionEvent(completed, userMessage('ship it'))
  completed = applySessionEvent(completed, turnStart(completedAt - 35_000))
  completed = applySessionEvent(completed, turnEnd('completed', completedAt))
  const view = new TranscriptView(i18n, theme, () => now)
  view.setState(completed, undefined)
  const text = plain(view.render(80)).join('\n')
  assert.match(text, /Completed in 35s/)
  assert.doesNotMatch(text, /Completed in 35s · 17:42:05/, 'the completion clock moved to the Assistant label')
  for (const width of [20, 80, 120]) {
    for (const line of view.render(width)) assert.ok(visibleWidth(line) <= width)
  }

  let stopped = emptyTranscriptState()
  stopped = applySessionEvent(stopped, turnStart(1_000))
  stopped = applySessionEvent(stopped, turnEnd('aborted', 2_000))
  view.setState(stopped, undefined)
  const stoppedText = plain(view.render(80)).join('\n')
  assert.match(stoppedText, /Stopped/)
  assert.doesNotMatch(stoppedText, /Stopped ·/)

  let failed = emptyTranscriptState()
  failed = applySessionEvent(failed, turnStart(1_000))
  failed = applySessionEvent(failed, turnEnd('error', 2_000))
  view.setState(failed, undefined)
  const failedText = plain(view.render(80)).join('\n')
  assert.match(failedText, /Failed/)
  assert.match(failedText, /Turn failed: boom/)
  assert.doesNotMatch(failedText, /Failed ·/)
})

test('turn footer without a start renders only the outcome and degrades under no colour', () => {
  resetFixtureSeq()
  const completedAt = new Date(2026, 11, 15, 17, 42, 5).getTime()
  const now = new Date(2026, 11, 15, 18, 0, 0).getTime()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnEnd('completed', completedAt))
  const view = new TranscriptView(i18n, theme, () => now)
  view.setState(state, undefined)
  const rows = view.render(80)
  assert.equal(rows.length, 2)
  assert.match(stripTerminalSequences(rows[0] ?? ''), /turn 1/u)
  assert.equal(plain(rows)[1]?.trim(), 'Completed')
  const muted = /^\u001b\[[0-9;]+m/u.exec(theme.muted('x'))?.[0]
  assert.ok(muted !== undefined)
  assert.ok((rows[1] ?? '').includes(muted), 'footer is muted')

  const plainTheme = createTheme('256color', false)
  const plainView = new TranscriptView(i18n, plainTheme, () => now)
  plainView.setState(state, undefined)
  const plainRows = plainView.render(80)
  assert.equal(plainRows.length, 2)
  assert.match(stripTerminalSequences(plainRows[0] ?? ''), /turn 1/u)
  assert.equal(plain(plainRows)[1]?.trim(), 'Completed')
  assert.doesNotMatch(plainRows.join('\n'), /\u001b\[/)

  let stopped = emptyTranscriptState()
  stopped = applySessionEvent(stopped, turnStart(1_000))
  stopped = applySessionEvent(stopped, turnEnd('interrupted', 2_000))
  view.setState(stopped, undefined)
  assert.match(plain(view.render(80)).join('\n'), /Stopped/)
})

test('Completed footer renders duration only without a clock', () => {
  const base = {
    kind: 'turn' as const,
    key: 'turn:1',
    seq: 1,
    outcome: 'completed' as const,
    durationMs: 5_000,
  }
  assert.equal(plain(renderTurnEntry(base, 80, i18n, theme))[0]?.trim(), 'Completed in 5.0s')
  assert.equal(
    plain(renderTurnEntry({ ...base, endedAt: Number.NaN }, 80, i18n, theme))[0]?.trim(),
    'Completed in 5.0s',
  )
  assert.equal(
    plain(
      renderTurnEntry({ ...base, endedAt: new Date(2026, 11, 15, 17, 42, 5).getTime() }, 80, i18n, theme),
    )[0]?.trim(),
    'Completed in 5.0s',
  )
  assert.equal(plain(renderTurnEntry({ ...base, durationMs: undefined }, 80, i18n, theme))[0]?.trim(), 'Completed')
  const stopped = { ...base, endedAt: new Date(2026, 11, 15, 17, 42, 5).getTime(), outcome: 'stopped' as const }
  assert.equal(plain(renderTurnEntry(stopped, 80, i18n, theme))[0]?.trim(), 'Stopped')
})

test('assistant label shows the completed-turn clock before [copy]', () => {
  resetFixtureSeq()
  const completedAt = new Date(2026, 11, 15, 17, 42, 5).getTime()
  const now = new Date(2026, 11, 15, 18, 0, 0).getTime()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('question'))
  state = applySessionEvent(state, turnStart(completedAt - 5_000))
  state = applySessionEvent(state, assistantMessage('answer'))
  state = applySessionEvent(state, turnEnd('completed', completedAt))
  const view = new TranscriptView(i18n, theme, () => now)
  view.setState(state, undefined)
  const lines = view.render(80)
  const plainLines = plain(lines)
  const label = plainLines.find((line) => line.includes('Assistant'))
  assert.ok(label !== undefined)
  assert.equal(label.trim(), 'Assistant  17:42:05 [copy]')
  const rawLabel = lines.find((line) => plainText(line).includes('Assistant')) ?? ''
  const muted = /^\u001b\[[0-9;]+m/u.exec(theme.muted('x'))?.[0]
  assert.ok(muted !== undefined)
  assert.ok(rawLabel.includes(muted), 'the assistant clock is muted like the You clock')
  assert.equal(plainLines.at(-1)?.trim(), 'Completed in 5.0s')
})

test('assistant label has no clock before the turn completes or when the turn is not completed', () => {
  resetFixtureSeq()
  let running = emptyTranscriptState()
  running = applySessionEvent(running, turnStart(1_000))
  running = applySessionEvent(running, assistantMessage('streaming answer'))
  const view = new TranscriptView(i18n, theme, () => new Date(2026, 11, 15, 18, 0, 0).getTime())
  view.setState(running, undefined)
  const runningLabel = plain(view.render(80)).find((line) => line.trim().startsWith('Assistant'))
  assert.equal(runningLabel?.trim(), 'Assistant [copy]')

  let stopped = emptyTranscriptState()
  stopped = applySessionEvent(stopped, turnStart(1_000))
  stopped = applySessionEvent(stopped, assistantMessage('partial'))
  stopped = applySessionEvent(stopped, turnEnd('aborted', 2_000))
  view.setState(stopped, undefined)
  const stoppedText = plain(view.render(80)).join('\n')
  assert.match(stoppedText, /Assistant \[copy\]/)
  assert.doesNotMatch(stoppedText, /Assistant\s+\d{2}:\d{2}:\d{2}/)
  assert.match(stoppedText, /Stopped/)
})

test('completed-turn assistant clocks repaint cross-day when the local day rolls over', () => {
  resetFixtureSeq()
  const endedAt = new Date(2026, 11, 15, 23, 59, 50).getTime()
  const sameDayNow = new Date(2026, 11, 15, 23, 59, 55).getTime()
  const nextDayNow = new Date(2026, 11, 16, 0, 0, 5).getTime()
  let now = sameDayNow
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(endedAt - 5_000))
  state = applySessionEvent(state, assistantMessage('answer'))
  state = applySessionEvent(state, turnEnd('completed', endedAt))
  const view = new TranscriptView(i18n, theme, () => now)
  view.setState(state, undefined)
  assert.match(plain(view.render(80)).join('\n'), /Assistant +23:59:50 \[copy\]/)
  now = nextDayNow
  const next = plain(view.render(80)).join('\n')
  assert.match(next, /Assistant +2026\/12\/15 23:59:50 \[copy\]/)
  assert.doesNotMatch(next, /Completed in 5.0s ·/)
  assert.ok(view.renderStats.renderedBlocks > 0, 'day rollover rebuilds cached assistant blocks')
})

test('the last visible Assistant label of a multi-step turn owns the completion clock', () => {
  resetFixtureSeq()
  const completedAt = new Date(2026, 11, 15, 17, 42, 5).getTime()
  const now = new Date(2026, 11, 15, 18, 0, 0).getTime()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(completedAt - 5_000))
  state = applySessionEvent(state, assistantMessage('first'))
  state = applySessionEvent(state, toolCall('call-1', 'bash', '{"command":"true"}'))
  state = applySessionEvent(state, toolResult('call-1', 'ok'))
  state = applySessionEvent(state, assistantMessage('second'))
  state = applySessionEvent(state, turnEnd('completed', completedAt))

  const collapsed = new TranscriptView(i18n, theme, () => now)
  collapsed.setState(state, undefined)
  const collapsedLines = plain(collapsed.render(80))
  const collapsedLabels = collapsedLines.filter((line) => line.trim().startsWith('Assistant'))
  assert.equal(collapsedLabels.length, 1)
  assert.equal(collapsedLabels[0]?.trim(), 'Assistant  17:42:05 [copy]', 'the shared label carries the clock')

  const expanded = new TranscriptView(i18n, theme, () => now)
  expanded.setStepsView('expand')
  expanded.setState(state, undefined)
  const expandedLabels = plain(expanded.render(80)).filter((line) => line.trim().startsWith('Assistant'))
  assert.equal(expandedLabels.length, 2)
  assert.equal(expandedLabels[0]?.trim(), 'Assistant [copy]')
  assert.equal(expandedLabels[1]?.trim(), 'Assistant  17:42:05 [copy]')
})

test('a completed turn updates an already rendered Assistant label', () => {
  resetFixtureSeq()
  const endedAt = new Date(2026, 11, 15, 17, 42, 5).getTime()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(endedAt - 1_000))
  state = applySessionEvent(state, assistantMessage('answer'))
  const view = new TranscriptView(i18n, theme, () => endedAt)
  view.setState(state, undefined)
  assert.match(plain(view.render(80)).join('\n'), /Assistant \[copy\]/)
  const completed = applySessionEvent(state, turnEnd('completed', endedAt))
  view.setState(completed, undefined)
  assert.match(plain(view.render(80)).join('\n'), /Assistant +17:42:05 \[copy\]/)
})

test('renders a centered turn divider with the turn number', () => {
  const line = renderTurnDivider(3, 40, i18n, theme)
  assert.equal(line.length, 1)
  assert.equal(visibleWidth(line[0] ?? ''), 40)
  assert.match(stripTerminalSequences(line[0] ?? ''), /turn 3/u)
  assert.match(line[0] ?? '', /\u001b\[38;/, 'the rule uses the border colour')
  assert.ok((stripTerminalSequences(line[0] ?? '').indexOf('turn 3') ?? 0) > 5)
})

test('a settled turn without user input still renders its collapsed step summary', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, assistantMessage('', 'hidden reasoning'))
  state = applySessionEvent(state, toolCall('call-nu', 'bash', '{"command":"npm test"}'))
  state = applySessionEvent(state, toolResult('call-nu', 'hidden output'))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  const view = new TranscriptView(i18n, theme)
  view.setThinkingExpanded(true)
  view.setToolsExpanded(true)
  view.setState(state, undefined)

  const collapsed = plain(view.render(80)).join('\n')
  assert.match(collapsed, /Show steps \(2\) · ctrl\+e/u)
  assert.doesNotMatch(collapsed, /hidden reasoning|hidden output|npm test/u)
  assert.ok(collapsed.indexOf('Show steps') < collapsed.indexOf('done'), 'summary sits before the answer')

  assert.equal(view.toggleLatestSteps(), true)
  const expanded = plain(view.render(80)).join('\n')
  assert.match(expanded, /▾ Hide steps \(2\) · ctrl\+e/u)
  assert.match(expanded, /hidden reasoning/u)
  assert.match(expanded, /▴ Hide steps \(2\) · ctrl\+e/u)
})

test('a no-user turn whose first entry is a hidden tool still renders its summary row', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-first', 'bash', '{"command":"echo first"}'))
  state = applySessionEvent(state, toolResult('call-first', 'first output'))
  state = applySessionEvent(state, assistantMessage('done'))
  state = applySessionEvent(state, turnEnd('completed', 3_000))
  const view = new TranscriptView(i18n, theme)
  view.setState(state, undefined)
  const text = plain(view.render(80)).join('\n')
  assert.match(text, /Show steps \(1\) · ctrl\+e/u)
  assert.doesNotMatch(text, /first output/u)
  assert.ok(text.indexOf('Show steps') < text.indexOf('done'))
})

test('renders collapsed and expanded step summaries with the latest-turn hint', () => {
  const collapsed = stripTerminalSequences(
    renderStepSummary({ count: 3, expanded: false, hint: true, width: 80, i18n, theme })[0] ?? '',
  )
  assert.match(collapsed, /▸ Show steps \(3\) · ctrl\+e/u)
  const expanded = stripTerminalSequences(
    renderStepSummary({ count: 2, expanded: true, hint: false, width: 80, i18n, theme })[0] ?? '',
  )
  assert.match(expanded, /▾ Hide steps \(2\)/u)
  assert.doesNotMatch(expanded, /ctrl\+e/u)

  const bottom = stripTerminalSequences(
    renderStepSummary({ count: 2, expanded: true, hint: true, width: 80, i18n, theme, position: 'bottom' })[0] ?? '',
  )
  assert.equal(bottom, ' ▴ Hide steps (2) · ctrl+e')
  const bottomNoHint = stripTerminalSequences(
    renderStepSummary({ count: 2, expanded: true, hint: false, width: 80, i18n, theme, position: 'bottom' })[0] ?? '',
  )
  assert.equal(bottomNoHint, ' ▴ Hide steps (2)')
})

test('assistant detailed render exposes thinking and text offsets', () => {
  const rendered = renderAssistantBlockDetailed({
    key: 'a-offsets',
    text: 'answer',
    thinking: 'reason',
    interrupted: false,
    width: 60,
    i18n,
    theme,
    thinkingExpanded: true,
    cache: new Map<string, CachedMarkdown>(),
  })
  assert.match(plain([rendered.lines[rendered.thinkingOffset ?? -1] ?? '']).join(''), /Thinking…/u)
  assert.equal(plain([rendered.lines[rendered.textOffset ?? -1] ?? '']).join(''), ' answer')
  const hidden = renderAssistantBlockDetailed({
    key: 'a-hidden',
    text: 'answer only',
    thinking: 'reason',
    interrupted: false,
    width: 60,
    i18n,
    theme,
    thinkingExpanded: false,
    showThinking: false,
    cache: new Map<string, CachedMarkdown>(),
  })
  assert.equal(hidden.thinkingOffset, undefined)
  assert.match(plain([hidden.lines[hidden.textOffset ?? -1] ?? '']).join(''), /answer only/u)
})

test('hover clear uses the injected scheduler and dispose cancels it', () => {
  const scheduler = new FakeScheduler(1_000)
  let repaints = 0
  const view = new TranscriptView(i18n, theme, Date.now, undefined, undefined, {
    copyButtonMode: 'hover',
    copyHoverKeepMs: 2_000,
    onHoverChange: () => {
      repaints += 1
    },
    scheduler,
  })
  const hover = (x: number, y: number): TuiMouseEvent => ({
    type: 'move',
    button: 'none',
    x,
    y,
    screenX: x,
    screenY: y,
    width: 100,
    height: 40,
    shift: false,
    alt: false,
    ctrl: false,
  })
  view.setState(stateWithMessages(), undefined)
  let lines = view.render(100)
  const bodyRow = lines.findIndex((line) => plainText(line).includes('Read the project structure'))
  assert.ok(bodyRow >= 0)
  assert.deepEqual(view.handleMouse(hover(2, bodyRow)), { handled: true, render: true })
  view.render(100)
  assert.deepEqual(view.handleMouse(hover(2, 0)), { handled: true, render: false })
  assert.deepEqual(scheduler.delays, [2_000])
  assert.equal(scheduler.activeCount, 1)

  scheduler.advance(1_000)
  assert.equal(repaints, 0)
  scheduler.advance(1_000)
  assert.equal(repaints, 1)
  assert.equal(scheduler.activeCount, 0)
  lines = view.render(100)
  assert.doesNotMatch(plain(lines).join('\n'), /\[copy\]/u)

  // A pending linger is cancelled by dispose instead of firing after teardown.
  assert.deepEqual(view.handleMouse(hover(2, bodyRow)), { handled: true, render: true })
  view.render(100)
  view.handleMouse(hover(2, 0))
  assert.equal(scheduler.activeCount, 1)
  view.dispose()
  assert.equal(scheduler.activeCount, 0)
  scheduler.advance(5_000)
  assert.equal(repaints, 1)
})

test('spinner frames re-render only the running tool and reuse the settled tail', () => {
  resetFixtureSeq()
  let state = emptyTranscriptState()
  state = applySessionEvent(state, userMessage('start a long tool'))
  state = applySessionEvent(state, turnStart(1_000))
  state = applySessionEvent(state, toolCall('call-early', 'bash', '{"command":"sleep 10"}'))
  for (let index = 0; index < 300; index += 1) {
    state = applySessionEvent(state, userMessage(`later message ${index}`))
  }
  assert.equal(state.runningToolCount, 1)

  const turnIndex = new Map(state.turnIndexByKey)
  let lookups = 0
  const originalGet = turnIndex.get.bind(turnIndex)
  turnIndex.get = ((key: string) => {
    lookups += 1
    return originalGet(key)
  }) as typeof turnIndex.get
  state = { ...state, turnIndexByKey: turnIndex }

  let now = 0
  const view = new TranscriptView(i18n, theme, () => now)
  view.setState(state, undefined)
  const first = view.render(100)
  assert.equal(view.renderStats.blocks, state.entries.length)
  assert.ok(plain(first).some((line) => line.includes('⠋')))

  lookups = 0
  now += 80
  const second = view.render(100)
  assert.equal(view.renderStats.renderedBlocks, 1, 'only the animated running tool renders fresh')
  assert.equal(view.renderStats.reusedBlocks, state.entries.length - 1)
  assert.ok(lookups <= 2, `animation frame looked up ${lookups} turn entries`)
  assert.ok(plain(second).some((line) => line.includes('⠙')))
  assert.equal(second.length, first.length)
  const tailStart = second.length - 60
  assert.deepEqual(second.slice(tailStart), first.slice(tailStart), 'settled tail lines are reused')
})
