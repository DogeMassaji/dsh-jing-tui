import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import {
  BracketedPasteParser,
  capLines,
  isPrintableInput,
  listWindow,
  resolveRowBudget,
  resolveRowWindow,
  sanitizeExternalText,
  sanitizeModalLine,
  wrapHintLines,
} from '../src/ui/modal-primitives.js'

test('sanitizeModalLine strips hostile bytes and keeps the line printable', () => {
  const sanitized = sanitizeModalLine('\u001b[2Jline\n\ttext\u001b]0;title\u0007')
  assert.equal(sanitized.includes('\u001b[2J'), false)
  assert.equal(sanitized.includes('\n'), false)
  assert.equal(sanitized.includes('\t'), false)
  assert.equal(sanitized.includes('\u001b]0;'), false)
  assert.match(sanitized, /line/)
  assert.match(sanitized, /text/)
  assert.ok(visibleWidth(sanitized) < 40)
})

test('sanitizeExternalText cleans hostile text and redacts known secrets', () => {
  const text = sanitizeExternalText('provider\nsk-secret123\u001b[2J red')
  assert.equal(text.includes('\n'), false)
  assert.equal(text.includes('\u001b[2J'), false)
  assert.equal(text.includes('sk-secret123'), false)
  assert.match(text, /\[redacted\]/u)
})

test('bracketed paste parser keeps ordered input/paste segments across chunks', () => {
  const parser = new BracketedPasteParser()
  assert.deepEqual(parser.feed('a'), [{ kind: 'input', data: 'a' }])
  assert.deepEqual(parser.feed('\u001b[200~hel'), [])
  assert.equal(parser.pending, true)
  assert.deepEqual(parser.feed('lo'), [])
  assert.deepEqual(parser.feed(' world\u001b[201~tail'), [
    { kind: 'paste', data: 'hello world' },
    { kind: 'input', data: 'tail' },
  ])
  assert.equal(parser.pending, false)
  assert.deepEqual(parser.feed(''), [])
})

test('bracketed paste parser handles split start markers and multiple pastes', () => {
  const parser = new BracketedPasteParser()
  assert.deepEqual(parser.feed('be\u001b[20'), [{ kind: 'input', data: 'be' }])
  assert.equal(parser.pending, false)
  assert.deepEqual(parser.feed('0~still\u001b[201~tail'), [
    { kind: 'paste', data: 'still' },
    { kind: 'input', data: 'tail' },
  ])
  assert.equal(parser.pending, false)

  // An interrupted start prefix becomes input once the next chunk proves it is
  // not a piece of the marker.
  const interrupted = new BracketedPasteParser()
  assert.deepEqual(interrupted.feed('\u001b[20'), [])
  assert.deepEqual(interrupted.feed('x\u001b[200~ok\u001b[201~'), [
    { kind: 'input', data: '\u001b[20x' },
    { kind: 'paste', data: 'ok' },
  ])

  // A lone ESC is forwarded immediately so modal Escape keys never stall.
  assert.deepEqual(new BracketedPasteParser().feed('\u001b'), [{ kind: 'input', data: '\u001b' }])
  assert.deepEqual(new BracketedPasteParser().feed('\u001b['), [])

  const two = new BracketedPasteParser()
  assert.deepEqual(two.feed('\u001b[200~one\u001b[201~mid\u001b[200~two\u001b[201~'), [
    { kind: 'paste', data: 'one' },
    { kind: 'input', data: 'mid' },
    { kind: 'paste', data: 'two' },
  ])
})

test('printable input rejects controls and accepts visible text', () => {
  assert.equal(isPrintableInput(''), false)
  assert.equal(isPrintableInput('abc'), true)
  assert.equal(isPrintableInput('a b'), true)
  assert.equal(isPrintableInput('a\nb'), false)
  assert.equal(isPrintableInput('a\tb'), false)
  assert.equal(isPrintableInput('a\u001b[31mb'), false)
  assert.equal(isPrintableInput('a\u007fb'), false)
  assert.equal(isPrintableInput('a\u0085b'), false)
})

test('capLines respects the budget and marks a cut with an ellipsis', () => {
  assert.deepEqual(capLines(['a', 'b'], 0, 10), [])
  assert.deepEqual(capLines(['a', 'b'], 5, 10), ['a', 'b'])
  assert.deepEqual(capLines(['aa', 'bb', 'cc'], 2, 10), ['aa', 'bb…'])
  const ansi = '\u001b[31mred\u001b[0m'
  assert.equal(stripTerminalSequences(capLines([ansi, ansi], 1, 20, { stripAnsi: true })[0] ?? ''), 'red…')
  const narrow = capLines(['abcdefghij', 'second'], 1, 4)[0] ?? ''
  assert.ok(visibleWidth(narrow) <= 4)
  assert.match(stripTerminalSequences(narrow), /…$/u)
})

test('wrapHintLines wraps and caps guidance within the row budget', () => {
  const lines = wrapHintLines('one two three four five six seven', 6, { maxLines: 2 })
  assert.equal(lines.length, 2)
  assert.match(lines[1] ?? '', /…$/u)
  const plain = wrapHintLines('a · b · c', 4, { maxLines: 2, stripAnsi: true })
  assert.equal(plain.length, 2)
  assert.equal(
    plain.every((line) => line.includes('\u001b') === false),
    true,
  )
})

test('row window, budget and listWindow handle static, dynamic and empty cases', () => {
  assert.equal(resolveRowWindow(undefined), 8)
  assert.equal(
    resolveRowWindow(() => 3.9),
    3,
  )
  assert.equal(resolveRowWindow(0), 1)
  assert.equal(resolveRowBudget(undefined), Number.POSITIVE_INFINITY)
  assert.equal(
    resolveRowBudget(() => 10.8),
    10,
  )
  assert.equal(
    resolveRowBudget(() => 0),
    1,
  )

  assert.deepEqual(listWindow(0, 0, 5), { start: 0, end: 0 })
  assert.deepEqual(listWindow(10, 0, 4), { start: 0, end: 4 })
  assert.deepEqual(listWindow(10, 5, 4), { start: 3, end: 7 })
  assert.deepEqual(listWindow(10, 9, 4), { start: 6, end: 10 })
  assert.deepEqual(listWindow(2, 1, 8), { start: 0, end: 2 })
  assert.deepEqual(listWindow(5, 99, 3), { start: 2, end: 5 })
})

test('external text sanitization never preserves pi-tui private cursor markers', () => {
  const markers = ['\u001b_pi:c\u0007', '\u001b_pi:fc\u0007', '\u001b_pi:/fc\u0007']
  for (const marker of markers) {
    const cleaned = sanitizeExternalText(`before${marker}after`)
    assert.equal(cleaned.includes('\u001b'), false)
    assert.equal(cleaned.includes('\u0007'), false)
    assert.match(cleaned, /beforeafter/u)
  }
})
