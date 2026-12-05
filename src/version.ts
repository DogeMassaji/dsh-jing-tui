import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Versions shown by the startup banner. Either value may be missing when the
 * surrounding manifest cannot be read; the renderer degrades that field
 * instead of failing the TUI start.
 */
export interface VersionInfo {
  version?: string
  dshVersion?: string
}

/**
 * Read `version` from a package manifest. A missing, unreadable or malformed
 * manifest degrades to `undefined`: version display must never break startup.
 */
export function readPackageVersion(path: string | URL): string | undefined {
  try {
    const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof manifest !== 'object' || manifest === null) return undefined
    const version = (manifest as { version?: unknown }).version
    if (typeof version !== 'string') return undefined
    const trimmed = version.trim()
    return trimmed === '' ? undefined : trimmed
  } catch {
    return undefined
  }
}

/**
 * Version of this package, read from the manifest beside the compiled module.
 * `src/version.ts` and `dist/version.js` sit at the same depth below the
 * package root, so one `..` resolves the manifest in both source and build.
 */
export function ownPackageVersion(): string | undefined {
  return readPackageVersion(new URL('../package.json', import.meta.url))
}

/**
 * Host DSH version. The launcher fills `profileContext.installAnchor` with the
 * owning DSH app's `package.json` path; older or hand-built contexts may hand
 * us the directory instead, so both shapes are accepted.
 */
export function hostDshVersion(profileContext: unknown): string | undefined {
  if (typeof profileContext !== 'object' || profileContext === null) return undefined
  const anchor = (profileContext as { installAnchor?: unknown }).installAnchor
  if (typeof anchor !== 'string' || anchor === '') return undefined
  return readPackageVersion(anchor) ?? readPackageVersion(join(anchor, 'package.json'))
}
