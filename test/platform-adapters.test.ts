import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageCodec } from '../src/core/ports/platform.js'
import { SystemClipboardPaste } from '../src/adapters/platform/clipboard.js'
import { createImageCodec } from '../src/adapters/platform/image-codec.js'
import { createSystemNonce, systemNonce } from '../src/adapters/platform/nonce.js'

test('platform nonce source produces unique non-empty values', () => {
  const source = createSystemNonce()
  const first = source.next()
  const second = source.next()
  assert.ok(first.length > 0)
  assert.notEqual(first, second)
  assert.notEqual(systemNonce.next(), systemNonce.next())
})

test('platform image codec implements the core port and degrades on invalid bytes', async () => {
  const codec: ImageCodec = createImageCodec()
  assert.equal(await codec.convertImageBytesToPng(Buffer.from('not an image')), undefined)
})

test('clipboard injected command failure degrades to the native backend', async () => {
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: {},
    exec: async () => {
      throw new Error('xclip unavailable')
    },
    native: () => ({
      getImage: async () => null,
      getText: async () => 'fallback',
    }),
    timeouts: { listMs: 5, dataMs: 5, nativeMs: 50 },
  })
  assert.deepEqual(await paste.read(), { kind: 'text', text: 'fallback' })
})
