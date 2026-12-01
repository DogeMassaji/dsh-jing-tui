import { ScrollView, VStack, type Component } from '@earendil-works/pi-tui'

export interface LayoutParts {
  transcript: Component
  editor: Component
  hintBar: Component
  statusBar: Component
}

/**
 * Fullscreen layout: the transcript owns the remaining height, while the
 * composer keeps the editor, hint line and one-line status bar at natural
 * height.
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
