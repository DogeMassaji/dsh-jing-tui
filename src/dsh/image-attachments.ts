import type {
  AttachmentAdmissionPart,
  ImageAttachmentRef as DshImageAttachmentRef,
  ImageMediaType,
} from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { AdmittedPromptContentPartLike } from '../core/ports/services.js'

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

/**
 * Build the prompt parts for one user turn. Text comes first, then images in
 * the order the composer showed them; DSH admission preserves that order.
 */
export function buildPromptParts(text: string, images: readonly OutgoingImage[]): AttachmentAdmissionPart[] {
  const parts: AttachmentAdmissionPart[] = []
  if (text !== '') parts.push({ type: 'text', text })
  for (const image of images) {
    parts.push({
      type: 'image',
      mediaType: image.mediaType,
      data: Buffer.from(image.data).toString('base64'),
      ...(image.name === undefined ? {} : { name: image.name }),
    })
  }
  return parts
}

/** Convert admitted parts back into the durable content blocks of a UserMessage. */
export function admittedContent(parts: readonly AdmittedPromptContentPartLike[]): ContentBlock[] {
  return parts.map((part) => {
    switch (part.type) {
      case 'text':
        return { type: 'text', text: part.text }
      case 'image':
        return { type: 'image', attachment: part.attachment as unknown as DshImageAttachmentRef }
      case 'file':
        return { type: 'file', attachment: part.attachment as unknown as Extract<ContentBlock, { type: 'file' }>['attachment'] }
      default: {
        const unreachable: never = part
        throw new Error(`unknown admitted content part: ${String(unreachable)}`)
      }
    }
  })
}
