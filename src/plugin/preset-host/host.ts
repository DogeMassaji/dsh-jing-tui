/**
 * `preset-host`: mount the DSH agent preset registry for the jing-tui bundle.
 *
 * The bundle patch inserts this row before the TUI row. The plugin resolves
 * the host installation through `profileContext.installAnchor`, re-anchors a
 * child context at the dsh package directory and mounts
 * `@deepseek-ai/dsh-agent-preset-registry` there, so every preset row resolves
 * `@deepseek-ai/*` against the same module instance as the host.
 *
 * When the profile already supplies `agentPresets` (for example beside the
 * web app) this plugin only adapts the existing service and mounts nothing.
 * Without a profile context the service stays unavailable with a reason; the
 * TUI keeps working without preset switching.
 */
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentPresetDiagnostic, AgentPresetSummary, AgentPresetsLike } from '../../core/ports/services.js'
import { defaultDshHome } from '../../adapters/platform/paths.js'
import type { LoadPresetDefinitionsOptions } from './definitions.js'
import { loadPresetDefinitions } from './definitions.js'
import type { PresetDiagnostic, PresetLoadResult, PresetYamlParser } from './types.js'

export const name = 'dsh-jing-tui-preset-host'
export const DEFAULT_PRESET_ID = 'standard'
/** Upper bound for the registry to publish its service after the row mounts. */
export const REGISTRY_READY_TIMEOUT_MS = 30_000

export interface HostConfig {
  /** Preset a session without an explicit selection composes. */
  default: string
}

/** Standard-schema config validator consumed by the Cordis Loader. */
export const Config = {
  '~standard': {
    version: 1 as const,
    vendor: 'dsh-jing-tui',
    validate(value: unknown): { value: HostConfig } {
      const raw = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
      const requested = raw.default
      const id = typeof requested === 'string' && requested.trim() !== '' ? requested.trim() : DEFAULT_PRESET_ID
      return { value: { default: id } }
    },
  },
}

/** The registry surface this host uses; structural so no preset package becomes a dependency. */
export interface PresetRegistryLike {
  list(): Promise<readonly AgentPresetSummary[]>
  resolve(id?: string): Promise<AgentPresetSummary>
  select(agent: unknown, id: string): Promise<string>
  mount(agentCtx: unknown, id?: string): Promise<unknown>
  /** Preset a live agent currently composes under; absent on older registries. */
  composedPreset?(agentCtx: unknown): string | undefined
  /** Exact recorded preset for a live session; absent on older registries. */
  presetForSession?(session: unknown): string | null | undefined
  /** Present on the real registry; absent registries cannot receive definitions. */
  register?(definition: {
    id: string
    name?: string
    description?: string
    order?: number
    plugins: readonly unknown[]
  }): Promise<() => Promise<void>>
}

/** Host packages resolved from the dsh installation. */
export interface HostModules {
  AgentPresetRegistry: new (ctx: Context, config: HostConfig) => PresetRegistryLike
  parseYaml: PresetYamlParser
}

/** Test seams; production passes none of them. */
export interface PresetHostDeps {
  resolveHostModules?: (installAnchor: string) => Promise<HostModules>
  loadDefinitions?: (options: LoadPresetDefinitionsOptions) => Promise<PresetLoadResult>
  packageRoot?: string
  home?: string
  /** Upper bound for the registry to publish `agentPresets`; defaults to 30s. */
  registryReadyTimeoutMs?: number
}

/**
 * Resolve the registry, the include YAML dialect and `js-yaml` from the host
 * installation. No `@deepseek-ai/*` package is imported statically, so the
 * bundle never installs a second copy.
 */
export async function resolveHostModules(installAnchor: string): Promise<HostModules> {
  const anchor = createRequire(installAnchor)
  const registryPath = anchor.resolve('@deepseek-ai/dsh-agent-preset-registry')
  const includePath = anchor.resolve('@deepseek-ai/cordis-plugin-include')
  const yamlPath = anchor.resolve('js-yaml')
  const [registryModule, includeModule, yamlModule] = (await Promise.all([
    import(pathToFileURL(registryPath).href),
    import(pathToFileURL(includePath).href),
    import(pathToFileURL(yamlPath).href),
  ])) as Array<Record<string, unknown>>
  const AgentPresetRegistry = registryModule.AgentPresetRegistry ?? registryModule.default
  if (typeof AgentPresetRegistry !== 'function') {
    throw new Error('the host installation does not export AgentPresetRegistry')
  }
  const schema = includeModule.entryListSchema
  if (schema === undefined) {
    throw new Error('the host installation does not export entryListSchema')
  }
  const yaml = (yamlModule.default ?? yamlModule) as { load?: (text: string, options: unknown) => unknown }
  if (typeof yaml.load !== 'function') {
    throw new Error('the host installation does not export js-yaml')
  }
  const load = yaml.load.bind(yaml)
  return {
    AgentPresetRegistry: AgentPresetRegistry as HostModules['AgentPresetRegistry'],
    parseYaml: (text) => load(text, { schema }),
  }
}

