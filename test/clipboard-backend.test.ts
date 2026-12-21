import assert from 'node:assert/strict'
import test from 'node:test'
import type { NativeClipboard } from '@earendil-works/pi-tui'
import {
  type ClipboardCommandOptions,
  type ClipboardCommandRunner,
  parseFileUriList,
  SystemClipboardPaste,
} from '../src/adapters/platform/clipboard.js'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01])

/** Minimal valid 1x1 24-bit BMP, used for mislabeled-clipboard tests. */
function bmp1x1(): Buffer {
  const bytes = Buffer.alloc(58)
  bytes.write('BM', 0, 'ascii')
  bytes.writeUInt32LE(58, 2)
  bytes.writeUInt32LE(54, 10)
  bytes.writeUInt32LE(40, 14)
  bytes.writeInt32LE(1, 18)
  bytes.writeInt32LE(1, 22)
  bytes.writeUInt16LE(1, 26)
  bytes.writeUInt16LE(24, 28)
  bytes.writeUInt32LE(4, 34)
  bytes.set([0, 0, 255, 0], 54)
  return bytes
}

function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
}

type Call = { command: string; args: readonly string[]; options: ClipboardCommandOptions }

function runner(
  handler: (command: string, args: readonly string[], options: ClipboardCommandOptions) => Promise<Buffer | undefined>,
): { exec: ClipboardCommandRunner; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    exec: async (command, args, options) => {
      calls.push({ command, args, options })
      return handler(command, args, options)
    },
  }
}

function nativeClipboard(overrides: Partial<NativeClipboard> = {}): NativeClipboard {
  return {
    getText: async () => undefined,
    getImage: async () => undefined,
    ...overrides,
  }
}

test('parses file URI lists into local paths', () => {
  assert.deepEqual(parseFileUriList('file:///tmp/a.png\r\n# comment\n\nfile:///tmp/b%20c.jpg\r\n'), [
    '/tmp/a.png',
    '/tmp/b c.jpg',
  ])
  assert.deepEqual(parseFileUriList('copy\nfile:///tmp/a.png\nfile:///tmp/b.webp\n'), ['/tmp/a.png', '/tmp/b.webp'])
  assert.deepEqual(parseFileUriList('cut\nfile:///tmp/a.png'), ['/tmp/a.png'])
  assert.deepEqual(parseFileUriList('https://example.com/a.png\nfile:///tmp/bad%ZZ\n'), [])
})

test('wayland text/uri-list paste returns local file paths before images and text', async () => {
  const { exec, calls } = runner(async (command, args) => {
    if (command !== 'wl-paste') return undefined
    if (args[0] === '--list-types') return Buffer.from('text/uri-list\nimage/png\ntext/plain\n')
    if (args[0] === '--type' && args[1] === 'text/uri-list') {
      return Buffer.from('file:///tmp/a.png\r\nfile:///tmp/b%20c.jpg\r\n')
    }
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () => undefined,
  })
  assert.deepEqual(await paste.read(), { kind: 'files', paths: ['/tmp/a.png', '/tmp/b c.jpg'] })
  assert.deepEqual(
    calls.map((call) => [call.command, ...call.args]),
    [
      ['wl-paste', '--list-types'],
      ['wl-paste', '--type', 'text/uri-list', '--no-newline'],
    ],
  )
})

test('wayland falls back to the GNOME copied-files target when text/uri-list is absent', async () => {
  const { exec, calls } = runner(async (command, args) => {
    if (command !== 'wl-paste') return undefined
    if (args[0] === '--list-types') return Buffer.from('text/plain\nx-special/gnome-copied-files\n')
    if (args[0] === '--type' && args[1] === 'x-special/gnome-copied-files') {
      return Buffer.from('copy\nfile:///tmp/a.png\n')
    }
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () => undefined,
  })
  assert.deepEqual(await paste.read(), { kind: 'files', paths: ['/tmp/a.png'] })
  assert.deepEqual(
    calls.map((call) => [call.command, ...call.args]),
    [
      ['wl-paste', '--list-types'],
      ['wl-paste', '--type', 'x-special/gnome-copied-files', '--no-newline'],
    ],
  )
})

test('x11 text/uri-list paste returns local file paths', async () => {
  const { exec, calls } = runner(async (command, args) => {
    if (command !== 'xclip') return undefined
    if (args.includes('TARGETS')) return Buffer.from('text/plain\ntext/uri-list\n')
    if (args.includes('text/uri-list')) return Buffer.from('file:///tmp/a.png\n')
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: {},
    exec,
    native: () => undefined,
  })
  assert.deepEqual(await paste.read(), { kind: 'files', paths: ['/tmp/a.png'] })
  assert.deepEqual(
    calls.map((call) => [call.command, ...call.args]),
    [
      ['xclip', '-selection', 'clipboard', '-t', 'TARGETS', '-o'],
      ['xclip', '-selection', 'clipboard', '-t', 'text/uri-list', '-o'],
    ],
  )
})

