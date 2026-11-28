import { stripTerminalSequences } from '@earendil-works/pi-tui'

export interface SyntaxPalette {
  keyword: (value: string) => string
  string: (value: string) => string
  number: (value: string) => string
  comment: (value: string) => string
  type: (value: string) => string
  function: (value: string) => string
  constant: (value: string) => string
  punctuation: (value: string) => string
}

type TokenKind = keyof SyntaxPalette

type CanonicalLanguage =
  | 'typescript'
  | 'javascript'
  | 'json'
  | 'python'
  | 'go'
  | 'rust'
  | 'bash'
  | 'sql'
  | 'markdown'
  | 'yaml'
  | 'html'
  | 'css'
  | 'diff'

interface Segment {
  readonly text: string
  readonly kind?: TokenKind
}

type LineScanner = (line: string, out: Segment[]) => void

const LANGUAGE_ALIASES: Readonly<Record<string, CanonicalLanguage>> = {
  ts: 'typescript',
  tsx: 'typescript',
  typescript: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  javascript: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  py: 'python',
  python: 'python',
  python3: 'python',
  go: 'go',
  golang: 'go',
  rs: 'rust',
  rust: 'rust',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  bash: 'bash',
  sql: 'sql',
  mysql: 'sql',
  postgres: 'sql',
  postgresql: 'sql',
  sqlite: 'sql',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  css: 'css',
  diff: 'diff',
  patch: 'diff',
  udiff: 'diff',
}

function resolveLanguage(lang: string | undefined): CanonicalLanguage | undefined {
  if (lang === undefined) return undefined
  const key = lang.trim().toLowerCase()
  if (key === '') return undefined
  return LANGUAGE_ALIASES[key]
}

export function normalizeLanguage(lang: string | undefined): string | undefined {
  return resolveLanguage(lang)
}

function vocabulary(words: string): ReadonlySet<string> {
  return new Set(words.split(/\s+/u).filter((word) => word.length > 0))
}

const PUNCTUATION = new Set('(){}[]<>,.;:+-*/%=!&|^~?@#'.split(''))

const TS_KEYWORDS = vocabulary(
  'abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface is keyof let module namespace new of package private protected public readonly return satisfies set static super switch this throw try type typeof unique var while with yield',
)
const JS_KEYWORDS = vocabulary(
  'async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var while with yield',
)
const TS_TYPES = vocabulary('any bigint boolean never number object string symbol unknown void')
const JS_CONSTANTS = vocabulary('true false null undefined NaN Infinity')

const PYTHON_KEYWORDS = vocabulary(
  'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case',
)
const PYTHON_CONSTANTS = vocabulary('True False None Ellipsis NotImplemented')
const PYTHON_TYPES = vocabulary(
  'int float complex str bytes bytearray bool list dict set frozenset tuple range object type memoryview slice Exception ValueError TypeError KeyError IndexError RuntimeError',
)

const GO_KEYWORDS = vocabulary(
  'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var',
)
const GO_CONSTANTS = vocabulary('true false nil iota')
const GO_TYPES = vocabulary(
  'any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr',
)

const RUST_KEYWORDS = vocabulary(
  'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while yield',
)
const RUST_CONSTANTS = vocabulary('true false None Some Ok Err')
const RUST_TYPES = vocabulary(
  'bool char str String i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 Vec Option Result Box Rc Arc HashMap HashSet BTreeMap BTreeSet Cow',
)

const BASH_KEYWORDS = vocabulary(
  'if then else elif fi for while until do done case esac in function select time coproc',
)
const BASH_CONSTANTS = vocabulary('true false')

const SQL_KEYWORDS = vocabulary(
  'add all alter and any as asc authorization begin between by cascade case check column commit constraint create cross current database default delete desc distinct drop else end escape except exists explain fetch for foreign from full grant group having if in index inner insert intersect into is join key left like limit natural not offset on or order outer primary references right rollback schema select set table temporary then to transaction trigger union unique update using values view when where with',
)
const SQL_TYPES = vocabulary(
  'bigint bigserial bit boolean bytea char character date decimal double float int integer interval json jsonb numeric real serial smallint text time timestamp uuid varchar',
)
const SQL_CONSTANTS = vocabulary('null true false current_date current_time current_timestamp current_user')

const YAML_CONSTANTS = vocabulary('true false yes no on off null')

