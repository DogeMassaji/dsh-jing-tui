import type { AttachmentAdmissionPart, ImageAttachmentRef as DshImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { AdmittedPromptContentPartLike } from '../../core/ports/services.js'
import type { OutgoingImage } from '../../core/attachment/types.js'

export {
  ImageAttachmentsUnavailableError,
  ImageRejectedError,
  ImageUnsupportedError,
  MAX_PENDING_IMAGES,
  type ImageMediaType,
  type OutgoingImage,
  type PendingImage,
} from '../../core/attachment/types.js'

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
        return {
          type: 'file',
          attachment: part.attachment as unknown as Extract<ContentBlock, { type: 'file' }>['attachment'],
        }
      default: {
        const unreachable: never = part
        throw new Error(`unknown admitted content part: ${String(unreachable)}`)
      }
    }
  })
}
