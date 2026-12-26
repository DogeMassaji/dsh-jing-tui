import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentPresetSummary, AgentPresetsLike } from '../src/core/ports/services.js'
import {
  apply,
  DEFAULT_PRESET_ID,
  defaultPackageRoot,
  type HostConfig,
  type HostModules,
  hostBaseUrl,
  type PresetHostDeps,
  type PresetRegistryLike,
  resolveHostModules,
} from '../src/plugin/preset-host/host.js'

class FakeContext {
  baseUrl: string | undefined
  readonly services = new Map<string, unknown>()
  readonly children: FakeContext[] = []
  readonly plugins: Array<{ plugin: unknown; config: unknown; ctx: FakeContext }> = []
  readonly warnings: string[] = []
  readonly effects: Array<() => unknown> = []
  pluginDisposals = 0
  injectionDisposals = 0
  autoProvideAgentPresets = true
  disposed = false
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
    child.autoProvideAgentPresets = this.autoProvideAgentPresets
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

  plugin(plugin: unknown, config: unknown): { dispose: () => Promise<void> } {
    const PluginConstructor = plugin as new (ctx: FakeContext, config: unknown) => PresetRegistryLike
    const instance = new PluginConstructor(this, config)
    this.plugins.push({ plugin, config, ctx: this })
    if (this.autoProvideAgentPresets) {
      this.services.set('agentPresets', instance)
      this.flush()
    }
    let disposed = false
    return {
      dispose: async () => {
        if (disposed) return
        disposed = true
        this.pluginDisposals += 1
        if (this.services.get('agentPresets') === instance) this.services.delete('agentPresets')
      },
    }
  }

  inject(names: readonly string[], callback: (ctx: FakeContext) => void): { dispose: () => void } {
    const added = names.map((name) => ({ name, callback, done: false }))
    for (const injector of added) this.injectors.push(injector)
    this.flush()
    let disposed = false
    return {
      dispose: () => {
        if (disposed) return
        disposed = true
        this.injectionDisposals += 1
        for (const injector of added) injector.done = true
      },
    }
  }

  effect(callback: () => () => unknown): () => void {
    const disposer = callback()
    this.effects.push(disposer)
    return () => {}
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    for (const effect of this.effects.splice(0).reverse()) {
      await Promise.resolve(effect())
    }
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
  assert.equal(existsSync(join(defaultPackageRoot(), 'presets', 'standard', 'preset.yml')), true)
})

test('dispose cancels initialization after an awaited module resolution', async () => {
  const ctx = new FakeContext()
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  let release: ((modules: HostModules) => void) | undefined
  let loaded = 0
  const adapter = (() => {
    apply(
      ctx.asContext(),
      { default: 'standard' },
      {
        resolveHostModules: () =>
          new Promise<HostModules>((resolve) => {
            release = resolve
          }),
        loadDefinitions: async () => {
          loaded += 1
          return { presets: [], diagnostics: [] }
        },
      },
    )
    return adapterOf(ctx) as AgentPresetsLike & { dispose(): Promise<void>; ready?(): Promise<void> }
  })()
  const pending = adapter.dispose()
  release?.(fakeModules())
  await pending
  await adapter.ready?.()
  assert.equal(loaded, 0, 'aborted initialization never loads preset definitions')
  assert.equal(adapter.available, false)
  assert.equal(ctx.children.length, 0, 'no registry context is created after cancellation')
})

test('disposing a mounted host releases the registry and injection fibers', async () => {
  const ctx = new FakeContext()
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  apply(
    ctx.asContext(),
    { default: 'standard' },
    {
      resolveHostModules: async () => fakeModules(),
      loadDefinitions: async () => ({ presets: [], diagnostics: [] }),
    },
  )
  const adapter = adapterOf(ctx) as AgentPresetsLike & { dispose(): Promise<void> }
  await adapter.ready?.()
  assert.equal(adapter.available, true)
  const child = ctx.children[0]
  assert.ok(child !== undefined)
  assert.equal(child.pluginDisposals, 0, 'the mounted registry stays alive while the host is active')
  assert.equal(child.injectionDisposals, 0)

  await ctx.dispose()
  assert.equal(adapter.available, false)
  assert.equal(child.pluginDisposals, 1)
  assert.equal(child.injectionDisposals, 1)
})

test('registry timeout cleans up fibers and reports unavailable', async () => {
  const ctx = new FakeContext()
  ctx.autoProvideAgentPresets = false
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  apply(
    ctx.asContext(),
    { default: 'standard' },
    {
      resolveHostModules: async () => fakeModules(),
      loadDefinitions: async () => ({ presets: [], diagnostics: [] }),
      registryReadyTimeoutMs: 15,
    },
  )
  const adapter = adapterOf(ctx)
  await adapter.ready?.()
  assert.equal(adapter.available, false)
  assert.match(String(adapter.reason), /did not become available/u)
  const child = ctx.children[0]
  assert.ok(child !== undefined)
  assert.equal(child.pluginDisposals, 1)
  assert.equal(child.injectionDisposals, 1)
  await ctx.dispose()
  assert.equal(child.pluginDisposals, 1, 'disposing after timeout does not release fibers twice')
})

