import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentPresetSummary, AgentPresetsLike } from '../src/dsh/services.js'
import {
  apply,
  DEFAULT_PRESET_ID,
  defaultPackageRoot,
  type HostConfig,
  type HostModules,
  hostBaseUrl,
  type PresetHostDeps,
  type PresetRegistryLike,
} from '../src/presets/host.js'

class FakeContext {
  baseUrl: string | undefined
  readonly services = new Map<string, unknown>()
  readonly children: FakeContext[] = []
  readonly plugins: Array<{ plugin: unknown; config: unknown; ctx: FakeContext }> = []
  readonly warnings: string[] = []
  private readonly parent: FakeContext | undefined
  private readonly injectors: Array<{ name: string; callback: (ctx: FakeContext) => void; done: boolean }> = []

  readonly logger = {
    warn: (message: string): void => {
      this.warnings.push(message)
    },
    info: (): void => {},
    error: (): void => {},
  }

  constructor(parent?: FakeContext) {
    this.parent = parent
  }

  get(name: string): unknown {
    return this.services.get(name) ?? this.parent?.get(name)
  }

  extend(meta: Record<string, unknown>): FakeContext {
    const child = new FakeContext(this)
    Object.assign(child, meta)
    this.children.push(child)
    return child
  }

  provide(name: string, value: unknown): () => void {
    this.services.set(name, value)
    this.flush()
    return () => {
      this.services.delete(name)
    }
  }

  plugin(plugin: unknown, config: unknown): void {
    const PluginConstructor = plugin as new (ctx: FakeContext, config: unknown) => PresetRegistryLike
    const instance = new PluginConstructor(this, config)
    this.plugins.push({ plugin, config, ctx: this })
    this.services.set('agentPresets', instance)
    this.flush()
  }

  inject(names: readonly string[], callback: (ctx: FakeContext) => void): void {
    for (const name of names) this.injectors.push({ name, callback, done: false })
    this.flush()
  }

  effect(callback: () => () => void): () => void {
    callback()
    return () => {}
  }

  on(): () => void {
    return () => {}
  }

  private flush(): void {
    let progressed = true
    while (progressed) {
      progressed = false
      for (const injector of this.injectors) {
        if (injector.done || this.get(injector.name) === undefined) continue
        injector.done = true
        progressed = true
        injector.callback(this)
      }
    }
  }

  asContext(): Context {
    return this as unknown as Context
  }
}

class FakeRegistry implements PresetRegistryLike {
  static readonly instances: FakeRegistry[] = []
  readonly registered: Array<Record<string, unknown>> = []
  readonly rows: AgentPresetSummary[] = []

  constructor(
    readonly ctx: FakeContext,
    readonly config: HostConfig,
  ) {
    FakeRegistry.instances.push(this)
  }

  async list(): Promise<readonly AgentPresetSummary[]> {
    return this.rows
  }

  async resolve(id?: string): Promise<AgentPresetSummary> {
    const wanted = id ?? this.config.default
    return this.rows.find((row) => row.id === wanted) ?? { id: wanted }
  }

  async select(_agent: unknown, id: string): Promise<string> {
    return id
  }

  async mount(): Promise<unknown> {
    return { id: this.config.default }
  }

  async register(definition: {
    id: string
    name?: string
    description?: string
    order?: number
    plugins: readonly unknown[]
  }): Promise<() => Promise<void>> {
    this.registered.push(definition)
    this.rows.push({
      id: definition.id,
      ...(definition.name === undefined ? {} : { name: definition.name }),
      ...(definition.order === undefined ? {} : { order: definition.order }),
    })
    return async () => {}
  }
}

function fakeModules(): HostModules {
  return {
    AgentPresetRegistry: FakeRegistry as unknown as HostModules['AgentPresetRegistry'],
    parseYaml: (text: string) => JSON.parse(text),
  }
}

function adapterOf(ctx: FakeContext): AgentPresetsLike {
  const adapter = ctx.get('jingTuiAgentPresets')
  assert.ok(adapter !== undefined, 'preset adapter was not provided')
  return adapter as AgentPresetsLike
}

test('an existing agentPresets registry is adapted instead of mounting a second one', async () => {
  const existing: PresetRegistryLike = {
    list: async () => [{ id: 'ptc', name: 'PTC mode' }],
    resolve: async () => ({ id: 'ptc' }),
    select: async (_agent, id) => id,
    mount: async () => ({ id: 'ptc' }),
  }
  const ctx = new FakeContext()
  ctx.services.set('agentPresets', existing)
  apply(ctx.asContext(), { default: 'ptc' })

  const adapter = adapterOf(ctx)
  await adapter.ready?.()
  assert.equal(adapter.available, true)
  assert.deepEqual(await adapter.list(), [{ id: 'ptc', name: 'PTC mode' }])
  assert.equal(ctx.children.length, 0, 'must not extend a child context')
  assert.equal(ctx.plugins.length, 0, 'must not mount a second registry')
})

