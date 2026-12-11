import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { after } from 'node:test'
import {
  resetCapabilitiesCache,
  setCapabilities,
  setCellDimensions,
} from '@earendil-works/pi-tui'
import type { PendingImage } from '../src/dsh/image-attachments.js'
import { createPendingImagePreview } from '../src/ui/pending-image-preview.js'
import { createTheme } from '../src/ui/theme.js'

const PNG = new Uint8Array(readFileSync(new URL('../docs/assets/Jing-logo.png', import.meta.url)))
const theme = createTheme('256color')

function capabilities(images: 'kitty' | 'iterm2' | null): void {
  setCellDimensions({ widthPx: 9, heightPx: 18 })
  setCapabilities({ images, trueColor: true, hyperlinks: true })
}

const image = (data: Uint8Array = PNG, name = 'image-1.png'): PendingImage => ({
  data,
  mediaType: 'image/png',
  name,
})

after(() => resetCapabilitiesCache())

test('renders a PNG as at most three Kitty rows and keeps placeholder rows', () => {
  capabilities('kitty')
  const render = createPendingImagePreview(theme, () => {})
  const lines = render(image(), 80)
  assert.ok(lines.length > 0, 'Kitty preview is present')
  assert.ok(lines.length <= 3, `expected <= 3 rows, got ${lines.length}`)
  assert.ok(lines[0]?.includes('\u001b_G'), 'the first row carries the protocol')
  assert.deepEqual(lines.slice(1), Array(lines.length - 1).fill(''), 'placeholder rows keep the layout height')
  const columns = Number(/c=(\d+)/u.exec(lines[0] ?? '')?.[1])
  assert.ok(columns > 0 && columns <= 20, `expected <= 20 columns, got ${columns}`)
})

test('returns no preview rows outside Kitty', () => {
  capabilities('iterm2')
  assert.deepEqual(createPendingImagePreview(theme, () => {})(image(), 80), [])
  capabilities(null)
  assert.deepEqual(createPendingImagePreview(theme, () => {})(image(), 80), [])
})

test('rejects bytes that are not a valid PNG', () => {
  capabilities('kitty')
  const render = createPendingImagePreview(theme, () => {})
  assert.deepEqual(render(image(new Uint8Array([1, 2, 3, 4]), 'broken.png'), 80), [])
})

test('a narrow viewport shrinks the preview without throwing', () => {
  capabilities('kitty')
  const render = createPendingImagePreview(theme, () => {})
  const lines = render(image(), 5)
  assert.ok(lines.length <= 3)
  assert.ok(lines[0]?.includes('\u001b_G'))
})
