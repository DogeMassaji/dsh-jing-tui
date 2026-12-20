import assert from 'node:assert/strict'
import test from 'node:test'
import { LastActivityIndex } from '../src/adapters/dsh/last-activity.js'
import type { SessionPersistenceLike, SessionPersistenceSnapshotLike } from '../src/core/ports/services.js'

function snapshot(id: string, revision: string, path?: string): SessionPersistenceSnapshotLike {
  return {
    header: { id },
    revision,
    ...(path === undefined ? {} : { location: { path } }),
  }
}

test('resolves mtimes once and caches them by id and revision', async () => {
  const stats: string[] = []
  const persistence: SessionPersistenceLike = {
    list: async () => [snapshot('a', 'r1', '/logs/a.jsonl'), snapshot('b', 'r1', '/logs/b.jsonl')],
  }
  const index = new LastActivityIndex({
    persistence: () => persistence,
    statFile: async (path) => {
      stats.push(path)
      return { mtimeMs: path === '/logs/a.jsonl' ? 100 : 200 }
    },
  })

  assert.deepEqual(
    [...(await index.resolve(['a', 'b']))],
    [
      ['a', 100],
      ['b', 200],
    ],
  )
  assert.deepEqual(stats, ['/logs/a.jsonl', '/logs/b.jsonl'])

  assert.deepEqual(
    [...(await index.resolve(['a', 'b']))],
    [
      ['a', 100],
      ['b', 200],
    ],
  )
  assert.deepEqual(stats, ['/logs/a.jsonl', '/logs/b.jsonl'], 'a warm revision never stats again')
})

test('a changed revision invalidates only that row', async () => {
  let revision = 'r1'
  const stats: string[] = []
  const service: SessionPersistenceLike = {
    list: async () => [snapshot('a', revision, '/logs/a.jsonl'), snapshot('b', 'r1', '/logs/b.jsonl')],
  }
  const index = new LastActivityIndex({
    persistence: () => service,
    statFile: async (path) => {
      stats.push(path)
      return { mtimeMs: 300 }
    },
  })
  await index.resolve(['a', 'b'])
  revision = 'r2'
  await index.resolve(['a', 'b'])
  assert.deepEqual(stats, ['/logs/a.jsonl', '/logs/b.jsonl', '/logs/a.jsonl'])
})

test('snapshots without a location or with a failed stat are omitted', async () => {
  const index = new LastActivityIndex({
    persistence: () => ({
      list: async () => [
        snapshot('pending', 'r1'),
        snapshot('bad', 'r1', '/logs/bad.jsonl'),
        snapshot('ok', 'r1', '/logs/ok.jsonl'),
      ],
    }),
    statFile: async (path) => {
      if (path === '/logs/bad.jsonl') throw new Error('ENOENT')
      return { mtimeMs: 400 }
    },
  })
  assert.deepEqual([...(await index.resolve(['pending', 'bad', 'ok']))], [['ok', 400]])
})

test('a non-finite or negative mtime is ignored', async () => {
  const index = new LastActivityIndex({
    persistence: () => ({
      list: async () => [snapshot('nan', 'r1', '/logs/nan'), snapshot('zero', 'r1', '/logs/zero')],
    }),
    statFile: async (path) => ({ mtimeMs: path === '/logs/nan' ? Number.NaN : 0 }),
  })
  assert.equal((await index.resolve(['nan', 'zero'])).size, 0)
})

test('when list fails the per-id stat path still resolves rows', async () => {
  const index = new LastActivityIndex({
    persistence: () => ({
      list: async () => {
        throw new Error('listing unavailable')
      },
      stat: async (id) => snapshot(String(id), 'r1', `/logs/${String(id)}`),
    }),
    statFile: async () => ({ mtimeMs: 500 }),
  })
  assert.deepEqual(
    [...(await index.resolve(['a', 'b']))],
    [
      ['a', 500],
      ['b', 500],
    ],
  )
})

