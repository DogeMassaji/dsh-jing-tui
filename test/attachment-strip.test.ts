import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import type { PendingImage } from '../src/core/attachment/types.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { AttachmentStrip, formatImageBytes } from '../src/ui/attachment-strip.js'
import { createTheme } from '../src/ui/theme.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const image = (name: string, bytes = 512): PendingImage => ({
  data: new Uint8Array(bytes).fill(1),
  mediaType: 'image/png',
  name,
})
const plain = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line).trimEnd())

test('renders nothing without pending images', () => {
  const strip = new AttachmentStrip(i18n, theme)
  assert.deepEqual(strip.render(80), [])
  strip.setImages([image('a.png')])
  assert.equal(strip.count, 1)
  strip.setImages([])
  assert.deepEqual(strip.render(80), [])
})

test('lists numbered rows and the Shift+Tab hint while unfocused', () => {
  const strip = new AttachmentStrip(i18n, theme)
  strip.setImages([image('a.png'), image('b.png', 2 * 1024 * 1024)])
  const lines = plain(strip.render(100))
  assert.equal(lines[0], '🖼 2 images · shift+tab to manage images')
  assert.equal(lines[1], '  1 a.png (512 B)', 'unfocused rows have no selection pointer')
  assert.equal(lines[2], '  2 b.png (2.0 MB)')
  const unfocused = strip.render(100)
  assert.doesNotMatch(unfocused[1] ?? '', /\u001b\[1m/u, 'unfocused rows have no highlighted number')
  assert.ok(unfocused[0]?.includes(theme.muted('🖼 2 images · shift+tab to manage images')))
  assert.ok(unfocused[1]?.includes(theme.muted('  1 a.png (512 B)')), 'unfocused rows are muted')
})

test('focused attachment rows select the whole line and truncate before painting', () => {
  const strip = new AttachmentStrip(i18n, theme)
  strip.setImages([image('a.png'), image('b.png')])
  strip.focused = true
  const raw = strip.render(100)
  assert.equal(raw[1], theme.selected('❯ 1 a.png (512 B)'), 'selected row is one accent-bold span')
  assert.equal(raw[2], theme.muted('  2 b.png (512 B)'), 'unselected row is muted')
  assert.equal(raw[0], theme.muted('🖼 2 images'))
  assert.equal(raw.at(-1), theme.muted('↑/↓ select · backspace/delete remove · shift+tab/esc back'))
  assert.equal(raw[1]?.includes('\u001b[7m'), false)
  assert.equal(raw[1]?.includes('\u001b[48;'), false)

  const long = new AttachmentStrip(i18n, theme)
  long.setImages([image('very-long-file-name.png')])
  long.focused = true
  for (const width of [20, 80, 120]) {
    const line = long.render(width)[1] ?? ''
    const plainLine = stripTerminalSequences(line)
    assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`)
    if (width === 20) {
      assert.match(plainLine, /^❯ 1 /u)
      assert.match(plainLine, /…$/u)
      assert.equal(line, theme.selected(plainLine), 'truncated selected row keeps one selected span')
      assert.equal(line.includes('\u001b[7m'), false)
      assert.equal(line.includes('\u001b[48;'), false)
    }
  }
})

test('shows previews and the navigation hint only while focused', () => {
  const previews: string[] = []
  const strip = new AttachmentStrip(i18n, theme, {
    preview: (pending) => {
      previews.push(pending.name)
      return [`[thumb ${pending.name}]`]
    },
  })
  strip.setImages([image('a.png'), image('b.png')])
  assert.doesNotMatch(plain(strip.render(100)).join('\n'), /\[thumb/u)
  assert.deepEqual(previews, [])

  strip.focused = true
  const lines = plain(strip.render(100))
  assert.deepEqual(lines, [
    '🖼 2 images',
    '❯ 1 a.png (512 B)',
    '[thumb a.png]',
    '  2 b.png (512 B)',
    '[thumb b.png]',
    '↑/↓ select · backspace/delete remove · shift+tab/esc back',
  ])
  assert.deepEqual(previews, ['a.png', 'b.png'])
})

test('reserves every preview row so the next image row cannot be covered', () => {
  const strip = new AttachmentStrip(i18n, theme, {
    preview: () => ['\u001b_Gprotocol', '', ''],
  })
  strip.setImages([image('a.png'), image('b.png')])
  strip.focused = true
  const lines = strip.render(80)
  assert.equal(lines.length, 1 + 2 * 4 + 1, 'header + two sets of (row + 3 preview rows) + nav hint')
  assert.equal(lines[2], '\u001b_Gprotocol')
  assert.equal(lines[3], '')
  assert.equal(lines[4], '')
  assert.match(plain([lines[5] ?? ''])[0] ?? '', /^  2 b\.png/u, 'the second image row stays below the first preview')
})

test('moves the selection with up/down and wraps at the ends', () => {
  let changes = 0
  const strip = new AttachmentStrip(i18n, theme, {
    onChange: () => {
      changes += 1
    },
  })
  strip.setImages([image('a.png'), image('b.png'), image('c.png')])
  strip.focused = true
  assert.equal(strip.selected, 0)
  strip.handleInput('\u001b[B')
  assert.equal(strip.selected, 1)
  strip.handleInput('\u001b[B')
  strip.handleInput('\u001b[B')
  assert.equal(strip.selected, 0, 'down wraps to the first row')
  strip.handleInput('\u001b[A')
  assert.equal(strip.selected, 2, 'up wraps to the last row')
  assert.equal(changes, 4)
})

test('deletes the selected image and keeps the next position selected', () => {
  let images = [image('a.png'), image('b.png'), image('c.png')]
  const removed: number[] = []
  const strip = new AttachmentStrip(i18n, theme, {
    onRemove: (index) => {
      removed.push(index)
      images = images.filter((_, current) => current !== index)
      strip.setImages(images)
    },
  })
  strip.setImages(images)
  strip.focused = true
  strip.handleInput('\u001b[B')
  strip.handleInput('\u007f')
  assert.deepEqual(removed, [1])
  assert.deepEqual(
    images.map((item) => item.name),
    ['a.png', 'c.png'],
  )
  assert.equal(strip.selected, 1, 'the row that followed the removed image is selected')

  strip.handleInput('\u001b[3~')
  assert.deepEqual(
    images.map((item) => item.name),
    ['a.png'],
  )
  assert.equal(strip.selected, 0, 'removing the tail clamps to the new tail')

  strip.handleInput('\u007f')
  assert.deepEqual(images, [])
  assert.equal(strip.selected, 0)
  assert.deepEqual(strip.render(80), [])
})

test('clamps the selection when the image list shrinks', () => {
  const strip = new AttachmentStrip(i18n, theme)
  strip.setImages([image('a.png'), image('b.png'), image('c.png')])
  strip.focused = true
  strip.handleInput('\u001b[B')
  strip.handleInput('\u001b[B')
  assert.equal(strip.selected, 2)
  strip.setImages([image('a.png')])
  assert.equal(strip.selected, 0)
})

test('leaves the strip on Shift+Tab or Escape', () => {
  let exits = 0
  const strip = new AttachmentStrip(i18n, theme, {
    onExit: () => {
      exits += 1
    },
  })
  strip.setImages([image('a.png')])
  strip.focused = true
  strip.handleInput('\u001b[Z')
  strip.handleInput('\u001b')
  strip.handleInput('\t')
  assert.equal(exits, 2, 'plain Tab does not exit')
})

test('truncates every text row to the viewport width', () => {
  const strip = new AttachmentStrip(i18n, theme)
  strip.setImages([image('very-long-name.png'), image('another-long-name.png')])
  for (const width of [20, 40, 80, 120]) {
    for (const line of strip.render(width)) assert.ok(visibleWidth(line) <= width)
  }
  strip.focused = true
  for (const width of [20, 80, 120]) {
    for (const line of strip.render(width)) assert.ok(visibleWidth(line) <= width)
  }
})

test('emits no ANSI when colours are disabled', () => {
  const strip = new AttachmentStrip(i18n, createTheme('256color', false))
  strip.setImages([image('a.png'), image('b.png')])
  strip.focused = true
  const text = strip.render(80).join('\n')
  assert.match(text, /❯ 1 a\.png/u)
  assert.match(text, /shift\+tab/u)
  assert.doesNotMatch(text, /\u001b/u)
})

test('formats bytes compactly', () => {
  assert.equal(formatImageBytes(512), '512 B')
  assert.equal(formatImageBytes(2048), '2 KB')
  assert.equal(formatImageBytes(2 * 1024 * 1024), '2.0 MB')
})
