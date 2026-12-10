import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandDescriptor, CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { I18n } from '../i18n/index.js'
import type { BackgroundTab } from './background.js'
import { DEFAULT_AGENT_PRESET, DEFAULT_PERMISSION_PRESET } from './defaults.js'
import type {
  AgentPresetSummary,
  AgentPresetsLike,
  PermissionCatalogLike,
  PermissionPresetsLike,
  SkillCatalogLike,
} from './services.js'

export interface CommandItem {
  name: string
  description: string
  /** Placeholder for the command's free-form input, shown while it is empty. */
  inputHint?: string
}

/** One row the UI may render in a picker opened by a command. */
export interface CommandChoiceItem {
  id: string
  label: string
  description?: string
  /** Rendered muted; the cursor may rest on it, but Enter never selects it. */
  disabled?: boolean
  /** Marks the value currently in effect (leading `·`). */
  active?: boolean
  /** Marks the persisted default for future sessions (`(default)`). */
  default?: boolean
}

/** A command's request to render a picker and resolve the chosen id. */
export interface CommandChoice {
  title: string
  hint: string
  items: readonly CommandChoiceItem[]
  /** Shown when `items` is empty; defaults to the picker's built-in message. */
  emptyText?: string
  /** Shift+Enter: persist a default; false rejects it (marker stays put). */
  onDefault?: (id: string) => boolean
  /** Item id the picker's cursor starts on; defaults to the first row. */
  initialId?: string
}

/** Persisted choices for future sessions, owned by the App. */
export interface CommandDefaults {
  preset(): string | undefined
  permission(): string | undefined
  setPreset(id: string): void
  setPermission(id: string): void
}

export interface CommandHost {
  newSession(): Promise<void>
  resumeSession(): Promise<void>
  chooseModel(): Promise<void>
  /** Open the provider picker, then its model and effort steps. */
  chooseProvider(): Promise<void>
  /** Change only the reasoning effort of the current model. */
  chooseEffort(): Promise<void>
  /** Open the read-only background view on one of its tabs. */
  background(tab: BackgroundTab): Promise<void>
  /** Show a picker; resolves the chosen id, or undefined when cancelled. */
  choose(choice: CommandChoice): Promise<string | undefined>
  renameSession(title: string): Promise<void>
  /** Open the persisted view-settings modal. */
  settings(): Promise<void>
  quit(): void
  notice(level: 'info' | 'warn' | 'error', messageKey: string, params?: Readonly<Record<string, string | number>>): void
  output(text: string): void
}

/**
 * The draft session's mutable choices. The App owns the draft; the command
 * controller only reads and rewrites it until the first message materializes
 * a real DSH session.
 */
export interface DraftCommandState {
  preset(): string | undefined
  setPreset(id: string): void
  permission(): string | undefined
  setPermission(name: string): void
}

export interface CommandControllerOptions {
  /** Live agent; omitted while the UI sits in a draft session. */
  agent?: Agent
  /** Draft choices, present exactly when `agent` is omitted. */
  draft?: DraftCommandState
  commands?: CommandRuntime
  presets?: AgentPresetsLike
  permissions?: PermissionPresetsLike
  defaults?: CommandDefaults
  /** True while the session has no open or completed turn. */
  /** False when the session already started; undefined when it cannot be determined. */
  isBlankSession?: () => boolean | undefined
  /** User-invocable skills offered by the slash menu; absent in the draft. */
  skills?: SkillCatalogLike
  i18n: I18n
  host: CommandHost
}

export interface ParsedSlashCommand {
  name: string
  rawInput: string
}

const LOCAL = new Set([
  'new',
  'resume',
  'compact',
  'help',
  'quit',
  'model',
  'provider',
  'effort',
  'rename',
  'preset',
  'permission',
  'settings',
  'bg',
  'tasks',
  'subagents',
])

export function parseSlashCommand(line: string): ParsedSlashCommand | undefined {
  const match = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/u.exec(line.trim())
  if (match === null) return undefined
  return { name: match[1].toLowerCase(), rawInput: match[2] ?? '' }
}

