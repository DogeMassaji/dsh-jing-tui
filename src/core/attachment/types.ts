/** Provider/backend-neutral attachment DTOs and errors used by the TUI core. */

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

/** Durable, serializable reference to one immutable normalized image. */
export interface ImageAttachmentRef {
  attachmentId: string
  mediaType: ImageMediaType
  bytes: number
  width: number
  height: number
  name?: string
  originalDimensions?: {
    width: number
    height: number
  }
}

/** UI cap; the focused attachment list keeps four numbered rows bounded. */
export const MAX_PENDING_IMAGES = 4

/** One image selected for the next message, before attachment admission. */
export interface OutgoingImage {
  data: Uint8Array
  mediaType: ImageMediaType
  name?: string
}

/** A pending image in the composer; every entry has a display name. */
export interface PendingImage extends OutgoingImage {
  name: string
}

/** The current model cannot accept image input. */
export class ImageUnsupportedError extends Error {
  constructor(readonly model: string) {
    super(`model "${model}" does not support image input`)
    this.name = 'ImageUnsupportedError'
  }
}

/** The profile mounts no attachment store, so an image cannot be admitted. */
export class ImageAttachmentsUnavailableError extends Error {
  constructor() {
    super('image attachments are unavailable in this profile')
    this.name = 'ImageAttachmentsUnavailableError'
  }
}

/** The durable store rejected one image (format, size, pixels, or count). */
export class ImageRejectedError extends Error {
  constructor(readonly reason: string) {
    super(reason)
    this.name = 'ImageRejectedError'
  }
}
