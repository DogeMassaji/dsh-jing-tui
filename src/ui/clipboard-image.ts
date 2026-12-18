import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getNativeClipboard } from '@earendil-works/pi-tui'
import { convertImageBytesToPng } from './image-convert.js'

/** Raster formats the paste path accepts after MIME sniffing. */
export type ClipboardImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface ClipboardImage {
  data: Uint8Array
  mediaType: ClipboardImageMediaType
}

/**
 * One clipboard read. `files` is the macOS Finder case: the clipboard holds a
 * file URL list, not pixels. `image` is a raster prepared for `read_image`.
 */
export type ClipboardPaste =
  | { kind: 'files'; paths: readonly string[] }
  | { kind: 'image'; image: ClipboardImage }
  | { kind: 'text'; text: string }
  | null

/** Injectable seam used by App and tests; null means the clipboard is empty. */
export interface ClipboardPasteSource {
  read(signal?: AbortSignal): Promise<ClipboardPaste>
}

const SUPPORTED_IMAGE_MIME_TYPES: readonly ClipboardImageMediaType[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]

const PREFERRED_IMAGE_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

const LIST_TIMEOUT_MS = 1_000
const DATA_TIMEOUT_MS = 5_000
const NATIVE_TIMEOUT_MS = 5_000
const MAX_CLIPBOARD_BYTES = 64 * 1024 * 1024

function baseMimeType(value: string): string {
  return value.split(';')[0]?.trim().toLowerCase() ?? value.toLowerCase()
}

export function isSupportedImageMimeType(value: string): value is ClipboardImageMediaType {
  return (SUPPORTED_IMAGE_MIME_TYPES as readonly string[]).includes(baseMimeType(value))
}

/**
 * Pick the first format in pi's preference order, then any image format. A
 * format outside the supported set is still returned so the caller can try a
 * PNG conversion (for example Windows DIB or a macOS TIFF screenshot).
 */
export function selectPreferredImageMimeType(types: readonly string[]): string | null {
  const normalized = types
    .map((type) => type.trim())
    .filter((type) => type !== '')
    .map((type) => ({ raw: type, base: baseMimeType(type) }))
  for (const preferred of PREFERRED_IMAGE_MIME_TYPES) {
    const match = normalized.find((type) => type.base === preferred)
    if (match !== undefined) return match.raw
  }
  return normalized.find((type) => type.base.startsWith('image/'))?.raw ?? null
}

export function extensionForImageMimeType(mediaType: string): 'png' | 'jpg' | 'webp' | 'gif' | null {
  switch (baseMimeType(mediaType)) {
    case 'image/png':
      return 'png'
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/gif':
      return 'gif'
    default:
      return null
  }
}

/** Magic-byte sniffing; the attachment store still verifies the decoded image. */
export function sniffImageMimeType(data: Uint8Array): string | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg'
  }
  if (data.length >= 6) {
    const head = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0, data[4] ?? 0, data[5] ?? 0)
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (data.length >= 12) {
    const riff = String.fromCharCode(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0)
    const webp = String.fromCharCode(data[8] ?? 0, data[9] ?? 0, data[10] ?? 0, data[11] ?? 0)
    if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp'
  }
  if (data.length >= 2 && data[0] === 0x42 && data[1] === 0x4d) return 'image/bmp'
  if (
    data.length >= 4 &&
    ((data[0] === 0x49 && data[1] === 0x49 && data[2] === 0x2a && data[3] === 0x00) ||
      (data[0] === 0x4d && data[1] === 0x4d && data[2] === 0x00 && data[3] === 0x2a))
  ) {
    return 'image/tiff'
  }
  return null
}

/** True when a pasted POSIX path contains a control byte that must not enter the editor. */
export function hasUnsafePathCharacters(value: string): boolean {
  return /[\u0000-\u001f\u007f]/u.test(value)
}

/**
 * Persist one clipboard image under a unique, owner-only temp path. The path is
 * what the editor sees, mirroring pi: the model reads it with `read_image`.
 */
export async function writeClipboardImage(image: ClipboardImage, directory: string = tmpdir()): Promise<string> {
  const extension = extensionForImageMimeType(image.mediaType)
  if (extension === null) throw new Error(`unsupported clipboard image type: ${image.mediaType}`)
  const path = join(directory, `jing-clipboard-${randomUUID()}.${extension}`)
  await writeFile(path, image.data, { mode: 0o600, flag: 'wx' })
  return path
}

interface RawClipboardImage {
  bytes: Uint8Array
  mimeType: string
}

function isWsl(env: NodeJS.ProcessEnv): boolean {
  return env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined
}

function isWayland(env: NodeJS.ProcessEnv): boolean {
  return env.WAYLAND_DISPLAY !== undefined || env.XDG_SESSION_TYPE === 'wayland'
}

function run(
  command: string,
  args: readonly string[],
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      {
        encoding: 'buffer',
        timeout: options.timeoutMs,
        maxBuffer: MAX_CLIPBOARD_BYTES,
        windowsHide: true,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
      (error, stdout) => {
        // ENOENT, a timeout, or a tool-level failure all mean "unavailable";
        // the caller can then fall through to the next backend.
        resolve(error === null ? stdout : undefined)
      },
    )
  })
}