export class CommandController {
  private readonly agent: Agent | undefined
  private readonly draft: DraftCommandState | undefined
  private readonly commands: CommandRuntime | undefined
  private readonly presets: AgentPresetsLike | undefined
  private readonly permissions: PermissionPresetsLike | undefined
  private readonly defaults: CommandDefaults | undefined
  private readonly isBlankSession: (() => boolean | undefined) | undefined
  private readonly skills: SkillCatalogLike | undefined
  /** User-invocable skills from the latest successful discovery. */
  private skillItems: readonly CommandItem[] = []
  private skillRefresh: Promise<void> | undefined
  private readonly i18n: I18n
  private readonly host: CommandHost

  constructor(options: CommandControllerOptions) {
    if ((options.agent === undefined) === (options.draft === undefined)) {
      throw new TypeError('CommandController needs exactly one of agent or draft')
    }
    this.agent = options.agent
    this.draft = options.draft
    this.commands = options.commands
    this.presets = options.presets
    this.permissions = options.permissions
    this.defaults = options.defaults
    this.isBlankSession = options.isBlankSession
    this.skills = options.skills
    this.i18n = options.i18n
    this.host = options.host
    void this.refreshSkills()
  }

  list(): CommandItem[] {
    const local: CommandItem[] = [
      { name: 'new', description: this.i18n.t('command.new.description') },
      { name: 'resume', description: this.i18n.t('command.resume.description') },
      { name: 'model', description: this.i18n.t('command.model.description') },
      { name: 'effort', description: this.i18n.t('command.effort.description') },
      { name: 'provider', description: this.i18n.t('command.provider.description') },
      {
        name: 'permission',
        description: this.i18n.t('command.permission.description'),
        inputHint: this.i18n.t('command.permission.hint'),
      },
      {
        name: 'preset',
        description: this.i18n.t('command.preset.description'),
        inputHint: this.i18n.t('command.preset.hint'),
      },
      { name: 'settings', description: this.i18n.t('command.settings.description') },
      { name: 'bg', description: this.i18n.t('command.bg.description') },
      { name: 'tasks', description: this.i18n.t('command.tasks.description') },
      { name: 'subagents', description: this.i18n.t('command.subagents.description') },
      {
        name: 'rename',
        description: this.i18n.t('command.rename.description'),
        inputHint: this.i18n.t('command.rename.hint'),
      },
      { name: 'compact', description: this.i18n.t('command.compact.description') },
      { name: 'help', description: this.i18n.t('command.help.description') },
      { name: 'quit', description: this.i18n.t('command.quit.description') },
    ]
    const remote = this.remoteDescriptors().map((descriptor) => ({
      name: descriptor.name,
      description: descriptor.description,
      ...(descriptor.input === undefined ? {} : { inputHint: descriptor.input.hint }),
    }))
    const seen = new Set(local.map((item) => item.name))
    return [...local, ...remote.filter((item) => !seen.has(item.name))]
  }

  /**
   * Entries for the composer's `/` menu: registered commands first, then
   * user-invocable skills. `/help` keeps using {@link list} so a long skill
   * catalog cannot crowd the command reference.
   */
  suggestions(): CommandItem[] {
    const commands = this.list()
    if (this.skillItems.length === 0) return commands
    const seen = new Set(commands.map((item) => item.name))
    return [...commands, ...this.skillItems.filter((item) => !seen.has(item.name))]
  }

  /**
   * Re-read the agent-scoped skill catalog. A failed or absent catalog keeps
   * the previous suggestion snapshot; the composer never breaks on discovery.
   */
  async refreshSkills(): Promise<void> {
    if (this.skills === undefined) return
    this.skillRefresh ??= this.loadSkills().finally(() => {
      this.skillRefresh = undefined
    })
    await this.skillRefresh
  }

