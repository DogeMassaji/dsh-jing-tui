import type { DialogHandlers, DialogHost, DialogOutcome, DialogRequest } from './dialog-host.js'
import type { CommandChoice } from '../core/command/commands.js'
import type {
  ApprovalOutcome,
  ApprovalPrompt,
  AskUserQuestionAnswer,
  QuestionPrompt,
} from '../core/interaction/types.js'
import type { I18n } from '../i18n/index.js'
import { ChoiceModal } from '../ui/choice-modal.js'
import { ApprovalModal, QuestionModal } from '../ui/modal.js'
import { MultiSelectModal, type MultiSelectItem } from '../ui/multi-select-modal.js'
import { type ProviderReviewLine, ProviderReviewModal } from '../ui/provider-modal.js'
import { SecretPromptModal } from '../ui/secret-prompt-modal.js'
import { TextPromptModal } from '../ui/text-prompt-modal.js'
import type { Theme } from '../ui/theme.js'

export interface PromptServiceOptions {
  dialogs: DialogHost
  i18n: I18n
  theme: Theme
  /** Total dock rows allowed; re-evaluated on render. */
  modalMaxRows: () => number
  /** Items a picker may render at once. */
  dockWindowSize: () => number
  /** Repaint hook for in-place changes such as Shift+Enter default markers. */
  requestRender?: (force?: boolean) => void
}

export interface AskTextOptions {
  title: string
  hint?: string
  value?: string
  placeholder?: string
  allowEmpty?: boolean
  signal?: AbortSignal
}

export interface AskSecretOptions {
  title: string
  hint?: string
  placeholder?: string
  signal?: AbortSignal
}

export interface AskMultiSelectOptions {
  title: string
  hint?: string
  items: readonly MultiSelectItem[]
  selected?: readonly string[]
  emptyText?: string
  signal?: AbortSignal
}

export interface ConfirmOptions {
  title: string
  hint?: string
  signal?: AbortSignal
}

export interface ConfirmReviewOptions {
  title: string
  hint?: string
  lines: readonly ProviderReviewLine[]
  warnings: readonly string[]
}

function abortError(): Error {
  const error = new Error('ASK_ABORTED')
  error.name = 'AbortError'
  return error
}

/**
 * Common interactive prompts built on the single {@link DialogHost} stack.
 *
 * Every method returns a promise created by the host; callers never wrap a
 * modal's onSelect/onCancel callbacks in their own promise.
 */
export class PromptService {
  private readonly dialogs: DialogHost
  private readonly i18n: I18n
  private readonly theme: Theme
  private readonly modalMaxRows: () => number
  private readonly dockWindowSize: () => number
  private readonly requestRender: ((force?: boolean) => void) | undefined
  private nextId = 1

  constructor(options: PromptServiceOptions) {
    this.dialogs = options.dialogs
    this.i18n = options.i18n
    this.theme = options.theme
    this.modalMaxRows = options.modalMaxRows
    this.dockWindowSize = options.dockWindowSize
    this.requestRender = options.requestRender
  }

  choose(request: CommandChoice, signal?: AbortSignal): Promise<string | undefined> {
    return this.openWithSignal(signal, (handlers) => ({
      id: this.id('choice'),
      priority: 'picker',
      createView: () =>
        new ChoiceModal(
          this.i18n,
          this.theme,
          request.title,
          request.items.map((item) => ({
            id: item.id,
            label: item.label,
            ...(item.description === undefined ? {} : { description: item.description }),
            ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
            ...(item.active === undefined ? {} : { active: item.active }),
            ...(item.default === undefined ? {} : { default: item.default }),
          })),
          request.hint,
          (item) => handlers.resolve(item.id),
          () => handlers.resolve(undefined),
          {
            maxVisible: () => this.dockWindowSize(),
            maxRows: () => this.modalMaxRows(),
            ...(request.emptyText === undefined ? {} : { emptyText: request.emptyText }),
            ...(request.initialId === undefined ? {} : { initialId: request.initialId }),
            ...(request.searchable === undefined ? {} : { searchable: request.searchable }),
            ...(request.onDefault === undefined
              ? {}
              : {
                  onDefault: (item) => {
                    const accepted = request.onDefault?.(item.id) ?? false
                    this.requestRender?.(true)
                    return accepted
                  },
                }),
          },
        ),
      cancel: () => ({ ok: true, value: undefined }),
    }))
  }

