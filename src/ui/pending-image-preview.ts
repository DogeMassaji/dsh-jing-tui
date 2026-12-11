import { Image, getCapabilities } from '@earendil-works/pi-tui'
import type { PendingImage } from '../dsh/image-attachments.js'
import { ensurePngTranscoder } from './image-convert.js'
import type { Theme } from './theme.js'

/** Renders one pending image as Kitty protocol rows; `[]` means text fallback. */
export type PendingImagePreviewRenderer = (image: PendingImage, width: number) => string[]

export interface PendingImagePreviewOptions {
  maxWidthCells?: number
  maxHeightCells?: number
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
    let entry = entries.get(image)
    if (entry === undefined) {
      let component: Image
      try {
        component = new Image(
          Buffer.from(image.data).toString('base64'),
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
      ensurePngTranscoder(() => {
        entry?.component.invalidate()
        onChange()
      })
    }

    try {
      return entry.component.render(width).filter(isImageLine)
    } catch {
      return []
    }
  }
}

/** Same detection pi-tui's alt-screen uses; kept local because it is not re-exported. */
function isImageLine(line: string): boolean {
  return line.includes('\u001b_G') || line.includes('\u001b]1337;File=')
}
