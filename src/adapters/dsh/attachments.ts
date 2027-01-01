import type { ImageAttachmentRef as DshImageAttachmentRef, PromptContentPart } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { AdmittedPromptContentPartLike } from '../../core/ports/services.js'
import type { OutgoingImage } from '../../core/attachment/types.js'
import { ImageRejectedError, ImageUnsupportedError } from '../../core/attachment/types.js'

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
export function buildPromptParts(text: string, images: readonly OutgoingImage[]): PromptContentPart[] {
  const parts: PromptContentPart[] = []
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

/**
 * Map a structured subagent attachment rejection onto the TUI's image domain
 * errors. Other host failures, and non-attachment errors, pass through unchanged.
 */
export function mapSubagentPromptError(error: unknown, model?: string): unknown {
  if (typeof error !== 'object' || error === null) return error
  const candidate = error as { readonly code?: unknown; readonly details?: unknown; readonly message?: unknown }
  if (candidate.code !== 'subagent/attachment-invalid') return error
  const details = candidate.details
  const reason =
    typeof details === 'object' && details !== null ? (details as { readonly reason?: unknown }).reason : undefined
  if (reason === 'MODEL_DOES_NOT_SUPPORT_IMAGES') {
    return new ImageUnsupportedError(model ?? '')
  }
  const message = typeof candidate.message === 'string' ? candidate.message : String(candidate.message ?? '')
  return new ImageRejectedError(message)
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
