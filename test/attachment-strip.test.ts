import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { PendingImage } from '../src/dsh/image-attachments.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { AttachmentStrip, formatImageBytes } from '../src/ui/attachment-strip.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const image = (name: string, bytes = 512): PendingImage => ({
  data: new Uint8Array(bytes).fill(1),
  mediaType: 'image/png',
  name,
})

test('renders nothing without pending images', () => {
  const strip = new AttachmentStrip(i18n, theme)
  assert.deepEqual(strip.render(80), [])
  strip.setImages([image('a.png')])
  assert.equal(strip.count, 1)
  strip.setImages([])
  assert.deepEqual(strip.render(80), [])
})

test('lists names, sizes and the removal hint on one row', () => {
  const strip = new AttachmentStrip(i18n, theme)
  strip.setImages([image('a.png'), image('b.png', 2 * 1024 * 1024)])
  const line = stripTerminalSequences(strip.render(100)[0] ?? '')
  assert.match(line, /🖼 2 images/u)
  assert.match(line, /a\.png \(512 B\)/u)
  assert.match(line, /b\.png \(2\.0 MB\)/u)
  assert.match(line, /Backspace on an empty prompt removes the last/u)
})

test('truncates to the viewport width', () => {
  const strip = new AttachmentStrip(i18n, theme)
  strip.setImages([image('very-long-name.png')])
  assert.equal(strip.render(20).length, 1)
  assert.ok(strip.render(20)[0]?.length !== undefined)
  assert.ok(visibleWidth(strip.render(20)[0] ?? '') <= 20)
})

test('formats bytes compactly', () => {
  assert.equal(formatImageBytes(512), '512 B')
  assert.equal(formatImageBytes(2048), '2 KB')
  assert.equal(formatImageBytes(2 * 1024 * 1024), '2.0 MB')
})
