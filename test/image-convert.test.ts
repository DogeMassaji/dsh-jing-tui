import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  Image,
  resetCapabilitiesCache,
  setCapabilities,
  setCellDimensions,
  setImageTranscoder,
} from '@earendil-works/pi-tui'
import { convertImageBytesToPng, ensurePngTranscoder, loadPhoton } from '../src/adapters/platform/image-codec.js'

const PNG = new Uint8Array(readFileSync(new URL('../docs/assets/Jing-logo.png', import.meta.url)))

function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
}

test('converts JPEG bytes to PNG for Kitty terminals', async () => {
  const photon = await loadPhoton()
  assert.ok(photon !== undefined, 'Photon loads from the local dependency')
  const source = photon.PhotonImage.new_from_byteslice(PNG)
  let jpeg: Uint8Array
  try {
    jpeg = source.get_bytes_jpeg(80)
  } finally {
    source.free()
  }
  assert.equal(isPng(jpeg), false)
  const converted = await convertImageBytesToPng(jpeg)
  assert.ok(converted !== undefined)
  assert.equal(isPng(converted), true)
})

test('returns undefined for bytes Photon cannot decode', async () => {
  assert.equal(await convertImageBytesToPng(Buffer.from('not an image')), undefined)
})

test('registers the Photon transcoder so pi-tui can draw a JPEG on Kitty', async () => {
  const photon = await loadPhoton()
  assert.ok(photon !== undefined)
  const source = photon.PhotonImage.new_from_byteslice(PNG)
  let jpeg: Uint8Array
  try {
    jpeg = source.get_bytes_jpeg(80)
  } finally {
    source.free()
  }

  setCellDimensions({ widthPx: 9, heightPx: 18 })
  setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true })
  try {
    let registered = false
    ensurePngTranscoder(() => {
      registered = true
    })
    for (let step = 0; step < 20 && !registered; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    assert.equal(registered, true)
    const image = new Image(
      Buffer.from(jpeg).toString('base64'),
      'image/jpeg',
      { fallbackColor: (text) => text },
      { maxWidthCells: 10 },
    )
    assert.ok(image.render(40).some((line) => line.includes('\u001b_G')))
  } finally {
    setImageTranscoder(undefined)
    resetCapabilitiesCache()
  }
})
