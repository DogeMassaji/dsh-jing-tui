import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const enabled = process.env.DSH_TUI_PTY_SMOKE === '1'
const repoRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)))

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function run(command: string, args: readonly string[], timeout = 5_000) {
  return spawnSync(command, args, { encoding: 'utf8', timeout })
}

test('a real DSH profile boots the TUI in a PTY and restores the terminal on quit (opt-in)', {
  skip: enabled ? false : 'set DSH_TUI_PTY_SMOKE=1 (requires dsh, tmux, and npm run build)',
  timeout: 45_000,
}, async (t) => {
  assert.ok(existsSync(join(repoRoot, 'dist', 'index.js')), 'run npm run build first')
  assert.ok(existsSync(join(repoRoot, 'dist', 'cli', 'jing-tui.js')), 'run npm run build first')
  assert.ok(existsSync(join(repoRoot, 'dist', 'plugin', 'preset-host', 'host.js')), 'run npm run build first')
  const dsh = run('dsh', ['--version'])
  assert.equal(dsh.status, 0, `dsh is required: ${dsh.error?.message ?? dsh.stderr}`)
  const tmuxVersion = run('tmux', ['-V'])
  assert.equal(tmuxVersion.status, 0, `tmux is required: ${tmuxVersion.error?.message ?? tmuxVersion.stderr}`)
  t.diagnostic(`dsh ${dsh.stdout.trim()}; ${tmuxVersion.stdout.trim()}`)

  const home = mkdtempSync(join(tmpdir(), 'jing-pty-smoke-'))
  const socket = `jing-smoke-${process.pid}-${Date.now()}`
  const session = 'smoke'
  const tmux = (...args: string[]): ReturnType<typeof run> => run('tmux', ['-L', socket, ...args])
  const capture = (): string => {
    const result = tmux('capture-pane', '-p', '-t', session)
    return result.status === 0 ? result.stdout : ''
  }
  const waitFor = async (predicate: () => boolean, timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (predicate()) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return predicate()
  }
  try {
    const profileName = 'dsh-jing-tui'
    const profileDir = join(home, 'profiles', profileName)
    mkdirSync(join(profileDir, 'node_modules'), { recursive: true })
    symlinkSync(repoRoot, join(profileDir, 'node_modules', 'dsh-jing-tui'), 'dir')
    writeFileSync(
      join(profileDir, 'package.json'),
      JSON.stringify(
        {
          name: 'dsh-profile-dsh-jing-tui',
          private: true,
          dependencies: { 'dsh-jing-tui': `link:${repoRoot}` },
          dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-jing-tui'] } },
        },
        null,
        2,
      ),
    )
    const launcher = join(home, 'launch-smoke.sh')
    const cli = join(repoRoot, 'dist', 'cli', 'jing-tui.js')
    writeFileSync(
      launcher,
      [
        '#!/bin/sh',
        `DSH_HOME=${shellQuote(home)} ${shellQuote(process.execPath)} ${shellQuote(cli)}`,
        'code=$?',
        `printf '__SMOKE_EXIT__:%s\\n' "$code"`,
        'sleep 30',
        '',
      ].join('\n'),
    )
    chmodSync(launcher, 0o755)
    const started = tmux('new-session', '-d', '-s', session, '-x', '120', '-y', '40', launcher)
    assert.equal(started.status, 0, `could not start the PTY smoke session: ${started.stderr}`)

    const ready = await waitFor(() => {
      const pane = capture()
      return /dsh-jing-tui v/u.test(pane) && /\bstandard\b/u.test(pane)
    }, 20_000)
    assert.ok(ready, `the TUI did not reach its shell/status bar:\n${capture()}`)

    tmux('send-keys', '-t', session, 'C-c')
    let exited = await waitFor(() => capture().includes('__SMOKE_EXIT__:0'), 3_000)
    if (!exited && !capture().includes('__SMOKE_EXIT__:')) {
      tmux('send-keys', '-t', session, 'C-c')
      exited = await waitFor(() => capture().includes('__SMOKE_EXIT__:0'), 7_000)
    }
    assert.ok(exited, `the TUI did not quit cleanly and return to the shell:\n${capture()}`)
  } finally {
    tmux('kill-server')
    rmSync(home, { recursive: true, force: true })
  }
})