  private async loadSkills(): Promise<void> {
    const skills = this.skills
    if (skills === undefined) return
    try {
      const rows = await skills.list()
      this.skillItems = rows
        .filter((row) => row.invocation?.userInvocable === true)
        .map((row) => ({ name: row.name, description: row.description }))
    } catch {
      // Discovery failures degrade to the last good snapshot.
    }
  }

  /** Execute a slash command. Returns false when the line is not a command. */
  async execute(line: string, signal: AbortSignal): Promise<boolean> {
    const parsed = parseSlashCommand(line)
    if (parsed === undefined) return false

    switch (parsed.name) {
      case 'new':
        await this.host.newSession()
        return true
      case 'resume':
        await this.host.resumeSession()
        return true
      case 'model':
        await this.host.chooseModel()
        return true
      case 'provider':
        await this.host.chooseProvider()
        return true
      case 'effort':
        await this.host.chooseEffort()
        return true
      case 'permission':
        await this.executePermission(line, parsed.rawInput, signal)
        return true
      case 'preset':
        await this.executePreset(parsed.rawInput)
        return true
      case 'rename':
        await this.host.renameSession(parsed.rawInput)
        return true
      case 'settings':
        await this.host.settings()
        return true
      case 'bg':
        await this.host.background('workspace')
        return true
      case 'tasks':
        await this.host.background('tasks')
        return true
      case 'subagents':
        await this.host.background('subagents')
        return true
      case 'help':
        // Built from the same list the composer completes, so a new command
        // can never be missing from /help.
        this.host.notice('info', 'command.help.body', {
          commands: this.list()
            .map((item) => `/${item.name} ${item.description}`)
            .join(' · '),
        })
        return true
      case 'quit':
        this.host.quit()
        return true
      case 'compact':
        return this.executeRemote(line, signal)
      default:
        // A draft has no agent, so no remote descriptor can be resolved: an
        // unknown name is either a user-invocable skill (`/dev`, `/rush`) or
        // plain text. Both must reach the model as a prompt — the skill
        // gesture is a pre-step listener on the user message, not a command.
        if (this.draft !== undefined) return false
        return this.executeRemote(line, signal)
    }
  }

  private async executePreset(rawInput: string): Promise<void> {
    const presets = this.presets
    if (presets === undefined) {
      this.host.notice('warn', 'command.preset.unavailable')
      return
    }

    await presets.ready?.()
    if (!presets.available) {
      this.host.notice('warn', 'command.preset.unavailableReason', {
        reason: presets.reason ?? this.i18n.t('command.preset.unknownReason'),
      })
      return
    }

    let rows: readonly AgentPresetSummary[]
    try {
      rows = await presets.list()
    } catch (error) {
      this.host.notice('warn', 'command.preset.unavailableReason', { reason: errorMessage(error) })
      return
    }

    const requested = rawInput.trim()
    if (requested === '') {
      await this.choosePreset(presets, rows)
      return
    }

    if (!rows.some((row) => row.id === requested)) {
      this.host.notice('warn', 'command.preset.unknown', {
        id: requested,
        available: rows.map((row) => row.id).join(', ') || this.i18n.t('command.preset.none'),
      })
      return
    }

    await this.applyPreset(presets, rows, requested)
  }

  /** Bare `/preset`: list every preset in the dock picker, then apply the choice. */
  private async choosePreset(
    presets: AgentPresetsLike,
    rows: readonly AgentPresetSummary[],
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
      this.host.notice('info', 'command.preset.empty')
      return
    }

    let current: string | undefined
    if (this.draft !== undefined) {
      current = this.draft.preset()
    } else if (this.agent !== undefined) {
      try {
        current = presets.composedPreset?.(this.agent.ctx)
      } catch {
        current = undefined
      }
    }