test('a missing profile context leaves the service unavailable without throwing', async () => {
  const ctx = new FakeContext()
  assert.doesNotThrow(() => apply(ctx.asContext(), { default: 'standard' }))

  const adapter = adapterOf(ctx)
  await adapter.ready?.()
  assert.equal(adapter.available, false)
  assert.match(String(adapter.reason), /install anchor/u)
  await assert.rejects(adapter.list(), /install anchor/u)
})

test('host module resolution failure is reported instead of thrown', async () => {
  const ctx = new FakeContext()
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  const deps: PresetHostDeps = {
    resolveHostModules: async () => {
      throw new Error('cannot resolve preset registry')
    },
  }
  assert.doesNotThrow(() => apply(ctx.asContext(), { default: 'standard' }, deps))
  const adapter = adapterOf(ctx)
  await adapter.ready?.()
  assert.equal(adapter.available, false)
  assert.match(String(adapter.reason), /cannot resolve preset registry/u)
})

test('mounts the registry on a child context anchored at the dsh installation', async () => {
  FakeRegistry.instances.length = 0
  const installAnchor = '/opt/dsh/node_modules/@deepseek-ai/dsh/package.json'
  const ctx = new FakeContext()
  ctx.services.set('profileContext', { installAnchor })
  let seenAnchor: string | undefined
  let seenDefinitions: Record<string, unknown> | undefined
  const deps: PresetHostDeps = {
    resolveHostModules: async (anchor) => {
      seenAnchor = anchor
      return fakeModules()
    },
    loadDefinitions: async (options) => {
      seenDefinitions = options as unknown as Record<string, unknown>
      return {
        presets: [
          {
            id: 'standard',
            name: 'Standard mode',
            order: 1,
            source: 'builtin',
            path: '/pkg/presets/standard/agent.cordis.yml',
            plugins: [],
          },
          { id: 'mine', source: 'user', path: '/home/u/.dsh/.agent-presets/mine/agent.cordis.yml', plugins: [] },
        ],
        diagnostics: [{ id: 'broken', source: 'builtin', path: '/pkg/presets/broken', reason: 'bad yaml' }],
      }
    },
    home: '/home/u/.dsh',
    packageRoot: '/pkg',
  }

  apply(ctx.asContext(), { default: 'ptc' }, deps)
  const adapter = adapterOf(ctx)
  await adapter.ready?.()

  assert.equal(seenAnchor, installAnchor)
  assert.equal(seenDefinitions?.packageRoot, '/pkg')
  assert.equal(seenDefinitions?.home, '/home/u/.dsh')
  const registry = FakeRegistry.instances.at(-1)
  assert.ok(registry !== undefined)
  assert.equal(registry.ctx, ctx.children[0])
  assert.equal(registry.ctx.baseUrl, 'file:///opt/dsh/node_modules/@deepseek-ai/dsh/')
  assert.deepEqual(registry.config, { default: 'ptc' })
  assert.deepEqual(
    registry.registered.map((row) => row.id),
    ['standard', 'mine'],
  )
  assert.equal(adapter.available, true)
  assert.equal(await adapter.defaultId(), 'ptc')
  assert.deepEqual(await adapter.diagnostics(), [{ id: 'broken', reason: 'bad yaml' }])
  assert.deepEqual(
    (await adapter.list()).map((row) => row.id),
    ['standard', 'mine'],
  )
})

test('an empty or missing default falls back to the standard preset', async () => {
  FakeRegistry.instances.length = 0
  const ctx = new FakeContext()
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  apply(
    ctx.asContext(),
    { default: '   ' },
    {
      resolveHostModules: async () => fakeModules(),
      loadDefinitions: async () => ({ presets: [], diagnostics: [] }),
    },
  )
  await adapterOf(ctx).ready?.()
  assert.deepEqual(FakeRegistry.instances.at(-1)?.config, { default: DEFAULT_PRESET_ID })
})

test('hostBaseUrl and defaultPackageRoot are absolute anchors', () => {
  assert.equal(
    hostBaseUrl('/opt/dsh/node_modules/@deepseek-ai/dsh/package.json'),
    'file:///opt/dsh/node_modules/@deepseek-ai/dsh/',
  )
  assert.equal(fileURLToPath(new URL('../', import.meta.url)), defaultPackageRoot())
})
