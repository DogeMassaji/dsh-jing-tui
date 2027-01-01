import type { PromptService } from '../app/prompt-service.js'
import type { CommandChoice, CommandChoiceItem } from '../core/command/commands.js'
import type { ScheduledTimer, Scheduler } from '../core/ports/scheduler.js'
import type { LlmLike, LlmReasoningEffortLike } from '../core/ports/services.js'
import type { AgentDefaultModelPort } from '../core/ports/session.js'
import {
  cancelAuthorizationSafely,
  type ProviderFlowView,
  type ProviderHostEvent,
  type ProviderRouteView,
  type ProviderSnapshot,
  redactSecretText,
} from '../core/provider/admin.js'
import {
  type AuthorizationPromptInput,
  type AuthorizationSelectPromptInput,
  type AuthorizationSurface,
  deepSeekClientMetadata,
  logoutDeepSeekAccount,
  logoutProviderFlows,
  ProviderAuthorizationAttempt,
  type SanitizedNotice,
} from '../core/provider/auth.js'
import type { ProviderMessageKey } from '../core/provider/keys.js'
import {
  currentSelection,
  type ModelAgentLike,
  type ModelChoice,
  type ModelSelectionChoice,
} from '../core/provider/model-catalog.js'
import type { ProviderGateway } from '../core/provider/plan.js'
import {
  editMenuItems,
  type ProviderApplyResult,
  type ProviderEditAction,
  type ProviderEditApplyResult,
  ProviderEditWizard,
  ProviderWizard,
  type WizardPrompt,
  type WizardSubmitResult,
} from '../core/provider/wizard.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import type { NoticeMessageKey } from '../core/transcript/types.js'
import type { I18n, MessageKey } from '../i18n/index.js'
import { ChoiceModal } from '../ui/choice-modal.js'
import { sanitizeExternalText } from '../ui/modal-primitives.js'
import { ModelModal } from '../ui/model-modal.js'
import { AuthorizationModal, PROVIDER_ADD_ID, ProviderModal } from '../ui/provider-modal.js'
import type { Theme } from '../ui/theme.js'
import { ownPackageVersion } from '../version.js'
import type { DialogHost } from './dialog-host.js'
import { ModelCatalogController } from './model-catalog-controller.js'
import type { NoticeService } from './notice-service.js'

export interface ProviderControllerDeps {
  readonly dialogs: DialogHost
  readonly prompts: PromptService
  readonly notices: NoticeService
  readonly i18n: I18n
  readonly theme: Theme
  readonly scheduler: Scheduler
  readonly modalMaxRows: () => number
  readonly dockWindowSize: () => number
  readonly requestRender: (force?: boolean) => void
  readonly providerAdmin: () => ProviderGateway | undefined
  readonly llm: () => LlmLike | undefined
  readonly agentDefaultModel: () => AgentDefaultModelPort | undefined
  readonly currentAgent: () => ModelAgentLike | undefined
  readonly isRunning: () => boolean
  readonly isQuitting: () => boolean
  readonly canRunFlow: () => boolean
  /**
   * Apply a model/effort selection to the current session adapter; resolves
   * true when the caller should persist the DSH global default model.
   */
  readonly applySessionModel: (selection: ModelSelectionChoice, model: string) => boolean | Promise<boolean>
  /** Called when the provider/model presentation state may have changed. */
  readonly onStatusChanged: () => void
  readonly onHostChanged?: () => void
  readonly openUrl?: (url: string) => void | Promise<void>
  readonly discoveryTimeoutMs?: number
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Provider, account and model selection flows.
 *
 * The controller drives PromptService/DialogHost and owns the model catalog
 * cache and effective-effort display state; it never touches the terminal or
 * transcript directly.
 */
export class ProviderController {
  private readonly dialogs: DialogHost
  private readonly prompts: PromptService
  private readonly notices: NoticeService
  private readonly i18n: I18n
  private readonly theme: Theme
  private readonly scheduler: Scheduler
  private readonly modalMaxRows: () => number
  private readonly dockWindowSize: () => number
  private readonly deps: ProviderControllerDeps
  private readonly discoveryTimeoutMs: number
  private readonly models: ModelCatalogController
  private providerListReload: (() => void) | undefined
  private readonly activeApplyControllers = new Set<AbortController>()

  constructor(deps: ProviderControllerDeps) {
    this.deps = deps
    this.dialogs = deps.dialogs
    this.prompts = deps.prompts
    this.notices = deps.notices
    this.i18n = deps.i18n
    this.theme = deps.theme
    this.scheduler = deps.scheduler
    this.modalMaxRows = deps.modalMaxRows
    this.dockWindowSize = deps.dockWindowSize
    this.discoveryTimeoutMs = deps.discoveryTimeoutMs ?? 15_000
    this.models = new ModelCatalogController({
      llm: () => this.deps.llm(),
      agentDefaultModel: () => this.deps.agentDefaultModel(),
      currentAgent: () => this.deps.currentAgent(),
      now: () => this.scheduler.now(),
      onEffectiveEffortChanged: () => this.refreshStatus(),
    })
  }

  /** Effective effort displayed in the status bar when the session pins none. */
  get effectiveEffort(): string | undefined {
    return this.models.effectiveEffort
  }

  resolveEffectiveEffort(): void {
    this.models.resolveEffectiveEffort()
  }

  /** Invalidate cached model rows and refresh an open provider list. */
  onHostEvent(_event: ProviderHostEvent): void {
    this.models.invalidate()
    this.providerListReload?.()
    this.deps.onHostChanged?.()
  }

  dispose(): void {
    this.providerListReload = undefined
    for (const controller of this.activeApplyControllers) controller.abort()
    this.activeApplyControllers.clear()
  }

  private async runWizardApply<T>(apply: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    this.activeApplyControllers.add(controller)
    try {
      if (!this.deps.canRunFlow() || this.deps.isQuitting()) controller.abort()
      return await apply(controller.signal)
    } finally {
      this.activeApplyControllers.delete(controller)
    }
  }

