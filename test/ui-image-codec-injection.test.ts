import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { resetCapabilitiesCache, setCapabilities, setCellDimensions } from '@earendil-works/pi-tui'
import type { ImageAttachmentRef } from '../src/core/attachment/types.js'
import type { ImageCodec } from '../src/core/ports/platform.js'
import { createImageLineCodec } from '../src/core/text/sanitize.js'
import { AttachmentImageCache, createImageBlockRenderer } from '../src/ui/image-render.js'
import { createPendingImagePreview } from '../src/ui/pending-image-preview.js'
import { createTheme } from '../src/ui/theme.js'

const PNG = new Uint8Array(readFileSync(new URL('../docs/assets/Jing-logo.png', import.meta.url)))
const REF: ImageAttachmentRef = {
  attachmentId: 'img-1',
  mediaType: 'image/png',
  bytes: PNG.length,
  width: 16,
  height: 16,
}

function kitty(): void {
  setCellDimensions({ widthPx: 9, heightPx: 18 })
  setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true })
}

test('injected image line codec nonce marks trusted rows and rejects another codec', async () => {
  kitty()
  const codecA = createImageLineCodec('nonce-a')
  const codecB = createImageLineCodec('nonce-b')
  const cache = new AttachmentImageCache(
    () => ({ readImage: async (ref) => ({ ref, data: PNG }) }),
    () => {},
  )
  const renderer = createImageBlockRenderer(cache, createTheme('256color'), { imageLineCodec: codecA })
  renderer([REF], 40)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const rendered = renderer([REF], 40)
  const marked = rendered.find((line) => codecA.isMarked(line))
  assert.ok(marked !== undefined, 'renderer marks image rows with the injected codec')
  const trusted = codecA.sanitizeLines([marked])
  assert.ok(trusted[0]?.includes('\u001b_G'))
  const rejected = codecB.sanitizeLines([marked])
  assert.equal(rejected[0]?.includes('\u001b_G'), false)
  assert.equal(rejected[0]?.includes('jing:image:nonce-a'), true, 'forged marker text is plain text')
  resetCapabilitiesCache()
})

test('pending preview uses the injected image codec transcoder hook', () => {
  kitty()
  let registered = 0
  const codec: ImageCodec = {
    convertImageBytesToPng: async () => undefined,
    ensurePngTranscoder: () => {
      registered += 1
    },
  }
  const preview = createPendingImagePreview(createTheme('256color'), () => {}, { imageCodec: codec })
  assert.deepEqual(
    preview({ name: 'a.jpg', mediaType: 'image/jpeg', data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) }, 20),
    [],
  )
  assert.equal(registered, 1)
  resetCapabilitiesCache()
})