test('dispose before the registry timeout cancels the timer and keeps the host unavailable', async () => {
  const ctx = new FakeContext()
  ctx.autoProvideAgentPresets = false
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  apply(
    ctx.asContext(),
    { default: 'standard' },
    {
      resolveHostModules: async () => fakeModules(),
      loadDefinitions: async () => ({ presets: [], diagnostics: [] }),
      registryReadyTimeoutMs: 60,
    },
  )
  const adapter = adapterOf(ctx) as AgentPresetsLike & { dispose(): Promise<void> }
  await new Promise((resolve) => setTimeout(resolve, 5))
  await adapter.dispose()
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(adapter.available, false)
  assert.match(String(adapter.reason), /disposed/u)
  const child = ctx.children[0]
  assert.ok(child !== undefined)
  assert.equal(child.pluginDisposals, 1)
  assert.equal(child.injectionDisposals, 1)
})

function writeHostPackage(root: string, name: string, indexSource: string): void {
  const directory = join(root, 'node_modules', ...name.split('/'))
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js' }))
  writeFileSync(join(directory, 'index.js'), indexSource)
}

function writeHostAnchor(root: string): string {
  const anchor = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  mkdirSync(join(root, 'node_modules', '@deepseek-ai', 'dsh'), { recursive: true })
  writeFileSync(anchor, JSON.stringify({ name: '@deepseek-ai/dsh', type: 'module' }))
  return anchor
}