test('an unusable uri-list target falls through to image and text reads', async () => {
  const { exec } = runner(async (command, args) => {
    if (command !== 'wl-paste') return undefined
    if (args[0] === '--list-types') return Buffer.from('text/uri-list\ntext/plain\n')
    if (args[0] === '--type' && args[1] === 'text/uri-list') return Buffer.from('https://example.com/a.png\n')
    if (args[0] === '--no-newline') return Buffer.from('fallback text')
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () => undefined,
  })
  assert.deepEqual(await paste.read(), { kind: 'text', text: 'fallback text' })
})

test('wayland wl-paste selects the preferred image format and reads its bytes', async () => {
  const { exec, calls } = runner(async (command, args) => {
    if (command !== 'wl-paste') return undefined
    if (args[0] === '--list-types') return Buffer.from('text/plain\nimage/jpeg\nimage/png\n')
    if (args[0] === '--type' && args[1] === 'image/png') return PNG
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () => undefined,
  })
  const result = await paste.read()
  assert.equal(result?.kind, 'image')
  if (result?.kind === 'image') {
    assert.equal(result.image.mediaType, 'image/png')
    assert.deepEqual(result.image.data, new Uint8Array(PNG))
  }
  assert.deepEqual(
    calls.map((call) => [call.command, ...call.args]),
    [
      ['wl-paste', '--list-types'],
      ['wl-paste', '--type', 'image/png', '--no-newline'],
    ],
  )
  assert.equal(calls[0]?.options.timeoutMs, 1_000)
  assert.equal(calls[1]?.options.timeoutMs, 5_000)
})

test('a clipboard claiming image/png but serving BMP converts the actual bytes to PNG', async () => {
  const bmp = bmp1x1()
  const { exec } = runner(async (command, args) => {
    if (command !== 'wl-paste') return undefined
    if (args[0] === '--list-types') return Buffer.from('text/plain\nimage/png\n')
    if (args[0] === '--type' && args[1] === 'image/png') return bmp
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () => undefined,
  })
  const result = await paste.read()
  assert.equal(result?.kind, 'image')
  if (result?.kind === 'image') {
    assert.equal(result.image.mediaType, 'image/png')
    assert.equal(isPng(result.image.data), true)
    assert.notDeepEqual(result.image.data, new Uint8Array(bmp))
  }
})

test('a clipboard claiming image/png but serving JPEG uses the sniffed media type', async () => {
  const { exec } = runner(async (command, args) => {
    if (command !== 'wl-paste') return undefined
    if (args[0] === '--list-types') return Buffer.from('image/png\n')
    if (args[0] === '--type' && args[1] === 'image/png') return JPEG
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () => undefined,
  })
  const result = await paste.read()
  assert.deepEqual(result, {
    kind: 'image',
    image: { data: new Uint8Array(JPEG), mediaType: 'image/jpeg' },
  })
})

test('an empty wayland clipboard does not fall through to stale X11 contents', async () => {
  const { exec, calls } = runner(async (command, args) => {
    if (command !== 'wl-paste') return undefined
    if (args[0] === '--list-types') return Buffer.from('text/plain\n')
    if (args[0] === '--no-newline') return Buffer.from('')
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () => undefined,
  })
  assert.equal(await paste.read(), null)
  assert.equal(
    calls.some((call) => call.command === 'xclip'),
    false,
  )
})

test('unavailable wl-paste falls back to xclip image targets', async () => {
  const { exec, calls } = runner(async (command, args) => {
    if (command === 'wl-paste') return undefined
    if (command === 'xclip' && args.includes('TARGETS')) return Buffer.from('text/plain\nimage/jpeg\n')
    if (command === 'xclip' && args.includes('image/jpeg')) return JPEG
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { XDG_SESSION_TYPE: 'wayland' },
    exec,
    native: () => undefined,
  })
  const result = await paste.read()
  assert.equal(result?.kind, 'image')
  if (result?.kind === 'image') assert.equal(result.image.mediaType, 'image/jpeg')
  assert.deepEqual(
    calls.map((call) => [call.command, ...call.args]),
    [
      ['wl-paste', '--list-types'],
      ['xclip', '-selection', 'clipboard', '-t', 'TARGETS', '-o'],
      ['xclip', '-selection', 'clipboard', '-t', 'image/jpeg', '-o'],
    ],
  )
})

test('xclip timeout or failure falls through to the native clipboard image', async () => {
  const { exec, calls } = runner(async () => undefined)
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: {},
    exec,
    native: () =>
      nativeClipboard({
        getImage: async () => new Uint8Array(PNG),
      }),
  })
  const result = await paste.read()
  assert.equal(result?.kind, 'image')
  if (result?.kind === 'image') assert.equal(result.image.mediaType, 'image/png')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.command, 'xclip')
})

