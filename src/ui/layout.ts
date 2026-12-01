import { Container, ScrollView, VStack, type Component } from '@earendil-works/pi-tui'

export interface LayoutParts {
  transcript: Component
  editor: Component
  hintBar: Component
  statusBar: Component
}

/**
 * Holds the active dock modal. Keeping the modal behind one stable host lets
 * the composer toggle between the editor and the modal without rebuilding the
 * layout tree or losing the transcript's scroll position. Extending Container
 * keeps the modal in pi-tui's mounted tree, so mouse dispatch and overlay
 * focus restoration can find it.
 */
class DockModalHost extends Container {
  get active(): Component | undefined {
    return this.children[0]
  }

  set(modal: Component | undefined): void {
    if (this.children[0] === modal) return
    this.clear()
    if (modal !== undefined) this.addChild(modal)
  }
}

/**
 * Fullscreen layout: the transcript owns the remaining height, while the
 * composer keeps the editor, hint line and one-line status bar at natural
 * height. A dock modal temporarily replaces the editor and hint line, so the
 * keyboard has one visible owner and the modal can use the dock's height.
 */
export class AppLayout extends VStack {
  private readonly modalHost: DockModalHost

  constructor(parts: LayoutParts) {
    const host = new DockModalHost()
    const transcript = new ScrollView(parts.transcript, {
      follow: 'end',
      primary: true,
      overscroll: 'chain',
      scrollbar: 'hidden',
    })
    const composer = new VStack([
      {
        component: host,
        basis: 'auto',
        grow: 0,
        shrink: 1,
        minSize: 0,
        visible: () => host.active !== undefined,
      },
      {
        component: parts.editor,
        basis: 'auto',
        grow: 0,
        shrink: 1,
        minSize: 3,
        visible: () => host.active === undefined,
      },
      {
        component: parts.hintBar,
        basis: 'auto',
        grow: 0,
        shrink: 0,
        visible: () => host.active === undefined,
      },
      { component: parts.statusBar, basis: 'auto', grow: 0, shrink: 0 },
    ])
    super([
      { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: composer, basis: 'auto', grow: 0, shrink: 1, minSize: 1 },
    ])
    this.modalHost = host
  }

  get modal(): Component | undefined {
    return this.modalHost.active
  }

  /** Replace the composer with `modal`, or restore the editor with `undefined`. */
  setModal(modal: Component | undefined): void {
    this.modalHost.set(modal)
  }
}

export function createLayout(parts: LayoutParts): AppLayout {
  return new AppLayout(parts)
}
