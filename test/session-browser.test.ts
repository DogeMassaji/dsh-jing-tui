import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type { ProjectionSnapshotLike, SessionProjectionCacheLike } from '../src/core/ports/services.js'
import { filterSessionRows, orderByVisit, SessionBrowser, workspaceLabel } from '../src/adapters/dsh/session-browser.js'

interface RecordShape {
  header: SessionHeader
  live: boolean
}

class FakeQuery {
  readonly reads: string[] = []
  readonly titleReads: string[] = []
  readonly inspections: string[] = []
  gate: Promise<void> | undefined

  constructor(private readonly records: RecordShape[]) {}

  async listSessions(): Promise<RecordShape[]> {
    if (this.gate !== undefined) await this.gate
    return this.records
  }

  async readSession(id: string): Promise<never> {
    this.reads.push(id)
    throw new Error('the picker must not read a session log')
  }

  async readTitleSnapshots(ids: readonly string[]): Promise<never> {
    this.titleReads.push(...ids)
    throw new Error('the picker must not fold titles from logs')
  }

  async inspectSession(id: string): Promise<never> {
    this.inspections.push(id)
    throw new Error('the picker must not inspect a session log')
  }

  asQuery(): SessionQueryEngine {
    return this as unknown as SessionQueryEngine
  }
}

class FakeCache implements SessionProjectionCacheLike {
  readonly reads: string[] = []
  readonly snapshots = new Map<string, ProjectionSnapshotLike>()
  readonly predecessors = new Map<string, ProjectionSnapshotLike>()
  fail = false

  cachedSnapshot(header: SessionHeader): ProjectionSnapshotLike | undefined {
    if (this.fail) throw new Error('cache offline')
    this.reads.push(String(header.id))
    return this.snapshots.get(String(header.id))
  }

  cachedPredecessorTitle(header: SessionHeader): ProjectionSnapshotLike | undefined {
    if (this.fail) throw new Error('cache offline')
    return this.predecessors.get(String(header.id))
  }
}

function record(
  id: string,
  createdAt: number,
  options: { cwd?: string; origin?: 'subagent'; live?: boolean } = {},
): RecordShape {
  const header: SessionHeader = {
    id,
    createdAt,
    cwd: options.cwd ?? '/w/a',
    ...(options.origin === undefined ? {} : { origin: options.origin }),
  } as SessionHeader
  return { header, live: options.live ?? false }
}

function block(values: Record<string, unknown>): ProjectionSnapshotLike {
  return { asOfSeq: 10, values }
}

test('builds complete rows from the projection cache without reading a log', async () => {
  const query = new FakeQuery([
    record('s1', 100, { live: true }),
    record('s2', 200),
    record('other', 300, { cwd: '/w/b' }),
  ])
  const cache = new FakeCache()
  cache.snapshots.set('s1', block({ title: 'Parser fix' }))
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', cache })

  const emissions: number[] = []
  browser.subscribe((rows) => emissions.push(rows.length))
  const rows = await browser.load()

  assert.deepEqual(
    rows.map((row) => row.id),
    ['other', 's2', 's1'],
  )
  assert.equal(rows.find((row) => row.id === 's1')?.title, 'Parser fix')
  assert.equal(rows.find((row) => row.id === 's1')?.live, true)
  assert.equal(rows.find((row) => row.id === 's2')?.title, undefined)
  assert.equal(rows.find((row) => row.id === 's2')?.createdAt, 200)
  assert.equal(rows.find((row) => row.id === 'other')?.cwd, '/w/b')
  assert.deepEqual(emissions, [0, 3])
  assert.deepEqual(query.reads, [])
  assert.deepEqual(query.titleReads, [])
  assert.deepEqual(query.inspections, [])
  browser.dispose()
})

test('keeps every workspace and applies an explicit limit after ordering', async () => {
  const query = new FakeQuery([
    record('b1', 900, { cwd: '/w/b' }),
    record('b2', 800, { cwd: '/w/b' }),
    record('b3', 700, { cwd: '/w/b' }),
    record('a1', 300),
    record('a2', 200),
  ])
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', maxSessions: 2 })
  const rows = await browser.load()
  assert.deepEqual(
    rows.map((row) => row.id),
    ['b1', 'b2'],
  )
  browser.dispose()
})

