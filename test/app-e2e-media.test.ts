import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  resetCapabilitiesCache,
  setCapabilities,
  setCellDimensions,
  stripTerminalSequences,
  TuiAltScreen,
} from '@earendil-works/pi-tui'
import { DshRuntime } from '../src/adapters/dsh/session-host.js'
import { readClipboardImageFile, writeClipboardImage } from '../src/adapters/platform/clipboard.js'
import { App } from '../src/app/tui-app.js'
import type { AdmittedPromptContentPartLike, WorkspaceFilesLike } from '../src/core/ports/services.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeTerminal } from './fake-terminal.js'
import {
  assistantMessage,
  resetFixtureSeq,
  toolCall,
  toolResult,
  todoWrite,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'
import { createAppHarness, fakeQuery, Registry, startLive, tick } from './harness/app-harness.js'

const LOGO_URL = new URL('../docs/assets/Jing-logo.png', import.meta.url)

async function waitUntil(predicate: () => boolean, timeoutMs = 3_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return predicate()
}

test('Ctrl+V writes a clipboard image to a temp path and submits that path', async () => {
  resetFixtureSeq()
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  const directory = mkdtempSync(join(tmpdir(), 'jing-paste-'))
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const h = createAppHarness({
    runtime,
    registry,
    app: {
      clipboard: {
        read: async () => ({ kind: 'image', image: { data: imageBytes, mediaType: 'image/png' } }),
      },
      pasteDirectory: directory,
      writeClipboardImage,
    },
  })
  const { terminal, tui, app } = h
  try {
    await app.start()
    tui.renderNow(true)
    terminal.input('\u0016')
    const pasted = await waitUntil(() => {
      tui.renderNow(true)
      return stripTerminalSequences(tui.getScreenLines().join('\n')).includes('jing-clipboard-')
    })
    assert.ok(pasted, 'the pasted image path reaches the editor before submit')
    terminal.input('\r')
    const submitted = await waitUntil(() => (registry.agent?.followups.length ?? 0) === 1)
    assert.ok(submitted, 'the pasted image path submits as a message')

    const agent = registry.agent
    assert.ok(agent !== undefined)
    assert.equal(agent.followups.length, 1)
    const message = agent.followups[0]
    assert.ok(message !== undefined)
    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
    assert.match(text, /jing-clipboard-[0-9a-f-]+\.png/u)
    const path = text.trim()
    assert.deepEqual(new Uint8Array(readFileSync(path)), imageBytes)
  } finally {
    await app.quit(0)
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Ctrl+V falls back to clipboard text and reports clipboard failures', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  let fail = false
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboard: {
      read: async () => {
        if (fail) throw new Error('no clipboard tool')
        return { kind: 'text', text: 'from clipboard' }
      },
    },
  })
  try {
    await app.start()
    tui.renderNow(true)
    terminal.input('\u0016')
    for (let step = 0; step < 10; step += 1) await tick()
    terminal.input('\r')
    for (let step = 0; step < 10; step += 1) await tick()
    const agent = registry.agent
    assert.ok(agent !== undefined)
    assert.match(
      agent.followups[0]?.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('') ?? '',
      /from clipboard/,
    )

    fail = true
    terminal.input('\u0016')
    await tick()
    tui.renderNow(true)
    assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /Could not paste from the clipboard/u)
  } finally {
    await app.quit(0)
  }
})

test('a read_image tool result paints a Kitty image row in the transcript', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const imageRef = {
    attachmentId: 'attachment-image',
    mediaType: 'image/png' as const,
    bytes: imageBytes.length,
    width: 16,
    height: 16,
    name: 'Jing-logo.png',
  }
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp',
    attachments: {
      readImage: async (ref) => ({ ref, data: imageBytes }),
      admitPromptContent: async () => [],
    },
  })
  setCellDimensions({ widthPx: 9, heightPx: 18 })
  setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  try {
    await app.start()
    const agent = await startLive(terminal, registry)
    agent.emitSession(toolCall('call-image', 'read_image', '{"file_path":"/tmp/a.png"}'))
    agent.emitSession(
      toolResult('call-image', 'Read image file [image/png]', {
        images: [{ type: 'image', attachment: imageRef }],
      }),
    )
    for (let step = 0; step < 10; step += 1) await tick()
    tui.renderNow(true)
    assert.match(terminal.output, /\u001b_G/u)
  } finally {
    await app.quit(0)
    resetCapabilitiesCache()
  }
})

