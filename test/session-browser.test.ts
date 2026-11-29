import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import {
  filterSessionRows,
  groupSessions,
  SessionBrowser,
  summarizeEvents,
  workspaceLabel,
} from '../src/dsh/session-browser.js'

interface RecordShape {
  header: {
    id: string
    createdAt: number
    cwd?: string
    origin?: 'subagent'
  }
  live: boolean
}

class FakeQuery {
  readonly sessions = new Map<string, { type: string; time: number; data: unknown }[]>()
  readonly titles = new Map<string, string>()
  readonly reads: string[] = []
  gate: Promise<void> | undefined

  constructor(private readonly records: RecordShape[]) {}

  async listSessions(): Promise<unknown[]> {
    return this.records
  }

  async readTitleSnapshots(ids: readonly string[]): Promise<unknown[]> {
    return ids.map((id) => ({
      sessionId: id,
      status: 'fulfilled',
      value: this.titles.has(id) ? { title: { title: this.titles.get(id) } } : {},
    }))
  }

  async readSession(id: string): Promise<unknown> {
    this.reads.push(id)
    if (this.gate !== undefined) await this.gate
    return { session: { id }, inheritedEventCount: 0, events: this.sessions.get(id) ?? [] }
  }

  asQuery(): SessionQueryEngine {
    return this as unknown as SessionQueryEngine
  }
}

function record(id: string, createdAt: number, cwd = '/w/a', origin?: 'subagent'): RecordShape {
  return { header: { id, createdAt, cwd, ...(origin === undefined ? {} : { origin }) }, live: false }
}

function events(turns: number, text: string, model = 'deepseek-v3'): { type: string; time: number; data: unknown }[] {
  const list: { type: string; time: number; data: unknown }[] = []
  let time = 1_000
  for (let index = 0; index < turns; index += 1) {
    time += 10
    list.push({
      type: index === 0 ? 'user/message' : 'user/message',
      time,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: index === 0 ? text : `${text} ${index}` }] },
    })
    list.push({ type: 'turn/start', time: time + 1, data: { turn: index + 1 } })
    list.push({ type: 'turn/end', time: time + 2, data: { turn: index + 1, reason: { kind: 'completed' } } })
    time += 3
    list.push({ type: 'model/selection', time, data: { provider: 'p', model } })
  }
  return list
}

test('emits header rows before enrichment and fills title, first message, turns and model', async () => {
  const records = [record('s1', 300), record('s2', 200), record('s3', 100, '/w/b')]
  const query = new FakeQuery(records)
  query.titles.set('s1', 'Refactor parser')
  query.sessions.set('s1', events(2, 'Read the README'))
  const emissions: number[] = []
  const browser = new SessionBrowser({
    query: query.asQuery(),
    cwd: '/w/a',
    concurrency: 2,
    onUpdate: (rows) => emissions.push(rows.length),
  })

  const initial = await browser.load()
  assert.equal(initial.length, 3)
  assert.equal(initial[0]?.id, 's1')
  assert.equal(initial[0]?.enriched, false)
  assert.equal(emissions.length >= 1, true)

  await browser.settled
  const rows = browser.currentRows
  const s1 = rows.find((row) => row.id === 's1')
  assert.ok(s1 !== undefined)
  assert.equal(s1?.title, 'Refactor parser')
  assert.equal(s1?.firstUserText, 'Read the README')
  assert.equal(s1?.turns, 2)
  assert.equal(s1?.model, 'deepseek-v3')
  assert.equal(s1?.enriched, true)
  assert.ok((s1?.lastActiveAt ?? 0) > 1_000)

  browser.applyTitle('s2', 'Renamed later')
  assert.equal(browser.currentRows.find((row) => row.id === 's2')?.title, 'Renamed later')
  browser.dispose()
})

test('excludes subagent sessions, respects maxSessions and survives unreadable history', async () => {
  const records = [
    record('a', 500),
    record('sub', 400, '/w/a', 'subagent'),
    record('b', 300),
    record('c', 200),
  ]
  const query = new FakeQuery(records)
  query.readSession = async (id: string): Promise<unknown> => {
    query.reads.push(id)
    if (id === 'b') throw new Error('corrupt')
    return { events: events(1, `first ${id}`) }
  }
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', maxSessions: 2 })
  await browser.load()
  await browser.settled
  assert.deepEqual(browser.currentRows.map((row) => row.id), ['a', 'b'])
  assert.equal(browser.currentRows.find((row) => row.id === 'b')?.enriched, true)
  assert.equal(browser.currentRows.find((row) => row.id === 'b')?.turns, 0)
  browser.dispose()
})