test('an explicit id list narrows the corpus before rows are built', async () => {
  const query = new FakeQuery([record('a', 100), record('b', 200), record('c', 300)])
  const cache = new FakeCache()
  cache.snapshots.set('a', block({ title: 'A' }))
  cache.snapshots.set('b', block({ title: 'B' }))
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', cache })
  const rows = await browser.load(['b'])
  assert.deepEqual(
    rows.map((row) => row.id),
    ['b'],
  )
  assert.equal(rows[0]?.title, 'B')
  browser.dispose()
})

test('orders rows by creation time even when the cache carries list metadata', async () => {
  // BUG-009: `sessionListMetadata` is not registered in this profile, so the
  // cached row is decorative. Ordering must not depend on it.
  const query = new FakeQuery([record('new-created-idle', 900), record('old-created-used', 100)])
  const cache = new FakeCache()
  cache.snapshots.set(
    'old-created-used',
    block({ title: 'Old but used', sessionListMetadata: { blank: false, lastPromptAt: 5_000 } }),
  )
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', cache })
  const rows = await browser.load()
  assert.deepEqual(
    rows.map((row) => row.id),
    ['new-created-idle', 'old-created-used'],
  )
  browser.dispose()
})

test('equal creation times keep a stable id order', async () => {
  const query = new FakeQuery([record('b', 500), record('a', 500), record('c', 500)])
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a' })
  const rows = await browser.load()
  assert.deepEqual(
    rows.map((row) => row.id),
    ['a', 'b', 'c'],
  )
  browser.dispose()
})

test('degrades to untitled header rows when the cache is absent, stale or malformed', async () => {
  const query = new FakeQuery([record('a', 10), record('b', 20)])
  const without = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a' })
  const bare = await without.load()
  assert.deepEqual(
    bare.map((row) => row.title),
    [undefined, undefined],
  )
  assert.equal(bare.find((row) => row.id === 'a')?.createdAt, 10)
  without.dispose()

  const cache = new FakeCache()
  cache.snapshots.set('a', block({ title: 42, sessionListMetadata: 'nope' }))
  const malformed = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', cache })
  const rows = await malformed.load()
  assert.equal(rows.find((row) => row.id === 'a')?.title, undefined)
  malformed.dispose()

  const broken = new FakeCache()
  broken.fail = true
  const failing = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', cache: broken })
  const fallback = await failing.load()
  assert.equal(fallback.length, 2)
  assert.equal(fallback[0]?.title, undefined)
  failing.dispose()
})

test('falls back to the predecessor checkpoint title for a migrated log', async () => {
  const query = new FakeQuery([record('migrated', 100)])
  const cache = new FakeCache()
  cache.predecessors.set('migrated', block({ title: 'Before migration' }))
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', cache })
  const rows = await browser.load()
  assert.equal(rows[0]?.title, 'Before migration')
  browser.dispose()
})

test('excludes subagent sessions', async () => {
  const query = new FakeQuery([record('main', 200), record('sub', 300, { origin: 'subagent' })])
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a' })
  const rows = await browser.load()
  assert.deepEqual(
    rows.map((row) => row.id),
    ['main'],
  )
  browser.dispose()
})

test('reports a corpus failure instead of pretending the workspace is empty', async () => {
  const browser = new SessionBrowser({
    query: {
      listSessions: async () => {
        throw new Error('storage offline')
      },
    } as unknown as SessionQueryEngine,
    cwd: '/w/a',
  })
  await browser.load()
  assert.equal(browser.hasError, true)
  assert.equal(browser.error, 'storage offline')
  assert.deepEqual(browser.currentRows, [])
  browser.dispose()
})