const CSS_CONSTANTS = vocabulary('auto none inherit initial unset revert transparent currentcolor')

interface CLikeConfig {
  readonly keywords: ReadonlySet<string>
  readonly types: ReadonlySet<string>
  readonly constants: ReadonlySet<string>
  readonly lineComments: readonly string[]
  readonly blockComments: boolean
  readonly strings: readonly string[]
  readonly multilineStrings: readonly string[]
  readonly caseInsensitive: boolean
  readonly capitalizedTypes: boolean
  readonly charLiterals: boolean
}

function createCLikeConfig(overrides: Partial<CLikeConfig> & Pick<CLikeConfig, 'keywords'>): CLikeConfig {
  return {
    types: new Set<string>(),
    constants: new Set<string>(),
    lineComments: [],
    blockComments: false,
    strings: [],
    multilineStrings: [],
    caseInsensitive: false,
    capitalizedTypes: false,
    charLiterals: false,
    ...overrides,
  }
}

const TS_CONFIG = createCLikeConfig({
  keywords: TS_KEYWORDS,
  types: TS_TYPES,
  constants: JS_CONSTANTS,
  lineComments: ['//'],
  blockComments: true,
  strings: ["'", '"'],
  multilineStrings: ['`'],
  capitalizedTypes: true,
})

const JS_CONFIG = createCLikeConfig({
  keywords: JS_KEYWORDS,
  types: TS_TYPES,
  constants: JS_CONSTANTS,
  lineComments: ['//'],
  blockComments: true,
  strings: ["'", '"'],
  multilineStrings: ['`'],
  capitalizedTypes: true,
})

const JSON_CONFIG = createCLikeConfig({
  keywords: new Set<string>(),
  constants: vocabulary('true false null'),
  strings: ['"'],
})

const GO_CONFIG = createCLikeConfig({
  keywords: GO_KEYWORDS,
  types: GO_TYPES,
  constants: GO_CONSTANTS,
  lineComments: ['//'],
  blockComments: true,
  strings: ['"', "'"],
  multilineStrings: ['`'],
  capitalizedTypes: true,
})

const RUST_CONFIG = createCLikeConfig({
  keywords: RUST_KEYWORDS,
  types: RUST_TYPES,
  constants: RUST_CONSTANTS,
  lineComments: ['//'],
  blockComments: true,
  strings: ['"'],
  capitalizedTypes: true,
  charLiterals: true,
})

const SQL_CONFIG = createCLikeConfig({
  keywords: SQL_KEYWORDS,
  types: SQL_TYPES,
  constants: SQL_CONSTANTS,
  lineComments: ['--'],
  blockComments: true,
  strings: ["'", '"'],
  caseInsensitive: true,
})

function push(out: Segment[], text: string, kind?: TokenKind): void {
  if (text.length === 0) return
  out.push(kind === undefined ? { text } : { text, kind })
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57
}

function isDigitOrUnderscore(char: string): boolean {
  return isDigitCode(char.charCodeAt(0)) || char === '_'
}

function isIdentifierStartAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  return code === 95 || code === 36 || isAsciiLetter(code) || code >= 0x80
}

function isIdentifierPartAt(text: string, index: number): boolean {
  return isIdentifierStartAt(text, index) || isDigitCode(text.charCodeAt(index))
}

function scanIdentifier(text: string, start: number): number {
  let index = start + 1
  while (index < text.length && isIdentifierPartAt(text, index)) index += 1
  return index
}

function scanNumber(text: string, start: number): number {
  let index = start
  if (text[index] === '.') {
    index += 1
    while (index < text.length && isDigitOrUnderscore(text[index])) index += 1
  } else if (
    text[index] === '0' &&
    (text[index + 1] === 'x' ||
      text[index + 1] === 'X' ||
      text[index + 1] === 'b' ||
      text[index + 1] === 'B' ||
      text[index + 1] === 'o' ||
      text[index + 1] === 'O')
  ) {
    index += 2
    while (index < text.length && /[0-9a-fA-F_]/u.test(text[index])) index += 1
  } else {
    while (index < text.length && isDigitOrUnderscore(text[index])) index += 1
    if (text[index] === '.') {
      index += 1
      while (index < text.length && isDigitOrUnderscore(text[index])) index += 1
    }
    if (text[index] === 'e' || text[index] === 'E') {
      index += 1
      if (text[index] === '+' || text[index] === '-') index += 1
      while (index < text.length && isDigitOrUnderscore(text[index])) index += 1
    }
  }
  while (index < text.length && /[A-Za-z0-9_]/u.test(text[index])) index += 1
  return index
}

