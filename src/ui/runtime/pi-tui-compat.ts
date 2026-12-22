import {
  compositeTuiLine,
  type SelectListLayoutOptions,
  stripTerminalSequences,
  visibleWidth,
} from '@earendil-works/pi-tui'

/**
 * Compatibility shim for pi-tui 1.6.1 private protocols and methods.
 *
 * Everything in this module that depends on pi-tui internals stays here:
 * fake-cursor APC markers, trusted cursor markers preserved in modal rows,
 * Editor's autocomplete factory/trigger hooks, the focus mirror, and the
 * renderer hook used by the L6 bench. Each capability is probed at install
 * time; when it is missing or cannot be installed, the affected behavior
 * degrades to pi-tui's public defaults and the diagnostic sink is called once.
 */

const FAKE_CURSOR_START = '\x1b_pi:fc\x07'
const FAKE_CURSOR_END = '\x1b_pi:/fc\x07'
const TRUSTED_CURSOR_MARKERS = /\u001b_pi:(?:c|\/?fc)\u0007/g

export const PI_TUI_COMPAT_DIAGNOSTIC_PREFIX = '[dsh-jing-tui] pi-tui compat:'

export type PiTuiCompatDiagnostic = (message: string) => void

export interface CompatDiagnosticOptions {
  /** Receives one record per unavailable private capability. Defaults to console.warn. */
  onDiagnostic?: PiTuiCompatDiagnostic
}

/** List shape handed to business callbacks for render/layout adjustments. */
export interface CompatAutocompleteList {
  render(width: number): string[]
  layout?: SelectListLayoutOptions
}

export interface EditorCompatTarget {
  focused: boolean
}

export interface EditorCompatOptions extends CompatDiagnosticOptions {
  onFocusChange?: (focused: boolean) => void
  onAutocompleteList?: (list: CompatAutocompleteList, prefix: string) => void
}

export interface EditorCompatHandle {
  /** Trigger pi-tui's autocomplete refresh; no-op when the private method is missing. */
  triggerAutocomplete(): void
}

interface EditorPrivateMethods {
  createAutocompleteList?: (prefix: string, items: readonly unknown[]) => unknown
  tryTriggerAutocomplete?: (explicitTab?: boolean) => void
}

interface RenderPrivateMethods {
  doRender?: (...args: unknown[]) => unknown
}

interface CompositeFlashesPrivateMethods {
  compositeFlashes?: (screen: string[], width: number, height: number) => string[]
}

/** One terminal-relative badge composited over a rendered row without clearing the rest of it. */
export interface AltScreenOverlayBadge {
  readonly row: number
  readonly col: number
  readonly text: string
}

type CompatReporter = (capability: string, detail: string) => void

function defaultDiagnostic(message: string): void {
  console.warn(`${PI_TUI_COMPAT_DIAGNOSTIC_PREFIX} ${message}`)
}

