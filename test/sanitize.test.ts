import assert from 'node:assert/strict'
import test from 'node:test'
import { visibleWidth } from '@earendil-works/pi-tui'
import { createImageLineCodec, sanitizeClipboardText, sanitizeLine } from '../src/core/text/sanitize.js'

test('expands tabs to the three cells pi-tui counts', () => {
  const line = sanitizeLine('a\tb')
  assert.equal(line, 'a   b')
  assert.equal(visibleWidth(line), visibleWidth('a\tb'))
})

test('drops carriage returns and replaces other control characters', () => {
  assert.equal(sanitizeLine('a\rb'), 'ab')
  assert.equal(sanitizeLine('a\u0007b'), 'a b')
  assert.equal(sanitizeLine('a\u0000b'), 'a b')
  assert.equal(sanitizeLine('a\u007fb'), 'a b')
})

test('keeps SGR escape sequences so coloured output survives', () => {
  const line = '\u001b[38;5;42mhi\u001b[39m'
  assert.equal(sanitizeLine(line), line)
})

test('is idempotent', () => {
  const once = sanitizeLine('a\tb\r\u0007c')
  assert.equal(sanitizeLine(once), once)
})

test('drops newlines and carriage returns so a row cannot move the cursor', () => {
  assert.equal(sanitizeLine('first\nsecond'), 'first second')
  assert.equal(sanitizeLine('first\r\nsecond'), 'first second')
  assert.equal(sanitizeLine('first\rsecond'), 'firstsecond')
})

test('strips cursor-moving escape sequences but keeps SGR styling', () => {
  assert.equal(sanitizeLine('a\u001b[2Jb'), 'ab')
  assert.equal(sanitizeLine('a\u001b[1Ab'), 'ab')
  assert.equal(sanitizeLine('a\u001b[Kb'), 'ab')
  assert.equal(sanitizeLine('a\u001b]8;;https://example.com\u0007b\u001b]8;;\u0007c'), 'abc')
  const coloured = '\u001b[31mred\u001b[39m'
  assert.equal(sanitizeLine(coloured), coloured)
})

test('sanitizes every line of a block', () => {
  assert.deepEqual(createImageLineCodec('test-nonce').sanitizeLines(['a\tb', 'c\nd', 'e\u001b[2Jf']), [
    'a   b',
    'c d',
    'ef',
  ])
})

test('sanitizeClipboardText preserves logical newlines and removes terminal control sequences', () => {
  const raw =
    'line1\u001b[2Jstill\u001b]0;title\u0007end\n\tindented\r\nthird\u009b31mred\u009b0m\u001b_pi:fc\u0007done\u0007\u0085'
  const clean = sanitizeClipboardText(raw)
  assert.equal(clean, 'line1stillend\n   indented\nthirdreddone')
  assert.equal(clean.includes('\u001b'), false)
  assert.equal(clean.includes('\u009b'), false)
  assert.equal(clean.includes('\u0007'), false)
  assert.equal(clean.includes('\u0085'), false)
  assert.equal(sanitizeClipboardText(clean), clean)
})

test('sanitizeClipboardText strips SGR styling and APC/OSC payloads from pasted input', () => {
  assert.equal(sanitizeClipboardText('\u001b[31mred\u001b[0m'), 'red')
  assert.equal(sanitizeClipboardText('a\u001b_Gpayload\u001b\\b'), 'ab')
  assert.equal(sanitizeClipboardText('a\u001b]8;;https://example.com\u0007b'), 'ab')
  assert.equal(sanitizeClipboardText('a\u0000b\u007fc'), 'abc')
  assert.equal(sanitizeClipboardText('a\tb'), 'a   b')
})
