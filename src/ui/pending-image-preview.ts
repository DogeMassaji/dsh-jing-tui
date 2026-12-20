import { getCapabilities, getPngDimensions, Image } from '@earendil-works/pi-tui'
import type { PendingImage } from '../core/attachment/types.js'
import type { ImageCodec } from '../core/ports/platform.js'
import { isImageLine } from './image-line.js'
import type { Theme } from './theme.js'

/** Renders one pending image as Kitty protocol rows; `[]` means text fallback. */
export type PendingImagePreviewRenderer = (image: PendingImage, width: number) => string[]

export interface PendingImagePreviewOptions {
  maxWidthCells?: number
  maxHeightCells?: number
  /** Lazy Photon transcoder port injected by the composition root. */
  imageCodec?: ImageCodec
}

interface PreviewEntry {
  component: Image
}

/**
 * Build the small inline preview shown under one pending-image row while the
 * attachment strip owns focus.
 *
 * Kitty is the only protocol we draw here. Other terminals use the numbered
 * text list as their fallback, so this renderer deliberately drops pi-tui's
 * text fallback rows instead of duplicating the row that already names the
 * image. Non-PNG bytes go through the same lazy Photon transcoder the
 * transcript uses; until it is registered the image simply has no preview.
 */
export function createPendingImagePreview(
  theme: Theme,
  onChange: () => void,
  options: PendingImagePreviewOptions = {},
): PendingImagePreviewRenderer {
  const entries = new WeakMap<PendingImage, PreviewEntry>()
  const maxWidthCells = options.maxWidthCells ?? 20
  const maxHeightCells = options.maxHeightCells ?? 3

  return (image, width) => {
    if (width <= 0 || getCapabilities().images !== 'kitty') return []
    const base64 = Buffer.from(image.data).toString('base64')
    // pi-tui emits the Kitty protocol without decoding; reject bytes that are
    // not a real PNG here so the numbered text row remains the fallback.
    if (image.mediaType === 'image/png' && getPngDimensions(base64) === null) return []
    let entry = entries.get(image)
    if (entry === undefined) {
      let component: Image
      try {
        component = new Image(
          base64,
          image.mediaType,
          { fallbackColor: (text) => theme.muted(text) },
          { maxWidthCells, maxHeightCells, filename: image.name },
        )
      } catch {
        return []
      }
      entry = { component }
      entries.set(image, entry)
    }

    if (image.mediaType !== 'image/png') {
      options.imageCodec?.ensurePngTranscoder?.(() => {
        entry?.component.invalidate()
        onChange()
      })
    }

    try {
      const rendered = entry.component.render(width)
      // Keep pi-tui's blank placeholder rows: the Kitty protocol paints `r`
      // rows, so dropping them makes following text overlap the image.
      return rendered.some(isImageLine) ? [...rendered] : []
    } catch {
      return []
    }
  }
}
