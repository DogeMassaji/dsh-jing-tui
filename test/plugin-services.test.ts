import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { SessionBrowser } from '../src/dsh/session-browser.js'
import type {
  ProjectionSnapshotLike,
  SessionProjectionCacheLike,
  SessionTitleLike,
} from '../src/dsh/services.js'
import { runtimeServices } from '../src/plugin.js'

interface Host {
  [name: string]: unknown
}

/** A Cordis context whose services appear only when the host map gains them. */
function fakeContext(host: Host): Context {
  return {
    agents: {},
    get: (name: string) => host[name],
  } as unknown as Context
}

const header: SessionHeader = {
  id: 'session-a',
  createdAt: 1,
  cwd: '/w/a',
} as SessionHeader

class FakeCache implements SessionProjectionCacheLike {
  constructor(private readonly title: string | undefined) {}

  cachedSnapshot(_header: SessionHeader): ProjectionSnapshotLike | undefined {
    if (this.title === undefined) return undefined
    return { asOfSeq: 5, values: { title: this.title } }
  }

  cachedPredecessorTitle(_header: SessionHeader): ProjectionSnapshotLike | undefined {
    return undefined
  }
}

test('a projection cache that initializes after startup still names rows', async () => {
  const host: Host = {}
  // What `Lifecycle.start` does: collect services while the cache is still
  // opening its storage domain.
  const services = runtimeServices(fakeContext(host), '/w/a')
  const cache = services.sessionProjectionCache
  assert.ok(cache)

  const query = {
    listSessions: async () => [{ header, live: false }],
  } as unknown as SessionQueryEngine
  const browser = new SessionBrowser({ query, cwd: '/w/a', cache })

  assert.deepEqual(
    (await browser.load()).map((row) => row.title),
    [undefined],
  )

  // The service finishes its async init and the same probe object now reads it.
  host.sessionProjectionCache = new FakeCache('Late title')

  assert.deepEqual(
    (await browser.load()).map((row) => row.title),
    ['Late title'],
  )
})

test('the cache probe forwards the predecessor fallback to the live service', () => {
  const host: Host = {}
  const services = runtimeServices(fakeContext(host), '/w/a')
  const cache = services.sessionProjectionCache
  assert.ok(cache)
  assert.equal(cache.cachedPredecessorTitle(header), undefined)

  const predecessor: ProjectionSnapshotLike = { asOfSeq: 2, values: { title: 'Seeded title' } }
  host.sessionProjectionCache = {
    cachedSnapshot: () => undefined,
    cachedPredecessorTitle: () => predecessor,
  } satisfies SessionProjectionCacheLike

  assert.equal(cache.cachedPredecessorTitle(header), predecessor)
})

test('the title probe reports an unavailable service and forwards once it arrives', () => {
  const host: Host = {}
  const probe = runtimeServices(fakeContext(host), '/w/a').sessionTitle
  assert.ok(probe)

  // A missing service must not look like a successful rename, but the UI
  // keeps its "titles unavailable" notice instead of a failed rename.
  assert.equal(probe.available?.(), false)
  assert.throws(() => probe.rename({ id: 'session-a' }, 'Title'), /not available yet/u)

  const calls: Array<{ session: unknown; title: string }> = []
  host.sessionTitle = {
    rename: (session: unknown, title: string) => {
      calls.push({ session, title })
      return { title }
    },
  } satisfies SessionTitleLike

  const session = { id: 'session-a' }
  assert.equal(probe.available?.(), true)
  assert.deepEqual(probe.rename(session, 'Title'), { title: 'Title' })
  assert.deepEqual(calls, [{ session, title: 'Title' }])
})

test('runtimeServices forwards a service that appears after startup', () => {
  const host: Host = {}
  const services = runtimeServices(fakeContext(host), '/w/a')
  assert.equal(services.sessionQuery, undefined)
  assert.equal(services.llm, undefined)

  const query = { listSessions: async () => [] } as unknown as SessionQueryEngine
  const llm = {} as NonNullable<ReturnType<typeof runtimeServices>['llm']>
  host.sessionQuery = query
  host.llm = llm

  assert.equal(services.sessionQuery, query)
  assert.equal(services.llm, llm)
})
