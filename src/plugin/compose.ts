/**
 * Composition root for one plugin activation: construct the DSH session host
 * and TuiApp with every platform, DSH and UI port injected here.
 */
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Terminal, TuiAltScreen } from '@earendil-works/pi-tui'
import type { SessionStatusStore } from '../adapters/dsh/session-status.js'
import { DshSessionHost } from '../adapters/dsh/session-host.js'
import {
  createSystemClipboardPaste,
  readClipboardImageFile,
  writeClipboardImage,
} from '../adapters/platform/clipboard.js'
import { readGitBranch } from '../adapters/platform/git.js'
import { createImageCodec } from '../adapters/platform/image-codec.js'
import { createSystemNonce } from '../adapters/platform/nonce.js'
import { defaultOpenUrl } from '../adapters/platform/open-url.js'
import { defaultDshHome } from '../adapters/platform/paths.js'
import { reclaimUnusedSession } from '../adapters/platform/session-reclaim.js'
import { TuiApp } from '../app/tui-app.js'
import { createImageLineCodec } from '../core/text/sanitize.js'
import { en } from '../i18n/en.js'
import { I18n } from '../i18n/index.js'
import type { ClipboardTextWriter } from '../ui/clipboard-text.js'
import type { StartupBannerData } from '../ui/startup-banner.js'
import { createTheme } from '../ui/theme.js'
import { hostDshVersion, ownPackageVersion } from '../version.js'
import { runtimeServices } from './capabilities.js'
import type { BackgroundTokenRateSource } from '../core/ports/session.js'
import type { Config } from './config.js'

/**
 * Version data for the startup banner. The host version is read from the
 * owning DSH manifest the launcher exposes as `profileContext.installAnchor`;
 * when it is unavailable the renderer falls back to `DSH --`.
 */
export function startupBanner(ctx: Context): StartupBannerData {
  const dshVersion = hostDshVersion(ctx.get('profileContext'))
  return {
    version: ownPackageVersion() ?? '--',
    ...(dshVersion === undefined ? {} : { dshVersion }),
  }
}

export interface ComposeTuiOptions {
  readonly ctx: Context
  readonly config?: Config
  readonly env: Readonly<Record<string, string | undefined>>
  readonly terminal: Terminal
  readonly tui: TuiAltScreen
  readonly clipboardText: ClipboardTextWriter
  readonly status: SessionStatusStore
  readonly backgroundTokenRates?: BackgroundTokenRateSource
  readonly onExit: (code: number) => void
  readonly releaseTerminal: () => void
}

export interface ComposedTui {
  readonly runtime: DshSessionHost
  readonly app: TuiApp
}

/** Build the live session host and the interactive TUI for one activation. */
export function composeTui(options: ComposeTuiOptions): ComposedTui {
  const { ctx, config, env, terminal, tui, clipboardText, status, backgroundTokenRates, onExit, releaseTerminal } =
    options
  const services = runtimeServices(ctx, config?.cwd ?? process.cwd(), status, backgroundTokenRates)
  const sessionsRoot = join(defaultDshHome(env), 'sessions')
  const runtime = new DshSessionHost(services, {
    reclaim: (sessionId) => reclaimUnusedSession(sessionId, { root: sessionsRoot }),
  })
  const app = new TuiApp({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme(),
    clipboardText,
    clipboard: createSystemClipboardPaste(),
    pasteDirectory: tmpdir(),
    writeClipboardImage,
    readClipboardImageFile,
    readGitBranch,
    imageCodec: createImageCodec(),
    imageLineCodec: createImageLineCodec(createSystemNonce().next()),
    openUrl: defaultOpenUrl,
    banner: startupBanner(ctx),
    onExit,
    releaseTerminal,
    ...(env.HOME === undefined ? {} : { home: env.HOME }),
  })
  return { runtime, app }
}
