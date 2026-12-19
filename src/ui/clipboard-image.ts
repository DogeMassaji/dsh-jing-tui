import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getNativeClipboard, type NativeClipboard } from '@earendil-works/pi-tui'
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

const LIST_TIMEOUT_MS = 1_000
const DATA_TIMEOUT_MS = 5_000
const NATIVE_TIMEOUT_MS = 5_000

/** Options passed to one clipboard command execution. */
export interface ClipboardCommandOptions {
  readonly timeoutMs: number
  readonly signal?: AbortSignal
}

/**
 * Injectable command runner. `undefined` means the command is unavailable,
 * timed out, was cancelled, or failed; the reader then falls through to the
 * next backend.
 */
export type ClipboardCommandRunner = (
  command: string,
  args: readonly string[],
  options: ClipboardCommandOptions,
) => Promise<Buffer | undefined>

/** Timeouts used by the system clipboard reader; tests can shorten them. */
export interface ClipboardTimeouts {
  readonly listMs: number
  readonly dataMs: number
  readonly nativeMs: number
}

export interface SystemClipboardPasteOptions {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly exec?: ClipboardCommandRunner
  readonly native?: () => NativeClipboard | undefined
  readonly timeouts?: Partial<ClipboardTimeouts>
}

function isWsl(env: NodeJS.ProcessEnv): boolean {
  return env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined
}

function isWayland(env: NodeJS.ProcessEnv): boolean {
  return env.WAYLAND_DISPLAY !== undefined || env.XDG_SESSION_TYPE === 'wayland'
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function defaultCommandRunner(
  command: string,
  args: readonly string[],
  options: ClipboardCommandOptions,
): Promise<Buffer | undefined> {
  if (isAborted(options.signal)) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    try {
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
          // ENOENT, a timeout, cancellation, or a tool-level failure all mean
          // "unavailable"; the caller then falls through to the next backend.
          resolve(error === null ? (stdout as Buffer) : undefined)
        },
      )
    } catch {
      resolve(undefined)
    }
  })
}

