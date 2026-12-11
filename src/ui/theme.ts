import {
  getTerminalColorMode,
  okhslColor,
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
  italic: (value: string) => string
  /** Reverse-video emphasis, used by the jump-to-latest hint. */
  inverse: (value: string) => string
  /** Selected list row: accent foreground plus bold, never reverse video. */
  selected: (value: string) => string
  /** Full-width background bands: the user message, plus reserved band tokens. */
  userBg: (value: string) => string
  /** The `YOU` badge: white bold text on the user-message blue. */
  userLabel: (value: string) => string
  overlayBg: (value: string) => string
  customBg: (value: string) => string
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
  thinking: okhslColor(226, 0.07, 0.65),
  diffAdd: parseColor('#9ece6a'),
  diffDel: parseColor('#f7768e'),
  keyword: parseColor('#bb9af7'),
  string: parseColor('#9ece6a'),
  number: parseColor('#ff9e64'),
  comment: parseColor('#565f89'),
  type: parseColor('#2ac3de'),
  fn: parseColor('#7aa2f7'),
  constant: parseColor('#ff9e64'),
  white: parseColor('#ffffff'),
}

/**
 * Background bands copied from pi's `dark` theme (the `*Bg` tokens), expressed
 * as OKHSL so they stay perceptually consistent with pi's palette. Rendering
 * pads the line to the container width before painting, so a band spans the
 * full row instead of hugging the text.
 */
const backgrounds = {
  user: okhslColor(233, 0.41, 0.24),
  /** Neutral grey reused from the retired tool-pending band. */
  overlay: okhslColor(229, 0.05, 0.24),
  custom: okhslColor(295, 0.42, 0.24),
}

export function createTheme(mode: TerminalColorMode = getTerminalColorMode(), color = true): Theme {
  const paint = (value: string, paintColor: Color, attributes: TextAttributes = {}): string =>
    color ? styleText(value, { ...attributes, fg: paintColor }, mode) : value
  const paintBg = (value: string, paintColor: Color): string =>
    color ? styleText(value, { bg: paintColor }, mode) : value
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
  const italic = (value: string): string => (color ? styleText(value, { italic: true }, mode) : value)
  const inverse = (value: string): string => (color ? styleText(value, { inverse: true }, mode) : value)
  const selected = (value: string): string => paint(value, palette.accent, { bold: true })
  const userBg = (value: string): string => paintBg(value, backgrounds.user)
  const userLabel = (value: string): string =>
    color ? styleText(value, { fg: palette.white, bg: backgrounds.user, bold: true }, mode) : value
  const overlayBg = (value: string): string => paintBg(value, backgrounds.overlay)
  const customBg = (value: string): string => paintBg(value, backgrounds.custom)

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
    italic,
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
    italic,
    inverse,
    selected,
    userBg,
    userLabel,
    overlayBg,
    customBg,
    markdown,
    selectList,
    editor: { borderColor: border, selectList },
    syntax,
  }
}