  private providerAdmin(): ProviderGateway | undefined {
    return this.deps.providerAdmin()
  }

  private llm(): LlmLike | undefined {
    return this.deps.llm()
  }

  private choose(request: CommandChoice, signal?: AbortSignal): Promise<string | undefined> {
    return this.prompts.choose(request, signal)
  }

  private askTextValue(options: {
    title: string
    hint: string
    value?: string
    placeholder?: string
    allowEmpty?: boolean
  }): Promise<string | undefined> {
    return this.prompts.askText(options)
  }

  private safeExternalText(value: string): string {
    return sanitizeExternalText(value)
  }

  private wizardText(key: ProviderMessageKey, params?: Readonly<Record<string, string | number>>): string {
    return this.safeExternalText(this.i18n.t(key, params))
  }

  private pushNotice(
    level: 'info' | 'warn' | 'error',
    messageKey: NoticeMessageKey,
    params?: Readonly<Record<string, string | number>>,
  ): void {
    this.notices.notice(level, messageKey, params)
  }

  private refreshStatus(): void {
    this.deps.onStatusChanged()
  }

  private requestRender(force = false): void {
    this.deps.requestRender(force)
  }

  async showModel(): Promise<void> {
    await this.openModelPicker()
  }

  /**
   * Dock model picker. `provider` narrows the catalog to one provider (used by
   * `/provider`); `backOnCancel` turns esc into `'back'` so the caller can
   * reopen the provider list instead of closing the whole flow.
   */
  openModelPicker(
    options: { provider?: string; backOnCancel?: boolean } = {},
  ): Promise<'applied' | 'back' | 'cancelled'> {
    const llm = this.llm()
    if (llm === undefined) {
      this.pushNotice('warn', 'error.modelCatalog')
      return Promise.resolve('cancelled')
    }
    const agent = this.deps.currentAgent()
    if (agent === undefined) return Promise.resolve('cancelled')
    const current = currentSelection(agent)
    // No default until the user has picked model+effort at least once.
    const global = this.models.defaultSelection()
    const defaultSelection = global?.reasoningEffort === undefined ? undefined : global
    const controller = new AbortController()
    let active = true
    let applying = false
    let modal: ModelModal | undefined
    const picker = this.dialogs.open<'applied' | 'back' | 'cancelled'>({
      id: 'model-picker',
      priority: 'picker',
      createView: (handlers) => {
        const settle = (outcome: 'applied' | 'back' | 'cancelled'): void => {
          controller.abort()
          handlers.resolve(outcome)
        }
        const finish = (choice: ModelChoice, selection: ModelSelectionChoice): void => {
          if (applying) return
          applying = true
          void (async () => {
            let persistDefault = false
            let failed = false
            try {
              persistDefault = await this.deps.applySessionModel(selection, choice.model)
            } catch (error) {
              failed = true
              this.pushNotice('error', 'modal.model.applyFailed', { reason: errorMessage(error) })
            }
            if (failed) {
              this.requestRender()
            } else {
              this.models.resolveEffectiveEffort()
              this.refreshStatus()
              this.requestRender()
              // Choosing model+effort is the explicit default-setting action; the
              // store stays empty until the user does this once, and subagent
              // sessions ask the caller not to persist a global default.
              if (persistDefault) this.persistDefaultSelection(selection)
            }
            settle('applied')
          })()
        }
        const cancel = (): void => {
          if (applying) return
          settle(options.backOnCancel === true ? 'back' : 'cancelled')
        }
        modal = new ModelModal({
          rows: [],
          ...(current === undefined ? {} : { current }),
          ...(defaultSelection === undefined ? {} : { defaultSelection }),
          i18n: this.i18n,
          theme: this.theme,
          available: true,
          maxVisible: () => this.dockWindowSize(),
          maxRows: () => this.modalMaxRows(),
          onApply: finish,
          onCancel: cancel,
          ...(options.backOnCancel === true ? { onEffortCancel: cancel } : {}),
        })
        return modal
      },
      canCancel: () => !applying,
      cancel: () => ({ ok: true, value: options.backOnCancel === true ? 'back' : 'cancelled' }),
      dispose: () => {
        active = false
        controller.abort()
      },
    })
    void this.models
      .list(controller.signal)
      .then((rows) => {
        if (!active || controller.signal.aborted || this.deps.isQuitting()) return
        const visible = options.provider === undefined ? rows : rows.filter((row) => row.provider === options.provider)
        modal?.setRows(visible)
        this.requestRender()
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted || this.deps.isQuitting()) return
        modal?.setError(this.i18n.t('error.modelCatalog'))
        this.pushNotice('warn', 'error.modelCatalog', { reason: errorMessage(error) })
        this.requestRender()
      })
    return picker
  }

  /** `/provider`: provider management list when a host is wired, else legacy picker. */
  async showProvider(): Promise<void> {
    const host = this.providerAdmin()
    if (host === undefined) {
      await this.showProviderLegacy()
      return
    }
    while (this.deps.canRunFlow()) {
      const snapshot = await this.describeProviderHost(host)
      if (snapshot === undefined) return
      const selected = await this.pickProviderRoute(host, snapshot)
      if (selected === undefined) return
      if (selected === PROVIDER_ADD_ID) {
        await this.runAddProvider(host)
        continue
      }
      const route = snapshot.routes.find((candidate) => candidate.route === selected)
      if (route === undefined) {
        this.pushNotice('warn', 'provider.routeGone')
        continue
      }
      const action = await this.chooseProviderAction(host, snapshot, route)
      if (action === undefined) continue
      if (action === 'chooseModel') {
        const outcome = await this.openModelPicker({ provider: route.route, backOnCancel: true })
        if (outcome === 'applied') return
        continue
      }
      await this.runProviderAction(host, snapshot, route, action)
    }
  }