function findQuoteEnd(text: string, start: number, quote: string): number {
  let index = start
  while (index < text.length) {
    if (text[index] === '\\') {
      index += 2
      continue
    }
    if (text[index] === quote) return index + 1
    index += 1
  }
  return -1
}

function findTripleQuoteEnd(text: string, start: number, quote: string): number {
  let index = start
  while (index < text.length) {
    if (text[index] === '\\') {
      index += 2
      continue
    }
    if (text.startsWith(quote, index)) return index
    index += 1
  }
  return -1
}

function followedByParen(text: string, index: number): boolean {
  let cursor = index
  while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) cursor += 1
  return text[cursor] === '('
}

function classifyIdentifier(
  word: string,
  config: CLikeConfig,
  followedByCall: boolean,
): TokenKind | undefined {
  const lookup = config.caseInsensitive ? word.toLowerCase() : word
  if (config.constants.has(lookup)) return 'constant'
  if (config.types.has(lookup)) return 'type'
  if (config.keywords.has(lookup)) return 'keyword'
  if (followedByCall) return 'function'
  if (config.capitalizedTypes && word.charCodeAt(0) >= 65 && word.charCodeAt(0) <= 90) return 'type'
  return undefined
}

function createCLikeScanner(config: CLikeConfig): LineScanner {
  let mode: 'normal' | 'block-comment' | 'multiline-string' = 'normal'
  let blockQuote = ''

  return (line, out) => {
    let index = 0
    while (index < line.length) {
      if (mode === 'block-comment') {
        const close = line.indexOf('*/', index)
        if (close === -1) {
          push(out, line.slice(index), 'comment')
          return
        }
        push(out, line.slice(index, close + 2), 'comment')
        index = close + 2
        mode = 'normal'
        continue
      }

      if (mode === 'multiline-string') {
        const close = findQuoteEnd(line, index, blockQuote)
        if (close === -1) {
          push(out, line.slice(index), 'string')
          return
        }
        push(out, line.slice(index, close), 'string')
        index = close
        mode = 'normal'
        continue
      }

      const char = line[index]

      if (config.blockComments && line.startsWith('/*', index)) {
        const close = line.indexOf('*/', index + 2)
        if (close === -1) {
          push(out, line.slice(index), 'comment')
          mode = 'block-comment'
          return
        }
        push(out, line.slice(index, close + 2), 'comment')
        index = close + 2
        continue
      }

      if (config.lineComments.some((marker) => line.startsWith(marker, index))) {
        push(out, line.slice(index), 'comment')
        return
      }

      if (config.charLiterals && char === "'") {
        const close = findQuoteEnd(line, index + 1, "'")
        if (close !== -1 && close - index <= 12) {
          push(out, line.slice(index, close), 'string')
          index = close
          continue
        }
        push(out, char, 'punctuation')
        index += 1
        continue
      }

      const multiline = config.multilineStrings.includes(char)
      if (multiline || config.strings.includes(char)) {
        const close = findQuoteEnd(line, index + 1, char)
        if (close === -1) {
          push(out, line.slice(index), 'string')
          if (multiline) {
            mode = 'multiline-string'
            blockQuote = char
          }
          return
        }
        push(out, line.slice(index, close), 'string')
        index = close
        continue
      }

      if (isDigitCode(char.charCodeAt(0)) || (char === '.' && isDigitCode(line.charCodeAt(index + 1)))) {
        const end = scanNumber(line, index)
        push(out, line.slice(index, end), 'number')
        index = end
        continue
      }

      if (isIdentifierStartAt(line, index)) {
        const end = scanIdentifier(line, index)
        const word = line.slice(index, end)
        push(out, word, classifyIdentifier(word, config, followedByParen(line, end)))
        index = end
        continue
      }

      if (PUNCTUATION.has(char)) {
        push(out, char, 'punctuation')
      } else {
        push(out, char)
      }
      index += 1
    }
  }
}