    // Presets only compose before the first turn; keep the roster visible but
    // let the hint explain why Enter does nothing.
    const locked = this.isBlankSession?.() === false
    const configuredDefault = this.defaults?.preset() ?? defaultId ?? DEFAULT_AGENT_PRESET
    const items: CommandChoiceItem[] = rows.map((row) => ({
      id: row.id,
      label: `${row.id} — ${row.name ?? this.i18n.t('command.preset.unknownName')}`,
      ...(row.broken === undefined
        ? {}
        : { description: this.i18n.t('modal.preset.broken', { reason: row.broken }) }),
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

    const selected = await this.host.choose({
      title: this.i18n.t('modal.preset.title'),
      hint: this.i18n.t(locked ? 'modal.preset.lockedHint' : 'modal.preset.hint'),
      items,
      emptyText: this.i18n.t('modal.preset.empty'),
      onDefault: (id) => this.setDefaultPreset(id),
    })
    if (selected === undefined) return
    await this.applyPreset(presets, rows, selected)
  }

  /** Persist a preset for future sessions; returns false when it was rejected. */
  private setDefaultPreset(id: string): boolean {
    if (this.defaults === undefined) return false
    try {
      this.defaults.setPreset(id)
      this.host.notice('info', 'command.preset.defaultSet', { id })
      return true
    } catch (error) {
      this.host.notice('error', 'command.preset.defaultFailed', { reason: errorMessage(error) })
      return false
    }
  }

  private async applyPreset(
    presets: AgentPresetsLike,
    rows: readonly AgentPresetSummary[],
    requested: string,
  ): Promise<void> {
    if (this.isBlankSession?.() === false) {
      this.host.notice('warn', 'command.preset.locked')
      return
    }

    if (this.draft !== undefined) {
      const row = rows.find((candidate) => candidate.id === requested)
      if (row?.broken !== undefined) {
        this.host.notice('warn', 'command.preset.broken', { id: requested, reason: row.broken })
        return
      }
      this.draft.setPreset(requested)
      this.host.notice('info', 'command.preset.selected', { id: requested })
      return
    }

    const agent = this.agent
    if (agent === undefined) return
    try {
      const selected = await presets.select(agent, requested)
      this.host.notice('info', 'command.preset.selected', { id: selected || requested })
    } catch (error) {
      const code = errorCode(error)
      if (code === 'agent-preset/locked') this.host.notice('warn', 'command.preset.locked')
      else if (code === 'agent-preset/not-found') {
        this.host.notice('warn', 'command.preset.unknown', {
          id: requested,
          available: rows.map((row) => row.id).join(', ') || this.i18n.t('command.preset.none'),
        })
      } else {
        this.host.notice('error', 'command.preset.failed', { reason: errorMessage(error) })
      }
    }
  }

  /**
   * `/permission`: switch the sandbox/approval bundle. Bare invocation opens the
   * catalog picker; a named argument keeps the direct, scriptable path. Without
   * a usable catalog the remote command stays the fallback, so a deployment
   * that composes no permission service behaves exactly as before.
   */
  private async executePermission(line: string, rawInput: string, signal: AbortSignal): Promise<void> {
    const permissions = this.permissions
    const catalog = readPermissionCatalog(permissions)
    if (permissions === undefined || catalog === undefined || permissions.set === undefined) {
      await this.executeRemote(line, signal)
      return
    }

    const requested = rawInput.trim()
    if (requested !== '') {
      if (!catalog.options.some((option) => option.value === requested)) {
        this.host.notice('warn', 'command.permission.unknown', {
          id: requested,
          available: catalog.options.map((option) => option.value).join(', ') ||
            this.i18n.t('command.preset.none'),
        })
        return
      }
      this.applyPermission(permissions, requested)
      return
    }

    if (catalog.options.length === 0) {
      this.host.notice('warn', 'command.permission.empty')
      return
    }

    let current: string | undefined
    if (this.draft !== undefined) {
      current = this.draft.permission()
    } else if (this.agent !== undefined) {
      try {
        current = permissions.current(this.agent.session)
      } catch {
        current = undefined
      }
    }

    const configuredDefault = this.defaults?.permission() ?? DEFAULT_PERMISSION_PRESET
    const selected = await this.host.choose({
      title: this.i18n.t('modal.permission.title'),
      hint: this.i18n.t('modal.permission.hint'),
      items: catalog.options.map((option) => ({
        id: option.value,
        label:
          option.name === option.value ? option.value : `${option.value} — ${option.name}`,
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
      const confirmed = await this.host.choose({
        title: this.i18n.t('modal.permission.autoConfirmTitle'),
        hint: this.i18n.t('modal.permission.autoConfirmHint'),
        items: [
          { id: 'cancel', label: this.i18n.t('modal.permission.cancel') },
          { id: 'confirm', label: this.i18n.t('modal.permission.autoConfirm') },
        ],
      })
      if (confirmed !== 'confirm') return
    }

    this.applyPermission(permissions, selected)
  }

  /** Persist a permission preset for future sessions; false means rejected. */
  private setDefaultPermission(id: string): boolean {
    if (this.defaults === undefined) return false
    // Auto review is a current-session-only contribution, not a durable default.
    if (id === 'auto') {
      this.host.notice('warn', 'command.permission.autoNotDefault')
      return false
    }
    try {
      this.defaults.setPermission(id)
      this.host.notice('info', 'command.permission.defaultSet', { id })
      return true
    } catch (error) {
      this.host.notice('error', 'command.permission.defaultFailed', { reason: errorMessage(error) })
      return false
    }
  }

  private applyPermission(permissions: PermissionPresetsLike, name: string): void {
    if (this.draft !== undefined) {
      this.draft.setPermission(name)
      this.host.notice('info', 'command.permission.selected', { name })
      return
    }
    const set = permissions.set
    const agent = this.agent
    if (set === undefined || agent === undefined) return
    try {
      // Call on the service instance: a host service's `set` may rely on `this`.
      set.call(permissions, agent.session, name)
      this.host.notice('info', 'command.permission.selected', { name })
    } catch (error) {
      this.host.notice('error', 'command.permission.failed', { reason: errorMessage(error) })
    }
  }

  /**
   * Run a remote command. Returns false when the line is not a registered
   * command, so the caller can fall back to sending it as a prompt.
   */
  private async executeRemote(line: string, signal: AbortSignal): Promise<boolean> {
    const parsed = parseSlashCommand(line)
    if (parsed === undefined) return false
    if (this.draft !== undefined) {
      // Only a locally-known command (`/compact`) reaches this branch while
      // drafting: it needs a live DSH session, and the draft has none yet.
      this.host.notice('warn', 'command.needSession')
      return true
    }
    const commands = this.commands
    if (commands === undefined) return false
    const agent = this.agent
    if (agent === undefined) return false
    if (!this.remoteDescriptors().some((descriptor) => descriptor.name === parsed.name)) {
      return false
    }
    try {
      const execution = await commands.execute(agent, line, [], signal)
      if (execution === undefined) {
        this.host.notice('warn', 'command.unknown', { name: parsed.name })
        return true
      }
      if (execution.result.kind === 'error') {
        this.host.notice('error', 'command.failed', { reason: execution.result.text })
      } else if (execution.result.text !== undefined && execution.result.text !== '') {
        this.host.output(execution.result.text)
      }
    } catch (error) {
      this.host.notice('error', 'command.failed', { reason: errorMessage(error) })
    }
    return true
  }

  private remoteDescriptors(): readonly CommandDescriptor[] {
    if (this.commands === undefined || this.agent === undefined) return []
    try {
      return this.commands.list(this.agent)
    } catch {
      return []
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Read the permission catalog once; missing or throwing means "no local picker". */
function readPermissionCatalog(
  permissions: PermissionPresetsLike | undefined,
): PermissionCatalogLike | undefined {
  if (permissions?.catalog === undefined) return undefined
  try {
    return permissions.catalog()
  } catch {
    return undefined
  }
}

/** RemoteError carries a stable `code`; plain errors do not. */
function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code : undefined
}

export function localCommand(name: string): boolean {
  return LOCAL.has(name)
}
