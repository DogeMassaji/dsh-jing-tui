import {
  getTerminalColorMode,
  parseColor,
  styleText,
  type Color,
  type EditorTheme,
  type MarkdownTheme,
  type SelectListTheme,
  type TerminalColorMode,
  type TextAttributes,
} from '@earendil-works/pi-tui'
import { highlightCode, type SyntaxPalette } from './highlight.js'

export interface Theme {
  mode: TerminalColorMode
  color: boolean
  text: (value: string) => string
  muted: (value: string) => string
  accent: (value: string) => string
  success: (value: string) => string
  warning: (value: string) => string
  error: (value: string) => string
  border: (value: string) => string
  thinking: (value: string) => string
  diffAdd: (value: string) => string
  diffDel: (value: string) => string
  bold: (value: string) => string
  dim: (value: string) => string
  inverse: (value: string) => string
  markdown: MarkdownTheme
  editor: EditorTheme
  selectList: SelectListTheme
  syntax: SyntaxPalette
}

const palette = {
  text: parseColor('#c0caf5'),
  muted: parseColor('#737aa2'),
  accent: parseColor('#7aa2f7'),
  success: parseColor('#9ece6a'),
  warning: parseColor('#e0af68'),
  error: parseColor('#f7768e'),
  border: parseColor('#3b4261'),
  thinking: parseColor('#7dcfff'),
  diffAdd: parseColor('#9ece6a'),
  diffDel: parseColor('#f7768e'),
  keyword: parseColor('#bb9af7'),
  string: parseColor('#9ece6a'),
  number: parseColor('#ff9e64'),
  comment: parseColor('#565f89'),
  type: parseColor('#2ac3de'),
  fn: parseColor('#7aa2f7'),
  constant: parseColor('#ff9e64'),
}

export function createTheme(mode: TerminalColorMode = getTerminalColorMode(), color = true): Theme {
  const paint = (value: string, paintColor: Color, attributes: TextAttributes = {}): string =>
    color ? styleText(value, { ...attributes, fg: paintColor }, mode) : value
  const text = (value: string): string => paint(value, palette.text)
  const muted = (value: string): string => paint(value, palette.muted)
  const accent = (value: string): string => paint(value, palette.accent)
  const success = (value: string): string => paint(value, palette.success)
  const warning = (value: string): string => paint(value, palette.warning)
  const error = (value: string): string => paint(value, palette.error)
  const border = (value: string): string => paint(value, palette.border)
  const thinking = (value: string): string => paint(value, palette.thinking)
  const diffAdd = (value: string): string => paint(value, palette.diffAdd)
  const diffDel = (value: string): string => paint(value, palette.diffDel)
  const bold = (value: string): string => (color ? styleText(value, { bold: true }, mode) : value)
  const dim = (value: string): string => (color ? styleText(value, { dim: true }, mode) : value)
  const inverse = (value: string): string => (color ? styleText(value, { inverse: true }, mode) : value)

  const syntax: SyntaxPalette = {
    keyword: (value) => paint(value, palette.keyword),
    string: (value) => paint(value, palette.string),
    number: (value) => paint(value, palette.number),
    comment: (value) => paint(value, palette.comment),
    type: (value) => paint(value, palette.type),
    function: (value) => paint(value, palette.fn),
    constant: (value) => paint(value, palette.constant),
    punctuation: (value) => paint(value, palette.muted),
  }

  const selectList: SelectListTheme = {
    selectedPrefix: accent,
    selectedText: (value) => paint(value, palette.text, { bold: true }),
    description: muted,
    scrollInfo: muted,
    noMatch: muted,
  }

  const markdown: MarkdownTheme = {
    heading: (value) => paint(value, palette.accent, { bold: true }),
    link: (value) => paint(value, palette.accent, { underline: true }),
    linkUrl: muted,
    code: (value) => paint(value, palette.warning),
    codeBlock: text,
    codeBlockBorder: border,
    quote: muted,
    quoteBorder: border,
    hr: border,
    listBullet: accent,
    bold,
    italic: (value) => (color ? styleText(value, { italic: true }, mode) : value),
    strikethrough: (value) => (color ? styleText(value, { strikethrough: true }, mode) : value),
    underline: (value) => (color ? styleText(value, { underline: true }, mode) : value),
    highlightCode: (code, lang) => highlightCode(code, lang, syntax, { color }) ?? code.split('\n'),
  }

  return {
    mode,
    color,
    text,
    muted,
    accent,
    success,
    warning,
    error,
    border,
    thinking,
    diffAdd,
    diffDel,
    bold,
    dim,
    inverse,
    markdown,
    selectList,
    editor: { borderColor: border, selectList },
    syntax,
  }
}
