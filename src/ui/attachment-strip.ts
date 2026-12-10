import { truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { PendingImage } from '../dsh/image-attachments.js'
import type { I18n } from '../i18n/index.js'
import type { Theme } from './theme.js'

/** Compact binary size for the composer chip row. */
export function formatImageBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * One muted row above the editor that lists the images waiting for the next
 * message. It renders nothing when empty, so the dock keeps its natural height.
 */
export class AttachmentStrip implements Component {
  private images: readonly PendingImage[] = []
  private cached: { width: number; lines: readonly string[] } | undefined

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
  ) {}

  setImages(images: readonly PendingImage[]): void {
    this.images = images
    this.cached = undefined
  }

  get count(): number {
    return this.images.length
  }

  invalidate(): void {
    this.cached = undefined
  }

  render(width: number): readonly string[] {
    if (this.images.length === 0 || width <= 0) return []
    if (this.cached !== undefined && this.cached.width === width) return this.cached.lines
    const chips = this.images
      .map((image) => `${image.name} (${formatImageBytes(image.data.byteLength)})`)
      .join(' · ')
    const line = this.i18n.t(
      this.images.length === 1 ? 'attachment.stripOne' : 'attachment.stripMany',
      { count: this.images.length, images: chips },
    )
    const hint = this.i18n.t('attachment.removeHint')
    const text = `${line}  ${hint}`
    const lines = [truncateToWidth(this.theme.muted(text), Math.max(1, width), '…')]
    this.cached = { width, lines }
    return lines
  }
}