test('Ctrl+V attaches an image to the next message instead of inserting a path', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp',
    attachments: {
      readImage: async (ref) => ({ ref, data: imageBytes }),
      admitPromptContent: async (parts) =>
        parts.map((part, index): AdmittedPromptContentPartLike => {
          if (part.type !== 'image' || 'attachment' in part) return part
          return {
            type: 'image',
            attachment: {
              attachmentId: `image-${index}` as never,
              mediaType: part.mediaType,
              bytes: imageBytes.length,
              width: 16,
              height: 16,
              ...(part.name === undefined ? {} : { name: part.name }),
            },
          }
        }),
    },
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboard: {
      read: async () => ({ kind: 'image', image: { data: imageBytes, mediaType: 'image/png' } }),
    },
  })
  try {
    await app.start()
    tui.renderNow(true)
    terminal.input('\u0016')
    for (let step = 0; step < 10; step += 1) await tick()
    tui.renderNow(true)
    assert.match(stripTerminalSequences(tui.getScreenLines().join('\n')), /🖼 1 image/u)

    terminal.input('\r')
    for (let step = 0; step < 10; step += 1) await tick()
    const agent = registry.agent
    assert.ok(agent !== undefined)
    const message = agent.followups[0]
    assert.ok(message !== undefined)
    assert.equal(message.content[0]?.type, 'image')
    if (message.content[0]?.type === 'image') {
      assert.equal(message.content[0].attachment.name, 'image-1.png')
      assert.equal(message.content[0].attachment.mediaType, 'image/png')
    }
    tui.renderNow(true)
    assert.doesNotMatch(stripTerminalSequences(tui.getScreenLines().join('\n')), /🖼 1 image/u)
  } finally {
    await app.quit(0)
  }
})

test('Ctrl+V turns a copied image file into a pending attachment without exposing its path', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const directory = mkdtempSync(join(tmpdir(), 'jing-paste-file-'))
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const imagePath = join(directory, 'private-holiday-photo.png')
  writeFileSync(imagePath, imageBytes)
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp',
    attachments: {
      readImage: async (ref) => ({ ref, data: imageBytes }),
      admitPromptContent: async (parts) =>
        parts.map((part, index): AdmittedPromptContentPartLike => {
          if (part.type !== 'image' || 'attachment' in part) return part
          return {
            type: 'image',
            attachment: {
              attachmentId: `image-${index}` as never,
              mediaType: part.mediaType,
              bytes: imageBytes.length,
              width: 16,
              height: 16,
              ...(part.name === undefined ? {} : { name: part.name }),
            },
          }
        }),
    },
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboard: {
      read: async () => ({ kind: 'files', paths: [imagePath] }),
    },
    readClipboardImageFile,
  })
  try {
    await app.start()
    tui.renderNow(true)
    terminal.input('\u0016')
    for (let step = 0; step < 10; step += 1) await tick()
    tui.renderNow(true)
    const screen = stripTerminalSequences(tui.getScreenLines().join('\n'))
    assert.match(screen, /🖼 1 image/u)
    assert.equal(screen.includes('private-holiday-photo'), false, 'the original image path is not rendered')
    assert.equal(screen.includes(directory), false, 'the original directory is not rendered')
    assert.equal(app.editorText, '')

    terminal.input('\r')
    for (let step = 0; step < 10; step += 1) await tick()
    const message = registry.agent?.followups[0]
    assert.ok(message !== undefined)
    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
    assert.equal(text, '', 'no original path or editor text is submitted')
    assert.equal(message.content[0]?.type, 'image')
    if (message.content[0]?.type === 'image') {
      assert.equal(message.content[0].attachment.name, 'image-1.png')
      assert.equal(message.content[0].attachment.mediaType, 'image/png')
    }
  } finally {
    await app.quit(0)
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Ctrl+V copies a pasted image file to an anonymized temp path when no attachment store exists', async () => {
  resetFixtureSeq()
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  const directory = mkdtempSync(join(tmpdir(), 'jing-paste-file-'))
  const pasteDirectory = mkdtempSync(join(tmpdir(), 'jing-paste-temp-'))
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const imagePath = join(directory, 'private-holiday-photo.png')
  const textPath = join(directory, 'notes.txt')
  writeFileSync(imagePath, imageBytes)
  writeFileSync(textPath, 'notes')
  const h = createAppHarness({
    runtime,
    registry,
    app: {
      clipboard: {
        read: async () => ({ kind: 'files', paths: [imagePath, textPath] }),
      },
      pasteDirectory,
      writeClipboardImage,
      readClipboardImageFile,
    },
  })
  const { terminal, tui, app } = h
  try {
    await app.start()
    tui.renderNow(true)
    terminal.input('\u0016')
    const pasted = await waitUntil(() => {
      tui.renderNow(true)
      return stripTerminalSequences(tui.getScreenLines().join('\n')).includes('jing-clipboard-')
    })
    assert.ok(pasted, 'the anonymized temp path reaches the editor')
    const screen = stripTerminalSequences(tui.getScreenLines().join('\n'))
    assert.equal(screen.includes('private-holiday-photo'), false, 'the original image path is not rendered')
    assert.match(screen, /notes\.txt/u)

    terminal.input('\r')
    const submitted = await waitUntil(() => (registry.agent?.followups.length ?? 0) === 1)
    assert.ok(submitted, 'the pasted paths submit as a message')
    const message = registry.agent?.followups[0]
    assert.ok(message !== undefined)
    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
    assert.equal(text.includes('private-holiday-photo'), false)
    const lines = text.split('\n')
    assert.equal(lines.length, 2)
    assert.match(lines[0] ?? '', /jing-clipboard-[0-9a-f-]+\.png$/u)
    assert.equal(lines[1], textPath)
    assert.deepEqual(new Uint8Array(readFileSync(lines[0] ?? '')), imageBytes)
  } finally {
    await app.quit(0)
    rmSync(directory, { recursive: true, force: true })
    rmSync(pasteDirectory, { recursive: true, force: true })
  }
})

