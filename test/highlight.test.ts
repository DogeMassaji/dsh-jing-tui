import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { highlightCode, normalizeLanguage, type SyntaxPalette } from '../src/ui/highlight.js'

function ansiPalette(): SyntaxPalette {
  return {
    keyword: (value) => `\x1b[35m${value}\x1b[0m`,
    string: (value) => `\x1b[32m${value}\x1b[0m`,
    number: (value) => `\x1b[33m${value}\x1b[0m`,
    comment: (value) => `\x1b[90m${value}\x1b[0m`,
    type: (value) => `\x1b[36m${value}\x1b[0m`,
    function: (value) => `\x1b[34m${value}\x1b[0m`,
    constant: (value) => `\x1b[95m${value}\x1b[0m`,
    punctuation: (value) => `\x1b[37m${value}\x1b[0m`,
  }
}

const MARKER_PALETTE: SyntaxPalette = {
  keyword: (value) => `<k>${value}</k>`,
  string: (value) => `<s>${value}</s>`,
  number: (value) => `<n>${value}</n>`,
  comment: (value) => `<c>${value}</c>`,
  type: (value) => `<t>${value}</t>`,
  function: (value) => `<f>${value}</f>`,
  constant: (value) => `<x>${value}</x>`,
  punctuation: (value) => `<p>${value}</p>`,
}

interface Fixture {
  readonly name: string
  readonly lang: string
  readonly code: string
}

const FIXTURES: readonly Fixture[] = [
  {
    name: 'typescript',
    lang: 'ts',
    code: 'const answer: number = 42\n// note\nfunction greet(name: string): string {\n  return "hi " + name\n}',
  },
  {
    name: 'javascript',
    lang: 'js',
    code: 'const el = document.querySelector("#app")\nif (el) {\n  console.log("ready")\n}',
  },
  {
    name: 'json',
    lang: 'json',
    code: '{\n  "name": "jing",\n  "version": 1,\n  "private": true\n}',
  },
  {
    name: 'python',
    lang: 'py',
    code: '# greet\ndef greet(name: str) -> str:\n    return "hi " + name',
  },
  {
    name: 'go',
    lang: 'go',
    code: 'package main\n\nfunc main() {\n\tfmt.Println("hello")\n}',
  },
  {
    name: 'rust',
    lang: 'rust',
    code: 'fn main() {\n    let name = "jing";\n    println!("{}", name);\n}',
  },
  {
    name: 'bash',
    lang: 'sh',
    code: '#!/usr/bin/env bash\nname="jing"\nif [ -n "$name" ]; then\n  echo "hi $name" # greet\nfi',
  },
  {
    name: 'sql',
    lang: 'sql',
    code: 'SELECT id, name FROM users\nWHERE active = TRUE\nORDER BY name;',
  },
  {
    name: 'markdown',
    lang: 'md',
    code: '# Title\n\n- item\n\n[link](https://example.com)\n\n```ts\nconst x = 1\n```',
  },
  {
    name: 'yaml',
    lang: 'yml',
    code: 'name: jing\ntitle: "hello"\nenabled: true\n# note',
  },
  {
    name: 'html',
    lang: 'html',
    code: '<!DOCTYPE html>\n<html>\n  <!-- comment -->\n  <body class="page">Hi &amp; bye</body>\n</html>',
  },
  {
    name: 'css',
    lang: 'css',
    code: '/* theme */\nbody {\n  color: #ff0000;\n  content: "hi";\n  font-size: 14px;\n}',
  },
]

test('highlights every supported language without changing text or visible width', () => {
  for (const fixture of FIXTURES) {
    const lines = highlightCode(fixture.code, fixture.lang, ansiPalette())
    assert.ok(lines !== undefined, `${fixture.name}: expected highlight output`)
    const inputLines = stripTerminalSequences(fixture.code).split('\n')
    assert.equal(lines.length, inputLines.length, `${fixture.name}: line count`)

    let styled = false
    for (const [index, line] of lines.entries()) {
      const visible = stripTerminalSequences(line)
      assert.equal(visible, inputLines[index], `${fixture.name}: line ${index + 1} text`)
      assert.equal(
        visibleWidth(visible),
        visibleWidth(inputLines[index]),
        `${fixture.name}: line ${index + 1} width`,
      )
      if (line !== inputLines[index]) styled = true
    }
    assert.ok(styled, `${fixture.name}: expected at least one highlighted token`)
  }
})