  private providerDescribeContext(): {
    currentRoute?: string
    defaultRoute?: string
  } {
    const agent = this.deps.currentAgent()
    const current = agent === undefined ? undefined : currentSelection(agent)
    const fallback = this.models.defaultSelection()
    return {
      ...(current?.provider === undefined ? {} : { currentRoute: current.provider }),
      ...(fallback?.provider === undefined ? {} : { defaultRoute: fallback.provider }),
    }
  }

  private async describeProviderHost(host: ProviderGateway): Promise<ProviderSnapshot | undefined> {
    try {
      return await host.snapshot(this.providerDescribeContext())
    } catch (error) {
      this.pushNotice('warn', 'error.providerSnapshot', {
        reason: redactSecretText(errorMessage(error)),
      })
      return undefined
    }
  }

  private pickProviderRoute(host: ProviderGateway, snapshot: ProviderSnapshot): Promise<string | undefined> {
    let active = true
    let modal: ProviderModal | undefined
    let generation = 0
    let reloadTimer: ScheduledTimer | undefined
    const clearReload = (): void => {
      if (reloadTimer === undefined) return
      reloadTimer.cancel()
      reloadTimer = undefined
    }
    const reload = (): void => {
      if (!active || reloadTimer !== undefined) return
      reloadTimer = this.scheduler.setTimeout(() => {
        reloadTimer = undefined
        if (!active) return
        const current = ++generation
        void host
          .snapshot(this.providerDescribeContext())
          .then((next) => {
            if (!active || this.deps.isQuitting() || current !== generation) return
            modal?.setSnapshot(next)
            this.requestRender()
          })
          .catch(() => {})
      }, 0)
      reloadTimer.unref?.()
    }
    const promise = this.dialogs.open<string | undefined>({
      id: 'provider-list',
      priority: 'picker',
      createView: (handlers) => {
        modal = new ProviderModal({
          i18n: this.i18n,
          theme: this.theme,
          snapshot,
          maxVisible: () => this.dockWindowSize(),
          maxRows: () => this.modalMaxRows(),
          onSelect: (id) => handlers.resolve(id),
          onCancel: () => handlers.resolve(undefined),
        })
        return modal
      },
      cancel: () => ({ ok: true, value: undefined }),
      dispose: () => {
        active = false
        generation += 1
        clearReload()
        if (this.providerListReload === reload) this.providerListReload = undefined
      },
    })
    this.providerListReload = reload
    return promise
  }

  private async chooseProviderAction(
    _host: ProviderGateway,
    snapshot: ProviderSnapshot,
    route: ProviderRouteView,
  ): Promise<string | undefined> {
    const items: CommandChoiceItem[] = []
    if (route.active && snapshot.capabilities.llm) {
      items.push({
        id: 'chooseModel',
        label: this.i18n.t('provider.action.chooseModel'),
        description: this.i18n.t('provider.action.chooseModelDescription'),
      })
    }
    const canManage = snapshot.writable && snapshot.capabilities.settings && snapshot.capabilities.credentials
    const edits = editMenuItems(route)
    if (edits.length > 0) {
      items.push({
        id: 'edit',
        label: this.i18n.t('provider.action.edit'),
        description: canManage
          ? this.i18n.t('provider.action.editDescription')
          : this.i18n.t('provider.action.readOnly'),
        ...(canManage ? {} : { disabled: true }),
      })
    }
    const flows = snapshot.flows.filter((candidate) => candidate.route === route.route)
    if (flows.length > 0) {
      const anyInFlight = flows.some((flow) => flow.inFlight)
      const anyIdle = flows.some((flow) => !flow.inFlight)
      const anyConfigured = flows.some((flow) => flow.configured)
      if (anyInFlight) {
        items.push({
          id: 'cancelAuth',
          label: this.i18n.t('provider.action.cancelAuth'),
          description: this.i18n.t('provider.action.cancelAuthDescription'),
        })
      }
      if (anyIdle) {
        items.push({
          id: 'login',
          label: this.i18n.t(anyConfigured ? 'provider.action.loginAgain' : 'provider.action.login'),
          description: snapshot.capabilities.authorization
            ? this.i18n.t('provider.action.loginDescription')
            : this.i18n.t('provider.action.authorizationUnavailable'),
          ...(snapshot.capabilities.authorization ? {} : { disabled: true }),
        })
      }
      if (anyConfigured) {
        items.push({
          id: 'logout',
          label: this.i18n.t('provider.action.logout'),
          description: snapshot.capabilities.credentials
            ? this.i18n.t('provider.action.logoutDescription')
            : this.i18n.t('provider.action.credentialsUnavailable'),
          ...(snapshot.capabilities.credentials ? {} : { disabled: true }),
        })
      }
    }
    if (snapshot.account !== undefined && route.account === true) {
      if (snapshot.account.status === 'credential-stored') {
        items.push({
          id: 'deepseekLogout',
          label: this.i18n.t('provider.action.deepseekLogout'),
          description: this.i18n.t('provider.action.deepseekLogoutDescription'),
        })
      } else {
        items.push({
          id: 'deepseekLogin',
          label: this.i18n.t('provider.action.deepseekLogin'),
          description: this.i18n.t('provider.action.deepseekLoginDescription'),
        })
      }
    }
    if (items.length === 0) {
      this.pushNotice('warn', 'provider.action.empty')
      return undefined
    }
    const initial = items.find((item) => item.disabled !== true)?.id
    return this.choose({
      title: this.i18n.t('provider.action.title', { route: this.safeExternalText(route.route) }),
      hint: this.i18n.t('provider.action.hint'),
      items,
      ...(initial === undefined ? {} : { initialId: initial }),
      searchable: false,
    })
  }

