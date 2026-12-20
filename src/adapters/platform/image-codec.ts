import { getCapabilities, setImageTranscoder } from '@earendil-works/pi-tui'
import type { ImageCodec } from '../../core/ports/platform.js'

type PhotonModule = typeof import('@silvia-odwyer/photon-node')

let photonModule: PhotonModule | undefined
let photonLoad: Promise<PhotonModule | undefined> | undefined
let transcoderLoad: Promise<boolean> | undefined
let transcoderRegistered = false

/**
 * Load Photon lazily. The WASM module is only needed when a non-PNG image has
 * to be drawn on a Kitty terminal or converted from an unsupported clipboard
 * format; iTerm2 and plain text never pay for it.
 */
export async function loadPhoton(): Promise<PhotonModule | undefined> {
  if (photonModule !== undefined) return photonModule
  if (photonLoad !== undefined) return photonLoad
  photonLoad = import('@silvia-odwyer/photon-node')
    .then((module) => {
      photonModule = module
      return module
    })
    .catch(() => undefined)
  return photonLoad
}

function encodePng(photon: PhotonModule, bytes: Uint8Array): Uint8Array | undefined {
  let image: InstanceType<PhotonModule['PhotonImage']> | undefined
  try {
    image = photon.PhotonImage.new_from_byteslice(bytes)
    return image.get_bytes()
  } catch {
    return undefined
  } finally {
    image?.free()
  }
}

/** Convert any raster Photon can decode into PNG; undefined when unavailable. */
export async function convertImageBytesToPng(bytes: Uint8Array): Promise<Uint8Array | undefined> {
  const photon = await loadPhoton()
  if (photon === undefined) return undefined
  return encodePng(photon, bytes)
}

/**
 * Register a synchronous PNG transcoder for pi-tui's Kitty renderer. Kitty
 * only accepts PNG (`f=100`); DSH may normalize tool images to JPEG/WebP.
 * `onRegistered` runs once after a successful load so the caller can rebuild
 * images that initially fell back to text.
 */
export function ensurePngTranscoder(onRegistered: () => void): void {
  if (transcoderRegistered || getCapabilities().images !== 'kitty') return
  transcoderLoad ??= loadPhoton().then((photon) => {
    if (photon === undefined) return false
    setImageTranscoder((base64Data) => {
      const png = encodePng(photon, new Uint8Array(Buffer.from(base64Data, 'base64')))
      return png === undefined ? null : Buffer.from(png).toString('base64')
    })
    transcoderRegistered = true
    return true
  })
  void transcoderLoad.then((registered) => {
    if (registered) onRegistered()
  })
}

/** Build the core image codec port backed by lazy Photon loading. */
export function createImageCodec(): ImageCodec {
  return { convertImageBytesToPng, ensurePngTranscoder }
}
