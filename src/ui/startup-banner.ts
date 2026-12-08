import { visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { LOGO_WIDTH, renderJingLogo } from './logo.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

/** Data the startup banner needs; versions are already resolved by the host. */
export interface StartupBannerData {
  version: string
  /** Host version without a display prefix; the renderer adds the leading `v`. */
  dshVersion?: string
}

/** Blank columns between the wordmark and the text column. */
const LOGO_TEXT_GAP = 2
/** Keep the text beside the mark only when it still has a usable column. */
const MIN_TEXT_COLUMNS = 20

/**
 * Render the one-off startup banner as transcript lines: the block wordmark on
 * the left with the version row and one-sentence introduction stacked to its
 * right, padded by one column like assistant text. Text wraps to its column, so
 * nothing exceeds `width`; when the terminal is too narrow for both columns the
 * mark is dropped and the text uses the full width. With colours disabled the
 * output is plain text.
 */
export function renderStartupBanner(
  banner: StartupBannerData,
  width: number,
  i18n: I18n,
  theme: Theme,
): string[] {
  // One column of left padding still needs a content column.
  if (width <= 1) return []
  const contentWidth = width - 1
  const dshVersion =
    banner.dshVersion === undefined ? '--' : `v${banner.dshVersion.replace(/^v/u, '')}`
  const versionText = i18n.t('startup.version', { version: banner.version, dshVersion })
  const introText = i18n.t('startup.intro')

  const logo = renderJingLogo(contentWidth, theme)
  const sideBySide = logo.length > 0 && contentWidth - LOGO_WIDTH - LOGO_TEXT_GAP >= MIN_TEXT_COLUMNS
  const textWidth = sideBySide ? contentWidth - LOGO_WIDTH - LOGO_TEXT_GAP : contentWidth
  const versionLines = wrap(versionText, textWidth)
  const introLines = wrap(introText, textWidth)

  if (!sideBySide) {
    return [
      ...versionLines.map((line) => ` ${theme.text(line)}`),
      ...introLines.map((line) => ` ${theme.muted(line)}`),
    ]
  }

  const textLines = [
    ...versionLines.map((line) => theme.text(line)),
    ...introLines.map((line) => theme.muted(line)),
  ]
  const leftColumn = logo.map((line) => padVisible(line, LOGO_WIDTH))
  const rows = Math.max(leftColumn.length, textLines.length)
  const lines: string[] = []
  for (let row = 0; row < rows; row += 1) {
    const left = leftColumn[row] ?? ' '.repeat(LOGO_WIDTH)
    const right = textLines[row] ?? ''
    const line = ` ${left}${' '.repeat(LOGO_TEXT_GAP)}${right}`
    lines.push(line.replace(/\s+$/u, ''))
  }
  return lines
}

/** Pad a painted row with plain spaces up to its visible width. */
function padVisible(value: string, width: number): string {
  const missing = width - visibleWidth(value)
  return missing > 0 ? value + ' '.repeat(missing) : value
}

function wrap(value: string, width: number): string[] {
  return wrapTextWithAnsi(sanitizeLine(value), Math.max(1, width)).map((line) => line.replace(/\s+$/u, ''))
}