test('filters by cwd, all workspaces, title and first message', () => {
  const rows = [
    { id: '1', cwd: '/w/a', createdAt: 1, lastActiveAt: 1, turns: 1, live: false, enriched: true, title: 'Parser fix', firstUserText: 'Read README' },
    { id: '2', cwd: '/w/b', createdAt: 2, lastActiveAt: 2, turns: 2, live: false, enriched: true, firstUserText: 'Dock design' },
  ]
  assert.deepEqual(filterSessionRows(rows, { scope: 'current-cwd', cwd: '/w/a' }).map((row) => row.id), ['1'])
  assert.deepEqual(filterSessionRows(rows, { scope: 'all', cwd: '/w/a' }).map((row) => row.id), ['1', '2'])
  assert.deepEqual(filterSessionRows(rows, { scope: 'all', cwd: '/w/a', query: 'dock' }).map((row) => row.id), ['2'])
  assert.deepEqual(filterSessionRows(rows, { scope: 'all', cwd: '/w/a', query: 'readme' }).map((row) => row.id), ['1'])
})

test('groups sessions with the current workspace first and shortens home paths', () => {
  const rows = [
    { id: 'old', cwd: '/w/b', createdAt: 1, lastActiveAt: 30, turns: 1, live: false, enriched: true },
    { id: 'current', cwd: '/home/me/project', createdAt: 2, lastActiveAt: 20, turns: 1, live: false, enriched: true },
    { id: 'new', cwd: '/w/b', createdAt: 3, lastActiveAt: 10, turns: 1, live: false, enriched: true },
  ]
  const groups = groupSessions(rows, '/home/me/project', '/home/me')
  assert.equal(groups[0]?.current, true)
  assert.equal(groups[0]?.label, '~/project')
  // createdAt, not lastActiveAt: enrichment updates recency after headers are
  // shown, and the list must not jump while the user is reading it.
  assert.deepEqual(groups[1]?.sessions.map((row) => row.id), ['new', 'old'])
  assert.equal(workspaceLabel('/home/me/project', '/home/me'), '~/project')

  const enriched = rows.map((row) => ({ ...row, lastActiveAt: row.lastActiveAt + (row.id === 'new' ? 100 : 0) }))
  assert.deepEqual(groupSessions(enriched, '/home/me/project', '/home/me')[1]?.sessions.map((row) => row.id), [
    'new',
    'old',
  ])
})

test('summarizes raw events without trusting malformed payloads', () => {
  const summary = summarizeEvents([
    { type: 'user/message', time: 10, data: null },
    { type: 'turn/start', time: 20, data: {} },
    { type: 'turn/end', time: 30, data: { reason: { kind: 'completed' } } },
    { type: 'request/header', time: 40, data: { header: { config: { model: 'm1' } } } },
    { type: 'model/selection', time: 50, data: { model: 'm2' } },
  ])
  assert.equal(summary.turns, 1)
  assert.equal(summary.model, 'm2')
  assert.equal(summary.lastActiveAt, 50)
})

test('200 sessions produce a usable first batch and search within the workbench budget', async () => {
  const records = Array.from({ length: 200 }, (_, index) =>
    record(`s${index}`, 1_000 + index, index % 5 === 0 ? '/w/b' : '/w/a'),
  )
  const query = new FakeQuery(records)
  for (let index = 0; index < 200; index += 1) {
    query.titles.set(`s${index}`, index % 2 === 0 ? `Parser task ${index}` : `Dock task ${index}`)
    query.sessions.set(`s${index}`, events(1, `first message ${index}`, 'm'))
  }
  const browser = new SessionBrowser({ query: query.asQuery(), cwd: '/w/a', concurrency: 8 })
  const started = performance.now()
  const initial = await browser.load()
  const firstBatchMs = performance.now() - started
  assert.equal(initial.length, 200)
  assert.ok(firstBatchMs < 500, `first batch took ${firstBatchMs.toFixed(0)}ms`)

  await browser.settled
  assert.equal(browser.currentRows.filter((row) => row.enriched).length, 200)

  const searchStarted = performance.now()
  const hits = filterSessionRows(browser.currentRows, { scope: 'all', cwd: '/w/a', query: 'dock task 19' })
  const searchMs = performance.now() - searchStarted
  assert.ok(hits.length >= 1)
  assert.ok(searchMs < 200, `search took ${searchMs.toFixed(0)}ms`)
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