function createPythonScanner(): LineScanner {
  let mode: 'normal' | 'triple-single' | 'triple-double' = 'normal'

  return (line, out) => {
    let index = 0
    while (index < line.length) {
      if (mode !== 'normal') {
        const delimiter = mode === 'triple-single' ? "'''" : '"""'
        const close = findTripleQuoteEnd(line, index, delimiter)
        if (close === -1) {
          push(out, line.slice(index), 'string')
          return
        }
        push(out, line.slice(index, close + 3), 'string')
        index = close + 3
        mode = 'normal'
        continue
      }

      const char = line[index]

      if (char === '#') {
        push(out, line.slice(index), 'comment')
        return
      }

      if (line.startsWith("'''", index) || line.startsWith('"""', index)) {
        const delimiter = line.startsWith("'''", index) ? "'''" : '"""'
        const close = findTripleQuoteEnd(line, index + 3, delimiter)
        if (close === -1) {
          push(out, line.slice(index), 'string')
          mode = delimiter === "'''" ? 'triple-single' : 'triple-double'
          return
        }
        push(out, line.slice(index, close + 3), 'string')
        index = close + 3
        continue
      }

      if (char === "'" || char === '"') {
        const close = findQuoteEnd(line, index + 1, char)
        if (close === -1) {
          push(out, line.slice(index), 'string')
          return
        }
        push(out, line.slice(index, close), 'string')
        index = close
        continue
      }

      if (isDigitCode(char.charCodeAt(0)) || (char === '.' && isDigitCode(line.charCodeAt(index + 1)))) {
        const end = scanNumber(line, index)
        push(out, line.slice(index, end), 'number')
        index = end
        continue
      }

      if (isIdentifierStartAt(line, index)) {
        const end = scanIdentifier(line, index)
        const word = line.slice(index, end)
        let kind: TokenKind | undefined
        if (PYTHON_CONSTANTS.has(word)) kind = 'constant'
        else if (PYTHON_TYPES.has(word)) kind = 'type'
        else if (PYTHON_KEYWORDS.has(word)) kind = 'keyword'
        else if (followedByParen(line, end)) kind = 'function'
        else if (word.charCodeAt(0) >= 65 && word.charCodeAt(0) <= 90) kind = 'type'
        push(out, word, kind)
        index = end
        continue
      }

      if (PUNCTUATION.has(char)) {
        push(out, char, 'punctuation')
      } else {
        push(out, char)
      }
      index += 1
    }
  }
}

