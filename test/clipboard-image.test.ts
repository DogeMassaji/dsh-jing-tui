import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  extensionForImageMimeType,
  hasUnsafePathCharacters,
  readClipboardImageFile,
  selectPreferredImageMimeType,
  sniffImageMimeType,
  writeClipboardImage,
} from '../src/adapters/platform/clipboard.js'

const PNG = readFileSync(new URL('../docs/assets/Jing-logo.png', import.meta.url))

test('selects the clipboard image format in pi preference order', () => {
  assert.equal(selectPreferredImageMimeType(['text/plain', 'image/jpeg; charset=binary', 'image/png']), 'image/png')
  assert.equal(selectPreferredImageMimeType(['text/html', 'image/webp', 'image/jpeg']), 'image/jpeg')
  assert.equal(selectPreferredImageMimeType(['image/gif']), 'image/gif')
  assert.equal(selectPreferredImageMimeType(['text/plain']), null)
  assert.equal(selectPreferredImageMimeType(['image/tiff']), 'image/tiff')
})

test('sniffs the formats the paste path handles', () => {
  assert.equal(sniffImageMimeType(PNG), 'image/png')
  assert.equal(sniffImageMimeType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(sniffImageMimeType(Buffer.from('GIF89a')), 'image/gif')
  assert.equal(sniffImageMimeType(Buffer.from('RIFF0000WEBP', 'ascii')), 'image/webp')
  assert.equal(sniffImageMimeType(Buffer.from('BM', 'ascii')), 'image/bmp')
  assert.equal(sniffImageMimeType(Buffer.from([0x49, 0x49, 0x2a, 0x00])), 'image/tiff')
  assert.equal(sniffImageMimeType(Buffer.from('not an image')), null)
})

test('maps supported media types to file extensions', () => {
  assert.equal(extensionForImageMimeType('image/png'), 'png')
  assert.equal(extensionForImageMimeType('image/jpeg'), 'jpg')
  assert.equal(extensionForImageMimeType('image/webp'), 'webp')
  assert.equal(extensionForImageMimeType('image/gif'), 'gif')
  assert.equal(extensionForImageMimeType('image/svg+xml'), null)
})

test('reads a local image file and ignores non-image or missing paths', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jing-clipboard-file-'))
  try {
    const imagePath = join(directory, 'private-photo.png')
    const textPath = join(directory, 'notes.txt')
    writeFileSync(imagePath, PNG)
    writeFileSync(textPath, 'not an image')
    const image = await readClipboardImageFile(imagePath)
    assert.ok(image !== null)
    assert.equal(image.mediaType, 'image/png')
    assert.deepEqual(image.data, new Uint8Array(PNG))
    assert.equal(await readClipboardImageFile(textPath), null)
    assert.equal(await readClipboardImageFile(join(directory, 'missing.png')), null)
    assert.equal(await readClipboardImageFile(directory), null)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('writes the image bytes to a unique owner-only temp path', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jing-clipboard-test-'))
  try {
    const path = await writeClipboardImage({ data: new Uint8Array(PNG), mediaType: 'image/png' }, directory)
    assert.match(path, /jing-clipboard-[0-9a-f-]+\.png$/)
    assert.deepEqual(readFileSync(path), PNG)
    if (process.platform !== 'win32') {
      assert.equal(statSync(path).mode & 0o777, 0o600)
    }
    const second = await writeClipboardImage({ data: new Uint8Array(PNG), mediaType: 'image/png' }, directory)
    assert.notEqual(second, path)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('rejects C0, DEL and C1 control characters in pasted file paths', () => {
  assert.equal(hasUnsafePathCharacters('/tmp/a.png'), false)
  assert.equal(hasUnsafePathCharacters('/tmp/a\u0000.png'), true)
  assert.equal(hasUnsafePathCharacters('/tmp/a\n.png'), true)
  assert.equal(hasUnsafePathCharacters('/tmp/a\u007f.png'), true)
  assert.equal(hasUnsafePathCharacters('/tmp/a\u0085.png'), true)
  assert.equal(hasUnsafePathCharacters('/tmp/a\u009b31m.png'), true)
  assert.equal(hasUnsafePathCharacters('/tmp/a\u009f.png'), true)
})
