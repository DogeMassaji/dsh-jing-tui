import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { ImageAttachmentRef, StoredImageAttachment } from '@deepseek-ai/dsh-attachment'
import { resetCapabilitiesCache, setCapabilities, setCellDimensions } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { AttachmentImageCache, createImageBlockRenderer } from '../src/ui/image-render.js'
import { createImageLineCodec } from '../src/core/text/sanitize.js'
import { createTheme } from '../src/ui/theme.js'
import { TranscriptView } from '../src/ui/transcript-view.js'
import { toolCall, toolResult } from './fixtures/events.js'

const PNG = new Uint8Array(readFileSync(new URL('../docs/assets/Jing-logo.png', import.meta.url)))
const codec = createImageLineCodec('01234567-89ab-cdef-0123-456789abcdef')
const imageOptions = { imageLineCodec: codec }
const REF: ImageAttachmentRef = {
  attachmentId: 'image-1' as ImageAttachmentRef['attachmentId'],
  mediaType: 'image/png',
  bytes: PNG.length,
  width: 16,
  height: 16,
  name: 'Jing-logo.png',
}
const theme = createTheme('256color')
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function capabilities(images: 'kitty' | 'iterm2' | null): void {
  setCellDimensions({ widthPx: 9, heightPx: 18 })
  setCapabilities({ images, trueColor: true, hyperlinks: true })
}

test('renders a loaded attachment with Kitty and reuses its image id', async () => {
  capabilities('kitty')
  const calls: string[] = []
  const cache = new AttachmentImageCache(
    () => ({
      readImage: async (ref: ImageAttachmentRef): Promise<StoredImageAttachment> => {
        calls.push(String(ref.attachmentId))
        return { ref, data: PNG }
      },
    }),
    () => {},
  )
  const render = createImageBlockRenderer(cache, theme, imageOptions)
  assert.match(render([REF], 40)[0] ?? '', /\[Image:/, 'first paint is a text fallback')

  await tick()
  const first = render([REF], 40)
  const kitty = first.find((line) => line.includes('\u001b_G'))
  assert.ok(kitty !== undefined, 'Kitty row is present')
  assert.match(kitty, /\u0000jing:image:[0-9a-f-]+\u0000/, 'image rows are marked for sanitize')
  const id = /i=(\d+)/.exec(kitty)?.[1]
  assert.ok(id !== undefined)

  const second = render([REF], 40)
  const secondLine = second.find((line) => line.includes('\u001b_G')) ?? ''
  assert.equal(/i=(\d+)/.exec(secondLine)?.[1], id, 'component reuse keeps the Kitty image id')
  assert.equal(calls.length, 1, 'one cache read per attachment')
})

test('renders iTerm2 rows and text fallback without image support', async () => {
  capabilities('iterm2')
  const cache = new AttachmentImageCache(
    () => ({ readImage: async (ref) => ({ ref, data: PNG }) }),
    () => {},
  )
  const render = createImageBlockRenderer(cache, theme, imageOptions)
  render([REF], 40)
  await tick()
  const iterm = render([REF], 40).join('\n')
  assert.match(iterm, /\u001b\]1337;File=/)

  capabilities(null)
  const fallback = createImageBlockRenderer(cache, theme, imageOptions)([REF], 40).join('\n')
  assert.match(fallback, /\[Image:/)
  assert.doesNotMatch(fallback, /\u001b_G|\u001b\]1337/)
})

