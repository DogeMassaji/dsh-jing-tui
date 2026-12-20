import { spawn } from 'node:child_process'

export function defaultOpenUrl(url: string): void {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return
  } catch {
    return
  }
  const platform = process.platform
  const command = platform === 'darwin' ? 'open' : platform === 'win32' ? 'explorer.exe' : 'xdg-open'
  try {
    // Never go through a shell: explorer.exe opens the URL without cmd
    // interpreting '&', '|', '^' or '%' in the query string.
    const child = spawn(command, [url], { stdio: 'ignore', detached: true })
    child.on('error', () => {})
    child.unref()
  } catch {
    // Best effort only; the URL text remains visible in the modal.
  }
}
