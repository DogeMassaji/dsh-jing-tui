import assert from 'node:assert/strict'
import test from 'node:test'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ToolCardData } from '../src/dsh/types.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { markImageLine } from '../src/ui/sanitize.js'
import { createTheme } from '../src/ui/theme.js'
import { renderToolCard } from '../src/ui/tool-card-view.js'

const i18n = new I18n(en)
const theme = createTheme('256color')
const IMAGE: ImageAttachmentRef = {
  attachmentId: 'image-1' as ImageAttachmentRef['attachmentId'],
  mediaType: 'image/png',
  bytes: 128,
  width: 16,
  height: 16,
  name: 'a.png',
}

function tool(overrides: Partial<ToolCardData> = {}): ToolCardData {
  return {
    callId: 'call-1',
    name: 'read_image',
    rawArguments: '{"file_path":"/tmp/a.png"}',
    argumentsValue: { file_path: '/tmp/a.png' },
    status: 'ok',
    startedAt: 1,
    endedAt: 2,
    resultText: 'Read image file [image/png]',
    images: [IMAGE],
    ...overrides,
  }
}

test('renders tool images through the injected renderer even when collapsed', () => {
  const row = markImageLine('\u001b_Ga=T,f=100,q=2;AAAA\u001b\\')
  let calls = 0
  const lines = renderToolCard(tool(), 60, i18n, theme, 2, false, 0, (images, width) => {
    calls += 1
    assert.equal(images.length, 1)
    assert.equal(width, 60)
    return [row]
  })
  assert.equal(calls, 1)
  assert.equal(lines.length, 5, 'three-row card, blank spacer, image row')
  assert.equal(stripTerminalSequences(lines[2] ?? '').trim(), '', 'bottom padding stays inside the card')
  assert.equal(lines[3], '')
  assert.equal(lines[4], row, 'image starts below the complete status card')
  assert.ok(lines.some((line) => line.includes('read_image')))
})

test('falls back to the image text when no renderer is available', () => {
  const lines = renderToolCard(tool(), 60, i18n, theme, 2, false, 0)
  assert.match(lines.join('\n'), /\[Image: a\.png \[image\/png\] 16x16\]/)
})

test('renders images in the expanded card too', () => {
  const row = markImageLine('\u001b_Ga=T,f=100,q=2;AAAA\u001b\\')
  const lines = renderToolCard(tool(), 60, i18n, theme, 2, true, 0, () => [row])
  assert.equal(lines.at(-1), row)
  assert.equal(lines.at(-2), '')
  assert.match(lines.join('\n'), /Read image file/)
})

test('does not render images for a tool without image blocks', () => {
  let calls = 0
  const lines = renderToolCard(tool({ images: undefined }), 60, i18n, theme, 2, false, 0, () => {
    calls += 1
    return []
  })
  assert.equal(calls, 0)
  assert.doesNotMatch(lines.join('\n'), /\[Image:/)
})
