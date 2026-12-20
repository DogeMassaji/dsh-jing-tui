import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { ImageAttachmentRef, StoredImageAttachment } from '@deepseek-ai/dsh-attachment'
import { resetCapabilitiesCache, setCapabilities, setCellDimensions } from '@earendil-works/pi-tui'
import { applySessionEvent, emptyTranscriptState } from '../src/adapters/dsh/transcript-fold.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import {
  AttachmentImageCache,
  createImageBlockRenderer,
  type StoredImageAttachmentLike,
} from '../src/ui/image-render.js'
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

const B64_BYTES = Buffer.from(PNG).toString('base64').length

test('image cache bounds entries and base64 bytes with LRU eviction', async () => {
  capabilities('kitty')
  const reads: string[] = []
  const cache = new AttachmentImageCache(
    () => ({
      readImage: async (ref) => {
        reads.push(String(ref.attachmentId))
        return { ref, data: PNG }
      },
    }),
    () => {},
    { maxEntries: 2, maxBase64Bytes: B64_BYTES * 2 },
  )
  const a = { ...REF, attachmentId: 'img-a' as ImageAttachmentRef['attachmentId'] }
  const b = { ...REF, attachmentId: 'img-b' as ImageAttachmentRef['attachmentId'] }
  const c = { ...REF, attachmentId: 'img-c' as ImageAttachmentRef['attachmentId'] }

  cache.get(a)
  await tick()
  cache.get(b)
  await tick()
  assert.equal(cache.entryCount, 2)
  assert.equal(cache.base64ByteCount, B64_BYTES * 2)
  cache.get(a)
  cache.get(c)
  await tick()
  assert.equal(cache.entryCount, 2)
  assert.ok(cache.base64ByteCount <= B64_BYTES * 2)
  assert.deepEqual(reads, ['img-a', 'img-b', 'img-c'])
  assert.equal(cache.get(a)?.state, 'ready', 'touching a kept it over b')
  assert.equal(cache.get(b), undefined, 'b was evicted and starts a fresh load')
  await tick()

  const byteBounded = new AttachmentImageCache(
    () => ({ readImage: async (ref) => ({ ref, data: PNG }) }),
    () => {},
    { maxEntries: 8, maxBase64Bytes: B64_BYTES },
  )
  byteBounded.get(a)
  await tick()
  byteBounded.get(b)
  await tick()
  assert.equal(byteBounded.entryCount, 1)
  assert.equal(byteBounded.base64ByteCount, B64_BYTES)
  assert.equal(byteBounded.get(b)?.state, 'ready')
  assert.equal(byteBounded.get(a), undefined, 'the larger payload evicted the older entry')
  await tick()
})

test('failed image loads are retried after the injected TTL', async () => {
  capabilities('kitty')
  let now = 1_000
  let calls = 0
  let fail = true
  const cache = new AttachmentImageCache(
    () => ({
      readImage: async (ref) => {
        calls += 1
        if (fail) throw new Error('disk offline')
        return { ref, data: PNG }
      },
    }),
    () => {},
    { failureTtlMs: 500, now: () => now },
  )
  assert.equal(cache.get(REF), undefined)
  await tick()
  assert.equal(calls, 1)
  assert.equal(cache.get(REF), undefined)
  await tick()
  assert.equal(calls, 1, 'a failure is cached until the TTL expires')
  now += 499
  cache.get(REF)
  await tick()
  assert.equal(calls, 1)
  now += 1
  fail = false
  cache.get(REF)
  await tick()
  assert.equal(calls, 2, 'expired failures retry instead of latching')
  assert.equal(cache.get(REF)?.state, 'ready')
})

test('image cache clear cancels in-flight loads and invalidates components', async () => {
  capabilities('kitty')
  let resolveRead: ((value: StoredImageAttachmentLike) => void) | undefined
  const cache = new AttachmentImageCache(
    () => ({
      readImage: () =>
        new Promise<StoredImageAttachmentLike>((resolve) => {
          resolveRead = resolve
        }),
    }),
    () => {},
  )
  cache.get(REF)
  assert.equal(cache.entryCount, 1)
  cache.clear()
  assert.equal(cache.entryCount, 0)
  resolveRead?.({ ref: REF, data: PNG })
  await tick()
  assert.equal(cache.entryCount, 0, 'a stale load cannot repopulate a cleared cache')
  assert.equal(cache.base64ByteCount, 0)
})