test('Shift+Tab focuses the attachment strip, selects and deletes images', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const imageBytes = new Uint8Array(readFileSync(LOGO_URL))
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    cwd: '/tmp',
    attachments: {
      readImage: async (ref) => ({ ref, data: imageBytes }),
      admitPromptContent: async (parts) => parts as unknown as AdmittedPromptContentPartLike[],
    },
  })
  setCellDimensions({ widthPx: 9, heightPx: 18 })
  setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboard: {
      read: async () => ({ kind: 'image', image: { data: imageBytes, mediaType: 'image/png' } }),
    },
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 6; step += 1) await tick()
    tui.renderNow(true)
  }
  try {
    await app.start()
    await settle()

    terminal.input('\u0016')
    await settle()
    terminal.input('\u0016')
    await settle()
    assert.match(screen(), /🖼 2 images/u)
    assert.match(screen(), /shift\+tab to manage images/u)
    assert.match(screen(), /image-1\.png/u)
    assert.match(screen(), /image-2\.png/u)
    assert.doesNotMatch(screen(), /❯ 1 image-1/u, 'the editor-focused list has no selection pointer')
    assert.doesNotMatch(screen(), /↑\/↓ select/u)

    // The editor no longer deletes a pending image on Backspace.
    terminal.input('\u007f')
    await settle()
    assert.match(screen(), /🖼 2 images/u)

    // Plain Tab remains the editor's completion key and does not focus the strip.
    terminal.input('\t')
    await settle()
    assert.doesNotMatch(screen(), /↑\/↓ select/u)
    assert.equal(app.currentSessionId, 'session-test', 'pending images keep Tab out of quick switching')

    // Shift+Tab works with text in the editor and leaves the text intact.
    terminal.input('hello')
    await settle()
    terminal.input('\u001b[Z')
    await settle()
    assert.match(screen(), /↑\/↓ select · backspace\/delete remove/u)
    assert.match(terminal.output, /\u001b_G/u, 'a focused strip paints Kitty thumbnails')
    terminal.input('\u001b')
    await settle()
    assert.match(screen(), /hello/u)

    terminal.input('\u0015')
    await settle()
    terminal.input('\u001b[Z')
    await settle()
    terminal.input('\u001b[B')
    await settle()
    assert.match(screen(), /❯ 2 image-2\.png/u)

    terminal.input('\u007f')
    await settle()
    assert.match(screen(), /🖼 1 image/u)
    assert.match(screen(), /image-1\.png/u)
    assert.doesNotMatch(screen(), /image-2\.png/u)

    // Removing the final image hides the strip and returns focus to the editor.
    terminal.input('\u007f')
    await settle()
    assert.doesNotMatch(screen(), /🖼/u)

    for (let paste = 0; paste < 5; paste += 1) {
      terminal.input('\u0016')
      await settle()
    }
    assert.match(screen(), /At most 4 images/u)

    // Ctrl+C still clears all pending images, even while the strip owns focus.
    terminal.input('\u001b[Z')
    await settle()
    terminal.input('\u0003')
    await settle()
    assert.doesNotMatch(screen(), /🖼/u)
  } finally {
    await app.quit(0)
    resetCapabilitiesCache()
  }
})