  askText(options: AskTextOptions): Promise<string | undefined> {
    return this.openWithSignal(options.signal, (handlers) => ({
      id: this.id('text'),
      priority: 'picker',
      createView: () =>
        new TextPromptModal({
          title: options.title,
          hint: options.hint ?? '',
          ...(options.value === undefined ? {} : { value: options.value }),
          ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
          ...(options.allowEmpty === true ? { allowEmpty: true } : {}),
          i18n: this.i18n,
          theme: this.theme,
          maxRows: () => this.modalMaxRows(),
          onSubmit: (value) => handlers.resolve(value),
          onCancel: () => handlers.resolve(undefined),
        }),
      cancel: () => ({ ok: true, value: undefined }),
    }))
  }

  askSecret(options: AskSecretOptions): Promise<string | undefined> {
    return this.openWithSignal(options.signal, (handlers) => ({
      id: this.id('secret'),
      priority: 'picker',
      createView: () =>
        new SecretPromptModal({
          title: options.title,
          hint: options.hint ?? '',
          ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
          i18n: this.i18n,
          theme: this.theme,
          maxRows: () => this.modalMaxRows(),
          onSubmit: (value) => handlers.resolve(value),
          onCancel: () => handlers.resolve(undefined),
        }),
      cancel: () => ({ ok: true, value: undefined }),
    }))
  }

  askMultiSelect(options: AskMultiSelectOptions): Promise<readonly string[] | undefined> {
    return this.openWithSignal(options.signal, (handlers) => ({
      id: this.id('multiselect'),
      priority: 'picker',
      createView: () =>
        new MultiSelectModal({
          title: options.title,
          hint: options.hint ?? '',
          items: options.items,
          ...(options.selected === undefined ? {} : { selected: options.selected }),
          ...(options.emptyText === undefined ? {} : { emptyText: options.emptyText }),
          i18n: this.i18n,
          theme: this.theme,
          maxVisible: () => this.dockWindowSize(),
          maxRows: () => this.modalMaxRows(),
          onConfirm: (ids) => handlers.resolve(ids),
          onCancel: () => handlers.resolve(undefined),
        }),
      cancel: () => ({ ok: true, value: undefined }),
    }))
  }

  /** Two-item confirmation; the cursor starts on Cancel for destructive verbs. */
  confirm(options: ConfirmOptions): Promise<boolean> {
    const request: CommandChoice = {
      title: options.title,
      hint: options.hint ?? '',
      items: [
        { id: 'cancel', label: this.i18n.t('modal.confirm.cancel') },
        { id: 'confirm', label: this.i18n.t('modal.confirm.ok') },
      ],
      initialId: 'cancel',
      searchable: false,
    }
    return this.openWithSignal(
      options.signal,
      (handlers): Omit<DialogRequest<string | undefined>, 'dispose'> => ({
        id: this.id('confirm'),
        priority: 'picker',
        createView: () =>
          new ChoiceModal(
            this.i18n,
            this.theme,
            request.title,
            request.items.map((item) => ({ id: item.id, label: item.label })),
            request.hint,
            (item) => handlers.resolve(item.id),
            () => handlers.resolve(undefined),
            {
              maxVisible: () => this.dockWindowSize(),
              maxRows: () => this.modalMaxRows(),
              ...(request.initialId === undefined ? {} : { initialId: request.initialId }),
              searchable: false,
            },
          ),
        cancel: () => ({ ok: true, value: undefined }),
      }),
    ).then((selected) => selected === 'confirm')
  }

