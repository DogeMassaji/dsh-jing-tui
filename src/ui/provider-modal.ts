import {
  type Component,
  type Focusable,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@earendil-works/pi-tui'
import type { ProviderRouteView, ProviderSnapshot } from '../core/provider/admin.js'
import type { SanitizedNotice } from '../core/provider/auth.js'
import type { I18n, MessageKey } from '../i18n/index.js'
import { modalRows } from './modal.js'
import {
  BracketedPasteParser,
  type PasteSegment,
  fitHintBlock,
  isPrintableInput,
  listWindow,
  pagerLine,
  renderSearchRow,
  resolveRowBudget,
  resolveRowWindow,
  sanitizeExternalText,
  truncatePlain,
} from './modal-primitives.js'
import { sanitizeLine } from '../core/text/sanitize.js'
import { selectedRowWithStatusDot } from './status-dot.js'
import type { Theme } from './theme.js'

export const PROVIDER_ADD_ID = '__add_provider__'

export function safeExternalText(value: string): string {
  return sanitizeExternalText(value)
}

function statusValueKey(view: ProviderRouteView): MessageKey {
  const auth = view.auth
  if (auth.source === 'account')
    return auth.configured ? 'modal.provider.status.signedIn' : 'modal.provider.status.notConfigured'
  if (auth.source === 'env') {
    if (auth.configured) return 'modal.provider.status.keyEnv'
    return (auth.envNames?.length ?? 0) > 0 ? 'modal.provider.status.env' : 'modal.provider.status.notConfigured'
  }
  if (auth.source === 'api-key')
    return auth.configured ? 'modal.provider.status.configured' : 'modal.provider.status.needsKey'
  if (auth.source === 'none')
    return auth.configured ? 'modal.provider.status.configured' : 'modal.provider.status.notConfigured'
  return view.configured ? 'modal.provider.status.needsKey' : 'modal.provider.status.notConfigured'
}

function providerIdentity(view: ProviderRouteView): string {
  const route = safeExternalText(view.route)
  const displayName = safeExternalText(view.displayName)
  return displayName === route ? route : `${route} — ${displayName}`
}

function providerTagKeys(view: ProviderRouteView): MessageKey[] {
  const keys: MessageKey[] = []
  if (view.current) keys.push('modal.provider.status.current')
  if (view.default) keys.push('modal.provider.status.default')
  if (view.error !== undefined) keys.push('modal.provider.status.error')
  return keys
}

function providerLeftPlain(view: ProviderRouteView, i18n: I18n): string {
  const tags = providerTagKeys(view)
    .map((key) => ` ${i18n.t(key)}`)
    .join('')
  return `${providerIdentity(view)}${tags}`
}

function providerLeftStyled(view: ProviderRouteView, i18n: I18n, theme: Theme): string {
  const tags = providerTagKeys(view)
    .map((key) => {
      const text = ` ${i18n.t(key)}`
      return key === 'modal.provider.status.error' ? theme.error(text) : theme.muted(text)
    })
    .join('')
  return `${theme.text(providerIdentity(view))}${tags}`
}

function providerStatusValue(view: ProviderRouteView, i18n: I18n): string {
  return i18n.t(statusValueKey(view))
}

/** Human-readable plain row for one route; external text is sanitized and redacted. */
export function providerRowLabel(view: ProviderRouteView, i18n: I18n): string {
  return `${providerLeftPlain(view, i18n)}  ${providerStatusValue(view, i18n)}`
}

export interface ProviderColumnLayout {
  readonly leftWidth: number
  readonly rightWidth: number
}

/** Two-column layout computed from the complete route set so filtering/scrolling never shifts it. */
export function providerColumnLayout(
  routes: readonly ProviderRouteView[],
  i18n: I18n,
  innerWidth: number,
): ProviderColumnLayout {
  if (routes.length === 0) return { leftWidth: 0, rightWidth: 0 }
  const inner = Math.max(1, Math.floor(innerWidth))
  const prefixWidth = 4
  const gap = 2
  let maxLeft = 0
  let maxRight = 0
  for (const view of routes) {
    maxLeft = Math.max(maxLeft, visibleWidth(providerLeftPlain(view, i18n)))
    maxRight = Math.max(maxRight, visibleWidth(providerStatusValue(view, i18n)))
  }
  const rightWidth = Math.min(maxRight, Math.max(0, inner - prefixWidth - gap - 1))
  const gapWidth = rightWidth > 0 && gap > 0 ? gap : 0
  const leftWidth = Math.max(1, Math.min(maxLeft, inner - prefixWidth - gapWidth - rightWidth))
  return { leftWidth, rightWidth }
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

/** Dynamically refreshable provider list with add entry and status tags. */
export class ProviderModal implements Component, Focusable {
  private _focused = false
  private snapshot: ProviderSnapshot
  private query = ''
  private readonly paste = new BracketedPasteParser()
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
        const envNames = view.auth.envNames?.map(safeExternalText).join(' ') ?? ''
        const haystack = `${view.route} ${view.displayName} ${providerRowLabel(view, this.options.i18n)} ${safeExternalText(view.error ?? '')} ${envNames}`
        return haystack.toLocaleLowerCase().includes(query)
      })
      .map(
        (view): ProviderListItem => ({
          id: view.route,
          kind: 'route',
          disabled: false,
          label: providerLeftPlain(view, this.options.i18n),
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
    return resolveRowWindow(this.maxVisible)
  }

  private rowBudget(): number {
    return resolveRowBudget(this.options.maxRows)
  }

  private move(delta: number): void {
    if (this.items.length === 0) return
    this.cursor = (this.cursor + delta + this.items.length) % this.items.length
  }

  handleInput(data: string): void {
    for (const segment of this.paste.feed(data)) this.handlePiece(segment)
  }

  private handlePiece(segment: PasteSegment): void {
    if (segment.kind === 'paste') {
      this.appendQuery(
        segment.data
          .replace(/\r\n/g, '')
          .replace(/[\r\n]/g, '')
          .replace(/\t/g, '    '),
      )
      return
    }
    const data = segment.data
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
    if (isPrintableInput(data)) this.appendQuery(data)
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
    body.push(renderSearchRow(this.query, i18n.t('modal.provider.search'), inner, theme))
    body.push('')

    const maxRows = this.rowBudget()
    const focused = this.items[this.cursor]
    const hintBudget = Number.isFinite(maxRows) ? Math.max(0, Math.min(3, maxRows - 8)) : 3
    const hints = this.hintLines(inner, hintBudget, focused)
    const paintHint = (hint: { text: string; error: boolean }): string =>
      hint.error ? theme.error(hint.text) : theme.muted(hint.text)

    if (this.items.length === 0) {
      body.push(theme.muted(truncateToWidth(i18n.t('modal.provider.empty'), inner, '…')))
      body.push('')
      for (const line of hints) body.push(paintHint(line))
      const fitted = Number.isFinite(maxRows) ? body.slice(0, Math.max(1, maxRows - 3)) : body
      return modalRows(
        i18n.t('modal.provider.title'),
        fitted.map((line) => fit(line, inner)),
        width,
        theme,
      )
    }

    const layout = providerColumnLayout(this.snapshot.routes, i18n, inner)
    const available = Number.isFinite(maxRows) ? Math.max(1, maxRows - 7 - hints.length) : this.rowWindow()
    const windowSize = Math.min(this.rowWindow(), available)
    const { start, end } = listWindow(this.items.length, this.cursor, windowSize)
    for (let index = start; index < end; index += 1) {
      const item = this.items[index]
      if (item === undefined) continue
      const active = index === this.cursor
      const pointer = active ? '❯ ' : '  '
      if (item.kind === 'add' || item.view === undefined) {
        const label = safeExternalText(item.label)
        const line = fit(`${pointer}${label}`, inner)
        if (active) body.push(theme.selected(line))
        else if (item.disabled) body.push(theme.muted(line))
        else {
          const styled = `${pointer}${theme.text(label)}`
          body.push(visibleWidth(styled) > inner ? truncateToWidth(styled, inner, '…') : styled)
        }
        continue
      }
      const view = item.view
      const dotPlain = view.active ? '● ' : '  '
      const leftPlain = providerLeftPlain(view, i18n)
      const rightPlain = providerStatusValue(view, i18n)
      const leftFinal = truncateToWidth(leftPlain, layout.leftWidth, '…')
      const rightFinal = layout.rightWidth > 0 ? truncateToWidth(rightPlain, layout.rightWidth, '…') : ''
      if (active) {
        const leftPad = ' '.repeat(Math.max(0, layout.leftWidth - visibleWidth(leftFinal)))
        const row = `${pointer}${dotPlain}${leftFinal}${leftPad}${layout.rightWidth > 0 ? `  ${rightFinal}` : ''}`
        const fitted = truncatePlain(row, inner)
        const dotCell = view.active ? `${theme.success('●')} ` : dotPlain
        body.push(selectedRowWithStatusDot(fitted, pointer, dotPlain, dotCell, theme))
      } else {
        const dot = view.active ? theme.success(dotPlain) : dotPlain
        const leftStyled = truncateToWidth(providerLeftStyled(view, i18n, theme), layout.leftWidth, '…')
        const leftPad = ' '.repeat(Math.max(0, layout.leftWidth - visibleWidth(leftStyled)))
        const rightStyled = layout.rightWidth > 0 ? `  ${theme.text(rightFinal)}` : ''
        body.push(fit(`${pointer}${dot}${leftStyled}${leftPad}${rightStyled}`, inner))
      }
    }
    if (start > 0 || end < this.items.length) {
      body.push(pagerLine(this.cursor + 1, this.items.length, theme))
    }
    body.push('')
    for (const line of hints) body.push(paintHint(line))
    const fitted = Number.isFinite(maxRows) ? body.slice(0, Math.max(1, maxRows - 3)) : body
    return modalRows(
      i18n.t('modal.provider.title'),
      fitted.map((line) => fit(line, inner)),
      width,
      theme,
    )
  }

  private hintLines(
    inner: number,
    allowed: number,
    focused: ProviderListItem | undefined,
  ): Array<{ text: string; error: boolean }> {
    if (allowed <= 0) return []
    const i18n = this.options.i18n
    const keyLines = fitHintBlock({
      keys: i18n.t('modal.provider.listHint'),
      width: inner,
      maxLines: allowed,
    })
    const descriptions: Array<{ text: string; error: boolean }> = []
    const view = focused?.kind === 'route' ? focused.view : undefined
    if (view?.error !== undefined) {
      descriptions.push({ text: safeExternalText(view.error), error: true })
    } else {
      const envNames = view?.auth.envNames?.map(safeExternalText).filter((name) => name !== '') ?? []
      if (envNames.length > 0) {
        descriptions.push({
          text: i18n.t('modal.provider.envHint', { names: envNames.join(', ') }),
          error: false,
        })
      }
      if (focused?.description !== undefined) {
        descriptions.push({ text: safeExternalText(focused.description), error: false })
      }
      if (!this.canAdd() && focused?.id !== PROVIDER_ADD_ID) {
        descriptions.push({ text: i18n.t('modal.provider.readOnly'), error: false })
      }
    }
    const descLines: Array<{ text: string; error: boolean }> = []
    let remaining = Math.max(0, allowed - keyLines.length)
    for (const description of descriptions) {
      if (remaining <= 0) break
      const lines = fitHintBlock({
        description: description.text,
        width: inner,
        maxLines: remaining,
      })
      for (const line of lines) descLines.push({ text: line, error: description.error })
      remaining = Math.max(0, remaining - lines.length)
    }
    return [...descLines, ...keyLines.map((text) => ({ text, error: false }))]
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
  const clean = (value: string): string => sanitizeExternalText(value)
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
        body.push(...wrapTextWithAnsi(theme.text(notice.message), inner).map(fitLine))
      }
      if (notice.url !== undefined) {
        body.push(
          ...wrapTextWithAnsi(theme.text(i18n.t('modal.provider.auth.url', { url: notice.url })), inner).map(fitLine),
        )
      }
      if (notice.code !== undefined) {
        body.push(theme.text(fit(i18n.t('modal.provider.auth.code', { code: notice.code }), inner)))
      }
    }
    body.push('')
    const hint = notice?.url === undefined ? i18n.t('modal.provider.auth.hint') : i18n.t('modal.provider.auth.hintOpen')
    for (const line of fitHintBlock({ keys: hint, width: inner })) body.push(theme.muted(line))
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
      const label = sanitizeExternalText(line.label)
      const value = sanitizeExternalText(line.value)
      const valueText = value === '--' ? theme.muted(value) : theme.text(value)
      body.push(fit(`${theme.muted(`${label}: `)}${valueText}`, inner))
    }
    if (this.options.warnings.length > 0) {
      body.push('')
      for (const warning of this.options.warnings) {
        const clean = sanitizeExternalText(warning)
        body.push(...wrapTextWithAnsi(theme.warning(clean), inner).map(fitLine))
      }
    }
    body.push('')
    for (const line of fitHintBlock({ keys: i18n.t('provider.wizard.review.hint'), width: inner })) {
      body.push(theme.muted(line))
    }
    const maxRows = this.options.maxRows?.() ?? Number.POSITIVE_INFINITY
    const fitted = Number.isFinite(maxRows) ? body.slice(0, Math.max(1, maxRows - 3)) : body
    return modalRows(
      sanitizeExternalText(this.options.title),
      fitted.map((line) => fit(line, inner)),
      width,
      theme,
    )
  }
}
