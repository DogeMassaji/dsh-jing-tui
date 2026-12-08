import type { Theme } from './theme.js'

/**
 * The hand-drawn 16x16 source (`docs/assets/Jing-logo.png`), cropped to its
 * 13x6 bounding box.
 * `B` is the blue stroke, `Y` the yellow accents and `.` the source's black
 * background, which is deliberately left transparent so the terminal
 * background shows through.
 *
 * The mark is always drawn compact: one cell per pixel column, two pixel rows
 * folded into one cell with `▀`/`▄`/`█` (13x3). The fold keeps the source
 * pixels square, so the mark is half the scale without changing its shape.
 * Colours come from the theme, so the mark follows the active palette instead
 * of hard-coding the PNG's RGB values.
 */
const ART: readonly string[] = [
  '.BBBBB.......',
  '..B....BB..BB',
  '..B.Y.Y.B.B.B',
  '..B.Y.Y.B.B.B',
  '..B.........B',
  'BB.......BBB.',
]

/** Columns the mark needs: one column per source pixel. */
export const LOGO_WIDTH = 13
/** Rows the mark needs: two source rows per cell. */
export const LOGO_HEIGHT = 3

/**
 * Render the mark for a content column budget, or `[]` when it does not fit.
 * The output has no trailing blank cells and no background painting.
 *
 * Pure: the result depends only on the width and the theme.
 */
export function renderJingLogo(contentWidth: number, theme: Theme): string[] {
  if (contentWidth < LOGO_WIDTH) return []
  const lines: string[] = []
  for (let y = 0; y < ART.length; y += 2) {
    lines.push(compactRow(ART[y], ART[y + 1], theme))
  }
  return lines
}

/** One compact row; dots are transparent and a half block carries one colour. */
function compactRow(top: string, bottom: string, theme: Theme): string {
  let line = ''
  for (let x = 0; x < top.length; x += 1) {
    const upper = top[x]
    const lower = bottom[x]
    if (upper === lower) {
      line += upper === '.' ? ' ' : paint('█', upper, theme)
    } else if (upper === '.') {
      line += paint('▄', lower, theme)
    } else if (lower === '.') {
      line += paint('▀', upper, theme)
    } else {
      // The source art never stacks blue over yellow. If it did, a half block
      // would need a foreground and a background colour; the theme exposes
      // foregrounds only, so fail loudly instead of silently dropping a pixel.
      throw new Error(`jing logo cannot fold ${upper} over ${lower}`)
    }
  }
  return line.trimEnd()
}

function paint(block: string, cell: string, theme: Theme): string {
  return cell === 'B' ? theme.accent(block) : theme.warning(block)
}
