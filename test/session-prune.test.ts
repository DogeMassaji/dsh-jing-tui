import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import {
  emptinessOf,
  findEmptySessions,
  type PruneCandidate,
  probeWriterLock,
  readSessionLog,
  removeEmptySessions,
  SESSION_LOCK,
  SESSION_LOG_PLAIN,
  SESSION_LOG_ZSTD,
} from '../src/adapters/platform/session-prune.js'
import { probePostDisposeLock, reclaimUnusedSession } from '../src/adapters/platform/session-reclaim.js'

interface SessionSpec {
  cwd?: string
  origin?: 'subagent'
  events?: readonly string[]
  plain?: boolean
  headerId?: string
  extraFile?: string
  malformed?: boolean
  /** Write the writer-lock file; enabled by default. */
  lock?: boolean
}

function writeSession(root: string, workspace: string, id: string, spec: SessionSpec = {}): string {
  const dir = join(root, workspace, id)
  mkdirSync(dir, { recursive: true })
  const header = {
    type: 'session',
    version: 4,
    id: spec.headerId ?? id,
    createdAt: 1_700_000_000_000,
    cwd: spec.cwd ?? '/tmp/project',
    ...(spec.origin === undefined ? {} : { origin: spec.origin }),
  }
  const events = (spec.events ?? []).map((type, index) => ({ type, seq: index, time: 1, data: {} }))
  const body = `${[JSON.stringify(header), ...events.map((event) => JSON.stringify(event))].join('\n')}\n`
  if (spec.malformed === true) {
    writeFileSync(join(dir, SESSION_LOG_PLAIN), 'not json\n')
  } else {
    const name = spec.plain === true ? SESSION_LOG_PLAIN : SESSION_LOG_ZSTD
    writeFileSync(join(dir, name), spec.plain === true ? body : zstdCompressSync(Buffer.from(body)))
  }
  if (spec.lock !== false) writeFileSync(join(dir, SESSION_LOCK), '')
  if (spec.extraFile !== undefined) writeFileSync(join(dir, spec.extraFile), 'x')
  return dir
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'jing-prune-'))
}

test('the emptiness predicate keeps anything with a message, turn or title', () => {
  assert.equal(emptinessOf([]), undefined)
  assert.equal(emptinessOf(['permission/preset', 'sandbox/mode', 'approval/policy']), undefined)
  assert.equal(emptinessOf(['agent-preset/selected']), undefined)
  assert.equal(emptinessOf(['session/title']), 'named')
  assert.equal(emptinessOf(['session/title', 'user/message']), 'has-messages')
  assert.equal(emptinessOf(['user/message']), 'has-messages')
  assert.equal(emptinessOf(['assistant/message']), 'has-messages')
  assert.equal(emptinessOf(['turn/start']), 'has-turns')
  assert.equal(emptinessOf(['tool/call']), 'has-events')
  assert.equal(emptinessOf(['goal/change']), 'has-events')
})