/** Directory URL of the dsh package; module rows resolve from its node_modules. */
export function hostBaseUrl(installAnchor: string): string {
  return pathToFileURL(`${dirname(installAnchor)}/`).href
}

/** Package root that contains `presets/` (this file lives in `<root>/src|dist/plugin/preset-host`). */
export function defaultPackageRoot(): string {
  return fileURLToPath(new URL('../../../', import.meta.url))
}

interface InitializedPresetHost {
  readonly registry: PresetRegistryLike
  readonly diagnostics: readonly AgentPresetDiagnostic[]
}

type AttachRelease = (release: () => Promise<void>) => void

class HostPresetAdapter implements AgentPresetsLike {
  available = false
  reason: string | undefined
  private registry: PresetRegistryLike | undefined
  private readonly abort = new AbortController()
  private readonly readyPromise: Promise<void>
  private finish!: () => void
  private readonly diagnosticsPromise: Promise<readonly AgentPresetDiagnostic[]>
  private finishDiagnostics!: (rows: readonly AgentPresetDiagnostic[]) => void
  private release: (() => void | Promise<void>) | undefined
  private initializePromise: Promise<void> | undefined
  private disposePromise: Promise<void> | undefined
  private disposed = false

  constructor(initialize?: (signal: AbortSignal, attachRelease: AttachRelease) => Promise<InitializedPresetHost>) {
    this.readyPromise = new Promise<void>((resolve) => {
      this.finish = resolve
    })
    this.diagnosticsPromise = new Promise((resolve) => {
      this.finishDiagnostics = resolve
    })
    if (initialize === undefined) {
      this.finish()
      this.finishDiagnostics([])
      return
    }
    const attachRelease: AttachRelease = (release) => {
      if (this.disposed) {
        void releaseSafely(release)
        return
      }
      this.release = release
    }
    this.initializePromise = initialize(this.abort.signal, attachRelease).then(
      (result) => {
        if (this.disposed || this.abort.signal.aborted) {
          const release = this.release
          this.release = undefined
          void releaseSafely(release)
          this.markUnavailable('preset host was disposed')
          return
        }
        this.registry = result.registry
        this.available = true
        this.finishDiagnostics(result.diagnostics)
        this.finish()
      },
      (error: unknown) => {
        if (this.disposed || this.abort.signal.aborted) {
          this.markUnavailable('preset host was disposed')
          return
        }
        this.reason = errorMessage(error)
        this.finishDiagnostics([])
        this.finish()
      },
    )
  }

  /** Wrap a registry that the profile already mounted; never disposed by this host. */
  adopt(registry: PresetRegistryLike): void {
    this.registry = registry
    this.available = true
    this.finishDiagnostics([])
    this.finish()
  }

  markUnavailable(reason: string): void {
    this.reason = reason
    this.available = false
    this.finishDiagnostics([])
    this.finish()
  }

  /** Cancel initialization, release mounted fibers and settle pending waits. */
  dispose(): Promise<void> {
    if (this.disposePromise !== undefined) return this.disposePromise
    this.disposed = true
    this.abort.abort()
    this.available = false
    this.reason ??= 'preset host was disposed'
    this.registry = undefined
    this.finishDiagnostics([])
    this.finish()
    this.disposePromise = (async () => {
      // Wait for aborted initialization to unwind and release what it mounted.
      await this.initializePromise?.catch(() => {})
      const release = this.release
      this.release = undefined
      await releaseSafely(release)
    })()
    return this.disposePromise
  }

  async ready(): Promise<void> {
    await this.readyPromise
  }

  async list(): Promise<readonly AgentPresetSummary[]> {
    return (await this.registryOrThrow()).list()
  }

  async resolve(id?: string): Promise<AgentPresetSummary> {
    return (await this.registryOrThrow()).resolve(id)
  }

  async select(agent: unknown, id: string): Promise<string> {
    return (await this.registryOrThrow()).select(agent, id)
  }