function createBashScanner(): LineScanner {
  let mode: 'normal' | 'single' | 'double' = 'normal'

  return (line, out) => {
    let index = 0
    while (index < line.length) {
      if (mode === 'single') {
        const close = line.indexOf("'", index)
        if (close === -1) {
          push(out, line.slice(index), 'string')
          return
        }
        push(out, line.slice(index, close + 1), 'string')
        index = close + 1
        mode = 'normal'
        continue
      }

      if (mode === 'double') {
        const close = findQuoteEnd(line, index, '"')
        if (close === -1) {
          push(out, line.slice(index), 'string')
          return
        }
        push(out, line.slice(index, close), 'string')
        index = close
        mode = 'normal'
        continue
      }

      const char = line[index]

      if (char === '#' && (index === 0 || /\s/u.test(line[index - 1]) || line[index - 1] === ';')) {
        push(out, line.slice(index), 'comment')
        return
      }

      if (char === "'" || char === '"') {
        const close = findQuoteEnd(line, index + 1, char)
        if (close === -1) {
          push(out, line.slice(index), 'string')
          mode = char === "'" ? 'single' : 'double'
          return
        }
        push(out, line.slice(index, close), 'string')
        index = close
        continue
      }

      if (char === '$') {
        const match = /^\$(?:\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/u.exec(line.slice(index))
        if (match !== null) {
          push(out, match[0], 'constant')
          index += match[0].length
          continue
        }
      }

      if (isDigitCode(char.charCodeAt(0))) {
        const end = scanNumber(line, index)
        push(out, line.slice(index, end), 'number')
        index = end
        continue
      }

      if (isIdentifierStartAt(line, index)) {
        const end = scanIdentifier(line, index)
        const word = line.slice(index, end)
        let kind: TokenKind | undefined
        if (BASH_CONSTANTS.has(word)) kind = 'constant'
        else if (BASH_KEYWORDS.has(word)) kind = 'keyword'
        else if (followedByParen(line, end)) kind = 'function'
        push(out, word, kind)
        index = end
        continue
      }

      if (PUNCTUATION.has(char)) {
        push(out, char, 'punctuation')
      } else {
        push(out, char)
      }
      index += 1
    }
  }
}

function createYamlScanner(): LineScanner {
  return (line, out) => {
    const trimmed = line.trimStart()
    if (/^(?:---|\.\.\.)(?:\s|$)/u.test(trimmed)) {
      const indent = line.length - trimmed.length
      push(out, line.slice(0, indent))
      push(out, trimmed, 'keyword')
      return
    }

    let index = 0
    while (index < line.length) {
      const char = line[index]

      if (char === '#' && (index === 0 || /\s/u.test(line[index - 1]))) {
        push(out, line.slice(index), 'comment')
        return
      }

      if (char === '"' || char === "'") {
        const close = findQuoteEnd(line, index + 1, char)
        if (close === -1) {
          push(out, line.slice(index), 'string')
          return
        }
        push(out, line.slice(index, close), 'string')
        index = close
        continue
      }

      if (char === '~' && (index + 1 === line.length || /\s/u.test(line[index + 1]))) {
        push(out, char, 'constant')
        index += 1
        continue
      }

      if (char === '&' || char === '*') {
        const match = /^[&*][A-Za-z0-9_-]+/u.exec(line.slice(index))
        if (match !== null) {
          push(out, match[0], 'constant')
          index += match[0].length
          continue
        }
      }

      const keyMatch = /^([A-Za-z0-9_$][A-Za-z0-9_$./-]*)([ \t]*:)(?=[ \t]|$)/u.exec(line.slice(index))
      if (keyMatch !== null && (index === 0 || /[\s-]/u.test(line[index - 1]))) {
        push(out, keyMatch[1], 'type')
        push(out, keyMatch[2], 'punctuation')
        index += keyMatch[0].length
        continue
      }

      if (isDigitCode(char.charCodeAt(0)) || (char === '-' && isDigitCode(line.charCodeAt(index + 1)))) {
        if (char === '-') {
          push(out, char, 'punctuation')
          index += 1
          continue
        }
        const end = scanNumber(line, index)
        push(out, line.slice(index, end), 'number')
        index = end
        continue
      }

      if (isIdentifierStartAt(line, index)) {
        const end = scanIdentifier(line, index)
        const word = line.slice(index, end)
        let kind: TokenKind | undefined
        if (YAML_CONSTANTS.has(word.toLowerCase())) kind = 'constant'
        push(out, word, kind)
        index = end
        continue
      }

      if (PUNCTUATION.has(char)) {
        push(out, char, 'punctuation')
      } else {
        push(out, char)
      }
      index += 1
    }
  }
}

function isTagNameChar(char: string): boolean {
  return /[A-Za-z0-9:_-]/u.test(char)
}

function scanTagName(text: string, start: number): number {
  let index = start
  while (index < text.length && isTagNameChar(text[index])) index += 1
  return index
}

function findTagEnd(line: string, start: number): number {
  let quote: string | undefined
  for (let index = start + 1; index < line.length; index += 1) {
    const char = line[index]
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '>') return index + 1
  }
  return line.length
}

function scanHtmlTag(tag: string, out: Segment[]): void {
  let index = 0
  while (index < tag.length && (tag[index] === '<' || tag[index] === '/')) {
    push(out, tag[index], 'punctuation')
    index += 1
  }

  if (index < tag.length && (tag[index] === '!' || tag[index] === '?')) {
    push(out, tag[index], 'punctuation')
    index += 1
  }

  if (index < tag.length && isTagNameChar(tag[index])) {
    const end = scanTagName(tag, index)
    push(out, tag.slice(index, end), 'keyword')
    index = end
  }

  while (index < tag.length) {
    const char = tag[index]
    if (char === '>' || char === '=') {
      push(out, char, 'punctuation')
      index += 1
      continue
    }
    if (char === '"' || char === "'") {
      const close = findQuoteEnd(tag, index + 1, char)
      if (close === -1) {
        push(out, tag.slice(index), 'string')
        return
      }
      push(out, tag.slice(index, close), 'string')
      index = close
      continue
    }
    if (/\s/u.test(char)) {
      push(out, char)
      index += 1
      continue
    }
    if (isTagNameChar(char)) {
      const end = scanTagName(tag, index)
      push(out, tag.slice(index, end), 'type')
      index = end
      continue
    }
    push(out, char, 'punctuation')
    index += 1
  }
}