async function readNativeImage(): Promise<RawClipboardImage | null | undefined> {
  const clipboard = getNativeClipboard()
  if (clipboard === undefined) return undefined
  try {
    const bytes = await withTimeout(clipboard.getImage(), NATIVE_TIMEOUT_MS)
    if (bytes === null || bytes === undefined) return bytes
    if (bytes.length === 0) return null
    const mimeType = sniffImageMimeType(bytes)
    return mimeType === null ? null : { bytes, mimeType }
  } catch {
    return undefined
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('clipboard read timed out')), timeoutMs)
    timer.unref?.()
    void promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function readWlPasteImage(signal?: AbortSignal): Promise<RawClipboardImage | null | undefined> {
  const list = await run('wl-paste', ['--list-types'], {
    timeoutMs: LIST_TIMEOUT_MS,
    ...(signal === undefined ? {} : { signal }),
  })
  if (list === undefined) return undefined
  const selected = selectPreferredImageMimeType(list.toString('utf8').split(/\r?\n/))
  if (selected === null) return null
  const data = await run('wl-paste', ['--type', selected, '--no-newline'], {
    timeoutMs: DATA_TIMEOUT_MS,
    ...(signal === undefined ? {} : { signal }),
  })
  if (data === undefined) return undefined
  if (data.length === 0) return null
  return { bytes: new Uint8Array(data), mimeType: baseMimeType(selected) }
}

async function readXclipImage(signal?: AbortSignal): Promise<RawClipboardImage | null | undefined> {
  const targets = await run('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o'], {
    timeoutMs: LIST_TIMEOUT_MS,
    ...(signal === undefined ? {} : { signal }),
  })
  if (targets === undefined) return undefined
  const selected = selectPreferredImageMimeType(targets.toString('utf8').split(/\r?\n/))
  if (selected === null) return null
  const data = await run('xclip', ['-selection', 'clipboard', '-t', selected, '-o'], {
    timeoutMs: DATA_TIMEOUT_MS,
    ...(signal === undefined ? {} : { signal }),
  })
  if (data === undefined) return undefined
  if (data.length === 0) return null
  return { bytes: new Uint8Array(data), mimeType: baseMimeType(selected) }
}

async function readWlPasteText(signal?: AbortSignal): Promise<string | null | undefined> {
  const data = await run('wl-paste', ['--no-newline'], {
    timeoutMs: DATA_TIMEOUT_MS,
    ...(signal === undefined ? {} : { signal }),
  })
  if (data === undefined) return undefined
  return data.length === 0 ? null : data.toString('utf8')
}

async function readXclipText(signal?: AbortSignal): Promise<string | null | undefined> {
  const data = await run('xclip', ['-selection', 'clipboard', '-o'], {
    timeoutMs: DATA_TIMEOUT_MS,
    ...(signal === undefined ? {} : { signal }),
  })
  if (data === undefined) return undefined
  return data.length === 0 ? null : data.toString('utf8')
}

async function readNativeText(): Promise<string | null | undefined> {
  const clipboard = getNativeClipboard()
  if (clipboard === undefined) return undefined
  try {
    const text = await withTimeout(clipboard.getText(), NATIVE_TIMEOUT_MS)
    if (text === null || text === undefined) return text
    return text === '' ? null : text
  } catch {
    return undefined
  }
}

async function readNativeFilePaths(): Promise<readonly string[] | null | undefined> {
  const clipboard = getNativeClipboard()
  if (clipboard?.getFilePaths === undefined) return undefined
  try {
    return await withTimeout(clipboard.getFilePaths(), NATIVE_TIMEOUT_MS)
  } catch {
    return undefined
  }
}

/** Convert a raw clipboard raster into one of the four formats `read_image` accepts. */
async function prepareImage(raw: RawClipboardImage): Promise<ClipboardImage | null> {
  if (isSupportedImageMimeType(raw.mimeType)) {
    return { data: raw.bytes, mediaType: raw.mimeType }
  }
  const png = await convertImageBytesToPng(raw.bytes)
  if (png === undefined) return null
  return { data: png, mediaType: 'image/png' }
}

/**
 * System clipboard reader. Backend order follows pi:
 * Wayland `wl-paste` → X11 `xclip` → native helper; macOS/Windows native only.
 * Every backend distinguishes "unavailable" (undefined) from "no image" (null)
 * so an empty Wayland clipboard cannot fall through to stale X11 contents.
 */
export class SystemClipboardPaste implements ClipboardPasteSource {
  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  async read(signal?: AbortSignal): Promise<ClipboardPaste> {
    if (this.env.TERMUX_VERSION !== undefined) return null

    const paths = await readNativeFilePaths()
    if (paths !== null && paths !== undefined && paths.length > 0) {
      return { kind: 'files', paths }
    }

    const image = await this.readImage(signal)
    if (image !== null) return { kind: 'image', image }

    const text = await this.readText(signal)
    if (text !== null) return { kind: 'text', text }
    return null
  }

  private async readImage(signal?: AbortSignal): Promise<ClipboardImage | null> {
    let raw: RawClipboardImage | null | undefined
    if (this.platform === 'linux') {
      raw = isWayland(this.env) || isWsl(this.env) ? await readWlPasteImage(signal) : undefined
      if (raw === undefined) raw = await readXclipImage(signal)
      if (raw === undefined) raw = await readNativeImage()
    } else {
      raw = await readNativeImage()
    }
    if (raw === null || raw === undefined) return null
    return prepareImage(raw)
  }

  private async readText(signal?: AbortSignal): Promise<string | null> {
    if (this.platform === 'linux') {
      let text: string | null | undefined
      if (isWayland(this.env) || isWsl(this.env)) text = await readWlPasteText(signal)
      if (text === undefined) text = await readXclipText(signal)
      if (text === undefined) text = await readNativeText()
      return text ?? null
    }
    return (await readNativeText()) ?? null
  }
}

export function createSystemClipboardPaste(): ClipboardPasteSource {
  return new SystemClipboardPaste()
}
