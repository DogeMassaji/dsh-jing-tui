import type { CopyButtonMode } from './transcript-view.js'

/**
 * Copy buttons appear on hover where pi-tui forwards pointer motion. tmux,
 * zellij and screen use button-motion tracking only (no hover move), so keep
 * the button always visible there and fall back to normal click copy.
 */
export function defaultCopyButtonMode(env: NodeJS.ProcessEnv = process.env): CopyButtonMode {
  if (env.TMUX !== undefined || env.ZELLIJ !== undefined || env.STY !== undefined) {
    return 'always'
  }
  const term = (env.TERM ?? '').toLowerCase()
  if (term.startsWith('tmux') || term.startsWith('screen')) return 'always'
  return 'hover'
}
