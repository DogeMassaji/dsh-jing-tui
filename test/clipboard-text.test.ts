import assert from 'node:assert/strict'
import test from 'node:test'
import { createSystemClipboardTextWriter } from '../src/ui/clipboard-text.js'
import { FakeTerminal } from './fake-terminal.js'

test('system text writer emits an OSC 52 clipboard sequence and reports success', async () => {
  const terminal = new FakeTerminal()
  const writer = createSystemClipboardTextWriter(terminal)
  assert.equal(await writer.write('hello\n世界'), true)
  const encoded = Buffer.from('hello\n世界', 'utf8').toString('base64')
  assert.equal(terminal.output, `\u001b]52;c;${encoded}\u0007`)
})

test('system text writer rejects empty writes and surfaces terminal failures', async () => {
  const terminal = new FakeTerminal()
  const writer = createSystemClipboardTextWriter(terminal)
  assert.equal(await writer.write(''), false)
  terminal.write = () => {
    throw new Error('terminal is gone')
  }
  assert.equal(await writer.write('payload'), 'terminal is gone')
})
