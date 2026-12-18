import { matchesKey, truncateToWidth, wrapTextWithAnsi, type Component, type Focusable } from '@earendil-works/pi-tui'
import type { ProviderRouteView, ProviderSnapshot } from '../dsh/provider-admin.js'
import { redactSecretText } from '../dsh/provider-admin.js'
import type { SanitizedNotice } from '../dsh/provider-auth.js'
import type { I18n } from '../i18n/index.js'
import { modalRows } from './modal.js'
import { sanitizeLine } from './sanitize.js'
import type { Theme } from './theme.js'

export const PROVIDER_ADD_ID = '__add_provider__'

export function safeExternalText(value: string): string {
  return sanitizeLine(redactSecretText(value))
}

function statusTags(view: ProviderRouteView): string[] {
  const tags: string[] = []
  if (view.current) tags.push('current')
  if (view.default) tags.push('default')
  if (view.error !== undefined) tags.push('error')
  if (view.declared) tags.push('custom')
  else if (!view.active) tags.push('catalog')
  else tags.push('active')
  const auth = view.auth
  if (auth.source === 'account') {
    tags.push(auth.configured ? 'signedIn' : 'notConfigured')
  } else if (auth.source === 'env') {
    if (auth.configured) tags.push('keyEnv')
    else if ((auth.envNames?.length ?? 0) > 0) tags.push('env')
    else tags.push('notConfigured')
  } else if (auth.source === 'api-key') {
    tags.push(auth.configured ? 'configured' : 'needsKey')
  } else if (auth.source === 'none') {
    tags.push(auth.configured ? 'configured' : 'notConfigured')
  } else {
    tags.push(view.configured ? 'needsKey' : 'notConfigured')
  }
  return tags
}

/** Human-readable list row for one route; external text is sanitized and redacted. */
export function providerRowLabel(view: ProviderRouteView, i18n: I18n): string {
  const route = safeExternalText(view.route)
  const displayName = safeExternalText(view.displayName)
  const name = displayName === route ? route : `${route} — ${displayName}`
  const tags = statusTags(view)
    .map((tag) => i18n.t(`modal.provider.status.${tag}`))
    .join(' · ')
  const envNames =
    view.auth.source === 'env' && (view.auth.envNames?.length ?? 0) > 0
      ? ` · ${view.auth.envNames?.map(safeExternalText).join(', ')}`
      : ''
  return `${name} · ${tags}${envNames}`
}

export interface ProviderModalOptions {
  i18n: I18n
  theme: Theme
  snapshot: ProviderSnapshot
  maxVisible?: number | (() => number)
  maxRows?: () => number
  /** Receives a route id or {@link PROVIDER_ADD_ID}. */
  onSelect: (id: string) => void
  onCancel: () => void
}

interface ProviderListItem {
  readonly id: string
  readonly kind: 'add' | 'route'
  readonly disabled: boolean
  readonly label: string
  readonly description?: string
  readonly view?: ProviderRouteView
}

const PRINTABLE = (value: string): boolean =>
  [...value].every((char) => {
    const code = char.charCodeAt(0)
    return code >= 32 && code !== 127 && !(code >= 0x80 && code <= 0x9f)
  })

/** Dynamically refreshable provider list with add entry and status tags. */
export class ProviderModal implements Component, Focusable {
  private _focused = false
  private snapshot: ProviderSnapshot
  private query = ''
  private pasteBuffer: string | undefined
  private items: ProviderListItem[] = []
  private cursor = 0
  private readonly maxVisible: number | (() => number)

