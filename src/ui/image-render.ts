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
  failedAt: number
  /** The encoded payload exceeds the cache budget, so retrying cannot fit it. */
  oversized?: boolean
}

type CacheEntry = LoadingEntry | ReadyEntry | FailedEntry

export interface AttachmentImageCacheOptions {
  /** Maximum cached attachments (ready, loading or failed). Defaults to 32. */
  readonly maxEntries?: number
  /** Maximum retained base64 payload bytes across ready entries. Defaults to 8 MiB. */
  readonly maxBase64Bytes?: number
  /** How long one failed read is cached before the next attempt. Defaults to 30s. */
  readonly failureTtlMs?: number
  /** Injectable clock for failure expiry. Defaults to `Date.now`. */
  readonly now?: () => number
}

export const DEFAULT_IMAGE_CACHE_ENTRIES = 32
export const DEFAULT_IMAGE_CACHE_BASE64_BYTES = 8 * 1024 * 1024
export const DEFAULT_IMAGE_FAILURE_TTL_MS = 30_000

/**
 * Loads durable image attachments off the render path and caches their base64
 * form by attachment id. Entries share one LRU bounded by count and base64
 * bytes; failed reads carry a TTL instead of latching permanently.
 * `onChange` asks the view to discard cached tool cards and paint again once
 * bytes arrive.
 */
export class AttachmentImageCache {
  private readonly entries = new Map<string, CacheEntry>()
  private readonly evictionListeners = new Set<(key: string) => void>()
  private readonly maxEntryCount: number
  private readonly maxBase64ByteCount: number
  private readonly failureTtlMs: number
  private readonly now: () => number
  private totalBase64Bytes = 0
  private generation = 0