function createHtmlScanner(): LineScanner {
  let inComment = false

  return (line, out) => {
    let index = 0
    while (index < line.length) {
      if (inComment) {
        const close = line.indexOf('-->', index)
        if (close === -1) {
          push(out, line.slice(index), 'comment')
          return
        }
        push(out, line.slice(index, close + 3), 'comment')
        index = close + 3
        inComment = false
        continue
      }

      if (line.startsWith('<!--', index)) {
        push(out, '<!--', 'comment')
        index += 4
        inComment = true
        continue
      }

      const char = line[index]

      if (char === '<') {
        const end = findTagEnd(line, index)
        scanHtmlTag(line.slice(index, end), out)
        index = end
        continue
      }

      if (char === '&') {
        const entity = /^&(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/u.exec(line.slice(index))
        if (entity !== null) {
          push(out, entity[0], 'constant')
          index += entity[0].length
          continue
        }
      }

      let end = index + 1
      while (end < line.length && line[end] !== '<' && line[end] !== '&') end += 1
      push(out, line.slice(index, end))
      index = end
    }
  }
}

function scanCssIdentifier(text: string, start: number): number {
  let index = start
  while (index < text.length && (isIdentifierPartAt(text, index) || text[index] === '-')) index += 1
  return index
}

function followedByCssColon(text: string, index: number): boolean {
  let cursor = index
  while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) cursor += 1
  return text[cursor] === ':' && text[cursor + 1] !== ':'
}

function createCssScanner(): LineScanner {
  let inComment = false

  return (line, out) => {
    let index = 0
    while (index < line.length) {
      if (inComment) {
        const close = line.indexOf('*/', index)
        if (close === -1) {
          push(out, line.slice(index), 'comment')
          return
        }
        push(out, line.slice(index, close + 2), 'comment')
        index = close + 2
        inComment = false
        continue
      }

      if (line.startsWith('/*', index)) {
        const close = line.indexOf('*/', index + 2)
        if (close === -1) {
          push(out, line.slice(index), 'comment')
          inComment = true
          return
        }
        push(out, line.slice(index, close + 2), 'comment')
        index = close + 2
        continue
      }

      const char = line[index]

      if (char === '"' || char === "'") {
        const close = findQuoteEnd(line, index + 1, char)
        if (close === -1) {
          push(out, line.slice(index), 'string')
          return
        }
        push(out, line.slice(index, close), 'string')
        index = close
        continue
      }

      if (char === '@') {
        const atRule = /^@[A-Za-z-]+/u.exec(line.slice(index))
        if (atRule !== null) {
          push(out, atRule[0], 'keyword')
          index += atRule[0].length
          continue
        }
      }

      if (char === '#') {
        const hex = /^#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])/u.exec(line.slice(index))
        if (hex !== null) {
          push(out, hex[0], 'constant')
          index += hex[0].length
          continue
        }
      }

      if (isDigitCode(char.charCodeAt(0)) || (char === '.' && isDigitCode(line.charCodeAt(index + 1)))) {
        let end = scanNumber(line, index)
        if (line[end] === '%') end += 1
        push(out, line.slice(index, end), 'number')
        index = end
        continue
      }

      if (isIdentifierStartAt(line, index) || (char === '-' && isIdentifierStartAt(line, index + 1))) {
        const end = scanCssIdentifier(line, index)
        const word = line.slice(index, end)
        const lookup = word.toLowerCase()
        let kind: TokenKind | undefined
        if (lookup === 'important') kind = 'keyword'
        else if (CSS_CONSTANTS.has(lookup)) kind = 'constant'
        else if (followedByParen(line, end)) kind = 'function'
        else if (followedByCssColon(line, end)) kind = 'type'
        push(out, word, kind)
        index = end
        continue
      }

      if (PUNCTUATION.has(char)) {
        push(out, char, 'punctuation')
      } else {
        push(out, char)
      }
      index += 1
    }
  }
}

