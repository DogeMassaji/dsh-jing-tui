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

export interface Theme {
  mode: TerminalColorMode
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
}

function painter(mode: TerminalColorMode, color: Color, attributes: TextAttributes = {}) {
  return (value: string): string => styleText(value, { ...attributes, fg: color }, mode)
}

export function createTheme(mode: TerminalColorMode = getTerminalColorMode()): Theme {
  const text = painter(mode, palette.text)
  const muted = painter(mode, palette.muted)
  const accent = painter(mode, palette.accent)
  const success = painter(mode, palette.success)
  const warning = painter(mode, palette.warning)
  const error = painter(mode, palette.error)
  const border = painter(mode, palette.border)
  const thinking = painter(mode, palette.thinking)
  const diffAdd = painter(mode, palette.diffAdd)
  const diffDel = painter(mode, palette.diffDel)
  const bold = (value: string): string => styleText(value, { bold: true }, mode)
  const dim = (value: string): string => styleText(value, { dim: true }, mode)
  const inverse = (value: string): string => styleText(value, { inverse: true }, mode)

  const selectList: SelectListTheme = {
    selectedPrefix: accent,
    selectedText: (value) => styleText(value, { bold: true, fg: palette.text }, mode),
    description: muted,
    scrollInfo: muted,
    noMatch: muted,
  }

  const markdown: MarkdownTheme = {
    heading: (value) => styleText(value, { bold: true, fg: palette.accent }, mode),
    link: (value) => styleText(value, { underline: true, fg: palette.accent }, mode),
    linkUrl: muted,
    code: (value) => styleText(value, { fg: palette.warning }, mode),
    codeBlock: text,
    codeBlockBorder: border,
    quote: muted,
    quoteBorder: border,
    hr: border,
    listBullet: accent,
    bold,
    italic: (value) => styleText(value, { italic: true }, mode),
    strikethrough: (value) => styleText(value, { strikethrough: true }, mode),
    underline: (value) => styleText(value, { underline: true }, mode),
  }

  return {
    mode,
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
  }
}