test('capability changes invalidate cached images and reload them', async () => {
  capabilities('kitty')
  let reads = 0
  const cache = new AttachmentImageCache(
    () => ({
      readImage: async (ref) => {
        reads += 1
        return { ref, data: PNG }
      },
    }),
    () => {},
  )
  const render = createImageBlockRenderer(cache, theme, imageOptions)
  render([REF], 40)
  await tick()
  assert.match(render([REF], 40).join('\n'), /\u001b_G/)
  assert.equal(reads, 1)

  capabilities('iterm2')
  assert.match(render([REF], 40).join('\n'), /\[Image:/, 'the changed capability drops cached bytes first')
  await tick()
  assert.match(render([REF], 40).join('\n'), /\u001b\]1337;File=/)
  assert.equal(reads, 2, 'the image reloads through the new capability path')
})

test('image components share the cache entry bound and release on eviction and clear', async () => {
  capabilities('kitty')
  const reads: string[] = []
  const cache = new AttachmentImageCache(
    () => ({
      readImage: async (ref) => {
        reads.push(String(ref.attachmentId))
        return { ref, data: PNG }
      },
    }),
    () => {},
    { maxEntries: 1 },
  )
  const render = createImageBlockRenderer(cache, theme, imageOptions)
  const other = { ...REF, attachmentId: 'img-other' as ImageAttachmentRef['attachmentId'] }
  render([REF], 40)
  await tick()
  assert.match(render([REF], 40).join('\n'), /\u001b_G/)
  render([other], 40)
  await tick()
  assert.match(render([other], 40).join('\n'), /\u001b_G/)
  assert.equal(cache.entryCount, 1)
  render([REF], 40)
  await tick()
  assert.equal(reads.length, 3, 'the evicted component is rebuilt from a fresh load')
  cache.clear()
  assert.equal(cache.entryCount, 0)
  assert.equal(cache.base64ByteCount, 0)
})

test('oversized images stay cached as a non-cacheable failure instead of reloading every frame', async () => {
  capabilities('kitty')
  let now = 1_000
  let reads = 0
  let changes = 0
  const evicted: string[] = []
  const cache = new AttachmentImageCache(
    () => ({
      readImage: async (ref) => {
        reads += 1
        return { ref, data: PNG }
      },
    }),
    () => {
      changes += 1
    },
    { maxBase64Bytes: 16, failureTtlMs: 500, now: () => now },
  )
  cache.onEvict((key) => evicted.push(key))
  const render = createImageBlockRenderer(cache, theme, imageOptions)
  assert.match(render([REF], 40).join('\n'), /\[Image:/)
  await tick()
  assert.equal(reads, 1)
  assert.equal(changes, 1)
  assert.equal(cache.entryCount, 1, 'the oversized failure stays recorded')
  assert.equal(cache.base64ByteCount, 0)
  assert.deepEqual(evicted, [])

  for (let frame = 0; frame < 10; frame += 1) {
    assert.match(render([REF], 40).join('\n'), /\[Image:/)
    await tick()
  }
  assert.equal(reads, 1, 'paint frames never re-trigger the oversized read')
  assert.equal(changes, 1)
  assert.deepEqual(evicted, [])

  now += 499
  render([REF], 40)
  await tick()
  assert.equal(reads, 1, 'the oversized failure is cached for the failure TTL')
  now += 1
  render([REF], 40)
  await tick()
  assert.equal(reads, 2, 'an expired oversized failure retries once instead of every frame')
  for (let frame = 0; frame < 5; frame += 1) {
    render([REF], 40)
    await tick()
  }
  assert.equal(reads, 2, 'the retried oversized failure is cached again')
  cache.invalidate()
  assert.equal(cache.entryCount, 0)
})
