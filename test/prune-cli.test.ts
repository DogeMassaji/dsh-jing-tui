import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { runPrune } from '../src/adapters/platform/prune-cli.js'
import { SESSION_LOCK, SESSION_LOG_ZSTD } from '../src/adapters/platform/session-prune.js'

interface FixtureOptions {
  cwd?: string
  createdAt?: number
  events?: readonly string[]
}

function writeSession(home: string, workspace: string, id: string, options: FixtureOptions = {}): string {
  const dir = join(home, 'sessions', workspace, id)
  mkdirSync(dir, { recursive: true })
  const header = {
    type: 'session',
    version: 4,
    id,
    createdAt: options.createdAt ?? 1_700_000_000_000,
    cwd: options.cwd ?? '/tmp/project',
  }
  const events = (options.events ?? []).map((type, index) => ({ type, seq: index, time: 1, data: {} }))
  const body = `${[JSON.stringify(header), ...events.map((event) => JSON.stringify(event))].join('\n')}\n`
  writeFileSync(join(dir, SESSION_LOG_ZSTD), zstdCompressSync(Buffer.from(body)))
  writeFileSync(join(dir, SESSION_LOCK), '')
  return dir
}

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), 'jing-prune-cli-'))
}

const PRUNE_SCRIPT = fileURLToPath(new URL('../scripts/prune-empty-sessions.ts', import.meta.url))

test('npm run prune -- --help prints usage and exits cleanly', () => {
  const home = tempHome()
  try {
    const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), PRUNE_SCRIPT, '--help'], {
      cwd: tmpdir(),
      env: { ...process.env, DSH_HOME: home },
      encoding: 'utf8',
    })
    assert.equal(result.status, 0)
    const out = result.stdout ?? ''
    assert.match(out, /用法：npm run prune/)
    assert.match(out, /--yes/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('dry-run lists empty sessions and deletes nothing', async () => {
  const home = tempHome()
  try {
    const empty = writeSession(home, 'ws', 'empty-session')
    writeSession(home, 'ws', 'named-session', { events: ['session/title'] })
    writeSession(home, 'ws', 'other-cwd', { cwd: '/tmp/elsewhere' })
    const lines: string[] = []
    const code = await runPrune(['--cwd', '/tmp/project'], {
      out: (line) => lines.push(line),
      err: () => {},
      env: { DSH_HOME: home },
      cwd: '/tmp/project',
      probeLock: async () => false,
    })

    assert.equal(code, 0)
    const text = lines.join('\n')
    assert.match(text, /可删除的空会话：1 个/)
    assert.match(text, /empty-session/)
    assert.match(text, /dry-run：未删除任何文件/)
    assert.equal(existsSync(empty), true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('--yes removes only the candidates and reports the count', async () => {
  const home = tempHome()
  try {
    const empty = writeSession(home, 'ws', 'empty-session')
    const named = writeSession(home, 'ws', 'named-session', { events: ['session/title'] })
    const lines: string[] = []
    const code = await runPrune(['--cwd', '/tmp/project', '--yes'], {
      out: (line) => lines.push(line),
      err: () => {},
      env: { DSH_HOME: home },
      cwd: '/tmp/project',
      probeLock: async () => false,
    })

    assert.equal(code, 0)
    const text = lines.join('\n')
    assert.match(text, /已删除：1 个/)
    assert.equal(existsSync(empty), false)
    assert.equal(existsSync(named), true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('--all crosses workspaces while the default stays in the given cwd', async () => {
  const home = tempHome()
  try {
    const a = writeSession(home, 'ws-a', 'in-a', { cwd: '/tmp/project' })
    const b = writeSession(home, 'ws-b', 'in-b', { cwd: '/tmp/other' })
    const scoped: string[] = []
    await runPrune(['--cwd', '/tmp/project'], {
      out: (line) => scoped.push(line),
      err: () => {},
      env: { DSH_HOME: home },
      cwd: '/tmp/project',
      probeLock: async () => false,
    })
    const scopedText = scoped.join('\n')
    assert.match(scopedText, /可删除的空会话：1 个/)
    const candidates = scopedText.slice(scopedText.indexOf('可删除的空会话'), scopedText.indexOf('跳过：'))
    assert.match(candidates, /  - in-a/)
    assert.doesNotMatch(candidates, /  - in-b/)
    assert.match(scopedText, /另有 1 个其他 workspace 的会话未列出/)
    assert.doesNotMatch(scopedText, /  - in-b/)

    const all: string[] = []
    await runPrune(['--all'], {
      out: (line) => all.push(line),
      err: () => {},
      env: { DSH_HOME: home },
      cwd: '/tmp/project',
      probeLock: async () => false,
    })
    assert.match(all.join('\n'), /in-a/)
    assert.match(all.join('\n'), /in-b/)
    assert.equal(existsSync(a), true)
    assert.equal(existsSync(b), true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('a held writer lock is skipped and left on disk', async () => {
  const home = tempHome()
  try {
    const dir = writeSession(home, 'ws', 'running-session')
    const lines: string[] = []
    const code = await runPrune(['--cwd', '/tmp/project', '--yes'], {
      out: (line) => lines.push(line),
      err: () => {},
      env: { DSH_HOME: home },
      cwd: '/tmp/project',
      probeLock: async (lockPath) => lockPath.includes('/running-session/'),
    })

    assert.equal(code, 0)
    const text = lines.join('\n')
    assert.match(text, /写锁被占用/)
    assert.match(text, /没有可删除的空会话/)
    assert.equal(existsSync(dir), true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('an unreadable session root reports a Chinese error instead of crashing', async () => {
  const home = tempHome()
  try {
    // A file where the session root should be makes readdir fail.
    writeFileSync(join(home, 'sessions'), 'not a directory')
    const errors: string[] = []
    const code = await runPrune(['--all'], {
      out: () => {},
      err: (line) => errors.push(line),
      env: { DSH_HOME: home },
      cwd: '/tmp/project',
      probeLock: async () => false,
    })
    assert.equal(code, 1)
    assert.match(errors.join('\n'), /读取会话目录失败/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('candidate strings are stripped of terminal escapes before printing', async () => {
  const home = tempHome()
  try {
    writeSession(home, 'ws', 'escape-session', { cwd: '/tmp/project\u001b[31mred' })
    const lines: string[] = []
    await runPrune(['--all'], {
      out: (line) => lines.push(line),
      err: () => {},
      env: { DSH_HOME: home },
      cwd: '/tmp/project',
      probeLock: async () => false,
    })
    assert.equal(
      lines.some((line) => line.includes('\u001b')),
      false,
    )
    assert.match(lines.join('\n'), /red/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('an unknown argument exits with the usage error', async () => {
  const lines: string[] = []
  const errors: string[] = []
  const code = await runPrune(['--nope'], {
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    env: { DSH_HOME: tempHome() },
    cwd: '/tmp/project',
    probeLock: async () => false,
  })
  assert.equal(code, 2)
  assert.match(errors.join('\n'), /未知参数：--nope/)
})
