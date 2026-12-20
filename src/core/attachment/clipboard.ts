/** Pure clipboard image format helpers shared by platform and UI. */
import type { ClipboardImageMediaType } from '../ports/platform.js'

const SUPPORTED_IMAGE_MIME_TYPES: readonly ClipboardImageMediaType[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]

const PREFERRED_IMAGE_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

export function baseMimeType(value: string): string {
  return value.split(';')[0]?.trim().toLowerCase() ?? value.toLowerCase()
}

export function isSupportedImageMimeType(value: string): value is ClipboardImageMediaType {
  return (SUPPORTED_IMAGE_MIME_TYPES as readonly string[]).includes(baseMimeType(value))
}

/**
 * Pick the first format in pi's preference order, then any image format. A
 * format outside the supported set is still returned so the caller can try a
 * PNG conversion (for example Windows DIB or a macOS TIFF screenshot).
 */
export function selectPreferredImageMimeType(types: readonly string[]): string | null {
  const normalized = types
    .map((type) => type.trim())
    .filter((type) => type !== '')
    .map((type) => ({ raw: type, base: baseMimeType(type) }))
  for (const preferred of PREFERRED_IMAGE_MIME_TYPES) {
    const match = normalized.find((type) => type.base === preferred)
    if (match !== undefined) return match.raw
  }
  return normalized.find((type) => type.base.startsWith('image/'))?.raw ?? null
}

export function extensionForImageMimeType(mediaType: string): 'png' | 'jpg' | 'webp' | 'gif' | null {
  switch (baseMimeType(mediaType)) {
    case 'image/png':
      return 'png'
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/gif':
      return 'gif'
    default:
      return null
  }
}

/** Magic-byte sniffing; the attachment store still verifies the decoded image. */
export function sniffImageMimeType(data: Uint8Array): string | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg'
  }
  if (data.length >= 6) {
    const head = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0, data[4] ?? 0, data[5] ?? 0)
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (data.length >= 12) {
    const riff = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0)
    const webp = String.fromCharCode(data[8] ?? 0, data[9] ?? 0, data[10] ?? 0, data[11] ?? 0)
    if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp'
  }
  if (data.length >= 2 && data[0] === 0x42 && data[1] === 0x4d) return 'image/bmp'
  if (
    data.length >= 4 &&
    ((data[0] === 0x49 && data[1] === 0x49 && data[2] === 0x2a && data[3] === 0x00) ||
      (data[0] === 0x4d && data[1] === 0x4d && data[2] === 0x00 && data[3] === 0x2a))
  ) {
    return 'image/tiff'
  }
  return null
}

/** True when a pasted POSIX path contains a C0/C1/DEL control byte that must not enter the editor. */
export function hasUnsafePathCharacters(value: string): boolean {
  return /[\u0000-\u001f\u007f-\u009f]/u.test(value)
}