  constructor(private readonly options: ProviderModalOptions) {
    this.snapshot = options.snapshot
    this.maxVisible = options.maxVisible ?? 8
    this.recompute(this.defaultSelection())
  }

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
  }

  invalidate(): void {}

  /** Replace the snapshot, keeping the cursor on the same route when possible. */
  setSnapshot(snapshot: ProviderSnapshot): void {
    const selected = this.items[this.cursor]?.id
    this.snapshot = snapshot
    this.recompute(selected)
  }

  private defaultSelection(): string | undefined {
    const current = this.snapshot.routes.find((route) => route.current)
    if (current !== undefined) return current.route
    return this.snapshot.routes[0]?.route
  }

  private canAdd(): boolean {
    return (
      this.snapshot.capabilities.llm &&
      this.snapshot.capabilities.settings &&
      this.snapshot.capabilities.credentials &&
      this.snapshot.writable
    )
  }

  private recompute(preferredId: string | undefined): void {
    const query = this.query.trim().toLocaleLowerCase()
    const add: ProviderListItem = {
      id: PROVIDER_ADD_ID,
      kind: 'add',
      disabled: !this.canAdd(),
      label: this.options.i18n.t('modal.provider.add'),
      description: this.canAdd()
        ? this.options.i18n.t('modal.provider.addDescription')
        : this.options.i18n.t('modal.provider.readOnly'),
    }
    const routes = this.snapshot.routes
      .filter((view) => {
        if (query === '') return true
        const haystack = `${view.route} ${view.displayName} ${providerRowLabel(view, this.options.i18n)} ${view.error ?? ''}`
        return haystack.toLocaleLowerCase().includes(query)
      })
      .map(
        (view): ProviderListItem => ({
          id: view.route,
          kind: 'route',
          disabled: false,
          label: providerRowLabel(view, this.options.i18n),
          ...(view.error === undefined ? {} : { description: view.error }),
          view,
        }),
      )
    const next = query === '' ? [add, ...routes] : routes
    this.items = next
    const preferred = preferredId === undefined ? -1 : next.findIndex((item) => item.id === preferredId)
    if (preferred >= 0) {
      this.cursor = preferred
    } else {
      this.cursor = Math.max(0, Math.min(this.cursor, Math.max(0, next.length - 1)))
    }
  }

  private rowWindow(): number {
    const value = typeof this.maxVisible === 'function' ? this.maxVisible() : this.maxVisible
    return Math.max(1, Math.floor(value))
  }

  private rowBudget(): number {
    const value = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : Number.POSITIVE_INFINITY
  }

  private move(delta: number): void {
    if (this.items.length === 0) return
    this.cursor = (this.cursor + delta + this.items.length) % this.items.length
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'tab')) return
    if (matchesKey(data, 'up')) {
      this.move(-1)
      return
    }
    if (matchesKey(data, 'down')) {
      this.move(1)
      return
    }
    if (matchesKey(data, 'pageUp')) {
      this.move(-this.rowWindow())
      return
    }
    if (matchesKey(data, 'pageDown')) {
      this.move(this.rowWindow())
      return
    }
    if (matchesKey(data, 'enter')) {
      const item = this.items[this.cursor]
      if (item === undefined || item.disabled) return
      this.options.onSelect(item.id)
      return
    }
    if (this.pasteBuffer !== undefined) {
      this.pasteBuffer += data
      const end = this.pasteBuffer.indexOf('\u001b[201~')
      if (end === -1) return
      const content = this.pasteBuffer.slice(0, end)
      const rest = this.pasteBuffer.slice(end + 6)
      this.pasteBuffer = undefined
      this.appendQuery(
        content
          .replace(/\r\n/g, '')
          .replace(/[\r\n]/g, '')
          .replace(/\t/g, '    '),
      )
      if (rest !== '') this.handleInput(rest)
      return
    }
    const start = data.indexOf('\u001b[200~')
    if (start !== -1) {
      const before = data.slice(0, start)
      if (before !== '') this.handleInput(before)
      this.pasteBuffer = ''
      const rest = data.slice(start + 6)
      if (rest !== '') this.handleInput(rest)
      return
    }
    if (matchesKey(data, 'backspace')) {
      this.query = [...this.query].slice(0, -1).join('')
      this.recompute(undefined)
      return
    }
    if (matchesKey(data, 'ctrl+u')) {
      this.query = ''
      this.recompute(this.defaultSelection())
      return
    }
    if (data !== '' && PRINTABLE(data)) this.appendQuery(data)
  }

  private appendQuery(text: string): void {
    if (text === '') return
    this.query += text
    this.recompute(undefined)
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const theme = this.options.theme
    const i18n = this.options.i18n
    const body: string[] = []
    const search =
      this.query === ''
        ? theme.muted(truncateToWidth(i18n.t('modal.provider.search'), inner, '…'))
        : sanitizeLine(this.query)
    body.push(truncateToWidth(`> ${search}`, inner, '…'))
    body.push('')

    const maxRows = this.rowBudget()
    const focused = this.items[this.cursor]
    const descriptions: string[] = []
    if (focused?.description !== undefined) descriptions.push(sanitizeLine(redactSecretText(focused.description)))
    if (!this.canAdd() && focused?.id !== PROVIDER_ADD_ID) {
      descriptions.push(i18n.t('modal.provider.readOnly'))
    }
    const hintBudget = Number.isFinite(maxRows) ? Math.max(0, Math.min(3, maxRows - 8)) : 3
    const hints = this.hintLines(inner, hintBudget, descriptions)

    if (this.items.length === 0) {
      body.push(theme.muted(truncateToWidth(i18n.t('modal.provider.empty'), inner, '…')))
      body.push('')
      for (const line of hints) body.push(theme.muted(line))
      const fitted = Number.isFinite(maxRows) ? body.slice(0, Math.max(1, maxRows - 3)) : body
      return modalRows(
        i18n.t('modal.provider.title'),
        fitted.map((line) => fit(line, inner)),
        width,
        theme,
      )
    }

    const available = Number.isFinite(maxRows) ? Math.max(1, maxRows - 7 - hints.length) : this.rowWindow()
    const windowSize = Math.min(this.rowWindow(), available)
    const start = Math.max(0, Math.min(this.cursor - Math.floor(windowSize / 2), this.items.length - windowSize))
    const end = Math.min(start + windowSize, this.items.length)
    for (let index = start; index < end; index += 1) {
      const item = this.items[index]
      if (item === undefined) continue
      const active = index === this.cursor
      const pointer = active ? '❯ ' : '  '
      const label = safeExternalText(item.label)
      const line = fit(`${pointer}${label}`, inner)
      if (active) body.push(theme.selected(line))
      else if (item.disabled) body.push(theme.muted(line))
      else body.push(line)
    }
    if (start > 0 || end < this.items.length) {
      body.push(theme.muted(`  (${this.cursor + 1}/${this.items.length})`))
    }
    body.push('')
    for (const line of hints) body.push(theme.muted(line))
    const fitted = Number.isFinite(maxRows) ? body.slice(0, Math.max(1, maxRows - 3)) : body
    return modalRows(
      i18n.t('modal.provider.title'),
      fitted.map((line) => fit(line, inner)),
      width,
      theme,
    )
  }

  private hintLines(inner: number, allowed: number, descriptions: readonly string[]): string[] {
    if (allowed <= 0) return []
    const lines: string[] = []
    for (const description of descriptions) {
      lines.push(...wrapTextWithAnsi(description, inner).map((line) => line.replace(/\s+$/u, '')))
    }
    lines.push(
      ...wrapTextWithAnsi(this.options.i18n.t('modal.provider.listHint'), inner).map((line) =>
        line.replace(/\s+$/u, ''),
      ),
    )
    if (lines.length <= allowed) return lines
    const kept = lines.slice(0, allowed)
    const last = kept[allowed - 1] ?? ''
    kept[allowed - 1] = truncateToWidth(`${last}…`, inner, '…')
    return kept
  }
}

