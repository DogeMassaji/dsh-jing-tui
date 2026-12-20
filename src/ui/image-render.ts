import type { ImageAttachmentRef } from '../core/attachment/types.js'
import { getCapabilities, Image, imageFallback, truncateToWidth } from '@earendil-works/pi-tui'
import type { ImageCodec } from '../core/ports/platform.js'
import type { ImageLineCodec } from '../core/text/sanitize.js'
import { isImageLine } from './image-line.js'
import { fallbackImageLineCodec } from './runtime-defaults.js'
import type { Theme } from './theme.js'

/** Narrow face of `ctx.attachments` used by the transcript renderer. */
export interface StoredImageAttachmentLike {
  readonly data: Uint8Array
  readonly ref: { readonly mediaType: string }
}

export interface ImageAttachmentStoreLike {
  readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<StoredImageAttachmentLike>
}

export type ImageBlockRenderer = (images: readonly ImageAttachmentRef[], width: number) => string[]

interface LoadingEntry {
  state: 'loading'
}

interface ReadyEntry {
  state: 'ready'
  base64: string
  mediaType: string
}

interface FailedEntry {
  state: 'error'
}

type CacheEntry = LoadingEntry | ReadyEntry | FailedEntry

/**
 * Loads durable image attachments off the render path and caches their base64
 * form by attachment id. `onChange` asks the view to discard cached tool cards
 * and paint again once bytes arrive.
 */
export class AttachmentImageCache {
  private readonly entries = new Map<string, CacheEntry>()

  constructor(
    private readonly store: () => ImageAttachmentStoreLike | undefined,
    private readonly onChange: () => void,
    private readonly maxEntries = 32,
  ) {}

  /** Return loaded bytes, starting one background read on first sight. */
  get(ref: ImageAttachmentRef): ReadyEntry | undefined {
    const key = String(ref.attachmentId)
    const entry = this.entries.get(key)
    if (entry !== undefined) {
      if (entry.state !== 'ready') return undefined
      // Refresh LRU position on every access.
      this.entries.delete(key)
      this.entries.set(key, entry)
      return entry
    }
    this.entries.set(key, { state: 'loading' })
    this.trim()
    void this.load(ref, key)
    return undefined
  }

  /** Ask the view to repaint after a renderer-wide capability changes (Photon registered). */
  notifyChange(): void {
    this.onChange()
  }

  private trim(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) return
      this.entries.delete(oldest)
    }
  }

  private async load(ref: ImageAttachmentRef, key: string): Promise<void> {
    const entry = this.entries.get(key)
    if (entry === undefined || entry.state !== 'loading') return
    const store = this.store()
    if (store === undefined) {
      // The service may still be initializing: drop the placeholder so a later
      // frame can retry instead of latching a permanent error.
      if (this.entries.get(key) === entry) this.entries.delete(key)
      return
    }
    try {
      const stored = await store.readImage(ref)
      if (this.entries.get(key) !== entry) return
      this.entries.set(key, {
        state: 'ready',
        base64: Buffer.from(stored.data).toString('base64'),
        mediaType: stored.ref.mediaType,
      })
    } catch {
      if (this.entries.get(key) !== entry) return
      this.entries.set(key, { state: 'error' })
    }
    this.onChange()
  }
}

export interface ImageRendererOptions {
  maxWidthCells?: number
  maxHeightCells?: number
  /** Per-process marker codec injected by the composition root. */
  imageLineCodec?: ImageLineCodec
  /** Lazy Photon transcoder port injected by the composition root. */
  imageCodec?: ImageCodec
}

/**
 * Build the renderer injected into `TranscriptView`. It returns pi-tui image
 * rows marked as trusted for `sanitizeLines`, or a text fallback when the
 * terminal cannot draw images or the attachment failed to load.
 */
export function createImageBlockRenderer(
  cache: AttachmentImageCache,
  theme: Theme,
  options: ImageRendererOptions = {},
): ImageBlockRenderer {
  const components = new Map<string, { base64: string; mediaType: string; component: Image }>()
  const codec = options.imageLineCodec ?? fallbackImageLineCodec

  return (images, width) => {
    const lines: string[] = []
    const caps = getCapabilities()
    for (const ref of images) {
      if (lines.length > 0) lines.push('')
      const ready = cache.get(ref)
      if (ready === undefined || caps.images === null) {
        lines.push(...fallbackLines(ref, width, theme))
        continue
      }
      // Kitty only accepts PNG. Load Photon on the first non-PNG image and
      // repaint once its synchronous transcoder is installed. `Image` caches
      // its rendered lines, so the fallback must be invalidated explicitly.
      if (caps.images === 'kitty' && ready.mediaType !== 'image/png') {
        options.imageCodec?.ensurePngTranscoder?.(() => {
          for (const cached of components.values()) cached.component.invalidate()
          cache.notifyChange()
        })
      }
      const key = String(ref.attachmentId)
      let entry = components.get(key)
      if (entry === undefined || entry.base64 !== ready.base64 || entry.mediaType !== ready.mediaType) {
        entry = {
          base64: ready.base64,
          mediaType: ready.mediaType,
          component: new Image(
            ready.base64,
            ready.mediaType,
            { fallbackColor: (text) => theme.muted(text) },
            {
              maxWidthCells: options.maxWidthCells ?? 60,
              maxHeightCells: options.maxHeightCells ?? 20,
              ...(ref.name === undefined ? {} : { filename: ref.name }),
            },
            { widthPx: ref.width, heightPx: ref.height },
          ),
        }
        components.set(key, entry)
      }
      try {
        const rendered = entry.component.render(width)
        lines.push(...rendered.map((line) => (isImageLine(line) ? codec.mark(line) : line)))
      } catch {
        lines.push(...fallbackLines(ref, width, theme))
      }
    }
    return lines
  }
}

function fallbackLines(ref: ImageAttachmentRef, width: number, theme: Theme): string[] {
  const text = imageFallback(ref.mediaType, { widthPx: ref.width, heightPx: ref.height }, ref.name)
  return [theme.muted(truncateToWidth(text, Math.max(1, width), '…'))]
}

/** Text rows used when no image renderer is wired or the terminal cannot draw. */
export function renderImageFallback(images: readonly ImageAttachmentRef[], width: number, theme: Theme): string[] {
  return images.flatMap((ref, index) => [...(index === 0 ? [] : ['']), ...fallbackLines(ref, width, theme)])
}