async function readNativeImage(
  clipboard: NativeClipboard | undefined,
  timeoutMs: number,
): Promise<RawClipboardImage | null | undefined> {
  if (clipboard === undefined) return undefined
  try {
    const bytes = await withTimeout(clipboard.getImage(), timeoutMs)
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

async function readWlPasteImage(run: CommandRun, signal?: AbortSignal): Promise<RawClipboardImage | null | undefined> {
  const list = await run('wl-paste', ['--list-types'], { kind: 'list', signal })
  if (list === undefined) return undefined
  const selected = selectPreferredImageMimeType(list.toString('utf8').split(/\r?\n/))
  if (selected === null) return null
  const data = await run('wl-paste', ['--type', selected, '--no-newline'], { kind: 'data', signal })
  if (data === undefined) return undefined
  if (data.length === 0) return null
  return { bytes: new Uint8Array(data), mimeType: baseMimeType(selected) }
}

async function readXclipImage(run: CommandRun, signal?: AbortSignal): Promise<RawClipboardImage | null | undefined> {
  const targets = await run('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o'], { kind: 'list', signal })
  if (targets === undefined) return undefined
  const selected = selectPreferredImageMimeType(targets.toString('utf8').split(/\r?\n/))
  if (selected === null) return null
  const data = await run('xclip', ['-selection', 'clipboard', '-t', selected, '-o'], { kind: 'data', signal })
  if (data === undefined) return undefined
  if (data.length === 0) return null
  return { bytes: new Uint8Array(data), mimeType: baseMimeType(selected) }
}

async function readWlPasteText(run: CommandRun, signal?: AbortSignal): Promise<string | null | undefined> {
  const data = await run('wl-paste', ['--no-newline'], { kind: 'data', signal })
  if (data === undefined) return undefined
  return data.length === 0 ? null : data.toString('utf8')
}

async function readXclipText(run: CommandRun, signal?: AbortSignal): Promise<string | null | undefined> {
  const data = await run('xclip', ['-selection', 'clipboard', '-o'], { kind: 'data', signal })
  if (data === undefined) return undefined
  return data.length === 0 ? null : data.toString('utf8')
}

async function readNativeText(
  clipboard: NativeClipboard | undefined,
  timeoutMs: number,
): Promise<string | null | undefined> {
  if (clipboard === undefined) return undefined
  try {
    const text = await withTimeout(clipboard.getText(), timeoutMs)
    if (text === null || text === undefined) return text
    return text === '' ? null : text
  } catch {
    return undefined
  }
}

async function readNativeFilePaths(
  clipboard: NativeClipboard | undefined,
  timeoutMs: number,
): Promise<readonly string[] | null | undefined> {
  if (clipboard?.getFilePaths === undefined) return undefined
  try {
    return await withTimeout(clipboard.getFilePaths(), timeoutMs)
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

type CommandRun = (
  command: string,
  args: readonly string[],
  options: { kind: 'list' | 'data'; signal?: AbortSignal },
) => Promise<Buffer | undefined>

/**
 * System clipboard reader. Backend order follows pi:
 * Wayland `wl-paste` → X11 `xclip` → native helper; macOS/Windows native only.
 * Every backend distinguishes "unavailable" (undefined) from "no image" (null)
 * so an empty Wayland clipboard cannot fall through to stale X11 contents.
 */
export class SystemClipboardPaste implements ClipboardPasteSource {
  private readonly platform: NodeJS.Platform
  private readonly env: NodeJS.ProcessEnv
  private readonly exec: ClipboardCommandRunner
  private readonly nativeProvider: () => NativeClipboard | undefined
  private readonly timeouts: ClipboardTimeouts
  private readonly runCommand: CommandRun

  constructor(options: SystemClipboardPasteOptions | NodeJS.Platform = {}, env: NodeJS.ProcessEnv = process.env) {
    const resolved: SystemClipboardPasteOptions = typeof options === 'string' ? { platform: options, env } : options
    this.platform = resolved.platform ?? process.platform
    this.env = resolved.env ?? process.env
    this.exec = resolved.exec ?? defaultCommandRunner
    this.nativeProvider = resolved.native ?? getNativeClipboard
    this.timeouts = {
      listMs: resolved.timeouts?.listMs ?? LIST_TIMEOUT_MS,
      dataMs: resolved.timeouts?.dataMs ?? DATA_TIMEOUT_MS,
      nativeMs: resolved.timeouts?.nativeMs ?? NATIVE_TIMEOUT_MS,
    }
    this.runCommand = async (command, args, options) => {
      const signal = options.signal
      if (isAborted(signal)) return undefined
      const timeoutMs = options.kind === 'list' ? this.timeouts.listMs : this.timeouts.dataMs
      try {
        return await this.exec(command, args, {
          timeoutMs,
          ...(signal === undefined ? {} : { signal }),
        })
      } catch {
        return undefined
      }
    }
  }

  async read(signal?: AbortSignal): Promise<ClipboardPaste> {
    if (this.env.TERMUX_VERSION !== undefined) return null
    if (isAborted(signal)) return null

    const native = this.nativeProvider()
    const paths = await readNativeFilePaths(native, this.timeouts.nativeMs)
    if (isAborted(signal)) return null
    if (paths !== null && paths !== undefined && paths.length > 0) {
      return { kind: 'files', paths }
    }

    const image = await this.readImage(signal, native)
    if (isAborted(signal)) return null
    if (image !== null) return { kind: 'image', image }

    const text = await this.readText(signal, native)
    if (isAborted(signal)) return null
    if (text !== null) return { kind: 'text', text }
    return null
  }

  private async readImage(
    signal: AbortSignal | undefined,
    native: NativeClipboard | undefined,
  ): Promise<ClipboardImage | null> {
    let raw: RawClipboardImage | null | undefined
    if (this.platform === 'linux') {
      raw = isWayland(this.env) || isWsl(this.env) ? await readWlPasteImage(this.runCommand, signal) : undefined
      if (isAborted(signal)) return null
      if (raw === undefined) raw = await readXclipImage(this.runCommand, signal)
      if (isAborted(signal)) return null
      if (raw === undefined) raw = await readNativeImage(native, this.timeouts.nativeMs)
      if (isAborted(signal)) return null
    } else {
      raw = await readNativeImage(native, this.timeouts.nativeMs)
      if (isAborted(signal)) return null
    }
    if (raw === null || raw === undefined) return null
    return prepareImage(raw)
  }

  private async readText(signal: AbortSignal | undefined, native: NativeClipboard | undefined): Promise<string | null> {
    if (this.platform === 'linux') {
      let text: string | null | undefined
      if (isWayland(this.env) || isWsl(this.env)) text = await readWlPasteText(this.runCommand, signal)
      if (isAborted(signal)) return null
      if (text === undefined) text = await readXclipText(this.runCommand, signal)
      if (isAborted(signal)) return null
      if (text === undefined) text = await readNativeText(native, this.timeouts.nativeMs)
      if (isAborted(signal)) return null
      return text ?? null
    }
    const text = await readNativeText(native, this.timeouts.nativeMs)
    if (isAborted(signal)) return null
    return text ?? null
  }
}

export function createSystemClipboardPaste(options?: SystemClipboardPasteOptions): ClipboardPasteSource {
  return new SystemClipboardPaste(options)
}