  async mount(agentCtx: unknown, id?: string): Promise<unknown> {
    return (await this.registryOrThrow()).mount(agentCtx, id)
  }

  async defaultId(): Promise<string | undefined> {
    try {
      return (await this.resolve()).id
    } catch {
      return undefined
    }
  }

  async diagnostics(): Promise<readonly AgentPresetDiagnostic[]> {
    return this.diagnosticsPromise
  }

  /** Synchronous live read: undefined until the registry has finished mounting. */
  composedPreset(agentCtx: unknown): string | undefined {
    try {
      return this.registry?.composedPreset?.(agentCtx)
    } catch {
      return undefined
    }
  }

  /** Exact recorded preset from the live session's projection cell, when available. */
  presetForSession(session: unknown): string | null | undefined {
    try {
      return this.registry?.presetForSession?.(session)
    } catch {
      return undefined
    }
  }

  private async registryOrThrow(): Promise<PresetRegistryLike> {
    await this.readyPromise
    if (this.registry === undefined) {
      throw new Error(this.reason ?? 'agent presets are unavailable')
    }
    return this.registry
  }
}

function releaseSafely(release: (() => void | Promise<void>) | undefined): Promise<void> {
  if (release === undefined) return Promise.resolve()
  try {
    return Promise.resolve(release()).catch(() => {})
  } catch {
    return Promise.resolve()
  }
}

/**
 * Cordis plugin entry. Provides `jingTuiAgentPresets` synchronously so the TUI
 * row can read the adapter even before the host registry finishes loading.
 */
export function apply(
  ctx: Context,
  config: HostConfig = { default: DEFAULT_PRESET_ID },
  deps: PresetHostDeps = {},
): void {
  const existing = ctx.get('agentPresets') as PresetRegistryLike | undefined
  if (existing !== undefined) {
    const adapter = new HostPresetAdapter()
    adapter.adopt(existing)
    ctx.provide('jingTuiAgentPresets', adapter)
    registerDisposeEffect(ctx, adapter)
    return
  }

  const resolvedConfig: HostConfig = {
    default:
      typeof config?.default === 'string' && config.default.trim() !== '' ? config.default.trim() : DEFAULT_PRESET_ID,
  }
  const adapter = new HostPresetAdapter((signal, attachRelease) =>
    initialize(ctx, resolvedConfig, deps, signal, attachRelease),
  )
  ctx.provide('jingTuiAgentPresets', adapter)
  registerDisposeEffect(ctx, adapter)
}

function registerDisposeEffect(ctx: Context, adapter: HostPresetAdapter): void {
  const effect = (ctx as unknown as { effect?: (run: () => () => Promise<void>, label?: string) => unknown }).effect
  if (typeof effect !== 'function') return
  try {
    effect.call(ctx, () => () => adapter.dispose(), 'dsh-jing-tui.preset-host')
  } catch {
    // Older contexts without effects rely on the caller disposing the adapter.
  }
}

function abortError(): Error {
  const error = new Error('preset host initialization was cancelled')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError()
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort)
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