  confirmReview(options: ConfirmReviewOptions): Promise<boolean> {
    return this.dialogs.open<boolean>({
      id: this.id('review'),
      priority: 'picker',
      createView: (handlers) =>
        new ProviderReviewModal({
          title: options.title,
          hint: options.hint ?? this.i18n.t('provider.wizard.review.hint'),
          lines: options.lines,
          warnings: options.warnings,
          i18n: this.i18n,
          theme: this.theme,
          maxRows: () => this.modalMaxRows(),
          onConfirm: () => handlers.resolve(true),
          onCancel: () => handlers.resolve(false),
        }),
      cancel: () => ({ ok: true, value: false }),
    })
  }

  approval(prompt: ApprovalPrompt, owner: object): Promise<ApprovalOutcome> {
    return this.openWithSignal<ApprovalOutcome>(
      prompt.signal,
      (handlers) => ({
        id: this.id('approval'),
        priority: 'approval',
        scope: { owner },
        createView: () => {
          const modal = new ApprovalModal(prompt, this.i18n, this.theme, (outcome) => handlers.resolve(outcome))
          modal.setMaxRows(() => this.modalMaxRows())
          return modal
        },
        cancel: () => ({ ok: true, value: 'cancelled' }),
      }),
      () => ({ ok: true, value: 'cancelled' }),
    )
  }

  question(prompt: QuestionPrompt, owner: object): Promise<AskUserQuestionAnswer> {
    return this.openWithSignal<AskUserQuestionAnswer>(
      prompt.signal,
      (handlers) => ({
        id: this.id('question'),
        priority: 'question',
        scope: { owner },
        createView: () => {
          const modal = new QuestionModal(
            prompt.request,
            this.i18n,
            this.theme,
            (answer) => handlers.resolve(answer),
            () => handlers.reject(abortError()),
          )
          modal.setMaxRows(() => this.modalMaxRows())
          return modal
        },
        cancel: () => ({ ok: false, error: abortError() }),
      }),
      () => ({ ok: false, error: abortError() }),
    )
  }

  private id(kind: string): string {
    return `prompt:${kind}:${this.nextId++}`
  }

  /**
   * Open a prompt whose cancel/abort result is `undefined`, wiring an optional
   * AbortSignal to settle the dialog and cleaning the listener on dispose.
   */
  private openWithSignal<T>(
    signal: AbortSignal | undefined,
    build: (handlers: DialogHandlers<T>) => Omit<DialogRequest<T>, 'dispose'>,
    abortOutcome: () => DialogOutcome<T> = () => ({ ok: true, value: undefined as T }),
  ): Promise<T> {
    const alreadyAborted = signal?.aborted === true ? abortOutcome() : undefined
    if (alreadyAborted !== undefined) {
      return alreadyAborted.ok ? Promise.resolve(alreadyAborted.value) : Promise.reject(alreadyAborted.error)
    }
    let real: DialogHandlers<T> | undefined
    let early: { readonly value: T } | { readonly error: unknown } | undefined
    let onAbort: (() => void) | undefined
    const proxy: DialogHandlers<T> = {
      resolve: (value) => {
        if (real !== undefined) real.resolve(value)
        else early = { value }
      },
      reject: (error) => {
        if (real !== undefined) real.reject(error)
        else early = { error }
      },
    }
    const base = build(proxy)
    const promise = this.dialogs.open<T>({
      ...base,
      createView: (handlers) => {
        real = handlers
        if (early !== undefined) {
          if ('value' in early) handlers.resolve(early.value)
          else handlers.reject(early.error)
        }
        return base.createView(proxy)
      },
      dispose: () => {
        if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort)
      },
      cancel: (reason) => base.cancel(reason),
    })
    if (signal !== undefined) {
      onAbort = () => {
        const outcome = abortOutcome()
        if (outcome.ok) proxy.resolve(outcome.value)
        else proxy.reject(outcome.error)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    }
    return promise.finally(() => {
      if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort)
    })
  }
}