  private async runProviderAction(
    host: ProviderGateway,
    snapshot: ProviderSnapshot,
    route: ProviderRouteView,
    action: string,
  ): Promise<void> {
    switch (action) {
      case 'edit':
        await this.runEditProvider(host, route)
        return
      case 'cancelAuth': {
        const flows = snapshot.flows.filter((candidate) => candidate.route === route.route && candidate.inFlight)
        if (flows.length === 0) return
        for (const flow of flows) void cancelAuthorizationSafely(host, flow.key)
        this.models.invalidate()
        return
      }
      case 'login':
        await this.runProviderLogin(host, route)
        return
      case 'logout': {
        const flows = snapshot.flows.filter((candidate) => candidate.route === route.route)
        if (flows.length === 0) return
        await this.runProviderLogout(host, flows)
        return
      }
      case 'deepseekLogin':
        this.pushNotice('info', 'provider.login.deepseekGuide')
        return
      case 'deepseekLogout':
        await this.runDeepSeekLogout(host)
        return
    }
  }

  private async runAddProvider(host: ProviderGateway): Promise<void> {
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    const wizard = new ProviderWizard(snapshot)
    const state = await this.promptWizardSteps(wizard, host)
    if (state === 'start-auth') {
      await this.showLogin()
      return
    }
    if (state !== 'ready') return
    const result = await this.runWizardApply((signal) => wizard.apply(host, signal))
    this.reportWizardApply(result)
  }

  private reportWizardApply(
    result:
      | ProviderApplyResult
      | ProviderEditApplyResult
      | {
          readonly kind: 'noop'
          readonly warnings: readonly {
            readonly key: ProviderMessageKey
            readonly params?: Readonly<Record<string, string | number>>
          }[]
        },
    successKey: NoticeMessageKey = 'notice.provider.added',
    routeFallback?: string,
  ): void {
    if (result.kind === 'applied') {
      this.models.invalidate()
      this.refreshStatus()
      const route = ('route' in result ? result.route : undefined) ?? routeFallback
      this.pushNotice('info', successKey, { route: route ?? '--' })
      for (const warning of result.warnings) this.pushNotice('warn', warning.key, warning.params)
    } else if (result.kind === 'conflict') {
      this.pushNotice('warn', 'provider.error.conflict')
      for (const warning of result.warnings) this.pushNotice('warn', warning.key, warning.params)
    } else if (result.kind === 'noop') {
      for (const warning of result.warnings) this.pushNotice('warn', warning.key, warning.params)
    } else {
      this.pushNotice(result.kind === 'unavailable' ? 'warn' : 'error', result.error.key, result.error.params)
      for (const warning of result.warnings) this.pushNotice('warn', warning.key, warning.params)
    }
    this.requestRender()
  }

  private async promptWizardSteps(
    wizard: {
      prompt(host: ProviderGateway): Promise<WizardPrompt | undefined>
      submit(answer: string | readonly string[]): WizardSubmitResult
      discover(host: ProviderGateway, signal?: AbortSignal): Promise<WizardSubmitResult>
      abortDiscovery?(error?: {
        readonly key: ProviderMessageKey
        readonly params?: Readonly<Record<string, string | number>>
      }): void
      cancel?(): void
      readonly canApply: boolean
    },
    host: ProviderGateway,
  ): Promise<'ready' | 'cancelled' | 'start-auth'> {
    const cancelled = (): 'cancelled' => {
      wizard.cancel?.()
      return 'cancelled'
    }
    while (true) {
      if (!this.deps.canRunFlow()) return cancelled()
      const prompt = await wizard.prompt(host)
      if (prompt === undefined) return wizard.canApply ? 'ready' : cancelled()
      if (prompt.kind === 'start-auth') return 'start-auth'
      if (prompt.kind === 'review') {
        const confirmed = await this.confirmWizardReview(prompt)
        if (!confirmed) return cancelled()
        const result = wizard.submit('confirm')
        if (!result.ok) {
          this.pushNotice('warn', result.error.key, result.error.params)
          continue
        }
        return wizard.canApply ? 'ready' : cancelled()
      }
      if (prompt.kind === 'discover') {
        const controller = new AbortController()
        const abortedError = { key: 'provider.error.discoveryAborted' as const }
        let settleBound: ((result: WizardSubmitResult) => void) | undefined
        let boundSettled = false
        const bound = new Promise<WizardSubmitResult>((resolve) => {
          settleBound = (result) => {
            if (boundSettled) return
            boundSettled = true
            resolve(result)
          }
        })
        const onAbort = (): void => settleBound?.({ ok: false, error: abortedError })
        controller.signal.addEventListener('abort', onAbort, { once: true })
        const timeout = this.scheduler.setTimeout(() => controller.abort(), this.discoveryTimeoutMs ?? 15_000)
        timeout.unref?.()
        let close: (() => void) | undefined
        try {
          const modalDone = this.dialogs.open<undefined>({
            id: 'provider-discover',
            priority: 'picker',
            createView: (handlers) => {
              close = () => handlers.resolve(undefined)
              return new ChoiceModal(
                this.i18n,
                this.theme,
                this.wizardText(prompt.titleKey),
                [{ id: 'cancel', label: this.i18n.t('provider.wizard.discovery.cancel') }],
                prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
                () => controller.abort(),
                () => controller.abort(),
                { searchable: false, maxVisible: () => 1, maxRows: () => this.modalMaxRows() },
              )
            },
            cancel: () => {
              controller.abort()
              return { ok: true, value: undefined }
            },
            dispose: () => {
              timeout.cancel()
              controller.signal.removeEventListener('abort', onAbort)
            },
          })
          const discovery = wizard.discover(host, controller.signal).catch(
            (error: unknown): WizardSubmitResult => ({
              ok: false,
              error: {
                key: 'provider.error.discoveryFailed',
                params: { reason: redactSecretText(errorMessage(error)) },
              },
            }),
          )
          const result = await Promise.race([discovery, bound])
          if (boundSettled) wizard.abortDiscovery?.(abortedError)
          close?.()
          await modalDone
          if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
          continue
        } finally {
          timeout.cancel()
          controller.signal.removeEventListener('abort', onAbort)
        }
      }
      if (prompt.kind === 'choice') {
        const chosen = await this.choose({
          title: this.wizardText(prompt.titleKey),
          hint: prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
          items: prompt.items.map((item) => ({
            id: item.id,
            label: this.wizardText(item.labelKey, item.labelParams),
            ...(item.descriptionKey === undefined
              ? {}
              : { description: this.wizardText(item.descriptionKey, item.descriptionParams) }),
            ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
            ...(item.active === undefined ? {} : { active: item.active }),
          })),
          emptyText: this.i18n.t('provider.wizard.choice.empty'),
          ...(prompt.initialId === undefined ? {} : { initialId: prompt.initialId }),
          ...(prompt.searchable === undefined ? {} : { searchable: prompt.searchable }),
        })
        if (chosen === undefined) return cancelled()
        const result = wizard.submit(chosen)
        if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
        continue
      }
      if (prompt.kind === 'text') {
        const value = await this.askTextValue({
          title: this.wizardText(prompt.titleKey),
          hint: prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
          ...(prompt.initialValue === undefined ? {} : { value: prompt.initialValue }),
          ...(prompt.placeholderKey === undefined ? {} : { placeholder: this.wizardText(prompt.placeholderKey) }),
          ...(prompt.allowEmpty === true ? { allowEmpty: true } : {}),
        })
        if (value === undefined) return cancelled()
        const result = wizard.submit(value)
        if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
        continue
      }
      if (prompt.kind === 'secret') {
        const value = await this.askSecret({
          title: this.wizardText(prompt.titleKey),
          hint: prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
          ...(prompt.placeholderKey === undefined ? {} : { placeholder: this.wizardText(prompt.placeholderKey) }),
        })
        if (value === undefined) return cancelled()
        const result = wizard.submit(value)
        if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
        continue
      }
      if (prompt.kind === 'multiSelect') {
        const selected = await this.askMultiSelect({
          title: this.wizardText(prompt.titleKey),
          hint: prompt.hintKey === undefined ? '' : this.wizardText(prompt.hintKey),
          items: prompt.items.map((item) => ({
            id: item.id,
            label: this.wizardText(item.labelKey, item.labelParams),
            ...(item.descriptionKey === undefined
              ? {}
              : { description: this.wizardText(item.descriptionKey, item.descriptionParams) }),
          })),
          selected: prompt.selected,
        })
        if (selected === undefined) return cancelled()
        const result = wizard.submit(selected)
        if (!result.ok) this.pushNotice('warn', result.error.key, result.error.params)
      }
    }
  }