async function initialize(
  ctx: Context,
  config: HostConfig,
  deps: PresetHostDeps,
  signal: AbortSignal,
  attachRelease: AttachRelease,
): Promise<InitializedPresetHost> {
  throwIfAborted(signal)
  const profileContext = ctx.get('profileContext') as { installAnchor?: unknown } | undefined
  const installAnchor = profileContext?.installAnchor
  if (typeof installAnchor !== 'string' || installAnchor === '') {
    throw new Error('the profile context does not provide an install anchor')
  }

  const modules = await abortable((deps.resolveHostModules ?? resolveHostModules)(installAnchor), signal)
  throwIfAborted(signal)
  const child = ctx.extend({ baseUrl: hostBaseUrl(installAnchor) })
  const mounted = await mountRegistry(
    child,
    modules.AgentPresetRegistry,
    config,
    signal,
    deps.registryReadyTimeoutMs ?? REGISTRY_READY_TIMEOUT_MS,
  )
  const unregister: Array<() => Promise<void> | void> = []
  let released = false
  const releaseAll = async (): Promise<void> => {
    if (released) return
    released = true
    for (const dispose of unregister.splice(0).reverse()) {
      await releaseSafely(dispose)
    }
    await releaseSafely(mounted.release)
  }
  attachRelease(releaseAll)
  try {
    const loaded = await abortable(
      (deps.loadDefinitions ?? loadPresetDefinitions)({
        packageRoot: deps.packageRoot ?? defaultPackageRoot(),
        home: deps.home ?? defaultDshHome(),
        parseYaml: modules.parseYaml,
      }),
      signal,
    )
    throwIfAborted(signal)
    const diagnostics: AgentPresetDiagnostic[] = loaded.diagnostics.map((row: PresetDiagnostic) => ({
      id: row.id,
      reason: row.reason,
    }))

    for (const preset of loaded.presets) {
      throwIfAborted(signal)
      if (mounted.registry.register !== undefined) {
        try {
          const registration = mounted.registry.register({
            id: preset.id,
            ...(preset.name === undefined ? {} : { name: preset.name }),
            ...(preset.description === undefined ? {} : { description: preset.description }),
            ...(preset.order === undefined ? {} : { order: preset.order }),
            plugins: preset.plugins,
          })
          let disposeRegistration: (() => Promise<void>) | undefined
          try {
            disposeRegistration = await abortable(registration, signal)
          } catch (error) {
            if (signal.aborted) {
              void registration.then(
                (lateDispose) => releaseSafely(lateDispose),
                () => {},
              )
            }
            throw error
          }
          if (typeof disposeRegistration === 'function') {
            if (released) await releaseSafely(disposeRegistration)
            else unregister.push(disposeRegistration)
          }
          throwIfAborted(signal)
        } catch (error) {
          if (signal.aborted) throw error
          diagnostics.push({ id: preset.id, reason: errorMessage(error) })
        }
      } else if (loaded.presets.length > 0) {
        diagnostics.push({
          id: 'agentPresets',
          reason: 'the host registry cannot register preset definitions',
        })
        break
      }
    }

    return {
      registry: mounted.registry,
      diagnostics,
    }
  } catch (error) {
    await releaseAll()
    throw error
  }
}

interface MountedRegistry {
  readonly registry: PresetRegistryLike
  readonly release: () => Promise<void>
}

function mountRegistry(
  child: Context,
  AgentPresetRegistry: HostModules['AgentPresetRegistry'],
  config: HostConfig,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<MountedRegistry> {
  return new Promise<MountedRegistry>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError())
      return
    }
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let registryFiber: unknown
    let injectionFiber: unknown

    const disposeFibers = async (): Promise<void> => {
      const fibers = [injectionFiber, registryFiber]
      injectionFiber = undefined
      registryFiber = undefined
      for (const fiber of fibers) {
        if (fiber === undefined) continue
        try {
          const disposable = fiber as { dispose?: () => unknown } | (() => unknown)
          if (typeof disposable === 'function') await disposable()
          else if (typeof disposable.dispose === 'function') await disposable.dispose()
        } catch {
          // Fiber disposal during cancellation is best effort.
        }
      }
    }

    const settle = (outcome: { kind: 'ok'; registry: PresetRegistryLike } | { kind: 'error'; error: Error }): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (outcome.kind === 'ok') {
        resolve({
          registry: outcome.registry,
          release: async () => {
            const fibers = [injectionFiber, registryFiber]
            injectionFiber = undefined
            registryFiber = undefined
            for (const fiber of fibers) {
              if (fiber === undefined) continue
              try {
                const disposable = fiber as { dispose?: () => unknown } | (() => unknown)
                if (typeof disposable === 'function') await disposable()
                else if (typeof disposable.dispose === 'function') await disposable.dispose()
              } catch {
                // Release is best effort.
              }
            }
          },
        })
        return
      }
      void disposeFibers().finally(() => reject(outcome.error))
    }

    const onAbort = (): void => {
      settle({ kind: 'error', error: abortError() })
    }

    // The timer exists before injection so a synchronous callback can clear it.
    timer = setTimeout(() => {
      settle({ kind: 'error', error: new Error('the agent preset registry did not become available') })
    }, timeoutMs)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      const plugins = (child as unknown as { plugin?: (plugin: unknown, config: unknown) => unknown }).plugin
      if (typeof plugins === 'function') {
        registryFiber = plugins.call(child, AgentPresetRegistry, config)
      } else {
        child.plugin(AgentPresetRegistry, config)
      }
      const inject = child.inject(['agentPresets'], (serviceCtx) => {
        if (settled) return
        const service = serviceCtx.get('agentPresets') as PresetRegistryLike | undefined
        if (service === undefined) return
        settle({ kind: 'ok', registry: service })
      })
      injectionFiber = inject
    } catch (error) {
      settle({ kind: 'error', error: error instanceof Error ? error : new Error(String(error)) })
    }
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
