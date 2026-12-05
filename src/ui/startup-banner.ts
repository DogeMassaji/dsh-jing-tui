import { wrapTextWithAnsi } from '@earendil-works/pi-tui'
import type { I18n } from '../i18n/index.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

/** Data the startup banner needs; versions are already resolved by the host. */
export interface StartupBannerData {
  version: string
  /** Host version without a display prefix; the renderer adds the leading `v`. */
  dshVersion?: string
}

/**
 * Render the one-off startup banner as transcript lines: a version row and a
 * one-sentence introduction, both padded by one column like assistant text.
 * Lines are wrapped to the container, so nothing exceeds `width`; with colours
 * disabled the output is plain text.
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
  const lines: string[] = []
  for (const line of wrap(versionText, contentWidth)) lines.push(` ${theme.text(line)}`)
  for (const line of wrap(introText, contentWidth)) lines.push(` ${theme.muted(line)}`)
  return lines
}

function wrap(value: string, width: number): string[] {
  return wrapTextWithAnsi(sanitizeLine(value), Math.max(1, width)).map((line) => line.replace(/\s+$/u, ''))
}