  private confirmWizardReview(prompt: Extract<WizardPrompt, { kind: 'review' }>): Promise<boolean> {
    return this.prompts.confirmReview({
      title: this.wizardText(prompt.titleKey),
      hint: this.i18n.t('provider.wizard.review.hint'),
      lines: prompt.lines.map((line) => ({
        label: this.wizardText(line.labelKey),
        value: line.valueKey !== undefined ? this.wizardText(line.valueKey, line.valueParams) : (line.value ?? ''),
      })),
      warnings: prompt.warnings.map((warning) => this.wizardText(warning.key, warning.params)),
    })
  }

  private askSecret(options: { title: string; hint: string; placeholder?: string }): Promise<string | undefined> {
    return this.prompts.askSecret(options)
  }

  private askMultiSelect(options: {
    title: string
    hint: string
    items: readonly { id: string; label: string; description?: string }[]
    selected?: readonly string[]
  }): Promise<readonly string[] | undefined> {
    return this.prompts.askMultiSelect(options)
  }

  async showLogin(): Promise<void> {
    const host = this.providerAdmin()
    if (host === undefined) {
      this.pushNotice('warn', 'command.provider.unavailable')
      return
    }
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    await this.showLoginPicker(host, snapshot)
  }

  async showLogout(): Promise<void> {
    const host = this.providerAdmin()
    if (host === undefined) {
      this.pushNotice('warn', 'command.provider.unavailable')
      return
    }
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    const items: CommandChoiceItem[] = []
    const groups = new Map<string, ProviderFlowView[]>()
    for (const flow of snapshot.flows) {
      if (flow.account === true) continue
      if (!flow.configured && !flow.inFlight) continue
      const key = flow.route ?? flow.key
      const group = groups.get(key)
      if (group === undefined) groups.set(key, [flow])
      else group.push(flow)
    }
    for (const [key, flows] of groups) {
      const first = flows[0]
      if (first === undefined) continue
      items.push({
        id: `route:${key}`,
        label: this.safeExternalText(first.label),
        description: [
          ...(first.route === undefined ? [] : [this.safeExternalText(first.route)]),
          this.i18n.t('provider.logout.description'),
        ].join(' · '),
      })
    }
    const accountFlow = snapshot.flows.find((flow) => flow.account === true)
    if (snapshot.account?.status === 'credential-stored' || accountFlow?.configured === true) {
      items.push({
        id: '__deepseek_account__',
        label: this.i18n.t('provider.login.deepseekItem'),
        description: this.i18n.t('provider.logout.description'),
      })
    }
    if (items.length === 0) {
      this.pushNotice('info', 'provider.logout.empty')
      return
    }
    const selected = await this.choose({
      title: this.i18n.t('provider.logout.title'),
      hint: this.i18n.t('provider.logout.hint'),
      items,
      searchable: false,
    })
    if (selected === undefined) return
    if (selected === '__deepseek_account__') {
      await this.runDeepSeekLogout(host)
      return
    }
    const key = selected.slice('route:'.length)
    const flows = groups.get(key)
    if (flows === undefined) return
    await this.logoutFlows(host, flows)
  }