test('ctrl+e toggles the latest settled step group only on an empty editor', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(userMessage('run tests'))
  agent.emitSession(turnStart(1_000))
  agent.emitSession(toolCall('call-e', 'bash', '{"command":"npm test"}'))
  agent.emitSession(toolResult('call-e', 'ok'))
  agent.emitSession(turnEnd('completed', 3_000))
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\) · ctrl\+e/u)
  assert.doesNotMatch(screen(), /npm test/u)

  terminal.input('\u0005')
  tui.renderNow(true)
  assert.match(screen(), /▾ Hide steps \(1\) · ctrl\+e/u)
  assert.match(screen(), /▴ Hide steps \(1\) · ctrl\+e/u)
  assert.match(screen(), /npm test/u)

  terminal.input('\u0005')
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\)/u)
  assert.doesNotMatch(screen(), /▴ Hide steps/u)

  terminal.input('typing')
  terminal.input('\u0005')
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\)/u, 'ctrl+e keeps end-of-line while the editor has text')
  await app.quit(0)
})

test('ctrl+l toggles the todo list only on an empty editor', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(userMessage('track todos'))
  agent.emitSession(turnStart(1_000))
  agent.emitSession(
    todoWrite([
      { content: 'done item', status: 'completed' },
      { content: 'next item', status: 'pending' },
    ]),
  )
  tui.renderNow(true)
  assert.match(screen(), /▾ Todo · 1\/2 done · ctrl\+l/u)
  assert.match(screen(), /✓ done item/u)

  terminal.input('\u000c')
  tui.renderNow(true)
  assert.match(screen(), /▸ Todo · 1\/2 done · ctrl\+l/u)
  assert.doesNotMatch(screen(), /done item/u)

  terminal.input('\u000c')
  tui.renderNow(true)
  assert.match(screen(), /▾ Todo · 1\/2 done · ctrl\+l/u)
  assert.match(screen(), /done item/u)

  terminal.input('typing')
  terminal.input('\u000c')
  tui.renderNow(true)
  assert.match(screen(), /▾ Todo · 1\/2 done · ctrl\+l/u)
  assert.match(screen(), /done item/u, 'ctrl+l leaves the editor alone while the prompt has text')
  assert.equal(app.editorText, 'typing')
  await app.quit(0)
})

test('todo blocks persist per calling turn and ctrl+l toggles all blocks', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 80
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(userMessage('round a'))
  agent.emitSession(turnStart(1_000))
  agent.emitSession(todoWrite([{ content: 'a item', status: 'completed' }]))
  agent.emitSession(turnEnd('completed', 2_000))
  agent.emitSession(userMessage('round b'))
  agent.emitSession(turnStart(3_000))
  agent.emitSession(
    todoWrite([
      { content: 'b done', status: 'completed' },
      { content: 'b left', status: 'pending' },
    ]),
  )
  agent.emitSession(turnEnd('completed', 4_000))
  agent.emitSession(userMessage('round c'))
  agent.emitSession(turnStart(5_000))
  agent.emitSession(turnEnd('completed', 6_000))
  agent.emitSession(userMessage('round d'))
  agent.emitSession(turnStart(7_000))
  agent.emitSession(todoWrite([{ content: 'd active', status: 'in_progress' }]))
  agent.emitSession(turnEnd('completed', 8_000))
  tui.renderNow(true)
  const expanded = screen()
  assert.equal(expanded.match(/Todo ·/gu)?.length, 3, 'rounds A, B and D render, round C stays empty')
  assert.match(expanded, /a item/u)
  assert.match(expanded, /b left/u)
  assert.match(expanded, /d active/u)
  assert.doesNotMatch(expanded, /Todo · 0\/0 done/u)

  terminal.input('\u000c')
  tui.renderNow(true)
  const collapsed = screen()
  assert.equal(collapsed.match(/▸ Todo ·/gu)?.length, 3)
  assert.doesNotMatch(collapsed, /a item|b left|d active/u)

  terminal.input('\u000c')
  tui.renderNow(true)
  const reopened = screen()
  assert.equal(reopened.match(/▾ Todo ·/gu)?.length, 3)
  assert.match(reopened, /a item/u)
  assert.match(reopened, /b left/u)
  assert.match(reopened, /d active/u)
  await app.quit(0)
})

