/** Platform/OS boundary ports injected from the composition root. */
import type { ImageAttachmentRef } from '../attachment/types.js'

export type { Scheduler, ScheduledTimer } from './scheduler.js'
export type { ImageLineCodec } from '../text/sanitize.js'

/** Raster formats the clipboard paste path accepts after MIME sniffing. */
export type ClipboardImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface ClipboardImage {
  data: Uint8Array
  mediaType: ClipboardImageMediaType
}

/** One clipboard read: Finder file URLs, a raster image, plain text, or empty. */
export type ClipboardPaste =
  | { kind: 'files'; paths: readonly string[] }
  | { kind: 'image'; image: ClipboardImage }
  | { kind: 'text'; text: string }
  | null

/** Injectable clipboard read seam; null means the clipboard is empty. */
export interface ClipboardPasteSource {
  read(signal?: AbortSignal): Promise<ClipboardPaste>
}

/** Platform URL opener port (browser/system opener). */
export interface OpenUrlPort {
  open(url: string): void | Promise<void>
}

/** Opaque identifier source for temporary clipboard files and image-line nonces. */
export interface NonceSource {
  next(): string
}

/** Image transcoding port; the platform implementation lazily loads Photon. */
export interface ImageCodec {
  convertImageBytesToPng(bytes: Uint8Array): Promise<Uint8Array | undefined>
  /** Register the synchronous PNG transcoder used by Kitty-capable renderers. */
  ensurePngTranscoder?(onRegistered: () => void): void
}

/** Optional image capability probe used by renderers. */
export interface ImageCapabilities {
  readonly images: 'none' | 'iterm2' | 'kitty'
}

/** Attachment ref re-export for platform adapters without a DSH import. */
export type { ImageAttachmentRef }