  private async showLoginPicker(host: ProviderGateway, snapshot: ProviderSnapshot): Promise<void> {
    const accountFlow = snapshot.flows.find((flow) => flow.account === true)
    const items: CommandChoiceItem[] = snapshot.flows
      .filter((flow) => flow.account !== true)
      .map((flow) => ({
        id: `flow:${flow.key}`,
        label: this.safeExternalText(flow.label),
        description: [
          ...(flow.route === undefined ? [] : [this.safeExternalText(flow.route)]),
          flow.inFlight
            ? this.i18n.t('provider.login.inFlight')
            : flow.configured
              ? this.i18n.t('provider.login.configured')
              : this.i18n.t('provider.login.notConfigured'),
        ].join(' · '),
      }))
    const deepseekSignedIn = snapshot.account?.status === 'credential-stored' || accountFlow?.configured === true
    if (snapshot.account !== undefined || accountFlow !== undefined) {
      items.push({
        id: '__deepseek_account__',
        label: this.i18n.t('provider.login.deepseekItem'),
        description: deepseekSignedIn
          ? this.i18n.t('provider.login.deepseekSignedIn')
          : this.i18n.t('provider.login.deepseekSignedOut'),
      })
    }
    if (items.length === 0) {
      this.pushNotice('info', 'provider.login.empty')
      return
    }
    const selected = await this.choose({
      title: this.i18n.t('provider.login.title'),
      hint: this.i18n.t('provider.login.hint'),
      items,
      searchable: false,
    })
    if (selected === undefined) return
    if (selected === '__deepseek_account__') {
      if (deepseekSignedIn) {
        this.pushNotice('info', 'provider.login.deepseekSignedInNotice')
      } else {
        this.pushNotice('info', 'provider.login.deepseekGuide')
      }
      return
    }
    const key = selected.slice('flow:'.length)
    const flow = snapshot.flows.find((candidate) => candidate.key === key)
    if (flow === undefined) return
    await this.loginFlow(host, snapshot, flow)
  }

  private async loginFlow(
    host: ProviderGateway,
    snapshot: ProviderSnapshot,
    flow: ProviderSnapshot['flows'][number],
  ): Promise<void> {
    if (flow.inFlight) {
      const selected = await this.choose({
        title: this.safeExternalText(flow.label),
        hint: this.i18n.t('provider.login.cancelOnlyHint'),
        searchable: false,
        initialId: 'cancel',
        items: [{ id: 'cancel', label: this.i18n.t('provider.login.cancelOnly') }],
      })
      if (selected !== 'cancel') return
      void cancelAuthorizationSafely(host, flow.key)
      this.pushNotice('info', 'notice.provider.authCancelRequested')
      return
    }
    if (!snapshot.capabilities.authorization) {
      this.pushNotice('warn', 'provider.action.authorizationUnavailable')
      return
    }
    const method = await this.choose({
      title: this.i18n.t('provider.login.methodTitle', { label: this.safeExternalText(flow.label) }),
      hint: this.i18n.t('provider.login.methodHint'),
      searchable: false,
      items: flow.methods.map((candidate) => ({
        id: candidate.id,
        label: this.safeExternalText(candidate.label),
      })),
    })
    if (method === undefined) return
    await this.runAuthorizationAttempt(host, flow, method)
  }

  private async logoutFlows(host: ProviderGateway, flows: readonly ProviderSnapshot['flows'][number][]): Promise<void> {
    const first = flows[0]
    if (first === undefined) return
    const currentRoute = this.currentProviderRoute()
    const result = await logoutProviderFlows(host, flows, {
      ...(currentRoute === undefined ? {} : { currentRoute }),
    })
    if (result.kind === 'ok') {
      this.models.invalidate()
      this.refreshStatus()
      this.pushNotice('info', 'notice.provider.loggedOut', { label: this.safeExternalText(first.label) })
      if (result.currentModelAffected) this.pushNotice('warn', 'notice.provider.loggedOutCurrent')
    } else if (result.kind === 'partial') {
      this.models.invalidate()
      this.refreshStatus()
      this.pushNotice('info', 'notice.provider.loggedOut', { label: this.safeExternalText(first.label) })
      this.pushNotice('warn', result.warning.key, result.warning.params)
      if (result.currentModelAffected) this.pushNotice('warn', 'notice.provider.loggedOutCurrent')
    } else {
      this.pushNotice(result.kind === 'unavailable' ? 'warn' : 'error', result.error.key, result.error.params)
    }
    this.requestRender()
  }

  private currentProviderRoute(): string | undefined {
    const agent = this.deps.currentAgent()
    return agent === undefined ? undefined : currentSelection(agent)?.provider
  }

  private async runAuthorizationAttempt(
    host: ProviderGateway,
    flow: ProviderSnapshot['flows'][number],
    method: string,
  ): Promise<void> {
    let latestNotice: SanitizedNotice | undefined
    let attempt: ProviderAuthorizationAttempt | undefined
    let authModal: AuthorizationModal | undefined
    let closeModal: (() => void) | undefined
    const hint = (baseKey: MessageKey): string => this.authPromptHint(baseKey, latestNotice)
    const surface: AuthorizationSurface = {
      notice: (notice) => {
        latestNotice = notice
        authModal?.setNotice(notice)
        this.requestRender()
      },
      promptText: (input) => this.askAuthText(input, hint('modal.provider.auth.promptTextHint')),
      promptSecret: (input) => this.askAuthSecret(input, hint('modal.provider.auth.promptSecretHint')),
      promptSelect: (input) => this.askAuthSelect(input, hint('modal.provider.auth.promptSelectHint')),
    }
    const closed = this.dialogs.open<undefined>({
      id: 'provider-auth',
      priority: 'picker',
      createView: (handlers) => {
        closeModal = () => handlers.resolve(undefined)
        authModal = new AuthorizationModal({
          i18n: this.i18n,
          theme: this.theme,
          label: this.safeExternalText(flow.label),
          maxRows: () => this.modalMaxRows(),
          onOpenUrl: (url) => this.openProviderUrl(url),
          onCancel: () => attempt?.cancel(),
        })
        return authModal
      },
      cancel: () => {
        attempt?.cancel()
        return { ok: true, value: undefined }
      },
    })
    attempt = new ProviderAuthorizationAttempt(host, flow, method, surface)
    const result = await attempt.run()
    closeModal?.()
    await closed
    this.reportAuthorizationResult(result, flow)
  }