function fit(value: string, width: number): string {
  return truncateToWidth(value, Math.max(1, width), '…')
}

export interface AuthorizationModalOptions {
  i18n: I18n
  theme: Theme
  /** Flow label shown in the title. */
  label?: string
  maxRows?: () => number
  onOpenUrl?: (url: string) => void
  onCancel: () => void
}

function cleanNotice(notice: SanitizedNotice): SanitizedNotice {
  const clean = (value: string): string => sanitizeLine(redactSecretText(value))
  return {
    message: clean(notice.message),
    ...(notice.url === undefined ? {} : { url: clean(notice.url) }),
    ...(notice.code === undefined ? {} : { code: clean(notice.code) }),
  }
}

/** Dock modal rendering authorization notices, URL, code and the open key. */
export class AuthorizationModal implements Component, Focusable {
  private _focused = false
  private notice: SanitizedNotice | undefined
  /** Unredacted-but-control-stripped URL handed to the opener only. */
  private openUrlValue: string | undefined

  constructor(private readonly options: AuthorizationModalOptions) {}

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
  }

  invalidate(): void {}

  setNotice(notice: SanitizedNotice | undefined): void {
    this.notice = notice === undefined ? undefined : cleanNotice(notice)
    this.openUrlValue = notice?.url === undefined ? undefined : sanitizeLine(notice.url)
  }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'o') && this.openUrlValue !== undefined) {
      try {
        this.options.onOpenUrl?.(this.openUrlValue)
      } catch {
        // Opening a browser is best effort; the URL stays rendered.
      }
    }
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const { theme, i18n } = this.options
    const body: string[] = []
    const notice = this.notice
    if (notice === undefined) {
      body.push(...wrapTextWithAnsi(theme.muted(i18n.t('modal.provider.auth.waiting')), inner).map(fitLine))
    } else {
      if (notice.message !== '') {
        body.push(...wrapTextWithAnsi(notice.message, inner).map(fitLine))
      }
      if (notice.url !== undefined) {
        body.push(...wrapTextWithAnsi(i18n.t('modal.provider.auth.url', { url: notice.url }), inner).map(fitLine))
      }
      if (notice.code !== undefined) {
        body.push(fit(i18n.t('modal.provider.auth.code', { code: notice.code }), inner))
      }
    }
    body.push('')
    const hint = notice?.url === undefined ? i18n.t('modal.provider.auth.hint') : i18n.t('modal.provider.auth.hintOpen')
    body.push(theme.muted(fit(hint, inner)))
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    const fitted = Number.isFinite(maxRows) ? body.slice(0, Math.max(1, maxRows - 3)) : body
    const title =
      this.options.label === undefined
        ? i18n.t('modal.provider.auth.title', { label: '--' })
        : i18n.t('modal.provider.auth.title', { label: safeExternalText(this.options.label) })
    return modalRows(
      title,
      fitted.map((line) => fit(line, inner)),
      width,
      theme,
    )
  }
}