  constructor(
    private readonly store: () => ImageAttachmentStoreLike | undefined,
    private readonly onChange: () => void,
    options: AttachmentImageCacheOptions = {},
  ) {
    this.maxEntryCount = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_IMAGE_CACHE_ENTRIES))
    this.maxBase64ByteCount = Math.max(0, Math.floor(options.maxBase64Bytes ?? DEFAULT_IMAGE_CACHE_BASE64_BYTES))
    this.failureTtlMs = Math.max(0, options.failureTtlMs ?? DEFAULT_IMAGE_FAILURE_TTL_MS)
    this.now = options.now ?? Date.now
  }

  /** Entry cap shared with the renderer's component map. */
  get maxEntries(): number {
    return this.maxEntryCount
  }

  /** Base64 byte cap shared with the renderer's component map. */
  get maxBase64Bytes(): number {
    return this.maxBase64ByteCount
  }

  /** Current number of cached entries (diagnostic/test seam). */
  get entryCount(): number {
    return this.entries.size
  }

  /** Current retained base64 payload bytes (diagnostic/test seam). */
  get base64ByteCount(): number {
    return this.totalBase64Bytes
  }

  /** Whether a previously failed entry would retry now. */
  get failureTtl(): number {
    return this.failureTtlMs
  }

  /** Return loaded bytes, starting one background read on first sight. */
  get(ref: ImageAttachmentRef): ReadyEntry | undefined {
    const key = String(ref.attachmentId)
    const entry = this.entries.get(key)
    if (entry !== undefined) {
      if (entry.state === 'error') {
        if (this.failureTtlMs > 0 && this.now() - entry.failedAt < this.failureTtlMs) return undefined
        if (this.failureTtlMs <= 0 && entry.oversized === true) return undefined
        this.release(key)
      } else if (entry.state === 'loading') {
        return undefined
      } else {
        // Refresh LRU position on every access.
        this.entries.delete(key)
        this.entries.set(key, entry)
        return entry
      }
    }
    const loading: LoadingEntry = { state: 'loading' }
    this.entries.set(key, loading)
    this.trim()
    void this.load(ref, key, loading)
    return undefined
  }

  /** Ask the view to repaint after a renderer-wide capability changes (Photon registered). */
  notifyChange(): void {
    this.onChange()
  }

  /** Observe keys dropped by eviction, clear or invalidation. */
  onEvict(listener: (key: string) => void): () => void {
    this.evictionListeners.add(listener)
    return () => {
      this.evictionListeners.delete(listener)
    }
  }

  /** Drop every entry and in-flight load (session switch / teardown). */
  clear(): void {
    this.generation += 1
    const keys = [...this.entries.keys()]
    this.entries.clear()
    this.totalBase64Bytes = 0
    for (const key of keys) this.notifyEvicted(key)
  }

  /** Drop cached data so the next paint reloads with the current capabilities. */
  invalidate(): void {
    this.clear()
  }

  private trim(): void {
    while (this.entries.size > this.maxEntryCount || this.totalBase64Bytes > this.maxBase64ByteCount) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) return
      this.release(oldest)
    }
  }

  private release(key: string): void {
    const entry = this.entries.get(key)
    if (entry === undefined) return
    this.entries.delete(key)
    if (entry.state === 'ready') this.totalBase64Bytes -= entry.base64.length
    this.notifyEvicted(key)
  }

  private notifyEvicted(key: string): void {
    for (const listener of [...this.evictionListeners]) {
      try {
        listener(key)
      } catch {
        // One released component must not break cache cleanup.
      }
    }
  }

  private async load(ref: ImageAttachmentRef, key: string, entry: LoadingEntry): Promise<void> {
    const generation = this.generation
    const store = this.store()
    if (store === undefined) {
      // The service may still be initializing: drop the placeholder so a later
      // frame can retry instead of latching a permanent error.
      if (this.generation === generation && this.entries.get(key) === entry) this.release(key)
      return
    }
    try {
      const stored = await store.readImage(ref)
      if (this.generation !== generation || this.entries.get(key) !== entry) return
      const base64 = Buffer.from(stored.data).toString('base64')
      if (base64.length > this.maxBase64ByteCount) {
        // A payload larger than the whole cache budget would be evicted by the
        // trim below, immediately re-triggering onChange -> get -> load. Keep a
        // non-cacheable error entry instead so the fallback stays painted.
        this.entries.set(key, { state: 'error', failedAt: this.now(), oversized: true })
        this.onChange()
        return
      }
      this.entries.set(key, { state: 'ready', base64, mediaType: stored.ref.mediaType })
      this.totalBase64Bytes += base64.length
      this.trim()
    } catch {
      if (this.generation !== generation || this.entries.get(key) !== entry) return
      if (this.failureTtlMs > 0) {
        this.entries.set(key, { state: 'error', failedAt: this.now() })
      } else {
        this.entries.delete(key)
        this.notifyEvicted(key)
      }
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

interface ComponentEntry {
  base64: string
  mediaType: string
  component: Image
  bytes: number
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
  const components = new Map<string, ComponentEntry>()
  let componentBytes = 0
  const releaseComponent = (key: string): void => {
    const existing = components.get(key)
    if (existing === undefined) return
    components.delete(key)
    componentBytes -= existing.bytes
    try {
      existing.component.invalidate()
    } catch {
      // Component cleanup is isolated from cache eviction.
    }
  }
  cache.onEvict(releaseComponent)
  const trimComponents = (): void => {
    while (components.size > cache.maxEntries || componentBytes > cache.maxBase64Bytes) {
      const oldest = components.keys().next().value
      if (oldest === undefined) return
      releaseComponent(oldest)
    }
  }
  const codec = options.imageLineCodec ?? fallbackImageLineCodec
  let lastImageMode: 'kitty' | 'iterm2' | null | undefined

  return (images, width) => {
    const lines: string[] = []
    const caps = getCapabilities()
    if (lastImageMode !== undefined && lastImageMode !== caps.images) {
      // Capability changes drop cached components and bytes so the next frame
      // reloads through the new encoder path.
      cache.invalidate()
      cache.notifyChange()
    }
    lastImageMode = caps.images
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
          cache.invalidate()
          cache.notifyChange()
        })
      }
      const key = String(ref.attachmentId)
      let entry = components.get(key)
      if (entry === undefined || entry.base64 !== ready.base64 || entry.mediaType !== ready.mediaType) {
        releaseComponent(key)
        const bytes = ready.base64.length
        entry = {
          base64: ready.base64,
          mediaType: ready.mediaType,
          bytes,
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
        componentBytes += bytes
        trimComponents()
      } else {
        // Refresh LRU position on every access.
        components.delete(key)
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