test('native file path lists take priority over images and text', async () => {
  const { exec, calls } = runner(async () => Buffer.from('should-not-be-read'))
  const paste = new SystemClipboardPaste({
    platform: 'darwin',
    env: {},
    exec,
    native: () =>
      nativeClipboard({
        getFilePaths: async () => ['/tmp/a.png', '/tmp/b.png'],
        getImage: async () => {
          throw new Error('image must not be read')
        },
      }),
  })
  const result = await paste.read()
  assert.deepEqual(result, { kind: 'files', paths: ['/tmp/a.png', '/tmp/b.png'] })
  assert.equal(calls.length, 0)
})

test('empty native file lists fall through to native image then text', async () => {
  const withImage = new SystemClipboardPaste({
    platform: 'darwin',
    env: {},
    exec: async () => undefined,
    native: () =>
      nativeClipboard({
        getFilePaths: async () => [],
        getImage: async () => new Uint8Array(PNG),
      }),
  })
  const image = await withImage.read()
  assert.equal(image?.kind, 'image')

  const withText = new SystemClipboardPaste({
    platform: 'darwin',
    env: {},
    exec: async () => undefined,
    native: () =>
      nativeClipboard({
        getFilePaths: async () => null,
        getImage: async () => null,
        getText: async () => 'clipboard text',
      }),
  })
  assert.deepEqual(await withText.read(), { kind: 'text', text: 'clipboard text' })
})

test('empty native text is treated as an empty clipboard', async () => {
  const paste = new SystemClipboardPaste({
    platform: 'darwin',
    env: {},
    exec: async () => undefined,
    native: () =>
      nativeClipboard({
        getImage: async () => null,
        getText: async () => '',
      }),
  })
  assert.equal(await paste.read(), null)
})

test('linux text fallback walks wl-paste, xclip and native in order', async () => {
  const { exec, calls } = runner(async (command, args) => {
    if (command === 'wl-paste' && args[0] === '--list-types') return Buffer.from('text/plain\n')
    if (command === 'wl-paste' && args[0] === '--no-newline') return Buffer.from('') // empty text -> null
    if (command === 'xclip') return undefined
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () =>
      nativeClipboard({
        getImage: async () => null,
        getText: async () => 'native text',
      }),
  })
  const result = await paste.read()
  // Wayland returned an empty text (null), which does not fall through to xclip.
  assert.equal(result, null)
  assert.deepEqual(
    calls.map((call) => [call.command, ...call.args]),
    [
      ['wl-paste', '--list-types'],
      ['wl-paste', '--no-newline'],
    ],
  )

  const fallback = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec: async (command, args) => {
      if (command === 'wl-paste' && args[0] === '--list-types') return Buffer.from('text/plain\n')
      return undefined
    },
    native: () =>
      nativeClipboard({
        getImage: async () => null,
        getText: async () => 'native text',
      }),
  })
  assert.deepEqual(await fallback.read(), { kind: 'text', text: 'native text' })
})

test('pre-aborted and in-flight cancelled signals stop before launching commands', async () => {
  const { exec, calls } = runner(async (_command, _args, options) => {
    if (options.signal?.aborted === true) return undefined
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () => undefined,
  })
  const aborted = new AbortController()
  aborted.abort()
  assert.equal(await paste.read(aborted.signal), null)
  assert.equal(calls.length, 0)

  const controller = new AbortController()
  const pending = paste.read(controller.signal)
  controller.abort()
  assert.equal(await pending, null)
  assert.equal(calls.length, 0, 'a cancellation before dispatch launches no command')

  const forwarded = new AbortController()
  const observed: Array<AbortSignal | undefined> = []
  const { exec: captureExec } = runner(async (_command, _args, options) => {
    observed.push(options.signal)
    return undefined
  })
  const live = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec: captureExec,
    native: () => undefined,
  })
  const reading = live.read(forwarded.signal)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(observed[0], forwarded.signal)
  forwarded.abort()
  assert.equal(await reading, null)
})

test('aborted signals skip native reads too', async () => {
  const controller = new AbortController()
  controller.abort()
  let nativeCalls = 0
  const paste = new SystemClipboardPaste({
    platform: 'darwin',
    env: {},
    exec: async () => undefined,
    native: () => {
      nativeCalls += 1
      return nativeClipboard({ getText: async () => 'never' })
    },
  })
  assert.equal(await paste.read(controller.signal), null)
  assert.equal(nativeCalls, 0)
})

test('cancellation during a command stops before xclip and native fallbacks', async () => {
  const controller = new AbortController()
  let nativeReads = 0
  const { exec, calls } = runner(async (command, args) => {
    if (command === 'wl-paste' && args[0] === '--list-types') {
      controller.abort()
      return undefined
    }
    return undefined
  })
  const paste = new SystemClipboardPaste({
    platform: 'linux',
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    exec,
    native: () =>
      nativeClipboard({
        getImage: async () => {
          nativeReads += 1
          return null
        },
        getText: async () => {
          nativeReads += 1
          return 'stale'
        },
      }),
  })
  assert.equal(await paste.read(controller.signal), null)
  assert.equal(nativeReads, 0, 'native clipboard is not read after cancellation')
  assert.equal(
    calls.some((call) => call.command === 'xclip'),
    false,
  )
})