function fitLine(line: string): string {
  return line.replace(/\s+$/u, '')
}

export interface ProviderReviewLine {
  readonly label: string
  readonly value: string
  readonly muted?: boolean
}

export interface ProviderReviewModalOptions {
  title: string
  hint: string
  lines: readonly ProviderReviewLine[]
  warnings: readonly string[]
  i18n: I18n
  theme: Theme
  maxRows?: () => number
  onConfirm: () => void
  onCancel: () => void
}

/** Confirmation step showing the sanitized provider summary and warnings. */
export class ProviderReviewModal implements Component, Focusable {
  private _focused = false

  constructor(private readonly options: ProviderReviewModalOptions) {}

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, 'escape')) {
      this.options.onCancel()
      return
    }
    if (matchesKey(data, 'enter')) this.options.onConfirm()
  }

  render(width: number): readonly string[] {
    const inner = Math.max(1, width - 2)
    const { theme, i18n } = this.options
    const body: string[] = []
    for (const line of this.options.lines) {
      const label = sanitizeLine(redactSecretText(line.label))
      const value = sanitizeLine(redactSecretText(line.value))
      const text = fit(`${label}: ${value}`, inner)
      body.push(line.muted === true ? theme.muted(text) : text)
    }
    if (this.options.warnings.length > 0) {
      body.push('')
      for (const warning of this.options.warnings) {
        const clean = sanitizeLine(redactSecretText(warning))
        body.push(...wrapTextWithAnsi(theme.warning(clean), inner).map(fitLine))
      }
    }
    body.push('')
    body.push(theme.muted(fit(i18n.t('provider.wizard.review.hint'), inner)))
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    const fitted = Number.isFinite(maxRows) ? body.slice(0, Math.max(1, maxRows - 3)) : body
    return modalRows(
      sanitizeLine(redactSecretText(this.options.title)),
      fitted.map((line) => fit(line, inner)),
      width,
      theme,
    )
  }
}
