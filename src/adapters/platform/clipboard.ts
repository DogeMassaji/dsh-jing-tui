import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { open, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getNativeClipboard, type NativeClipboard } from '@earendil-works/pi-tui'
import { convertImageBytesToPng } from './image-codec.js'
import type { ClipboardImage, ClipboardPaste, ClipboardPasteSource } from '../../core/ports/platform.js'
import {
  baseMimeType,
  extensionForImageMimeType,
  isSupportedImageMimeType,
  selectPreferredImageMimeType,
  sniffImageMimeType,
} from '../../core/attachment/clipboard.js'

export type {
  ClipboardImage,
  ClipboardImageMediaType,
  ClipboardPaste,
  ClipboardPasteSource,
} from '../../core/ports/platform.js'
export {
  extensionForImageMimeType,
  hasUnsafePathCharacters,
  isSupportedImageMimeType,
  selectPreferredImageMimeType,
  sniffImageMimeType,
} from '../../core/attachment/clipboard.js'

const MAX_CLIPBOARD_BYTES = 64 * 1024 * 1024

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

const FILE_LIST_MIME_TYPES: readonly string[] = ['text/uri-list', 'x-special/gnome-copied-files']

/** Per-read cache shared by the Linux clipboard backends so targets are listed once. */
interface LinuxClipboardReadContext {
  waylandTypes?: Promise<readonly string[] | undefined>
  xclipTargets?: Promise<readonly string[] | undefined>
}

function splitMimeTypeList(data: Buffer): readonly string[] {
  return data.toString('utf8').split(/\r?\n/u)
}

function selectFileListMimeType(types: readonly string[]): string | null {
  const normalized = types
    .map((type) => type.trim())
    .filter((type) => type !== '')
    .map((type) => ({ raw: type, base: baseMimeType(type) }))
  for (const preferred of FILE_LIST_MIME_TYPES) {
    const match = normalized.find((type) => type.base === preferred)
    if (match !== undefined) return match.raw
  }
  return null
}

/**
 * Parse a `text/uri-list` or `x-special/gnome-copied-files` payload into local
 * paths. Comments, blank lines, the GNOME copy/cut verb and non-local URIs are
 * skipped; malformed percent escapes are ignored with the offending line.
 */
export function parseFileUriList(value: string): string[] {
  const paths: string[] = []
  const lines = value.split(/\r?\n/u)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? ''
    if (line === '' || line.startsWith('#')) continue
    if (index === 0 && (line === 'copy' || line === 'cut')) continue
    if (!/^file:/iu.test(line)) continue
    try {
      paths.push(fileURLToPath(line))
    } catch {
      // Ignore malformed or non-local file URIs.
    }
  }
  return paths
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

async function readWaylandTypes(
  run: CommandRun,
  signal: AbortSignal | undefined,
  context: LinuxClipboardReadContext,
): Promise<readonly string[] | undefined> {
  context.waylandTypes ??= (async () => {
    const list = await run('wl-paste', ['--list-types'], { kind: 'list', signal })
    if (list === undefined) return undefined
    return splitMimeTypeList(list)
  })()
  return context.waylandTypes
}

async function readXclipTargets(
  run: CommandRun,
  signal: AbortSignal | undefined,
  context: LinuxClipboardReadContext,
): Promise<readonly string[] | undefined> {
  context.xclipTargets ??= (async () => {
    const targets = await run('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o'], { kind: 'list', signal })
    if (targets === undefined) return undefined
    return splitMimeTypeList(targets)
  })()
  return context.xclipTargets
}

async function readWlPasteImage(
  run: CommandRun,
  signal: AbortSignal | undefined,
  context: LinuxClipboardReadContext,
): Promise<RawClipboardImage | null | undefined> {
  const types = await readWaylandTypes(run, signal, context)
  if (types === undefined) return undefined
  const selected = selectPreferredImageMimeType(types)
  if (selected === null) return null
  const data = await run('wl-paste', ['--type', selected, '--no-newline'], { kind: 'data', signal })
  if (data === undefined) return undefined
  if (data.length === 0) return null
  return { bytes: new Uint8Array(data), mimeType: baseMimeType(selected) }
}

async function readXclipImage(
  run: CommandRun,
  signal: AbortSignal | undefined,
  context: LinuxClipboardReadContext,
): Promise<RawClipboardImage | null | undefined> {
  const targets = await readXclipTargets(run, signal, context)
  if (targets === undefined) return undefined
  const selected = selectPreferredImageMimeType(targets)
  if (selected === null) return null
  const data = await run('xclip', ['-selection', 'clipboard', '-t', selected, '-o'], { kind: 'data', signal })
  if (data === undefined) return undefined
  if (data.length === 0) return null
  return { bytes: new Uint8Array(data), mimeType: baseMimeType(selected) }
}