function createReporter(options: CompatDiagnosticOptions): CompatReporter {
  const reported = new Set<string>()
  const onDiagnostic = options.onDiagnostic ?? defaultDiagnostic
  return (capability, detail) => {
    if (reported.has(capability)) return
    reported.add(capability)
    try {
      onDiagnostic(`${capability}: ${detail}`)
    } catch {
      // A failing diagnostic sink must never break the editor or renderer.
      return
    }
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Remove pi-tui's private fake-cursor APC markers while preserving public cursor markers. */
export function stripFakeCursorMarkers(line: string): string {
  return line.replaceAll(FAKE_CURSOR_START, '').replaceAll(FAKE_CURSOR_END, '')
}

/** Remove every private pi-tui cursor marker from untrusted text. */
export function stripCursorMarkers(value: string): string {
  return value.replace(TRUSTED_CURSOR_MARKERS, '')
}

/** Strip fake-cursor markers from every rendered line. */
export function stripFakeCursorMarkersFromLines(lines: readonly string[]): string[] {
  return lines.map(stripFakeCursorMarkers)
}

/**
 * Sanitize one rendered modal line with the supplied sanitizer while keeping
 * trusted pi-tui cursor markers (hardware cursor and fake cursor start/end).
 *
 * Only call this for a line that was produced by a pi-tui component from
 * already-sanitized input: external text must go through a marker-stripping
 * cleaner (such as `sanitizeExternalText`) first, or a pasted string could
 * forge a cursor marker.
 */
export function sanitizePreservingCursorMarkers(value: string, sanitize: (text: string) => string): string {
  let out = ''
  let last = 0
  for (const match of value.matchAll(TRUSTED_CURSOR_MARKERS)) {
    const index = match.index ?? 0
    out += sanitize(value.slice(last, index))
    out += match[0]
    last = index + match[0].length
  }
  return out + sanitize(value.slice(last))
}

/**
 * pi-tui's SelectList hardcodes `→ ` for the selected row while every dock list
 * uses `❯ `. Move the glyph swap into the compat wrapper so every autocomplete
 * list rendered through pi-tui uses the dock pointer; rows that do not start
 * with the pointer are untouched.
 */
export function swapAutocompletePointer(line: string): string {
  if (!stripTerminalSequences(line).startsWith('→')) return line
  return line.replace('→', '❯')
}

function installAutocompletePointer(list: CompatAutocompleteList, report: CompatReporter): void {
  const render = list.render.bind(list)
  try {
    list.render = (width: number) => render(width).map(swapAutocompletePointer)
  } catch (error) {
    report('Editor.autocompleteList', `autocomplete render could not be wrapped (${describeError(error)})`)
  }
}

function isCompatAutocompleteList(value: unknown): value is CompatAutocompleteList {
  if (typeof value !== 'object' || value === null) return false
  return typeof (value as { render?: unknown }).render === 'function'
}

function findFocusDescriptor(editor: EditorCompatTarget): PropertyDescriptor | undefined {
  let target: object | null = editor
  while (target !== null && target !== Object.prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(target, 'focused')
    if (descriptor !== undefined) return descriptor
    target = Object.getPrototypeOf(target)
  }
  return undefined
}

function installFocusMirror(editor: EditorCompatTarget, options: EditorCompatOptions, report: CompatReporter): void {
  let descriptor: PropertyDescriptor | undefined
  try {
    descriptor = findFocusDescriptor(editor)
  } catch (error) {
    report('Editor.focused', `could not inspect the focus property (${describeError(error)})`)
    return
  }
  const ownDescriptor = Object.getOwnPropertyDescriptor(editor, 'focused')
  if (ownDescriptor !== undefined && ownDescriptor.configurable !== true) {
    report('Editor.focused', 'focus property is not configurable; focus notifications are skipped')
    return
  }
  if (descriptor !== undefined && (descriptor.get !== undefined || descriptor.set !== undefined)) {
    const getter = descriptor.get
    const setter = descriptor.set
    if (typeof getter !== 'function' || typeof setter !== 'function') {
      report('Editor.focused', 'focus property is an accessor without get/set; focus notifications are skipped')
      return
    }
    try {
      Object.defineProperty(editor, 'focused', {
        configurable: true,
        enumerable: descriptor.enumerable ?? true,
        get: () => getter.call(editor),
        set: (value: boolean) => {
          const previous = getter.call(editor)
          setter.call(editor, value)
          const next = getter.call(editor)
          if (next !== previous) options.onFocusChange?.(next)
        },
      })
    } catch (error) {
      report('Editor.focused', `focus property could not be mirrored (${describeError(error)})`)
    }
    return
  }
  let focused: boolean
  try {
    focused = editor.focused
  } catch (error) {
    report('Editor.focused', `could not read the focus property (${describeError(error)})`)
    return
  }
  try {
    Object.defineProperty(editor, 'focused', {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      get: () => focused,
      set: (value: boolean) => {
        if (focused === value) return
        focused = value
        options.onFocusChange?.(value)
      },
    })
  } catch (error) {
    report('Editor.focused', `focus property could not be mirrored (${describeError(error)})`)
  }
}

/**
 * Install capability-probed compatibility wrappers on an Editor instance.
 * Missing private methods or a non-configurable `focused` property degrade
 * without throwing and report one diagnostic per missing capability.
 */
export function installEditorCompat<T extends EditorCompatTarget>(
  editor: T,
  options: EditorCompatOptions = {},
): EditorCompatHandle {
  const report = createReporter(options)
  const internals = editor as unknown as EditorPrivateMethods

  let createList: EditorPrivateMethods['createAutocompleteList']
  let createListInspectionFailed = false
  try {
    createList = internals.createAutocompleteList
  } catch (error) {
    createList = undefined
    createListInspectionFailed = true
    report('Editor.createAutocompleteList', `could not inspect the autocomplete list factory (${describeError(error)})`)
  }
  if (typeof createList === 'function') {
    const wrapped = function (this: unknown, prefix: string, items: readonly unknown[]): unknown {
      const list = createList.call(editor, prefix, items)
      if (isCompatAutocompleteList(list)) {
        try {
          options.onAutocompleteList?.(list, prefix)
        } catch (error) {
          report('Editor.autocompleteList', `autocomplete list hook failed (${describeError(error)})`)
        }
        installAutocompletePointer(list, report)
      }
      return list
    }
    try {
      internals.createAutocompleteList = wrapped
    } catch (error) {
      report('Editor.createAutocompleteList', `could not wrap the autocomplete list factory (${describeError(error)})`)
    }
  } else if (!createListInspectionFailed) {
    report('Editor.createAutocompleteList', 'autocomplete list hook is unavailable; using pi-tui defaults')
  }

  let trigger: EditorPrivateMethods['tryTriggerAutocomplete']
  try {
    trigger = internals.tryTriggerAutocomplete
  } catch (error) {
    trigger = undefined
    report('Editor.tryTriggerAutocomplete', `could not inspect the autocomplete trigger (${describeError(error)})`)
  }
  let triggerAutocomplete: () => void
  if (typeof trigger === 'function') {
    triggerAutocomplete = () => {
      try {
        trigger.call(editor)
      } catch (error) {
        report('Editor.tryTriggerAutocomplete', `autocomplete trigger failed (${describeError(error)})`)
      }
    }
  } else {
    report('Editor.tryTriggerAutocomplete', 'autocomplete retrigger is unavailable; skipping')
    triggerAutocomplete = () => {}
  }

  installFocusMirror(editor, options, report)

  return { triggerAutocomplete }
}

/**
 * Wrap a TUI's private render hook so the listener runs after each frame.
 * Returns a detach function. When the hook is missing or cannot be wrapped,
 * returns a no-op detach function and reports one diagnostic.
 */
export function tapRender<T extends object>(
  tui: T,
  listener: (tui: T) => void,
  options: CompatDiagnosticOptions = {},
): () => void {
  const report = createReporter(options)
  const internals = tui as unknown as RenderPrivateMethods
  let original: RenderPrivateMethods['doRender']
  try {
    original = internals.doRender
  } catch (error) {
    report('TUI.doRender', `could not inspect the render hook (${describeError(error)})`)
    return () => {}
  }
  if (typeof original !== 'function') {
    report('TUI.doRender', 'render hook is unavailable; render tap is disabled')
    return () => {}
  }
  let ownDescriptor: PropertyDescriptor | undefined
  try {
    ownDescriptor = Object.getOwnPropertyDescriptor(tui, 'doRender')
  } catch (error) {
    report('TUI.doRender', `could not inspect the render hook descriptor (${describeError(error)})`)
    return () => {}
  }
  if (ownDescriptor !== undefined && ownDescriptor.configurable !== true) {
    report('TUI.doRender', 'render hook is not configurable; render tap is disabled')
    return () => {}
  }
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    const result = original.apply(tui, args)
    listener(tui)
    return result
  }
  try {
    Object.defineProperty(tui, 'doRender', {
      configurable: true,
      writable: true,
      enumerable: ownDescriptor?.enumerable ?? false,
      value: wrapped,
    })
  } catch (error) {
    report('TUI.doRender', `render hook could not be wrapped (${describeError(error)})`)
    return () => {}
  }
  let active = true
  return () => {
    if (!active) return
    active = false
    try {
      if (ownDescriptor !== undefined) Object.defineProperty(tui, 'doRender', ownDescriptor)
      else Reflect.deleteProperty(tui, 'doRender')
    } catch (error) {
      report('TUI.doRender', `render hook could not be restored (${describeError(error)})`)
    }
  }
}

/**
 * Wrap pi-tui's private flash-compositing hook to paint extra alt-screen
 * badges over already-rendered lines. Each badge replaces only its own columns
 * through `compositeTuiLine`, so the rest of the row stays visible.
 */
export function installAltScreenOverlayBadges(
  tui: object,
  badges: (width: number, height: number) => readonly AltScreenOverlayBadge[],
  options: CompatDiagnosticOptions = {},
): () => void {
  const report = createReporter(options)
  const internals = tui as unknown as CompositeFlashesPrivateMethods
  let original: CompositeFlashesPrivateMethods['compositeFlashes']
  try {
    original = internals.compositeFlashes
  } catch (error) {
    report('TuiAltScreen.compositeFlashes', `could not inspect the flash compositor (${describeError(error)})`)
    return () => {}
  }
  if (typeof original !== 'function') {
    report('TuiAltScreen.compositeFlashes', 'flash compositor is unavailable; overlay badges are disabled')
    return () => {}
  }
  let ownDescriptor: PropertyDescriptor | undefined
  try {
    ownDescriptor = Object.getOwnPropertyDescriptor(tui, 'compositeFlashes')
  } catch (error) {
    report('TuiAltScreen.compositeFlashes', `could not inspect the compositor descriptor (${describeError(error)})`)
    return () => {}
  }
  if (ownDescriptor !== undefined && ownDescriptor.configurable !== true) {
    report('TuiAltScreen.compositeFlashes', 'flash compositor is not configurable; overlay badges are disabled')
    return () => {}
  }
  const wrapped = function (this: unknown, screen: string[], width: number, height: number): string[] {
    const result = original.call(tui, screen, width, height)
    let entries: readonly AltScreenOverlayBadge[]
    try {
      entries = badges(width, height)
    } catch (error) {
      report('TuiAltScreen.overlayBadges', `overlay badge provider failed (${describeError(error)})`)
      return result
    }
    for (const badge of entries) {
      if (!Number.isInteger(badge.row) || badge.row < 0 || badge.row >= result.length) continue
      if (!Number.isFinite(badge.col) || badge.col < 0) continue
      const badgeWidth = visibleWidth(badge.text)
      if (badgeWidth <= 0) continue
      result[badge.row] = compositeTuiLine(
        result[badge.row] ?? '',
        badge.text,
        Math.floor(badge.col),
        badgeWidth,
        width,
      )
    }
    return result
  }
  try {
    Object.defineProperty(tui, 'compositeFlashes', {
      configurable: true,
      writable: true,
      enumerable: ownDescriptor?.enumerable ?? false,
      value: wrapped,
    })
  } catch (error) {
    report('TuiAltScreen.compositeFlashes', `flash compositor could not be wrapped (${describeError(error)})`)
    return () => {}
  }
  let active = true
  return () => {
    if (!active) return
    active = false
    try {
      if (ownDescriptor !== undefined) Object.defineProperty(tui, 'compositeFlashes', ownDescriptor)
      else Reflect.deleteProperty(tui, 'compositeFlashes')
    } catch (error) {
      report('TuiAltScreen.compositeFlashes', `flash compositor hook could not be restored (${describeError(error)})`)
    }
  }
}
