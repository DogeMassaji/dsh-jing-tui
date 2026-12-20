/** Platform nonce source: per-process unpredictable identifiers for image-line markers. */
import { randomUUID } from 'node:crypto'
import type { NonceSource } from '../../core/ports/platform.js'

/** Create a nonce source backed by the platform CSPRNG. */
export function createSystemNonce(): NonceSource {
  return { next: () => randomUUID() }
}

/** Process-wide system nonce source. */
export const systemNonce: NonceSource = createSystemNonce()