async function readWlPasteFilePaths(
  run: CommandRun,
  signal: AbortSignal | undefined,
  context: LinuxClipboardReadContext,
): Promise<readonly string[] | null | undefined> {
  const types = await readWaylandTypes(run, signal, context)
  if (types === undefined) return undefined
  const selected = selectFileListMimeType(types)
  if (selected === null) return null
  const data = await run('wl-paste', ['--type', selected, '--no-newline'], { kind: 'data', signal })
  if (data === undefined) return undefined
  if (data.length === 0) return null
  const paths = parseFileUriList(data.toString('utf8'))
  return paths.length === 0 ? null : paths
}

async function readXclipFilePaths(
  run: CommandRun,
  signal: AbortSignal | undefined,
  context: LinuxClipboardReadContext,
): Promise<readonly string[] | null | undefined> {
  const targets = await readXclipTargets(run, signal, context)
  if (targets === undefined) return undefined
  const selected = selectFileListMimeType(targets)
  if (selected === null) return null
  const data = await run('xclip', ['-selection', 'clipboard', '-t', selected, '-o'], { kind: 'data', signal })
  if (data === undefined) return undefined
  if (data.length === 0) return null
  const paths = parseFileUriList(data.toString('utf8'))
  return paths.length === 0 ? null : paths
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
  // Some clipboard owners advertise one MIME type but serve another format
  // (for example image/png carrying a BMP bitmap). Trust the magic bytes so a
  // mislabeled PNG/JPEG/GIF/WebP keeps its real type and other rasters still
  // go through PNG conversion.
  const mimeType = sniffImageMimeType(raw.bytes) ?? raw.mimeType
  if (isSupportedImageMimeType(mimeType)) {
    return { data: raw.bytes, mediaType: mimeType }
  }
  const png = await convertImageBytesToPng(raw.bytes)
  if (png === undefined) return null
  return { data: png, mediaType: 'image/png' }
}

/**
 * Resolve one local clipboard file path as an image when its leading bytes
 * carry a supported raster signature. Non-image files, directories, missing
 * files and oversize files return null; BMP/TIFF and other decodable rasters
 * are normalized to PNG the same way clipboard bitmaps are.
 */
export async function readClipboardImageFile(path: string): Promise<ClipboardImage | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  let mimeType: string | null = null
  try {
    handle = await open(path, 'r')
    const info = await handle.stat()
    if (!info.isFile() || info.size < 2 || info.size > MAX_CLIPBOARD_BYTES) return null
    const head = Buffer.alloc(32)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    mimeType = sniffImageMimeType(head.subarray(0, bytesRead))
  } catch {
    return null
  } finally {
    await handle?.close()
  }
  if (mimeType === null) return null
  try {
    const bytes = await readFile(path)
    if (bytes.length > MAX_CLIPBOARD_BYTES) return null
    return await prepareImage({ bytes: new Uint8Array(bytes), mimeType })
  } catch {
    return null
  }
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

    const linux: LinuxClipboardReadContext = {}
    if (this.platform === 'linux') {
      const commandPaths = await this.readCommandFilePaths(signal, linux)
      if (isAborted(signal)) return null
      if (commandPaths !== null && commandPaths !== undefined && commandPaths.length > 0) {
        return { kind: 'files', paths: commandPaths }
      }
    }

    const image = await this.readImage(signal, native, linux)
    if (isAborted(signal)) return null
    if (image !== null) return { kind: 'image', image }

    const text = await this.readText(signal, native)
    if (isAborted(signal)) return null
    if (text !== null) return { kind: 'text', text }
    return null
  }

  private async readCommandFilePaths(
    signal: AbortSignal | undefined,
    context: LinuxClipboardReadContext,
  ): Promise<readonly string[] | null> {
    if (isWayland(this.env) || isWsl(this.env)) {
      const paths = await readWlPasteFilePaths(this.runCommand, signal, context)
      if (isAborted(signal)) return null
      if (paths !== undefined) return paths
    }
    const paths = await readXclipFilePaths(this.runCommand, signal, context)
    if (isAborted(signal)) return null
    return paths ?? null
  }

  private async readImage(
    signal: AbortSignal | undefined,
    native: NativeClipboard | undefined,
    context: LinuxClipboardReadContext,
  ): Promise<ClipboardImage | null> {
    let raw: RawClipboardImage | null | undefined
    if (this.platform === 'linux') {
      raw =
        isWayland(this.env) || isWsl(this.env) ? await readWlPasteImage(this.runCommand, signal, context) : undefined
      if (isAborted(signal)) return null
      if (raw === undefined) raw = await readXclipImage(this.runCommand, signal, context)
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
