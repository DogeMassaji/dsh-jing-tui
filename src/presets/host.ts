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
import {
  defaultDshHome,
  loadPresetDefinitions,
  type LoadPresetDefinitionsOptions,
} from './definitions.js'
import type {
  AgentPresetDiagnostic,
  AgentPresetSummary,
  AgentPresetsLike,
} from '../dsh/services.js'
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
      const id = typeof requested === 'string' && requested.trim() !== ''
        ? requested.trim()
        : DEFAULT_PRESET_ID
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
  const [registryModule, includeModule, yamlModule] = await Promise.all([
    import(pathToFileURL(registryPath).href),
    import(pathToFileURL(includePath).href),
    import(pathToFileURL(yamlPath).href),
  ]) as Array<Record<string, unknown>>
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

/** Package root that contains `presets/` (this file lives in `<root>/src|dist/presets`). */
export function defaultPackageRoot(): string {
  return fileURLToPath(new URL('../../', import.meta.url))
}

class HostPresetAdapter implements AgentPresetsLike {
  available = false
  reason: string | undefined
  private registry: PresetRegistryLike | undefined
  private readonly readyPromise: Promise<void>
  private finish!: () => void
  private readonly diagnosticsPromise: Promise<readonly AgentPresetDiagnostic[]>
  private finishDiagnostics!: (rows: readonly AgentPresetDiagnostic[]) => void

  constructor(
    initialize?: () => Promise<{ registry: PresetRegistryLike; diagnostics: readonly AgentPresetDiagnostic[] }>,
  ) {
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
    void initialize().then(
      ({ registry, diagnostics }) => {
        this.registry = registry
        this.available = true
        this.finishDiagnostics(diagnostics)
        this.finish()
      },
      (error: unknown) => {
        this.reason = errorMessage(error)
        this.finishDiagnostics([])
        this.finish()
      },
    )
  }

  /** Wrap a registry that the profile already mounted. */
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

  private async registryOrThrow(): Promise<PresetRegistryLike> {
    await this.readyPromise
    if (this.registry === undefined) {
      throw new Error(this.reason ?? 'agent presets are unavailable')
    }
    return this.registry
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
    return
  }

  const resolvedConfig: HostConfig = {
    default: typeof config?.default === 'string' && config.default.trim() !== ''
      ? config.default.trim()
      : DEFAULT_PRESET_ID,
  }
  const adapter = new HostPresetAdapter(
    () => initialize(ctx, resolvedConfig, deps),
  )
  ctx.provide('jingTuiAgentPresets', adapter)
}

async function initialize(
  ctx: Context,
  config: HostConfig,
  deps: PresetHostDeps,
): Promise<{ registry: PresetRegistryLike; diagnostics: readonly AgentPresetDiagnostic[] }> {
  const profileContext = ctx.get('profileContext') as { installAnchor?: unknown } | undefined
  const installAnchor = profileContext?.installAnchor
  if (typeof installAnchor !== 'string' || installAnchor === '') {
    throw new Error('the profile context does not provide an install anchor')
  }

  const modules = await (deps.resolveHostModules ?? resolveHostModules)(installAnchor)
  const child = ctx.extend({ baseUrl: hostBaseUrl(installAnchor) })
  const registry = await mountRegistry(child, modules.AgentPresetRegistry, config)

  const loaded = await (deps.loadDefinitions ?? loadPresetDefinitions)({
    packageRoot: deps.packageRoot ?? defaultPackageRoot(),
    home: deps.home ?? defaultDshHome(),
    parseYaml: modules.parseYaml,
  })
  const diagnostics: AgentPresetDiagnostic[] = loaded.diagnostics.map((row: PresetDiagnostic) => ({
    id: row.id,
    reason: row.reason,
  }))

  if (registry.register !== undefined) {
    for (const preset of loaded.presets) {
      try {
        await registry.register({
          id: preset.id,
          ...(preset.name === undefined ? {} : { name: preset.name }),
          ...(preset.description === undefined ? {} : { description: preset.description }),
          ...(preset.order === undefined ? {} : { order: preset.order }),
          plugins: preset.plugins,
        })
      } catch (error) {
        diagnostics.push({ id: preset.id, reason: errorMessage(error) })
      }
    }
  } else if (loaded.presets.length > 0) {
    diagnostics.push({
      id: 'agentPresets',
      reason: 'the host registry cannot register preset definitions',
    })
  }

  return { registry, diagnostics }
}

function mountRegistry(
  child: Context,
  AgentPresetRegistry: HostModules['AgentPresetRegistry'],
  config: HostConfig,
): Promise<PresetRegistryLike> {
  return new Promise<PresetRegistryLike>((resolve, reject) => {
    let fiber: ReturnType<Context['plugin']> | undefined
    const timer = setTimeout(() => {
      // A registry that never publishes must not leave a half-mounted plugin
      // tree behind; dropping the fiber also drops its child context.
      void (async () => {
        try {
          await fiber?.dispose()
        } catch {
          // Teardown of a stuck mount is best effort.
        }
      })()
      reject(new Error('the agent preset registry did not become available'))
    }, REGISTRY_READY_TIMEOUT_MS)
    timer.unref?.()
    const settle = (): void => {
      clearTimeout(timer)
    }
    try {
      fiber = child.plugin(AgentPresetRegistry, config)
      child.inject(['agentPresets'], (serviceCtx) => {
        settle()
        resolve(serviceCtx.get('agentPresets') as PresetRegistryLike)
      })
    } catch (error) {
      settle()
      reject(error)
    }
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
