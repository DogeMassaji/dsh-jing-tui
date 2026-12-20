import { type Component, matchesKey, truncateToWidth } from '@earendil-works/pi-tui'
import type { PendingImage } from '../core/attachment/types.js'
import type { I18n } from '../i18n/index.js'
import type { PendingImagePreviewRenderer } from './pending-image-preview.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import type { Theme } from './theme.js'

/** Compact binary size for the composer chip row. */
export function formatImageBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export interface AttachmentStripOptions {
  /** Kitty preview rows for one image; [] keeps the text-only fallback. */
  preview?: PendingImagePreviewRenderer
  /** Remove the image at the current selection. */
  onRemove?: (index: number) => void
  /** Leave the strip and return focus to the editor. */
  onExit?: () => void
  /** Request a repaint after a selection change. */
  onChange?: () => void
}

/**
 * The pending-image list above the editor. While the editor owns the keyboard
 * this is a compact multi-row list with a `Shift+Tab to manage images` hint.
 * `Shift+Tab` focuses the strip, at which point it grows Kitty thumbnails and a
 * navigation hint; `↑/↓` moves the numbered selection, `Backspace`/`Delete`
 * removes it, and `Shift+Tab`/`Esc` returns to the editor.
 */
export class AttachmentStrip implements Component {
  private images: readonly PendingImage[] = []
  private selectedIndex = 0
  private focusedFlag = false
  private cached: { width: number; lines: readonly string[] } | undefined

  constructor(
    private readonly i18n: I18n,
    private readonly theme: Theme,
    private readonly options: AttachmentStripOptions = {},
  ) {}

  setImages(images: readonly PendingImage[]): void {
    this.images = images
    this.selectedIndex = clampIndex(this.selectedIndex, images.length)
    this.cached = undefined
  }

  get count(): number {
    return this.images.length
  }

  /** 0-based selected image; tests read it, rendering uses it. */
  get selected(): number {
    return this.selectedIndex
  }

  get focused(): boolean {
    return this.focusedFlag
  }

  set focused(value: boolean) {
    if (this.focusedFlag === value) return
    this.focusedFlag = value
    this.cached = undefined
  }

  handleInput(data: string): void {
    if (this.images.length === 0) {
      if (matchesKey(data, 'shift+tab') || matchesKey(data, 'escape')) this.options.onExit?.()
      return
    }
    if (matchesKey(data, 'up')) {
      this.move(-1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.move(1)
      return
    }
    if (matchesKey(data, 'backspace') || matchesKey(data, 'delete')) {
      this.options.onRemove?.(this.selectedIndex)
      return
    }
    if (matchesKey(data, 'shift+tab') || matchesKey(data, 'escape')) {
      this.options.onExit?.()
    }
  }

  invalidate(): void {
    this.cached = undefined
  }

  render(width: number): readonly string[] {
    if (this.images.length === 0 || width <= 0) return []
    if (this.cached !== undefined && this.cached.width === width) return this.cached.lines

    const lines: string[] = []
    const heading =
      this.images.length === 1
        ? this.i18n.t('attachment.headingOne')
        : this.i18n.t('attachment.headingMany', { count: this.images.length })
    const header = this.focusedFlag ? heading : `${heading} · ${this.i18n.t('attachment.manageHint')}`
    lines.push(truncateToWidth(this.theme.muted(header), Math.max(1, width), '…'))

    for (const [index, image] of this.images.entries()) {
      // The selection marker and highlighted number belong to the focused strip;
      // with the editor focused every row stays a plain muted list.
      const selected = this.focusedFlag && index === this.selectedIndex
      const pointer = selected ? this.theme.accent('❯') : ' '
      const number = selected ? this.theme.selected(String(index + 1)) : this.theme.muted(String(index + 1))
      const detail = this.theme.muted(` ${sanitizeLine(image.name)} (${formatImageBytes(image.data.byteLength)})`)
      lines.push(truncateToWidth(`${pointer} ${number}${detail}`, Math.max(1, width), '…'))
      if (this.focusedFlag && this.options.preview !== undefined) {
        const preview = this.options.preview(image, width)
        if (preview.length > 0) lines.push(...preview)
      }
    }

    if (this.focusedFlag) {
      lines.push(truncateToWidth(this.theme.muted(this.i18n.t('attachment.navHint')), Math.max(1, width), '…'))
    }
    this.cached = { width, lines }
    return lines
  }

  private move(delta: number): void {
    const length = this.images.length
    if (length === 0) return
    this.selectedIndex = (this.selectedIndex + delta + length) % length
    this.cached = undefined
    this.options.onChange?.()
  }
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0
  return Math.min(Math.max(0, index), length - 1)
}