test('a title event applies immediately and outranks the cached title', async () => {
  const query = new FakeQuery([record('s1', 100)])
  const cache = new FakeCache()
  cache.snapshots.set('s1', block({ title: 'Cached title' }))
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', cache })
  await browser.load()
  assert.equal(browser.currentRows[0]?.title, 'Cached title')
  browser.applyTitle('s1', 'Renamed now')
  assert.equal(browser.currentRows[0]?.title, 'Renamed now')
  browser.dispose()
})

test('subscribe emits the current rows and stops after unsubscribe', async () => {
  const query = new FakeQuery([record('s1', 1)])
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a' })
  const seen: number[] = []
  const unsubscribe = browser.subscribe((rows) => seen.push(rows.length))
  assert.deepEqual(seen, [0])
  await browser.load()
  assert.deepEqual(seen, [0, 1])

  unsubscribe()
  await browser.load()
  assert.deepEqual(seen, [0, 1])
  browser.dispose()
})

test('two hundred rows build from the cache inside the picker budget', async () => {
  const records = Array.from({ length: 200 }, (_, index) => record(`s${index}`, 1_000 + index))
  const query = new FakeQuery(records)
  const cache = new FakeCache()
  for (let index = 0; index < 200; index += 1) {
    cache.snapshots.set(
      `s${index}`,
      block({ title: index % 2 === 0 ? `Parser task ${index}` : `Resume task ${index}` }),
    )
  }
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', cache })
  const started = performance.now()
  const rows = await browser.load()
  const elapsed = performance.now() - started
  assert.equal(rows.length, 200)
  assert.ok(elapsed < 150, `first batch took ${elapsed.toFixed(0)}ms`)
  assert.deepEqual(query.reads, [])

  const hits = filterSessionRows(browser.currentRows, { cwd: '/w/a', query: 'resume task 19' })
  assert.ok(hits.length >= 1)
  browser.dispose()
})

test('caches applied titles in a bounded LRU and releases them on dispose', async () => {
  const query = new FakeQuery([record('s1', 100), record('s2', 200), record('s3', 300)])
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', maxCachedTitles: 2 })
  browser.applyTitle('s1', 'One')
  browser.applyTitle('s2', 'Two')
  browser.applyTitle('s3', 'Three')
  assert.equal(browser.cachedTitleCount, 2, 'the oldest title override is evicted')
  await browser.load()
  assert.equal(browser.currentRows.find((row) => row.id === 's1')?.title, undefined)
  assert.equal(browser.currentRows.find((row) => row.id === 's2')?.title, 'Two')
  assert.equal(browser.currentRows.find((row) => row.id === 's3')?.title, 'Three')
  browser.dispose()
  assert.equal(browser.cachedTitleCount, 0)
})

test('filters by workspace, title and path', () => {
  const rows = [
    { id: '1', cwd: '/w/a', createdAt: 1, live: false, title: 'Parser fix' },
    { id: '2', cwd: '/w/b', createdAt: 2, live: false, title: 'Resume design' },
    { id: '3', cwd: '/w/a', createdAt: 3, live: false, title: 'Untitled work' },
  ]
  assert.deepEqual(
    filterSessionRows(rows, { cwd: '/w/a' }).map((row) => row.id),
    ['1', '3'],
  )
  assert.deepEqual(
    filterSessionRows(rows, { cwd: '/w/a', query: 'untitled' }).map((row) => row.id),
    ['3'],
  )
  assert.deepEqual(
    filterSessionRows(rows, { cwd: '/w/b', query: 'design' }).map((row) => row.id),
    ['2'],
  )
  assert.deepEqual(
    filterSessionRows(rows, { cwd: '/w/a', query: 'w/a' }).map((row) => row.id),
    ['1', '3'],
  )
})