test('falls back when the attachment read fails', async () => {
  capabilities('kitty')
  let changes = 0
  const cache = new AttachmentImageCache(
    () => ({
      readImage: async () => {
        throw new Error('disk')
      },
    }),
    () => {
      changes += 1
    },
  )
  const render = createImageBlockRenderer(cache, theme, imageOptions)
  assert.match(render([REF], 40).join('\n'), /\[Image:/)
  await tick()
  assert.equal(changes, 1)
  assert.match(render([REF], 40).join('\n'), /\[Image:/)
})

test('falls back when no attachment store is mounted', async () => {
  capabilities('kitty')
  const cache = new AttachmentImageCache(
    () => undefined,
    () => {},
  )
  const render = createImageBlockRenderer(cache, theme, imageOptions)
  assert.match(render([REF], 40).join('\n'), /\[Image:/)
  await tick()
  assert.match(render([REF], 40).join('\n'), /\[Image:/)
})

test('sanitize preserves only marked, structurally valid image rows', () => {
  const kitty = '\u001b_Ga=T,f=100,q=2,i=1;AAAA\u001b\\'
  const chunked = `${kitty}\u001b_Gm=0;BBBB\u001b\\`
  const iterm = '\u001b]1337;File=inline=1:AAAA\u0007'
  assert.deepEqual(codec.sanitizeLines([codec.mark(kitty), codec.mark(iterm)]), [kitty, iterm])
  assert.deepEqual(codec.sanitizeLines([codec.mark(chunked)]), [chunked])
  assert.deepEqual(codec.sanitizeLines([kitty, iterm]), ['', ''])
  const forged = codec.sanitizeLines([codec.mark(`${kitty}\nmore`)])
  assert.equal(forged.length, 1)
  assert.doesNotMatch(forged[0] ?? '', /\u001b|\n/u)
  assert.match(forged[0] ?? '', /more/u)
  assert.deepEqual(codec.sanitizeLines([codec.mark('\u001b_Gnot-an-end')]), [''])
})

test('restores capabilities for the rest of the process', () => {
  resetCapabilitiesCache()
})

test('a folded tool result paints its durable image into the transcript', async () => {
  capabilities('kitty')
  const state = (() => {
    let value = emptyTranscriptState()
    value = applySessionEvent(value, toolCall('call-image', 'read_image', '{"file_path":"/tmp/a.png"}'))
    value = applySessionEvent(
      value,
      toolResult('call-image', 'Read image file [image/png]', {
        images: [{ type: 'image', attachment: REF }],
      }),
    )
    return value
  })()
  const cache = new AttachmentImageCache(
    () => ({ readImage: async (ref) => ({ ref, data: PNG }) }),
    () => {
      view.invalidate()
    },
  )
  const view = new TranscriptView(
    new I18n(en),
    theme,
    () => 1_000,
    createImageBlockRenderer(cache, theme, imageOptions),
    undefined,
    imageOptions,
  )
  view.setState(state, undefined)
  assert.doesNotMatch(view.render(80).join('\n'), /\u001b_G/)
  await tick()
  const lines = view.render(80)
  assert.ok(
    lines.some((line) => line.includes('\u001b_G')),
    'image row reaches the terminal',
  )
  assert.ok(lines.some((line) => line.includes('read_image')))
})

test('a user message with an image block renders inline above the composer', async () => {
  capabilities('kitty')
  const state = applySessionEvent(emptyTranscriptState(), {
    type: 'user/message',
    seq: 1,
    time: 1_000,
    data: {
      id: 'user-image',
      role: 'user',
      content: [
        { type: 'text', text: 'what is this?' },
        { type: 'image', attachment: REF },
      ],
      source: { kind: 'user' },
    },
  } as never)
  const cache = new AttachmentImageCache(
    () => ({ readImage: async (ref) => ({ ref, data: PNG }) }),
    () => {
      view.invalidate()
    },
  )
  const view = new TranscriptView(
    new I18n(en),
    theme,
    () => 1_000,
    createImageBlockRenderer(cache, theme, imageOptions),
    undefined,
    imageOptions,
  )
  view.setState(state, undefined)
  assert.doesNotMatch(view.render(80).join('\n'), /\u001b_G/)
  await tick()
  const lines = view.render(80)
  assert.ok(
    lines.some((line) => line.includes('\u001b_G')),
    'user image row reaches the terminal',
  )
  assert.ok(lines.some((line) => line.includes('what is this?')))
})
