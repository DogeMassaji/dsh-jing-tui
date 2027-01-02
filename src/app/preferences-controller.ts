import type { DialogHost } from './dialog-host.js'
import type { NoticeService } from './notice-service.js'
import type { CommandChoice, CommandChoiceItem } from '../core/command/commands.js'
import { DEFAULT_AGENT_PRESET, DEFAULT_PERMISSION_PRESET, type GlobalSettings } from '../core/preferences/settings.js'
import type {
  AgentLike,
  AgentPresetSummary,
  AgentPresetsLike,
  PermissionCatalogLike,
  PermissionPresetsLike,
  SubagentModelSelectionSettingsLike,
} from '../core/ports/services.js'
import type { I18n } from '../i18n/index.js'
import { SettingsModal } from '../ui/settings-modal.js'
import type { Theme } from '../ui/theme.js'

/** The defaults methods preferences flows read/write. */
export interface PreferencesDefaults {
  preset(): string | undefined
  permission(): string | undefined
  setPreset(id: string): void
  setPermission(id: string): void
  setSettings(next: Partial<GlobalSettings>): void
}

export interface PreferencesControllerDeps {
  readonly dialogs: DialogHost
  readonly prompts: { choose(request: CommandChoice): Promise<string | undefined> }
  readonly notices: NoticeService
  readonly i18n: I18n
  readonly theme: Theme
  readonly modalMaxRows: () => number
  readonly requestRender: (force?: boolean) => void
  readonly currentAgent: () => AgentLike | undefined
  readonly presets: () => AgentPresetsLike | undefined
  readonly permissions: () => PermissionPresetsLike | undefined
  readonly defaults: () => PreferencesDefaults | undefined
  readonly isBlankSession: (agent: AgentLike) => boolean | undefined
  /** Remote fallback for `/permission` when no local catalog is available. */
  readonly remote: (line: string, signal: AbortSignal) => Promise<boolean>
  /** Host-owned subagent model selection switch; absent when unavailable. */
  readonly subagentModelSelection?: SubagentModelSelectionSettingsLike
  readonly viewSettings: {
    read(): GlobalSettings
    apply(next: Partial<GlobalSettings>): void
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

function readPermissionCatalog(permissions: PermissionPresetsLike | undefined): PermissionCatalogLike | undefined {
  if (permissions?.catalog === undefined) return undefined
  try {
    return permissions.catalog()
  } catch {
    return undefined
  }
}

/**
 * Settings, view-setting persistence, preset and permission flows.
 *
 * All prompts go through PromptService/DialogHost and all user-visible
 * feedback goes through NoticeService; the controller never touches terminal
 * or transcript state directly.
 */
export class PreferencesController {
  private readonly deps: PreferencesControllerDeps
  private readonly dialogs: DialogHost
  private readonly notices: NoticeService
  private readonly i18n: I18n
  private readonly theme: Theme

  constructor(deps: PreferencesControllerDeps) {
    this.deps = deps
    this.dialogs = deps.dialogs
    this.notices = deps.notices
    this.i18n = deps.i18n
    this.theme = deps.theme
  }

  /** `/settings`: persisted view settings, applied and saved on change. */
  showSettings(): void {
    const subagentModelSelection = this.deps.subagentModelSelection
    const subagentState = subagentModelSelection?.read()
    void this.dialogs.open<undefined>({
      id: 'settings',
      priority: 'picker',
      createView: (handlers) =>
        new SettingsModal({
          values: this.deps.viewSettings.read(),
          i18n: this.i18n,
          theme: this.theme,
          maxRows: () => this.deps.modalMaxRows(),
          onChange: (next) => {
            this.applyViewSettings(next)
            this.deps.requestRender(true)
          },
          onCancel: () => handlers.resolve(undefined),
          ...(subagentModelSelection === undefined || subagentState === undefined
            ? {}
            : {
                subagentModelSelection: {
                  enabled: subagentState.enabled,
                  onToggle: async (next: boolean): Promise<boolean> => {
                    try {
                      await subagentModelSelection.setEnabled(next)
                      return true
                    } catch (error) {
                      this.notices.warn('command.settings.failed', { reason: errorMessage(error) })
                      return false
                    }
                  },
                  onSettled: () => this.deps.requestRender(true),
                },
              }),
        }),
      cancel: () => ({ ok: true, value: undefined }),
    })
  }

  /** ctrl+t / ctrl+o persistence; the keyboard toggle and `/settings` share one store. */
  setViewSetting(key: 'thinkingView' | 'toolsView', expanded: boolean): void {
    this.applyViewSettings(
      key === 'thinkingView'
        ? { thinkingView: expanded ? 'expand' : 'fold' }
        : { toolsView: expanded ? 'expand' : 'fold' },
    )
  }

  private applyViewSettings(next: Partial<GlobalSettings>): void {
    this.deps.viewSettings.apply(next)
    const defaults = this.deps.defaults()
    if (defaults === undefined) {
      this.notices.warn('command.settings.unavailable')
      return
    }
    try {
      defaults.setSettings(next)
    } catch (error) {
      this.notices.warn('command.settings.failed', { reason: errorMessage(error) })
    }
  }

  /** `/preset`: list, switch, or set the persisted default. */
  async executePreset(rawInput: string): Promise<void> {
    const presets = this.deps.presets()
    const agent = this.deps.currentAgent()
    if (presets === undefined || agent === undefined) {
      this.notices.warn('command.preset.unavailable')
      return
    }

    await presets.ready?.()
    if (!presets.available) {
      this.notices.warn('command.preset.unavailableReason', {
        reason: presets.reason ?? this.i18n.t('command.preset.unknownReason'),
      })
      return
    }

    let rows: readonly AgentPresetSummary[]
    try {
      rows = await presets.list()
    } catch (error) {
      this.notices.warn('command.preset.unavailableReason', { reason: errorMessage(error) })
      return
    }

    const requested = rawInput.trim()
    if (requested === '') {
      await this.choosePreset(presets, rows, agent)
      return
    }

    if (!rows.some((row) => row.id === requested)) {
      this.notices.warn('command.preset.unknown', {
        id: requested,
        available: rows.map((row) => row.id).join(', ') || this.i18n.t('command.preset.none'),
      })
      return
    }

    await this.applyPreset(presets, rows, requested, agent)
  }

  private async choosePreset(
    presets: AgentPresetsLike,
    rows: readonly AgentPresetSummary[],
    agent: AgentLike,
  ): Promise<void> {
    let defaultId: string | undefined
    try {
      defaultId = await presets.defaultId()
    } catch {
      // A list without a default marker is still useful.
    }
    let diagnostics: Awaited<ReturnType<AgentPresetsLike['diagnostics']>> = []
    try {
      diagnostics = await presets.diagnostics()
    } catch {
      // Broken preset directories are advisory; the roster still works.
    }
    if (rows.length === 0 && diagnostics.length === 0) {
      this.notices.info('command.preset.empty')
      return
    }

    let current: string | undefined
    try {
      current = presets.composedPreset?.(agent.ctx)
    } catch {
      current = undefined
    }

    // Presets only compose before the first turn; keep the roster visible but
    // let the hint explain why enter does nothing.
    const locked = this.deps.isBlankSession(agent) === false
    const configuredDefault = this.deps.defaults()?.preset() ?? defaultId ?? DEFAULT_AGENT_PRESET
    const items: CommandChoiceItem[] = rows.map((row) => ({
      id: row.id,
      label: `${row.id} — ${row.name ?? this.i18n.t('command.preset.unknownName')}`,
      ...(row.broken === undefined ? {} : { description: this.i18n.t('modal.preset.broken', { reason: row.broken }) }),
      ...(row.broken !== undefined ? { disabled: true } : {}),
      ...(row.id === current ? { active: true } : {}),
      ...(row.id === configuredDefault ? { default: true } : {}),
    }))
    for (const diagnostic of diagnostics) {
      items.push({
        id: `diagnostic:${diagnostic.id}`,
        label: this.i18n.t('modal.preset.diagnostic', { id: diagnostic.id }),
        description: diagnostic.reason,
        disabled: true,
      })
    }

    const selected = await this.deps.prompts.choose({
      title: this.i18n.t('modal.preset.title'),
      hint: this.i18n.t(locked ? 'modal.preset.lockedHint' : 'modal.preset.hint'),
      items,
      emptyText: this.i18n.t('modal.preset.empty'),
      onDefault: (id) => this.setDefaultPreset(id),
    })
    if (selected === undefined) return
    await this.applyPreset(presets, rows, selected, agent)
  }

  /** Persist a preset for future sessions; returns false when it was rejected. */
  private setDefaultPreset(id: string): boolean {
    const defaults = this.deps.defaults()
    if (defaults === undefined) return false
    try {
      defaults.setPreset(id)
      this.notices.info('command.preset.defaultSet', { id })
      return true
    } catch (error) {
      this.notices.error('command.preset.defaultFailed', { reason: errorMessage(error) })
      return false
    }
  }

  private async applyPreset(
    presets: AgentPresetsLike,
    rows: readonly AgentPresetSummary[],
    requested: string,
    agent: AgentLike,
  ): Promise<void> {
    if (this.deps.isBlankSession(agent) === false) {
      this.notices.warn('command.preset.locked')
      return
    }
    try {
      const selected = await presets.select(agent, requested)
      this.notices.info('command.preset.selected', { id: selected || requested })
    } catch (error) {
      const code = errorCode(error)
      if (code === 'agent-preset/locked') this.notices.warn('command.preset.locked')
      else if (code === 'agent-preset/not-found') {
        this.notices.warn('command.preset.unknown', {
          id: requested,
          available: rows.map((row) => row.id).join(', ') || this.i18n.t('command.preset.none'),
        })
      } else {
        this.notices.error('command.preset.failed', { reason: errorMessage(error) })
      }
    }
  }

  /**
   * `/permission`: switch the sandbox/approval bundle. Bare invocation opens
   * the catalog picker; a named argument keeps the direct, scriptable path.
   * Without a usable catalog the remote command stays the fallback.
   */
  async executePermission(line: string, rawInput: string, signal: AbortSignal): Promise<void> {
    const permissions = this.deps.permissions()
    const agent = this.deps.currentAgent()
    const catalog = readPermissionCatalog(permissions)
    if (permissions === undefined || catalog === undefined || permissions.set === undefined || agent === undefined) {
      await this.deps.remote(line, signal)
      return
    }

    const requested = rawInput.trim()
    if (requested !== '') {
      if (!catalog.options.some((option) => option.value === requested)) {
        this.notices.warn('command.permission.unknown', {
          id: requested,
          available: catalog.options.map((option) => option.value).join(', ') || this.i18n.t('command.preset.none'),
        })
        return
      }
      this.applyPermission(permissions, agent, requested)
      return
    }

    if (catalog.options.length === 0) {
      this.notices.warn('command.permission.empty')
      return
    }

    let current: string | undefined
    try {
      current = permissions.current(agent.session)
    } catch {
      current = undefined
    }

    const configuredDefault = this.deps.defaults()?.permission() ?? DEFAULT_PERMISSION_PRESET
    const selected = await this.deps.prompts.choose({
      title: this.i18n.t('modal.permission.title'),
      hint: this.i18n.t('modal.permission.hint'),
      items: catalog.options.map((option) => ({
        id: option.value,
        label: option.name === option.value ? option.value : `${option.value} — ${option.name}`,
        ...(option.description === undefined ? {} : { description: option.description }),
        ...(option.value === current ? { active: true } : {}),
        ...(option.value === configuredDefault ? { default: true } : {}),
      })),
      onDefault: (id) => this.setDefaultPermission(id),
    })
    if (selected === undefined || selected === current) return

    // Only Auto review is experimental enough to warrant a second keystroke.
    // Full access is a first-class preset: a modal pick applies it directly.
    if (selected === 'auto') {
      const confirmed = await this.deps.prompts.choose({
        title: this.i18n.t('modal.permission.autoConfirmTitle'),
        hint: this.i18n.t('modal.permission.autoConfirmHint'),
        items: [
          { id: 'cancel', label: this.i18n.t('modal.permission.cancel') },
          { id: 'confirm', label: this.i18n.t('modal.permission.autoConfirm') },
        ],
        searchable: false,
      })
      if (confirmed !== 'confirm') return
    }

    this.applyPermission(permissions, agent, selected)
  }

  /** Persist a permission preset for future sessions; false means rejected. */
  private setDefaultPermission(id: string): boolean {
    const defaults = this.deps.defaults()
    if (defaults === undefined) return false
    // Auto review is a current-session-only contribution, not a durable default.
    if (id === 'auto') {
      this.notices.warn('command.permission.autoNotDefault')
      return false
    }
    try {
      defaults.setPermission(id)
      this.notices.info('command.permission.defaultSet', { id })
      return true
    } catch (error) {
      this.notices.error('command.permission.defaultFailed', { reason: errorMessage(error) })
      return false
    }
  }

  private applyPermission(permissions: PermissionPresetsLike, agent: AgentLike, name: string): void {
    const set = permissions.set
    if (set === undefined) return
    try {
      // Call on the service instance: a host service's `set` may rely on `this`.
      set.call(permissions, agent.session, name)
      this.notices.info('command.permission.selected', { name })
    } catch (error) {
      this.notices.error('command.permission.failed', { reason: errorMessage(error) })
    }
  }
}
