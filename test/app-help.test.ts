import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppHarness, assertModalHeight, tick } from './harness/app-harness.js'

test('/help opens a scrollable shortcut dialog in the dock and closes without quitting', async () => {
  let exitCode: number | undefined
  const h = createAppHarness({
    columns: 80,
    rows: 24,
    app: { startupHintMs: 0 },
    onExit: (code) => {
      exitCode = code
    },
  })
  await h.start()
  await h.live()

  h.terminal.input('/help')
  h.terminal.input('\r')
  await h.settle()
  h.render()
  const open = h.screen()
  assert.match(open, /Keyboard shortcuts/u)
  assert.match(open, /Global & editor/u)
  assert.match(open, /Send message/u)
  assert.match(open, /\(1-\d+\/\d+\)/u)
  assert.doesNotMatch(open, /Start a new session|Commands:/u)
  assertModalHeight(h.tui, 24)

  h.terminal.input('\u001b[B')
  await h.settle()
  h.render()
  assert.match(h.screen(), /\(2-\d+\/\d+\)/u)

  h.terminal.input('\u001b[6~')
  await h.settle()
  h.render()
  const paged = h.screen()
  assert.notEqual(paged, open)
  assert.match(paged, /Keyboard shortcuts/u)

  h.terminal.input('\u001b')
  await h.settle()
  h.render()
  assert.doesNotMatch(h.screen(), /Keyboard shortcuts/u)
  assert.equal(exitCode, undefined)

  // The editor owns input again after the dialog closes.
  h.terminal.input('after')
  await tick()
  assert.equal(h.app.editorText, 'after')

  // ctrl+c closes the modal instead of arming the quit shortcut.
  h.terminal.input('\u0003')
  await h.settle()
  assert.equal(h.app.editorText, '')
  h.terminal.input('/help')
  h.terminal.input('\r')
  await h.settle()
  h.render()
  assert.match(h.screen(), /Keyboard shortcuts/u)
  h.terminal.input('\u0003')
  await h.settle()
  h.render()
  assert.doesNotMatch(h.screen(), /Keyboard shortcuts/u)
  assert.equal(exitCode, undefined)
  assert.equal(h.app.editorText, '')

  await h.quit(0)
})