test('the default reader parses both compressed and plain artifacts', async () => {
  const root = tempRoot()
  try {
    const zstdDir = writeSession(root, 'ws', 'zstd-session', { events: ['permission/preset'] })
    const plainDir = writeSession(root, 'ws', 'plain-session', { plain: true, events: ['turn/start'] })

    const zstd = await readSessionLog(join(zstdDir, SESSION_LOG_ZSTD))
    assert.equal(zstd.header.id, 'zstd-session')
    assert.deepEqual(zstd.eventTypes, ['permission/preset'])
    assert.equal(zstd.header.cwd, '/tmp/project')

    const plain = await readSessionLog(join(plainDir, SESSION_LOG_PLAIN))
    assert.equal(plain.header.id, 'plain-session')
    assert.deepEqual(plain.eventTypes, ['turn/start'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a malformed log is reported as unreadable instead of throwing the scan', async () => {
  const root = tempRoot()
  try {
    writeSession(root, 'ws', 'broken', { malformed: true })
    const result = await findEmptySessions({
      root,
      cwd: '/tmp/project',
      probeLock: async () => false,
    })
    assert.deepEqual(result.candidates, [])
    assert.deepEqual(
      result.skipped.map((skip) => skip.reason),
      ['unreadable'],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scan keeps only zero-turn unnamed sessions in the requested workspace', async () => {
  const root = tempRoot()
  try {
    writeSession(root, 'ws', 'empty-session', { events: ['permission/preset', 'sandbox/mode', 'approval/policy'] })
    writeSession(root, 'ws', 'empty-plain-session', { plain: true })
    writeSession(root, 'ws', 'named-session', { events: ['permission/preset', 'session/title'] })
    writeSession(root, 'ws', 'messaged-session', { events: ['user/message'] })
    writeSession(root, 'ws', 'turn-session', { events: ['turn/start'] })
    writeSession(root, 'ws', 'subagent-session', { origin: 'subagent' })
    writeSession(root, 'ws', 'other-cwd', { cwd: '/tmp/elsewhere' })
    writeSession(root, 'ws', 'id-mismatch', { headerId: 'different-id' })
    writeSession(root, 'ws', 'extra-files', { extraFile: 'notes.txt' })
    writeSession(root, 'ws', 'locked-session')
    writeSession(root, 'ws', 'unknown-session')
    mkdirSync(join(root, 'ws', 'no-log'), { recursive: true })
    writeFileSync(join(root, 'ws', 'no-log', SESSION_LOCK), '')

    const result = await findEmptySessions({
      root,
      cwd: '/tmp/project',
      probeLock: async (lockPath) => {
        if (lockPath.includes('/locked-session/')) return true
        if (lockPath.includes('/unknown-session/')) return undefined
        return false
      },
    })

    assert.deepEqual(result.candidates.map((candidate) => candidate.id).sort(), [
      'empty-plain-session',
      'empty-session',
    ])
    const byId = new Map(result.skipped.map((skip) => [skip.id, skip.reason]))
    assert.equal(byId.get('named-session'), 'named')
    assert.equal(byId.get('messaged-session'), 'has-messages')
    assert.equal(byId.get('turn-session'), 'has-turns')
    assert.equal(byId.get('subagent-session'), 'subagent')
    assert.equal(byId.get('other-cwd'), 'cwd-mismatch')
    assert.equal(byId.get('id-mismatch'), 'id-mismatch')
    assert.equal(byId.get('extra-files'), 'extra-files')
    assert.equal(byId.get('no-log'), 'no-log')
    assert.equal(byId.get('locked-session'), 'locked')
    assert.equal(byId.get('unknown-session'), 'lock-unknown')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('--all scans every workspace while the cwd filter scopes the corpus', async () => {
  const root = tempRoot()
  try {
    writeSession(root, 'ws-a', 'in-a', { cwd: '/tmp/project' })
    writeSession(root, 'ws-b', 'in-b', { cwd: '/tmp/other' })

    const scoped = await findEmptySessions({ root, cwd: '/tmp/project', probeLock: async () => false })
    assert.deepEqual(
      scoped.candidates.map((candidate) => candidate.id),
      ['in-a'],
    )

    const all = await findEmptySessions({ root, all: true, probeLock: async () => false })
    assert.deepEqual(all.candidates.map((candidate) => candidate.id).sort(), ['in-a', 'in-b'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('removal re-validates the log, the lock and the path before deleting', async () => {
  const root = tempRoot()
  const outsideRoot = tempRoot()
  try {
    const emptyDir = writeSession(root, 'ws', 'empty-session')
    const namedDir = writeSession(root, 'ws', 'named-session', { events: ['session/title'] })
    const lockedDir = writeSession(root, 'ws', 'locked-session')
    const outside = writeSession(outsideRoot, 'ws', 'outside-session')

    const candidates: PruneCandidate[] = [
      { id: 'empty-session', dir: emptyDir, workspace: 'ws', bytes: 1 },
      { id: 'named-session', dir: namedDir, workspace: 'ws', bytes: 1 },
      { id: 'locked-session', dir: lockedDir, workspace: 'ws', bytes: 1 },
      { id: 'outside-session', dir: outside, workspace: 'ws', bytes: 1 },
    ]

    const result = await removeEmptySessions(candidates, {
      root,
      // true means held: only the locked fixture reports an owner.
      probeLock: async (lockPath) => lockPath.includes('/locked-session/'),
    })

    assert.deepEqual(result.removed, [emptyDir])
    assert.equal(existsSync(emptyDir), false)
    assert.equal(existsSync(namedDir), true)
    assert.equal(existsSync(lockedDir), true)
    assert.equal(existsSync(outside), true)
    const reasons = new Map(result.skipped.map((skip) => [skip.id, skip.reason]))
    assert.equal(reasons.get('named-session'), 'named')
    assert.equal(reasons.get('locked-session'), 'locked')
    assert.equal(reasons.get('outside-session'), 'outside-root')
  } finally {
    rmSync(outsideRoot, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test('an unknown lock state refuses deletion instead of guessing', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'empty-session')
    const result = await removeEmptySessions([{ id: 'empty-session', dir, workspace: 'ws', bytes: 1 }], {
      root,
      probeLock: async () => undefined,
    })
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'lock-unknown')
    assert.equal(existsSync(dir), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the POSIX probe sees a real flock holder', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX only')
  const version = spawnSync('flock', ['--version'], { stdio: 'ignore' })
  if (version.error !== undefined) return t.skip('flock(1) is unavailable')

  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'held-session')
    const lockPath = join(dir, SESSION_LOCK)
    assert.equal(await probeWriterLock(lockPath), false)

    const child = spawn('flock', ['-x', lockPath, 'sleep', '2'], { stdio: 'ignore' })
    try {
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(await probeWriterLock(lockPath), true)
    } finally {
      child.kill()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('dry-run never creates a lock file just to probe it', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX flock only')
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'no-lock-session', { lock: false })
    const result = await findEmptySessions({ root, cwd: '/tmp/project' })
    assert.deepEqual(
      result.candidates.map((candidate) => candidate.id),
      ['no-lock-session'],
    )
    assert.equal(existsSync(join(dir, SESSION_LOCK)), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a symlinked session directory cannot escape the session root', async (t) => {
  if (process.platform === 'win32') return t.skip('symlink semantics differ')
  const root = tempRoot()
  const outsideRoot = tempRoot()
  try {
    const outside = writeSession(outsideRoot, 'ws', 'escaped')
    mkdirSync(join(root, 'ws'), { recursive: true })
    symlinkSync(outside, join(root, 'ws', 'escaped'))

    const result = await removeEmptySessions(
      [{ id: 'escaped', dir: join(root, 'ws', 'escaped'), workspace: 'ws', bytes: 1 }],
      { root, probeLock: async () => false },
    )
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'outside-root')
    assert.equal(existsSync(outside), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outsideRoot, { recursive: true, force: true })
  }
})

test('removal re-checks extra files that appeared after the scan', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'empty-session')
    const candidate: PruneCandidate = { id: 'empty-session', dir, workspace: 'ws', bytes: 1 }
    writeFileSync(join(dir, 'notes.txt'), 'user data')

    const result = await removeEmptySessions([candidate], { root, probeLock: async () => false })
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'extra-files')
    assert.equal(existsSync(dir), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a sessionId filter skips other sessions without reading their logs', async () => {
  const root = tempRoot()
  try {
    writeSession(root, 'ws', 'target', { events: ['permission/preset'] })
    writeSession(root, 'ws', 'other', { events: ['user/message'] })
    const read: string[] = []
    const scan = await findEmptySessions({
      root,
      all: true,
      sessionId: 'target',
      readLog: async (path) => {
        read.push(path)
        return readSessionLog(path)
      },
    })
    assert.deepEqual(
      scan.candidates.map((row) => row.id),
      ['target'],
    )
    assert.equal(read.length, 1)
    assert.match(read[0] ?? '', /target/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('reclaim removes only a session with inert events and no user content', async () => {
  const root = tempRoot()
  try {
    const emptyDir = writeSession(root, 'ws', 'empty', {
      events: ['permission/preset', 'sandbox/mode', 'approval/policy'],
    })
    assert.equal((await reclaimUnusedSession('empty', { root })).status, 'removed')
    assert.equal(existsSync(emptyDir), false)

    const namedDir = writeSession(root, 'ws', 'named', { events: ['session/title'] })
    assert.equal((await reclaimUnusedSession('named', { root })).status, 'kept')
    assert.equal(existsSync(namedDir), true)

    const messageDir = writeSession(root, 'ws', 'talked', { events: ['user/message'] })
    assert.equal((await reclaimUnusedSession('talked', { root })).status, 'kept')
    assert.equal(existsSync(messageDir), true)

    const turnDir = writeSession(root, 'ws', 'turned', { events: ['turn/start'] })
    assert.equal((await reclaimUnusedSession('turned', { root })).status, 'kept')
    assert.equal(existsSync(turnDir), true)

    const subagentDir = writeSession(root, 'ws', 'child', { origin: 'subagent' })
    assert.equal((await reclaimUnusedSession('child', { root })).status, 'kept')
    assert.equal(existsSync(subagentDir), true)

    const extraDir = writeSession(root, 'ws', 'extra', { extraFile: 'notes.md' })
    assert.equal((await reclaimUnusedSession('extra', { root })).status, 'kept')
    assert.equal(existsSync(extraDir), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('reclaim keeps a session whose writer lock is still held and reports missing ids as kept', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'busy', { events: ['permission/preset'] })
    assert.equal((await reclaimUnusedSession('busy', { root, probeLock: async () => true })).status, 'kept')
    assert.equal(existsSync(dir), true)
    assert.equal((await reclaimUnusedSession('absent', { root })).status, 'kept')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('reclaim reports a scan failure as failed instead of throwing', async () => {
  const root = tempRoot()
  const notADirectory = join(root, 'not-a-directory')
  try {
    writeFileSync(notADirectory, 'x')
    assert.equal((await reclaimUnusedSession('any', { root: notADirectory })).status, 'failed')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('reclaim reports a deletion failure instead of calling it kept', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'stuck', { events: ['permission/preset'] })
    const result = await reclaimUnusedSession('stuck', {
      root,
      remove: async () => ({
        removed: [],
        skipped: [{ dir, id: 'stuck', reason: 'remove-failed' }],
        recovered: [],
      }),
    })
    assert.equal(result.status, 'failed')
    assert.equal(result.reason, 'remove-failed')
    assert.equal(existsSync(dir), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('removal re-checks emptiness inside quarantine and restores the session on mismatch', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'race-session', { events: ['permission/preset'] })
    let calls = 0
    const result = await removeEmptySessions([{ id: 'race-session', dir, workspace: 'ws', bytes: 1 }], {
      root,
      probeLock: async () => false,
      readLog: async (path) => {
        calls += 1
        if (calls === 1) return { header: { id: 'race-session', cwd: '/tmp/project' }, eventTypes: [] }
        assert.match(path, /\.prune-quarantine/u)
        return {
          header: { id: 'race-session', cwd: '/tmp/project' },
          eventTypes: ['session/title'],
        }
      },
    })
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'named')
    assert.equal(existsSync(dir), true)
    assert.deepEqual(
      readdirSync(join(root, '.prune-quarantine')).filter((name) => name !== ''),
      [],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a writer lock acquired after quarantine check restores the session', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'locked-race', { events: ['permission/preset'] })
    let probes = 0
    const result = await removeEmptySessions([{ id: 'locked-race', dir, workspace: 'ws', bytes: 1 }], {
      root,
      probeLock: async () => {
        probes += 1
        return probes >= 2
      },
    })
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'locked')
    assert.equal(existsSync(dir), true)
    assert.equal(probes, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a removal failure restores the quarantined directory to its original path', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'stuck-remove', { events: ['permission/preset'] })
    const result = await removeEmptySessions([{ id: 'stuck-remove', dir, workspace: 'ws', bytes: 1 }], {
      root,
      probeLock: async () => false,
      removeDir: async (target) => {
        assert.match(target, /\.prune-quarantine/u)
        throw new Error('remove refused')
      },
    })
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'remove-failed')
    assert.match(result.skipped[0]?.detail ?? '', /remove refused/u)
    assert.equal(existsSync(dir), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a symlinked quarantine root outside the session root refuses removal', async () => {
  const root = tempRoot()
  const outside = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'escape-quarantine', { events: ['permission/preset'] })
    symlinkSync(outside, join(root, '.prune-quarantine'))
    const result = await removeEmptySessions([{ id: 'escape-quarantine', dir, workspace: 'ws', bytes: 1 }], {
      root,
      probeLock: async () => false,
    })
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'remove-failed')
    assert.match(result.skipped[0]?.detail ?? '', /quarantine root/u)
    assert.equal(existsSync(dir), true)
    assert.deepEqual(readdirSync(outside), [])
  } finally {
    rmSync(outside, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test('a removal failure whose restore fails reports the quarantine path', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'lost-quarantine', { events: ['permission/preset'] })
    const result = await removeEmptySessions([{ id: 'lost-quarantine', dir, workspace: 'ws', bytes: 1 }], {
      root,
      probeLock: async () => false,
      removeDir: async (target) => {
        await rmSync(target, { recursive: true, force: true })
        throw new Error('remove refused')
      },
    })
    assert.deepEqual(result.removed, [])
    const detail = result.skipped[0]?.detail ?? ''
    assert.match(detail, /remove refused/u)
    assert.match(detail, /left at .*\.prune-quarantine/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('session prune uses asynchronous lock and decompression primitives only', () => {
  const source = readFileSync(new URL('../src/adapters/platform/session-prune.ts', import.meta.url), 'utf8')
  assert.equal(source.includes('spawnSync'), false)
  assert.equal(source.includes('zstdDecompressSync'), false)
  assert.match(source, /execFile\(/u)
  assert.match(source, /zstdDecompress\(/u)
})

test('windows reclaim treats the writer lock as unknown and keeps the session', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'win-session', { events: ['permission/preset'] })
    const lockPath = join(dir, SESSION_LOCK)
    assert.equal(await probePostDisposeLock(lockPath, 'win32'), undefined)
    assert.equal(await probePostDisposeLock(lockPath, 'linux'), false)
    const result = await reclaimUnusedSession('win-session', {
      root,
      probeLock: (path) => probePostDisposeLock(path, 'win32'),
    })
    assert.equal(result.status, 'kept')
    assert.equal(result.reason, 'lock-unknown')
    assert.equal(existsSync(dir), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a directory replaced between inspection and quarantine is not deleted', async () => {
  const root = tempRoot()
  const saved = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'swapped', { events: ['permission/preset'] })
    const oldPlace = join(saved, 'old-session')
    let reads = 0
    const result = await removeEmptySessions([{ id: 'swapped', dir, workspace: 'ws', bytes: 1 }], {
      root,
      probeLock: async () => false,
      readLog: async () => {
        reads += 1
        if (reads === 1) {
          renameSync(dir, oldPlace)
          mkdirSync(dir, { recursive: true })
          writeFileSync(join(dir, 'new-owner.txt'), 'fresh')
        }
        return { header: { id: 'swapped', cwd: '/tmp/project' }, eventTypes: [] }
      },
    })
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'remove-failed')
    assert.match(result.skipped[0]?.detail ?? '', /changed during inspection/u)
    assert.equal(readFileSync(join(dir, 'new-owner.txt'), 'utf8'), 'fresh')
    assert.equal(existsSync(join(oldPlace, SESSION_LOG_ZSTD)), true)
  } finally {
    rmSync(saved, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test('a writer recreating the original path during quarantine is not deleted or overwritten', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'recreated', { events: ['permission/preset'] })
    let reads = 0
    const result = await removeEmptySessions([{ id: 'recreated', dir, workspace: 'ws', bytes: 1 }], {
      root,
      probeLock: async () => false,
      readLog: async (path) => {
        reads += 1
        if (reads === 2) {
          assert.match(path, /\.prune-quarantine/u)
          mkdirSync(dir, { recursive: true })
          writeFileSync(join(dir, SESSION_LOCK), '')
          writeFileSync(join(dir, 'new-writer.txt'), 'fresh writer')
        }
        return { header: { id: 'recreated', cwd: '/tmp/project' }, eventTypes: [] }
      },
    })
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'remove-failed')
    assert.match(result.skipped[0]?.detail ?? '', /recreated|left at .*\.prune-quarantine/u)
    assert.equal(readFileSync(join(dir, 'new-writer.txt'), 'utf8'), 'fresh writer')
    const quarantineWorkspaces = readdirSync(join(root, '.prune-quarantine'))
    assert.equal(quarantineWorkspaces.length, 1)
    assert.equal(readdirSync(join(root, '.prune-quarantine', quarantineWorkspaces[0] ?? '')).length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a rollback never overwrites a new writer directory at the original path', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'occupied', { events: ['permission/preset'] })
    let probes = 0
    const result = await removeEmptySessions([{ id: 'occupied', dir, workspace: 'ws', bytes: 1 }], {
      root,
      probeLock: async () => {
        probes += 1
        if (probes >= 2) {
          mkdirSync(dir, { recursive: true })
          writeFileSync(join(dir, 'new-writer.lock'), 'fresh')
          return true
        }
        return false
      },
    })
    assert.deepEqual(result.removed, [])
    assert.equal(result.skipped[0]?.reason, 'remove-failed')
    assert.match(result.skipped[0]?.detail ?? '', /left at .*\.prune-quarantine/u)
    assert.equal(readFileSync(join(dir, 'new-writer.lock'), 'utf8'), 'fresh')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('startup scan recovers a quarantined session left by a crash', async () => {
  const root = tempRoot()
  try {
    const dir = writeSession(root, 'ws', 'crash-session', { events: ['permission/preset'] })
    const quarantineRoot = join(root, '.prune-quarantine')
    const quarantineWorkspace = join(quarantineRoot, 'ws')
    mkdirSync(quarantineWorkspace, { recursive: true })
    renameSync(dir, join(quarantineWorkspace, 'crash-session-00000000-0000-4000-8000-000000000001'))

    const scan = await findEmptySessions({ root, all: true, probeLock: async () => false })
    assert.deepEqual(scan.recovered, [dir])
    assert.deepEqual(
      scan.candidates.map((candidate) => candidate.id),
      ['crash-session'],
    )
    assert.equal(existsSync(dir), true)
    assert.equal(existsSync(quarantineWorkspace), false)

    const secondDir = writeSession(root, 'ws', 'crash-second', { events: ['permission/preset'] })
    mkdirSync(quarantineWorkspace, { recursive: true })
    renameSync(secondDir, join(quarantineWorkspace, 'crash-second-00000000-0000-4000-8000-000000000003'))
    const removed = await removeEmptySessions(scan.candidates, { root, probeLock: async () => false })
    assert.deepEqual(removed.recovered, [secondDir])
    assert.deepEqual(removed.removed, [dir])
    assert.equal(existsSync(dir), false)
    assert.equal(existsSync(secondDir), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('startup recovery retains suspicious quarantine entries without following symlinks', async () => {
  const root = tempRoot()
  const outside = tempRoot()
  try {
    const sentinel = join(outside, 'keep.txt')
    writeFileSync(sentinel, 'keep')
    const quarantineRoot = join(root, '.prune-quarantine')
    const quarantineWorkspace = join(quarantineRoot, 'ws')
    mkdirSync(quarantineWorkspace, { recursive: true })
    symlinkSync(outside, join(quarantineRoot, 'escape'))
    symlinkSync(outside, join(quarantineWorkspace, 'evil-entry'))
    mkdirSync(join(quarantineWorkspace, 'unrecognized'), { recursive: true })

    const existingDir = writeSession(root, 'ws', 'already-exists', { events: ['permission/preset'] })
    const conflicting = writeSession(root, 'ws', 'pending', { events: ['permission/preset'] })
    renameSync(conflicting, join(quarantineWorkspace, 'pending-00000000-0000-4000-8000-000000000002'))
    mkdirSync(conflicting, { recursive: true })
    writeFileSync(join(conflicting, 'new.txt'), 'new writer')
    const pendingOld = join(quarantineWorkspace, 'pending-00000000-0000-4000-8000-000000000002')

    const scan = await findEmptySessions({ root, all: true, probeLock: async () => false })
    assert.deepEqual(scan.recovered, [])
    const reasons = scan.skipped.filter((skip) => skip.reason === 'remove-failed')
    assert.ok(reasons.some((skip) => /not a safe directory/u.test(skip.detail ?? '')))
    assert.ok(reasons.some((skip) => /unrecognized name/u.test(skip.detail ?? '')))
    assert.ok(reasons.some((skip) => /already exists/u.test(skip.detail ?? '')))
    assert.equal(lstatSync(join(quarantineRoot, 'escape')).isSymbolicLink(), true)
    assert.equal(lstatSync(join(quarantineWorkspace, 'evil-entry')).isSymbolicLink(), true)
    assert.equal(existsSync(join(quarantineWorkspace, 'unrecognized')), true)
    assert.equal(existsSync(pendingOld), true)
    assert.equal(readFileSync(join(conflicting, 'new.txt'), 'utf8'), 'new writer')
    assert.equal(readFileSync(sentinel, 'utf8'), 'keep')
    assert.ok(existsSync(existingDir))
  } finally {
    rmSync(outside, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})
