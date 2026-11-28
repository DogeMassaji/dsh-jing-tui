import {
  ScrollView,
  VStack,
  HStack,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@earendil-works/pi-tui'

export interface LayoutParts {
  transcript: Component
  editor: Component
  hintBar: Component
  statusBar: Component
}

export interface DockLayoutParts extends LayoutParts {
  dock: Component
  themeIsBorder: (value: string) => string
  height: () => number
  /** Inline dock is shown only on wide terminals with the user preference on. */
  isDockVisible: (columns: number) => boolean
  /** Drag the divider to resize the dock. */
  onDockResize: (columns: number) => void
}

export interface DockLayout {
  root: Component
  main: Component
  transcript: ScrollView
}

/**
 * Fullscreen layout without the Dock: the transcript owns the remaining height,
 * while the composer keeps the editor, hint line and one-line status bar at
 * natural height.
 */
export function createLayout(parts: LayoutParts): Component {
  const transcript = new ScrollView(parts.transcript, {
    follow: 'end',
    primary: true,
    overscroll: 'chain',
    scrollbar: 'hidden',
  })
  const composer = new VStack([
    { component: parts.editor, basis: 'auto', grow: 0, shrink: 1, minSize: 3 },
    { component: parts.hintBar, basis: 'auto', grow: 0, shrink: 0 },
    { component: parts.statusBar, basis: 'auto', grow: 0, shrink: 0 },
  ])
  return new VStack([
    { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
    { component: composer, basis: 'auto', grow: 0, shrink: 1, minSize: 1 },
  ])
}

/**
 * Wide layout with the right-hand Dock. The Dock measures itself (`basis:
 * 'auto'`), so changing its width only needs a re-render; the transcript's
 * ScrollView instance and scroll position survive.
 */
export function createDockLayout(parts: DockLayoutParts): DockLayout {
  const transcript = new ScrollView(parts.transcript, {
    follow: 'end',
    primary: true,
    overscroll: 'chain',
    scrollbar: 'hidden',
  })
  const composer = new VStack([
    { component: parts.editor, basis: 'auto', grow: 0, shrink: 1, minSize: 3 },
    { component: parts.hintBar, basis: 'auto', grow: 0, shrink: 0 },
    { component: parts.statusBar, basis: 'auto', grow: 0, shrink: 0 },
  ])
  const main = new VStack([
    { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
    { component: composer, basis: 'auto', grow: 0, shrink: 1, minSize: 1 },
  ])
  const divider = new DockDivider({
    height: parts.height,
    paint: parts.themeIsBorder,
    onResize: parts.onDockResize,
  })
  const root = new HStack([
    { component: main, basis: 0, grow: 1, shrink: 1, minSize: 1 },
    {
      component: divider,
      basis: 1,
      grow: 0,
      shrink: 0,
      visible: (viewport) => parts.isDockVisible(viewport.width),
    },
    {
      component: parts.dock,
      basis: 'auto',
      grow: 0,
      shrink: 0,
      minSize: 24,
      maxSize: 60,
      visible: (viewport) => parts.isDockVisible(viewport.width),
    },
  ])
  return { root, main, transcript }
}

interface DividerOptions {
  height: () => number
  paint: (value: string) => string
  onResize: (columns: number) => void
}

/** One-column divider that also acts as a mouse drag handle for Dock width. */
export class DockDivider implements Component {
  private dragging = false

  constructor(private readonly options: DividerOptions) {}

  invalidate(): void {}

  render(width: number): readonly string[] {
    if (width <= 0) return ['']
    const line = this.options.paint('│')
    return Array.from({ length: Math.max(1, this.options.height()) }, () => line)
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === 'press') {
      this.dragging = true
      return { handled: true, capture: true }
    }
    if (event.type === 'drag' && this.dragging) {
      this.options.onResize(event.screenX)
      return { handled: true, capture: true }
    }
    if (event.type === 'release') {
      this.dragging = false
      return { handled: true }
    }
    return undefined
  }
}