  private reportAuthorizationResult(
    result: Awaited<ReturnType<ProviderAuthorizationAttempt['run']>>,
    flow: ProviderSnapshot['flows'][number],
  ): void {
    const label = this.safeExternalText(flow.label)
    if (result.kind === 'authorized') {
      this.models.invalidate()
      this.refreshStatus()
      this.pushNotice('info', 'notice.provider.authSuccess', { label })
    } else if (result.kind === 'authorized-needs-enable') {
      this.models.invalidate()
      this.refreshStatus()
      const reason =
        result.reasonKey !== undefined
          ? sanitizeLine(redactSecretText(this.i18n.t(result.reasonKey, result.reasonParams)))
          : sanitizeLine(redactSecretText(result.message))
      if (reason === '') {
        this.pushNotice('warn', 'provider.error.profileNotEnabled')
      } else {
        this.pushNotice('warn', 'provider.error.profileNotEnabledReason', { reason })
      }
    } else if (result.kind === 'cancelled') {
      this.pushNotice('info', 'notice.provider.authCancelled', { label })
    } else {
      this.pushNotice(result.kind === 'unavailable' ? 'warn' : 'error', result.error.key, result.error.params)
    }
    this.requestRender()
  }

  private authPromptHint(baseKey: MessageKey, notice: SanitizedNotice | undefined): string {
    const parts: string[] = []
    if (notice !== undefined) {
      if (notice.message !== '') parts.push(notice.message)
      if (notice.url !== undefined) {
        parts.push(this.i18n.t('modal.provider.auth.url', { url: notice.url }))
      }
      if (notice.code !== undefined) {
        parts.push(this.i18n.t('modal.provider.auth.code', { code: notice.code }))
      }
    }
    parts.push(this.i18n.t(baseKey))
    return sanitizeLine(redactSecretText(parts.join(' · ')))
  }

  private askAuthText(input: AuthorizationPromptInput, hint: string): Promise<string | undefined> {
    return this.prompts.askText({
      title: this.safeExternalText(input.message),
      hint,
      ...(input.placeholder === undefined ? {} : { placeholder: this.safeExternalText(input.placeholder) }),
      signal: input.signal,
    })
  }

  private askAuthSecret(input: AuthorizationPromptInput, hint: string): Promise<string | undefined> {
    return this.prompts.askSecret({
      title: this.safeExternalText(input.message),
      hint,
      ...(input.placeholder === undefined ? {} : { placeholder: this.safeExternalText(input.placeholder) }),
      signal: input.signal,
    })
  }

  private askAuthSelect(input: AuthorizationSelectPromptInput, hint: string): Promise<string | undefined> {
    return this.prompts.choose(
      {
        title: this.safeExternalText(input.message),
        hint,
        searchable: false,
        items: input.options.map((option) => ({
          id: option.id,
          label: this.safeExternalText(option.label),
          ...(option.description === undefined ? {} : { description: this.safeExternalText(option.description) }),
        })),
      },
      input.signal,
    )
  }

  private openProviderUrl(url: string): void {
    const opener = this.deps.openUrl
    if (opener === undefined) return
    try {
      const result = opener(url)
      if (result !== undefined && typeof (result as Promise<void>).then === 'function') {
        void Promise.resolve(result).catch(() => {})
      }
    } catch {
      // Opening a browser is best effort; the URL stays rendered in the modal.
    }
  }

  private async runEditProvider(host: ProviderGateway, route: ProviderRouteView): Promise<void> {
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    const current = snapshot.routes.find((candidate) => candidate.route === route.route)
    if (current === undefined) {
      this.pushNotice('warn', 'provider.routeGone')
      return
    }
    if (!snapshot.writable || !snapshot.capabilities.settings || !snapshot.capabilities.credentials) {
      this.pushNotice('warn', 'provider.action.readOnly')
      return
    }
    const menu = editMenuItems(current)
    if (menu.length === 0) {
      this.pushNotice('warn', 'provider.action.empty')
      return
    }
    const selected = await this.choose({
      title: this.i18n.t('provider.edit.menuTitle', { route: this.safeExternalText(current.route) }),
      hint: this.i18n.t('provider.edit.menuHint'),
      searchable: false,
      items: menu.map((item) => ({
        id: item.id,
        label: this.wizardText(item.labelKey),
        ...(item.descriptionKey === undefined ? {} : { description: this.wizardText(item.descriptionKey) }),
        ...(item.disabled === true ? { disabled: true } : {}),
      })),
    })
    if (selected === undefined) return
    const action = selected as ProviderEditAction
    const wizard = new ProviderEditWizard(current, snapshot, action)
    const state = await this.promptWizardSteps(wizard, host)
    if (state !== 'ready') return
    const result = await this.runWizardApply((signal) => wizard.apply(host, signal))
    const successKey =
      action === 'delete'
        ? current.baseConfigured
          ? 'notice.provider.reset'
          : 'notice.provider.removed'
        : 'notice.provider.updated'
    this.reportWizardApply(result, successKey, current.route)
  }