test('colors keywords or strings in every fixture', () => {
  for (const fixture of FIXTURES) {
    const lines = highlightCode(fixture.code, fixture.lang, MARKER_PALETTE)
    assert.ok(lines !== undefined, `${fixture.name}: expected highlight output`)
    assert.ok(
      lines.some((line) => line.includes('<k>') || line.includes('<s>')),
      `${fixture.name}: expected a keyword or string token`,
    )
  }
})

test('normalizes known aliases and rejects unknown languages', () => {
  assert.equal(normalizeLanguage('ts'), 'typescript')
  assert.equal(normalizeLanguage(' TypeScript '), 'typescript')
  assert.equal(normalizeLanguage('jsx'), 'javascript')
  assert.equal(normalizeLanguage('sh'), 'bash')
  assert.equal(normalizeLanguage('shell'), 'bash')
  assert.equal(normalizeLanguage('zsh'), 'bash')
  assert.equal(normalizeLanguage('yml'), 'yaml')
  assert.equal(normalizeLanguage('md'), 'markdown')
  assert.equal(normalizeLanguage('py'), 'python')
  assert.equal(normalizeLanguage('patch'), 'diff')
  assert.equal(normalizeLanguage('brainfuck'), undefined)
  assert.equal(normalizeLanguage(''), undefined)
  assert.equal(normalizeLanguage(undefined), undefined)
})

test('returns undefined for unknown languages, missing languages and empty code', () => {
  const palette = ansiPalette()
  assert.equal(highlightCode('const x = 1', 'brainfuck', palette), undefined)
  assert.equal(highlightCode('const x = 1', undefined, palette), undefined)
  assert.equal(highlightCode('', 'typescript', palette), undefined)
  assert.equal(highlightCode('', 'diff', palette), undefined)
})

test('returns undefined when color is disabled', () => {
  assert.equal(highlightCode('const x = 1', 'ts', ansiPalette(), { color: false }), undefined)
  assert.equal(highlightCode('-old\n+new', 'diff', ansiPalette(), { color: false }), undefined)
  assert.ok(highlightCode('const x = 1', 'ts', ansiPalette(), { color: true }))
})

test('marks comments, types, functions and constants', () => {
  const lines = highlightCode('const answer: number = true // note\nfunction greet(name: string) {}', 'ts', MARKER_PALETTE)
  assert.ok(lines !== undefined)
  assert.ok(lines[0].includes('<k>const</k>'))
  assert.ok(lines[0].includes('<t>number</t>'))
  assert.ok(lines[0].includes('<x>true</x>'))
  assert.ok(lines[0].includes('<c>// note</c>'))
  assert.ok(lines[0].includes('<p>:</p>'))
  assert.ok(lines[1].includes('<f>greet</f>'))
})

test('keeps block comment and triple-quoted string state across lines', () => {
  const tsLines = highlightCode('/* open\ninside\nclose */ const x = 1', 'typescript', MARKER_PALETTE)
  assert.ok(tsLines !== undefined)
  assert.equal(tsLines[0], '<c>/* open</c>')
  assert.equal(tsLines[1], '<c>inside</c>')
  assert.equal(tsLines[2], '<c>close */</c> <k>const</k> x <p>=</p> <n>1</n>')

  const pyLines = highlightCode('text = """first\nsecond\nthird"""\nprint(text)', 'python', MARKER_PALETTE)
  assert.ok(pyLines !== undefined)
  assert.equal(pyLines[0], 'text <p>=</p> <s>"""first</s>')
  assert.equal(pyLines[1], '<s>second</s>')
  assert.equal(pyLines[2], '<s>third"""</s>')
  assert.equal(pyLines[3], '<f>print</f><p>(</p>text<p>)</p>')

  const htmlLines = highlightCode('<!-- open\nstill here\n--> <p class="x">hi</p>', 'html', MARKER_PALETTE)
  assert.ok(htmlLines !== undefined)
  assert.ok(htmlLines[0].includes('<c>'))
  assert.equal(htmlLines[1], '<c>still here</c>')
  assert.ok(htmlLines[2].startsWith('<c>--></c>'))
})

