import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PermissionPresetsLike } from '../src/core/ports/services.js'
import { permissionPresetsProbe } from '../src/plugin/capabilities.js'

function fakeContext(service: () => unknown): Context {
  return {
    get: (key: string) => (key === 'permissionPresets' ? service() : undefined),
  } as unknown as Context
}

const session = {} as Agent['session']

test('permission probe re-reads the host service on every call', () => {
  let service: unknown
  const probe = permissionPresetsProbe(fakeContext(() => service))

  // Before the service initializes the probe degrades quietly.
  assert.equal(probe.current(session), undefined)
  assert.equal(probe.catalog?.(), undefined)
  assert.doesNotThrow(() => probe.set?.(session, 'read-only'))

  const sets: string[] = []
  service = {
    current: () => 'workspace-write',
    catalog: () => ({ options: [{ value: 'workspace-write', name: 'Workspace Write' }] }),
    set: (_session: unknown, name: string) => sets.push(name),
  } satisfies PermissionPresetsLike

  // The same probe object now sees the service: no startup snapshot.
  assert.equal(probe.current(session), 'workspace-write')
  assert.equal(probe.catalog?.()?.options[0]?.value, 'workspace-write')
  probe.set?.(session, 'read-only')
  assert.deepEqual(sets, ['read-only'])
})

test('permission probe tolerates a service with only current()', () => {
  const probe = permissionPresetsProbe(fakeContext(() => ({ current: () => 'custom' }) satisfies PermissionPresetsLike))

  assert.equal(probe.current(session), 'custom')
  assert.equal(probe.catalog?.(), undefined)
  assert.doesNotThrow(() => probe.set?.(session, 'workspace-write'))
})