test('projects rows into visit order with the current session first', () => {
  const rows = [
    { id: 'a', cwd: '/w/a', createdAt: 1, live: false },
    { id: 'b', cwd: '/w/b', createdAt: 2, live: false },
    { id: 'c', cwd: '/w/a', createdAt: 3, live: false },
  ]
  assert.deepEqual(
    orderByVisit(rows, ['c', 'a', 'b'], 'c').map((row) => row.id),
    ['c', 'a', 'b'],
  )
  assert.deepEqual(
    orderByVisit(rows, ['a', 'b'], 'c').map((row) => row.id),
    ['c', 'a', 'b'],
    'the current session is prepended even when it is absent from the visit list',
  )
  assert.deepEqual(
    orderByVisit(rows, ['missing', 'b', 'b'], 'b').map((row) => row.id),
    ['b'],
    'unknown ids are skipped and the current id is not duplicated',
  )
  assert.deepEqual(
    orderByVisit(rows, []).map((row) => row.id),
    [],
  )
})

test('shortens home paths for display', () => {
  assert.equal(workspaceLabel('/home/me/project', '/home/me'), '~/project')
  assert.equal(workspaceLabel('/tmp/project', '/home/me'), '/tmp/project')
})

test('fills lastActivityAt without changing the visit projection', async () => {
  const query = new FakeQuery([record('s1', 100), record('s2', 200)])
  const requested: string[][] = []
  const browser = new SessionBrowser({
    query: query.asQuery(),
    cwd: '/w/a',
    lastActivity: async (ids) => {
      requested.push([...ids])
      return new Map([['s1', 900]])
    },
  })
  const rows = await browser.load()
  assert.deepEqual(
    rows.map((row) => row.id),
    ['s2', 's1'],
  )
  assert.equal(rows.find((row) => row.id === 's1')?.lastActivityAt, 900)
  assert.equal(rows.find((row) => row.id === 's2')?.lastActivityAt, undefined)
  assert.deepEqual(requested, [['s1', 's2']], 'the resolver sees the corpus order')
  browser.dispose()
})

test('a failing activity resolver leaves the rows intact', async () => {
  const query = new FakeQuery([record('s1', 100), record('s2', 200)])
  const browser = new SessionBrowser({
    query: query.asQuery(),
    cwd: '/w/a',
    lastActivity: async () => {
      throw new Error('persistence offline')
    },
  })
  const rows = await browser.load()
  assert.deepEqual(
    rows.map((row) => row.id),
    ['s2', 's1'],
  )
  assert.ok(rows.every((row) => row.lastActivityAt === undefined))
  browser.dispose()
})

test('a late activity result cannot overwrite a disposed browser', async () => {
  let release!: (value: ReadonlyMap<string, number>) => void
  const query = new FakeQuery([record('s1', 100)])
  const browser = new SessionBrowser({
    query: query.asQuery(),
    cwd: '/w/a',
    lastActivity: () =>
      new Promise((resolve) => {
        release = resolve
      }),
  })
  const emissions: number[] = []
  browser.subscribe((rows) => emissions.push(rows.length))
  const pending = browser.load()
  while (release === undefined) await Promise.resolve()
  browser.dispose()
  release(new Map([['s1', 900]]))
  assert.deepEqual(await pending, [])
  assert.deepEqual(emissions, [0], 'a disposed browser emits nothing')
})

test('a newer load wins over a late activity result from an older one', async () => {
  let releaseFirst!: (value: ReadonlyMap<string, number>) => void
  let calls = 0
  const query = new FakeQuery([record('s1', 100)])
  const browser = new SessionBrowser({
    query: query.asQuery(),
    cwd: '/w/a',
    lastActivity: () => {
      calls += 1
      return calls === 1
        ? new Promise((resolve) => {
            releaseFirst = resolve
          })
        : Promise.resolve(new Map([['s1', 900]]))
    },
  })
  const emissions: number[] = []
  browser.subscribe((rows) => emissions.push(rows.length))
  const first = browser.load()
  while (releaseFirst === undefined) await Promise.resolve()
  const second = browser.load()
  const secondRows = await second
  assert.equal(secondRows[0]?.lastActivityAt, 900)
  releaseFirst(new Map([['s1', 100]]))
  const firstRows = await first
  assert.equal(firstRows[0]?.lastActivityAt, 900, 'the older load returns the newer rows')
  assert.deepEqual(emissions, [0, 1], 'the stale load never emits')
  browser.dispose()
})
