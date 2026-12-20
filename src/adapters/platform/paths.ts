/** DSH profile path resolution (platform adapter). */
import { homedir } from 'node:os'
import { join } from 'node:path'

/** `$DSH_HOME`, falling back to `~/.dsh`. */
export function defaultDshHome(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  return env.DSH_HOME ?? join(home, '.dsh')
}