function scanMarkdownInline(text: string, out: Segment[]): void {
  let index = 0
  let plainStart = 0

  const flush = (end: number): void => {
    push(out, text.slice(plainStart, end))
    plainStart = end
  }

  while (index < text.length) {
    const char = text[index]

    if (char === '`') {
      const close = text.indexOf('`', index + 1)
      if (close !== -1) {
        flush(index)
        push(out, text.slice(index, close + 1), 'string')
        index = close + 1
        plainStart = index
        continue
      }
    }

    if (char === '[') {
      const labelEnd = text.indexOf('](', index + 1)
      if (labelEnd !== -1) {
        const linkEnd = text.indexOf(')', labelEnd + 2)
        if (linkEnd !== -1) {
          flush(index)
          push(out, text.slice(index, linkEnd + 1), 'function')
          index = linkEnd + 1
          plainStart = index
          continue
        }
      }
    }

    if ((char === '*' || char === '_') && text[index + 1] === char) {
      const delimiter = char + char
      const close = text.indexOf(delimiter, index + 2)
      if (close !== -1 && close > index + 2) {
        flush(index)
        push(out, text.slice(index, close + 2), 'type')
        index = close + 2
        plainStart = index
        continue
      }
    }

    if (char === '*' || char === '_') {
      const close = text.indexOf(char, index + 1)
      if (close !== -1 && close > index + 1) {
        flush(index)
        push(out, text.slice(index, close + 1), 'type')
        index = close + 1
        plainStart = index
        continue
      }
    }

    index += 1
  }

  flush(text.length)
}

function createMarkdownScanner(): LineScanner {
  let inFence = false

  return (line, out) => {
    const fence = /^\s*(`{3,}|~{3,})/u.exec(line)
    if (fence !== null) {
      inFence = !inFence
      push(out, line, 'keyword')
      return
    }

    if (inFence) {
      push(out, line)
      return
    }

    if (/^\s{0,3}#{1,6}(?:\s|$)/u.test(line)) {
      push(out, line, 'keyword')
      return
    }

    if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/u.test(line)) {
      push(out, line, 'punctuation')
      return
    }

    const list = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)/u.exec(line)
    if (list !== null) {
      push(out, list[1])
      push(out, list[2], 'punctuation')
      push(out, list[3])
      scanMarkdownInline(line.slice(list[0].length), out)
      return
    }

    const quote = /^(\s*)(>)(\s?)/u.exec(line)
    if (quote !== null) {
      push(out, quote[1])
      push(out, quote[2], 'punctuation')
      push(out, quote[3])
      scanMarkdownInline(line.slice(quote[0].length), out)
      return
    }

    scanMarkdownInline(line, out)
  }
}

function paintDiffLine(line: string, palette: SyntaxPalette): string {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) return palette.keyword(line)
  if (line.startsWith('+')) return palette.string(line)
  if (line.startsWith('-')) return palette.comment(line)
  return line
}

function createScanner(language: CanonicalLanguage): LineScanner {
  switch (language) {
    case 'typescript':
      return createCLikeScanner(TS_CONFIG)
    case 'javascript':
      return createCLikeScanner(JS_CONFIG)
    case 'json':
      return createCLikeScanner(JSON_CONFIG)
    case 'go':
      return createCLikeScanner(GO_CONFIG)
    case 'rust':
      return createCLikeScanner(RUST_CONFIG)
    case 'sql':
      return createCLikeScanner(SQL_CONFIG)
    case 'python':
      return createPythonScanner()
    case 'bash':
      return createBashScanner()
    case 'yaml':
      return createYamlScanner()
    case 'html':
      return createHtmlScanner()
    case 'css':
      return createCssScanner()
    case 'markdown':
      return createMarkdownScanner()
    case 'diff':
      return (line, out) => push(out, line)
    default:
      return (line, out) => push(out, line)
  }
}

function paintSegments(segments: readonly Segment[], palette: SyntaxPalette): string {
  let output = ''
  for (const segment of segments) {
    output += segment.kind === undefined ? segment.text : palette[segment.kind](segment.text)
  }
  return output
}

export function highlightCode(
  code: string,
  lang: string | undefined,
  palette: SyntaxPalette,
  options: { color?: boolean } = {},
): string[] | undefined {
  if (options.color === false) return undefined
  const language = resolveLanguage(lang)
  if (language === undefined || code.length === 0) return undefined

  const cleaned = stripTerminalSequences(code)
  const lines = cleaned.split('\n')

  if (language === 'diff') {
    return lines.map((line) => {
      try {
        return paintDiffLine(line, palette)
      } catch {
        return line
      }
    })
  }

  const scan = createScanner(language)
  return lines.map((line) => {
    try {
      const segments: Segment[] = []
      scan(line, segments)
      let reconstructed = ''
      for (const segment of segments) reconstructed += segment.text
      if (reconstructed !== line) return line
      return paintSegments(segments, palette)
    } catch {
      return line
    }
  })
}
