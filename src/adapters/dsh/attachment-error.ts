/**
 * Stable attachment failure codes recognized across package boundaries.
 * Mirrors `@deepseek-ai/dsh-attachment` 0.2.3-alpha.3; the guard must not import
 * the host package at runtime so the bundle never installs a second copy.
 */
const ATTACHMENT_ERROR_CODES = new Set([
  'TOO_MANY_IMAGES',
  'IMAGES_TOO_LARGE',
  'UNSUPPORTED_IMAGE_TYPE',
  'INVALID_IMAGE_BASE64',
  'INVALID_IMAGE',
  'IMAGE_TYPE_MISMATCH',
  'IMAGE_TOO_LARGE',
  'IMAGE_TOO_MANY_PIXELS',
  'IMAGE_DIMENSION_TOO_LARGE',
  'INVALID_FILE_BASE64',
  'INVALID_ATTACHMENT_REF',
  'ATTACHMENT_CORRUPT',
  'ATTACHMENT_WRITE_FAILED',
  'ATTACHMENT_NOT_FOUND',
  'ATTACHMENT_READ_FAILED',
  'ATTACHMENT_PROJECTION_UNSUPPORTED',
  'IMAGE_REQUEST_TOO_LARGE',
  'ATTACHMENT_FILES_UNSUPPORTED',
])

/** Whether a failure carries a recognized attachment error code. */
export function isAttachmentError(error: unknown): error is Error & { code: string } {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    ATTACHMENT_ERROR_CODES.has(error.code)
  )
}