test('strips injected ANSI before highlighting and preserves cleaned width', () => {
  const dirty = 'const label = "\x1b[31mred\x1b[0m"\n// \x1b]8;;https://example.com\x07link\x1b]8;;\x07'
  const cleanedLines = stripTerminalSequences(dirty).split('\n')
  const lines = highlightCode(dirty, 'ts', ansiPalette())
  assert.ok(lines !== undefined)
  assert.equal(lines.length, cleanedLines.length)

  for (const [index, line] of lines.entries()) {
    assert.equal(stripTerminalSequences(line), cleanedLines[index])
    assert.equal(visibleWidth(stripTerminalSequences(line)), visibleWidth(cleanedLines[index]))
  }
  assert.ok(!lines.join('\n').includes('\x1b]8;;'))
})

test('colors diff additions and deletions while keeping their symbols', () => {
  const code = ['--- a/file.ts', '+++ b/file.ts', '@@ -1 +1 @@', '-const old = 1', '+const next = 2', ' context'].join('\n')
  const lines = highlightCode(code, 'diff', MARKER_PALETTE)
  assert.ok(lines !== undefined)
  assert.equal(lines.length, 6)
  assert.equal(lines[0], '<k>--- a/file.ts</k>')
  assert.equal(lines[1], '<k>+++ b/file.ts</k>')
  assert.equal(lines[2], '<k>@@ -1 +1 @@</k>')
  assert.equal(lines[3], '<c>-const old = 1</c>')
  assert.equal(lines[4], '<s>+const next = 2</s>')
  assert.equal(lines[5], ' context')

  const ansi = highlightCode(code, 'diff', ansiPalette())
  assert.ok(ansi !== undefined)
  assert.equal(stripTerminalSequences(ansi[3]), '-const old = 1')
  assert.equal(stripTerminalSequences(ansi[4]), '+const next = 2')
  assert.notEqual(ansi[3], ansi[4])
})

test('styles markdown headings, fences, lists, links and emphasis', () => {
  const code = '# Title\n\n- [link](https://example.com) and **bold**\n\n```ts\nconst x = 1\n```'
  const lines = highlightCode(code, 'markdown', MARKER_PALETTE)
  assert.ok(lines !== undefined)
  assert.equal(lines[0], '<k># Title</k>')
  assert.ok(lines[2].includes('<p>-</p>'))
  assert.ok(lines[2].includes('<f>[link](https://example.com)</f>'))
  assert.ok(lines[2].includes('<t>**bold**</t>'))
  assert.equal(lines[4], '<k>```ts</k>')
  assert.equal(lines[5], 'const x = 1')
  assert.equal(lines[6], '<k>```</k>')
})

test('handles very long lines without throwing or changing line count', () => {
  const longLine = `const data = "${'x'.repeat(2000)}" // tail`
  const lines = highlightCode(longLine, 'typescript', ansiPalette())
  assert.ok(lines !== undefined)
  assert.equal(lines.length, 1)
  assert.equal(stripTerminalSequences(lines[0]), longLine)
  assert.equal(visibleWidth(stripTerminalSequences(lines[0])), visibleWidth(longLine))

  const punctuation = '('.repeat(2000)
  const punctuationLines = highlightCode(punctuation, 'javascript', ansiPalette())
  assert.ok(punctuationLines !== undefined)
  assert.equal(stripTerminalSequences(punctuationLines[0]), punctuation)
})