test('a missing service returns an empty map without touching stat', async () => {
  let stats = 0
  const index = new LastActivityIndex({
    statFile: async () => {
      stats += 1
      return { mtimeMs: 1 }
    },
  })
  assert.equal((await index.resolve(['a'])).size, 0)
  assert.equal(stats, 0)
})

test('only requested ids are stat-ed', async () => {
  const stats: string[] = []
  const index = new LastActivityIndex({
    persistence: () => ({
      list: async () => [snapshot('a', 'r1', '/logs/a'), snapshot('unused', 'r1', '/logs/unused')],
    }),
    statFile: async (path) => {
      stats.push(path)
      return { mtimeMs: 1 }
    },
  })
  await index.resolve(['a'])
  assert.deepEqual(stats, ['/logs/a'])
})

test('stat calls honor the concurrency bound', async () => {
  const ids = Array.from({ length: 9 }, (_, index) => `s${index}`)
  let active = 0
  let peak = 0
  const index = new LastActivityIndex({
    concurrency: 3,
    persistence: () => ({
      list: async () => ids.map((id) => snapshot(id, 'r1', `/logs/${id}`)),
    }),
    statFile: async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return { mtimeMs: 1 }
    },
  })
  assert.equal((await index.resolve(ids)).size, 9)
  assert.ok(peak <= 3, `peak concurrency ${peak} exceeds 3`)
  assert.ok(peak >= 2, `expected parallel stats, saw ${peak}`)
})

test('clear drops every cached mtime', async () => {
  const stats: string[] = []
  const index = new LastActivityIndex({
    persistence: () => ({ list: async () => [snapshot('a', 'r1', '/logs/a')] }),
    statFile: async (path) => {
      stats.push(path)
      return { mtimeMs: 1 }
    },
  })
  await index.resolve(['a'])
  index.clear()
  await index.resolve(['a'])
  assert.deepEqual(stats, ['/logs/a', '/logs/a'])
})

test('bounds cached mtimes and releases them on clear', async () => {
  const stats: string[] = []
  const service: SessionPersistenceLike = {
    list: async () => [snapshot('a', 'r1', '/logs/a'), snapshot('b', 'r1', '/logs/b'), snapshot('c', 'r1', '/logs/c')],
  }
  const index = new LastActivityIndex({
    maxEntries: 2,
    concurrency: 1,
    persistence: () => service,
    statFile: async (path) => {
      stats.push(path)
      return { mtimeMs: 1 }
    },
  })
  await index.resolve(['a', 'b'])
  assert.equal(index.cachedCount, 2)
  await index.resolve(['a'])
  await index.resolve(['c'])
  assert.equal(index.cachedCount, 2, 'a was refreshed before c evicted the oldest row')
  await index.resolve(['a'])
  assert.equal(stats.filter((path) => path === '/logs/a').length, 1, 'a stayed cached')
  await index.resolve(['b'])
  assert.equal(stats.filter((path) => path === '/logs/b').length, 2, 'b was evicted and restatted')
  index.clear()
  assert.equal(index.cachedCount, 0)
})

test('a replaced persistence service invalidates revision-compatible cache entries', async () => {
  const stats: string[] = []
  let revision = 'r1'
  let service: SessionPersistenceLike = {
    list: async () => [snapshot('a', revision, '/logs/a')],
  }
  const index = new LastActivityIndex({
    persistence: () => service,
    statFile: async (path) => {
      stats.push(path)
      return { mtimeMs: 1 }
    },
  })
  await index.resolve(['a'])
  await index.resolve(['a'])
  assert.deepEqual(stats, ['/logs/a'])

  // A re-mounted service may reuse the same revision token for other storage.
  revision = 'r1'
  service = { list: async () => [snapshot('a', revision, '/logs/a')] }
  await index.resolve(['a'])
  assert.deepEqual(stats, ['/logs/a', '/logs/a'], 'the old instance cache is discarded')
})