test('/settings steps view applies to the live transcript', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(userMessage('run tests'))
  agent.emitSession(turnStart(1_000))
  agent.emitSession(toolCall('call-s', 'bash', '{"command":"npm test"}'))
  agent.emitSession(toolResult('call-s', 'ok'))
  agent.emitSession(turnEnd('completed', 3_000))
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\)/u)

  terminal.input('/settings')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /❯ steps view +after turn/u)
  terminal.input('\u001b[C')
  terminal.input('\u001b[C')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /steps view +always show/u)
  terminal.input('\u001b')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /npm test/u)
  assert.doesNotMatch(screen(), /Show steps/u)
  await app.quit(0)
})

test('/tree opens the session tree and Enter reveals a folded tool', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp/project' })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  const agent = await startLive(terminal, registry)
  agent.emitSession(userMessage('run tests'))
  agent.emitSession(turnStart(1_000))
  agent.emitSession(toolCall('call-t', 'bash', '{"command":"npm test"}'))
  agent.emitSession(toolResult('call-t', 'ok'))
  agent.emitSession(assistantMessage('done'))
  agent.emitSession(turnEnd('completed', 3_000))
  tui.renderNow(true)
  assert.match(screen(), /Show steps \(1\)/u)

  terminal.input('/tree')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.match(screen(), /Session tree/u)
  assert.match(screen(), /run tests/u)
  assert.match(screen(), /done/u)
  assert.doesNotMatch(screen(), /npm test/u)

  terminal.input('\u001b[C')
  tui.renderNow(true)
  assert.match(screen(), /npm test/u)
  terminal.input('\u001b[C')
  terminal.input('\r')
  await tick()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Session tree/u)
  assert.match(screen(), /npm test/u)
  assert.match(screen(), /Hide steps \(1\)/u)
  await app.quit(0)
})

test('typing @ opens the root file completion list', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const listedPaths: string[] = []
  const workspaceFiles: WorkspaceFilesLike = {
    search: async () => ({ matches: [], truncated: false, incomplete: false }),
    list: async (scope, path) => {
      // The host service rejects an empty path, so the root must be absolute.
      assert.equal(path, scope.workspaceRoot)
      listedPaths.push(path)
      return {
        path: '',
        entries: [
          { name: 'README.md', type: 'file' },
          { name: 'src', type: 'directory' },
        ],
        truncated: false,
      }
    },
  }
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    workspaceFiles,
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)

  terminal.input('@')
  // pi-tui debounces `@` by 20ms before asking the provider.
  await new Promise((resolve) => setTimeout(resolve, 50))
  await settle()
  tui.renderNow(true)
  assert.deepEqual(listedPaths, ['/tmp/project'])
  assert.match(screen(), /README\.md/u)
  assert.match(screen(), /src\//u)

  // `@ ` is ordinary prompt text, not a search: the list closes quietly.
  terminal.input(' ')
  await settle()
  tui.renderNow(true)
  assert.doesNotMatch(screen(), /Could not search workspace files|path is required/u)
  assert.doesNotMatch(screen(), /README\.md/u)

  await app.quit(0)
})

test('selecting a directory reopens completion inside it', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const listed: string[] = []
  const workspaceFiles: WorkspaceFilesLike = {
    search: async () => ({ matches: [], truncated: false, incomplete: false }),
    list: async (_scope, path) => {
      listed.push(path)
      if (path === '/tmp/project') {
        return { path: '', entries: [{ name: 'src', type: 'directory' }], truncated: false }
      }
      if (path === 'src') {
        return { path: 'src', entries: [{ name: 'main.ts', type: 'file' }], truncated: false }
      }
      throw new Error(`unexpected list path: ${path}`)
    },
  }
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    workspaceFiles,
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const afterDebounce = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    await settle()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)

  terminal.input('@')
  await afterDebounce()
  tui.renderNow(true)
  assert.match(screen(), /src\//u)

  terminal.input('\r')
  await afterDebounce()
  tui.renderNow(true)
  assert.deepEqual(listed, ['/tmp/project', 'src'])
  assert.match(screen(), /main\.ts/u)
  assert.doesNotMatch(screen(), /path is required/u)

  await app.quit(0)
})