test('resolveHostModules follows a real package layout under the install anchor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jing-preset-fixture-'))
  try {
    writeHostPackage(root, '@deepseek-ai/dsh-agent-preset-registry', 'export class AgentPresetRegistry {}\n')
    writeHostPackage(
      root,
      '@deepseek-ai/cordis-plugin-include',
      [
        'export function parseEntryYaml(text) {',
        '  return {',
        '    text,',
        '    entries: [{ id: "tool-bash", disabled: { __jsExpr: "process.platform === \'win32\'" } }],',
        '  }',
        '}\n',
      ].join('\n'),
    )
    assert.equal(existsSync(join(root, 'node_modules', 'js-yaml')), false, 'js-yaml is not installed')
    const anchor = writeHostAnchor(root)

    const modules = await resolveHostModules(anchor)
    assert.equal(typeof modules.AgentPresetRegistry, 'function')
    const parsed = modules.parseYaml('preset: standard') as {
      text: string
      entries: Array<{ id: string; disabled: { __jsExpr: string } }>
    }
    assert.deepEqual(parsed, {
      text: 'preset: standard',
      entries: [{ id: 'tool-bash', disabled: { __jsExpr: "process.platform === 'win32'" } }],
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolveHostModules reports a clear error when the registry is missing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jing-preset-registry-missing-'))
  try {
    writeHostPackage(root, '@deepseek-ai/cordis-plugin-include', 'export function parseEntryYaml() { return [] }\n')
    const anchor = writeHostAnchor(root)
    await assert.rejects(
      resolveHostModules(anchor),
      (error: unknown) =>
        error instanceof Error && /dsh-agent-preset-registry|AgentPresetRegistry|preset registry/u.test(error.message),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolveHostModules reports a clear error when parseEntryYaml is missing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jing-preset-include-missing-'))
  try {
    writeHostPackage(root, '@deepseek-ai/dsh-agent-preset-registry', 'export class AgentPresetRegistry {}\n')
    writeHostPackage(
      root,
      '@deepseek-ai/cordis-plugin-include',
      'export const entryListSchema = { kind: "entry-list" }\n',
    )
    const anchor = writeHostAnchor(root)
    await assert.rejects(
      resolveHostModules(anchor),
      (error: unknown) => error instanceof Error && /parseEntryYaml/u.test(error.message),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('dispose during loadDefinitions releases mounted fibers and waits for unwind', async () => {
  const ctx = new FakeContext()
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  let entered: (() => void) | undefined
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve
  })
  apply(
    ctx.asContext(),
    { default: 'standard' },
    {
      resolveHostModules: async () => fakeModules(),
      loadDefinitions: () => {
        entered?.()
        return new Promise(() => {})
      },
    },
  )
  await enteredPromise
  const child = ctx.children[0]
  assert.ok(child !== undefined)
  assert.equal(child.pluginDisposals, 0)
  await ctx.dispose()
  assert.equal(child.pluginDisposals, 1, 'the mounted registry fiber is released on dispose')
  assert.equal(child.injectionDisposals, 1, 'the injection fiber is released on dispose')
})

test('dispose during a hanging register call releases mounted fibers and waits for unwind', async () => {
  class HangingRegistry extends FakeRegistry {
    constructor(ctx: FakeContext, config: HostConfig) {
      super(ctx, config)
      entered?.()
    }

    override async register(
      _definition: Parameters<NonNullable<PresetRegistryLike['register']>>[0],
    ): Promise<() => Promise<void>> {
      return new Promise<() => Promise<void>>(() => {})
    }
  }
  let entered: (() => void) | undefined
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve
  })
  const ctx = new FakeContext()
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  apply(
    ctx.asContext(),
    { default: 'standard' },
    {
      resolveHostModules: async () => ({
        AgentPresetRegistry: HangingRegistry as unknown as HostModules['AgentPresetRegistry'],
        parseYaml: (text: string) => JSON.parse(text),
      }),
      loadDefinitions: async () => ({
        presets: [
          {
            id: 'standard',
            name: 'Standard mode',
            source: 'builtin',
            path: '/pkg/presets/standard/agent.cordis.yml',
            plugins: [],
          },
        ],
        diagnostics: [],
      }),
    },
  )
  await enteredPromise
  const child = ctx.children[0]
  assert.ok(child !== undefined)
  const adapter = adapterOf(ctx) as AgentPresetsLike & { dispose(): Promise<void> }
  await adapter.dispose()
  assert.equal(child.pluginDisposals, 1)
  assert.equal(child.injectionDisposals, 1)
})

function preset(id: string): {
  id: string
  name: string
  source: 'builtin'
  path: string
  plugins: readonly unknown[]
} {
  return { id, name: `${id} mode`, source: 'builtin', path: `/pkg/presets/${id}/agent.cordis.yml`, plugins: [] }
}

test('disposing a mounted host releases registered preset definitions in reverse order', async () => {
  const disposed: string[] = []
  class TrackedRegistry extends FakeRegistry {
    override async register(
      definition: Parameters<NonNullable<PresetRegistryLike['register']>>[0],
    ): Promise<() => Promise<void>> {
      await super.register(definition)
      return async () => {
        disposed.push(definition.id)
      }
    }
  }
  const ctx = new FakeContext()
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  apply(
    ctx.asContext(),
    { default: 'standard' },
    {
      resolveHostModules: async () => ({
        AgentPresetRegistry: TrackedRegistry as unknown as HostModules['AgentPresetRegistry'],
        parseYaml: (text: string) => JSON.parse(text),
      }),
      loadDefinitions: async () => ({ presets: [preset('standard'), preset('ptc')], diagnostics: [] }),
    },
  )
  const adapter = adapterOf(ctx) as AgentPresetsLike & { dispose(): Promise<void> }
  await adapter.ready?.()
  assert.equal(adapter.available, true)
  assert.deepEqual(disposed, [])
  await adapter.dispose()
  assert.deepEqual(disposed, ['ptc', 'standard'])
  const child = ctx.children[0]
  assert.ok(child !== undefined)
  assert.equal(child.pluginDisposals, 1)
  assert.equal(child.injectionDisposals, 1)
  await adapter.dispose()
  assert.deepEqual(disposed, ['ptc', 'standard'], 'repeated dispose is idempotent')
})

test('a registration resolving after cancellation has its disposer released', async () => {
  let entered: (() => void) | undefined
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve
  })
  let resolveRegistration: ((dispose: () => Promise<void>) => void) | undefined
  let released = false
  class LateRegistry extends FakeRegistry {
    override register(): Promise<() => Promise<void>> {
      entered?.()
      return new Promise<() => Promise<void>>((resolve) => {
        resolveRegistration = resolve
      })
    }
  }
  const ctx = new FakeContext()
  ctx.services.set('profileContext', { installAnchor: '/opt/dsh/package.json' })
  apply(
    ctx.asContext(),
    { default: 'standard' },
    {
      resolveHostModules: async () => ({
        AgentPresetRegistry: LateRegistry as unknown as HostModules['AgentPresetRegistry'],
        parseYaml: (text: string) => JSON.parse(text),
      }),
      loadDefinitions: async () => ({ presets: [preset('standard')], diagnostics: [] }),
    },
  )
  await enteredPromise
  const adapter = adapterOf(ctx) as AgentPresetsLike & { dispose(): Promise<void> }
  await adapter.dispose()
  resolveRegistration?.(async () => {
    released = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(released, true)
  const child = ctx.children[0]
  assert.ok(child !== undefined)
  assert.equal(child.pluginDisposals, 1)
  assert.equal(child.injectionDisposals, 1)
})