  private async runProviderLogin(host: ProviderGateway, route: ProviderRouteView): Promise<void> {
    const snapshot = await this.describeProviderHost(host)
    if (snapshot === undefined) return
    const flows = snapshot.flows.filter((flow) => flow.route === route.route)
    if (flows.length === 0) {
      await this.showLoginPicker(host, snapshot)
      return
    }
    let flow: ProviderFlowView | undefined = flows[0]
    if (flows.length > 1) {
      const chosen = await this.choose({
        title: this.i18n.t('provider.login.title'),
        hint: this.i18n.t('provider.login.hint'),
        searchable: false,
        items: flows.map((candidate) => ({
          id: candidate.key,
          label: this.safeExternalText(candidate.label),
          ...(candidate.methods.length === 0
            ? {}
            : { description: candidate.methods.map((method) => this.safeExternalText(method.label)).join(' · ') }),
        })),
      })
      if (chosen === undefined) return
      flow = flows.find((candidate) => candidate.key === chosen)
    }
    if (flow === undefined) return
    await this.loginFlow(host, snapshot, flow)
  }

  private async runProviderLogout(
    host: ProviderGateway,
    flows: readonly ProviderSnapshot['flows'][number][],
  ): Promise<void> {
    await this.logoutFlows(host, flows)
  }

  private async runDeepSeekLogout(host: ProviderGateway): Promise<void> {
    const affected = this.currentProviderRoute() === 'deepseek-account'
    const metadata = deepSeekClientMetadata({
      version: ownPackageVersion() ?? '0.0.0',
      locale: 'en',
      now: new Date(this.scheduler.now()),
    })
    const result = await logoutDeepSeekAccount(host, metadata)
    if (result.kind === 'ok') {
      this.models.invalidate()
      this.refreshStatus()
      this.pushNotice('info', 'notice.provider.deepseekLoggedOut')
      if (affected) this.pushNotice('warn', 'notice.provider.loggedOutCurrent')
    } else {
      this.pushNotice(result.kind === 'unavailable' ? 'warn' : 'error', result.error.key, result.error.params)
    }
    this.requestRender()
  }

  /** Legacy `/provider`: provider → models of the active provider → effort. */
  private async showProviderLegacy(): Promise<void> {
    const llm = this.llm()
    if (llm === undefined) {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    let providers: ReturnType<typeof llm.listProviders>
    try {
      providers = llm.listProviders()
    } catch {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    if (providers.length === 0) {
      this.pushNotice('info', 'command.provider.empty')
      return
    }
    // Mark the route the session actually uses; only a persisted default gets
    // `(default)`, so the two markers never describe the same fallback.
    const agent = this.deps.currentAgent()
    const current = agent === undefined ? undefined : currentSelection(agent)
    const global = this.models.defaultSelection()
    const items = providers.map((provider) => ({
      id: provider.id,
      label: provider.name === provider.id ? provider.id : `${provider.id} — ${provider.name}`,
      ...(provider.id === current?.provider ? { active: true } : {}),
      ...(provider.id === global?.provider ? { default: true } : {}),
    }))
    // esc on the model step returns here; esc on the provider list ends the
    // whole flow, so the picker can be reopened without re-entering /provider.
    while (this.deps.canRunFlow()) {
      const provider = await this.choose({
        title: this.i18n.t('modal.provider.title'),
        hint: this.i18n.t('modal.provider.hint'),
        items,
      })
      if (provider === undefined) return
      const outcome = await this.openModelPicker({ provider, backOnCancel: true })
      if (outcome !== 'back') return
      this.requestRender(true)
    }
  }

  /** `/effort`: change the current model's reasoning effort and persist it. */
  async showEffort(): Promise<void> {
    const llm = this.llm()
    if (llm === undefined) {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    const selection = this.models.currentSelection()
    if (selection === undefined) {
      this.pushNotice('warn', 'command.effort.noModel')
      return
    }
    let info: Awaited<ReturnType<typeof llm.resolveModelInfo>>
    try {
      info = await llm.resolveModelInfo(selection.provider, selection.model)
    } catch {
      this.pushNotice('warn', 'error.modelCatalog')
      return
    }
    const efforts = info.reasoning?.efforts ?? []
    if (efforts.length === 0) {
      this.pushNotice('info', 'modal.effort.empty')
      return
    }
    const current = selection.reasoningEffort ?? info.reasoning?.defaultEffort
    const selected = await this.choose({
      title: this.i18n.t('modal.effort.title'),
      hint: this.i18n.t('modal.effort.hint'),
      ...(current === undefined ? {} : { initialId: current }),
      items: efforts.map((effort) => ({
        id: effort.id,
        label: effort.name === effort.id ? effort.id : `${effort.id} — ${effort.name}`,
        ...(effort.description === undefined ? {} : { description: effort.description }),
        ...(effort.id === current ? { active: true } : {}),
      })),
    })
    if (selected === undefined) return
    const effort = efforts.find((candidate) => candidate.id === selected)
    if (effort === undefined) return
    await this.applyEffort(selection, effort)
  }

  /** Apply an effort-only change in-session and persist it as the global setting. */
  private async applyEffort(selection: ModelSelectionChoice, effort: LlmReasoningEffortLike): Promise<void> {
    const next: ModelSelectionChoice = {
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: effort.id,
    }
    if (this.deps.currentAgent() === undefined) {
      this.pushNotice('warn', 'command.effort.noModel')
      return
    }
    let persistDefault: boolean
    try {
      persistDefault = await this.deps.applySessionModel(next, selection.model)
    } catch (error) {
      this.pushNotice('error', 'command.effort.failed', { reason: errorMessage(error) })
      return
    }
    this.models.resolveEffectiveEffort()
    this.refreshStatus()
    this.requestRender()
    if (persistDefault) this.persistDefaultSelection(next)
  }

  /** Persist a model route as the global default; failures surface as a notice. */
  private persistDefaultSelection(selection: ModelSelectionChoice): void {
    void this.models.persistDefaultSelection(selection).catch((error: unknown) => {
      this.pushNotice('warn', 'modal.model.saveFailed', { reason: errorMessage(error) })
    })
  }
}