test('file completion shows long names beyond the default 32-column cap', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 120
  terminal.rows = 40
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const longName = 'a-very-long-file-name-that-is-over-thirty-two-columns.ts'
  const workspaceFiles: WorkspaceFilesLike = {
    search: async () => ({ matches: [], truncated: false, incomplete: false }),
    list: async () => ({
      path: '',
      entries: [{ name: longName, type: 'file' }],
      truncated: false,
    }),
  }
  const runtime = new DshRuntime({
    agents: registry,
    sessionQuery: fakeQuery(),
    workspaceFiles,
    cwd: '/tmp/project',
  })
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
  })
  const settle = async (): Promise<void> => {
    for (let step = 0; step < 4; step += 1) await tick()
  }
  const screen = (): string => stripTerminalSequences(tui.getScreenLines().join('\n'))

  await app.start()
  await startLive(terminal, registry)

  terminal.input('@')
  await new Promise((resolve) => setTimeout(resolve, 50))
  await settle()
  tui.renderNow(true)
  assert.match(screen(), new RegExp(longName.replaceAll('.', '\\.'), 'u'))

  await app.quit(0)
})

test('Ctrl+V sanitizes clipboard control sequences before the editor and terminal render', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  const hostile = 'pasted\u001b[999;999Htext\u001b]999;evil\u0007\nsecond\u009b999;999Hline\tend\u001b_pi:c\u0007'
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboard: {
      read: async () => ({ kind: 'text', text: hostile }),
    },
  })
  try {
    await app.start()
    tui.renderNow(true)
    terminal.input('\u0016')
    for (let step = 0; step < 10; step += 1) await tick()
    tui.renderNow(true)
    const screen = stripTerminalSequences(tui.getScreenLines().join('\n'))
    assert.match(screen, /pastedtext/u)
    assert.match(screen, /secondline/u)
    assert.equal(terminal.output.includes('\u001b[999;999H'), false, 'injected CSI never reaches the terminal')
    assert.equal(terminal.output.includes('\u001b]999;evil'), false, 'injected OSC never reaches the terminal')
    assert.equal(terminal.output.includes('\u009b999;999H'), false, 'injected 8-bit CSI never reaches the terminal')
    assert.equal(terminal.output.includes('\u001b_pi:c'), false, 'forged cursor marker never reaches the terminal')

    terminal.input('\r')
    for (let step = 0; step < 10; step += 1) await tick()
    const message = registry.agent?.followups[0]
    assert.ok(message !== undefined)
    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
    assert.equal(text, 'pastedtext\nsecondline   end', 'logical newline survives and control sequences are gone')
  } finally {
    await app.quit(0)
  }
})

test('two TuiApp instances each report status and resume-history failures once', async () => {
  const writes: string[] = []
  const originalWrite = process.stderr.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    writes.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    return true
  }) as typeof process.stderr.write
  const apps: App[] = []
  try {
    for (let index = 0; index < 2; index += 1) {
      resetFixtureSeq()
      const terminal = new FakeTerminal()
      const tui = new TuiAltScreen(terminal, false, undefined, { mouse: false })
      const registry = new Registry()
      const runtime = new DshRuntime({
        agents: registry,
        sessionQuery: fakeQuery(),
        cwd: '/tmp/project',
        defaults: {
          resumeHistory: () => [],
          setResumeHistory: () => {
            throw new Error('history read-only')
          },
          settings: () => undefined,
          permission: () => undefined,
          preset: () => undefined,
        } as never,
        agentDefaultModel: {
          currentSelection: () => {
            throw new Error('model service broken')
          },
          saveSelection: async () => {},
        },
      })
      const app = new App({
        tui,
        terminal,
        runtime,
        i18n: new I18n(en),
        theme: createTheme('256color'),
        onExit: () => {},
      })
      apps.push(app)
      await app.start()
      tui.renderNow(true)
      await tick()
      await app.quit(0)
      apps.pop()
    }
  } finally {
    process.stderr.write = originalWrite
    for (const app of apps) await app.dispose()
  }
  const statusReports = writes.filter((line) => line.includes('status field unavailable'))
  const resumeReports = writes.filter((line) => line.includes('resume history not saved'))
  assert.equal(statusReports.length, 2)
  assert.equal(resumeReports.length, 2)
})
