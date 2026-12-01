import assert from 'node:assert/strict'
import test from 'node:test'
import type { CommandDescriptor, CommandExecution, CommandRuntime } from '@deepseek-ai/dsh-commands'
import { stripTerminalSequences, type TUI } from '@earendil-works/pi-tui'
import { CommandController, parseSlashCommand, type CommandHost } from '../src/dsh/commands.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { SlashCommandProvider } from '../src/ui/autocomplete.js'
import { EditorPane } from '../src/ui/editor-pane.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'

const i18n = new I18n(en)
const theme = createTheme('256color')

function createHost(): CommandHost & { calls: string[]; notices: Array<{ key: string; level: string }>; outputs: string[] } {
  const calls: string[] = []
  const notices: Array<{ key: string; level: string }> = []
  const outputs: string[] = []
  return {
    calls,
    notices,
    outputs,
    newSession: async () => { calls.push('new') },
    resumeSession: async () => { calls.push('resume') },
    chooseModel: async () => { calls.push('model') },
    renameSession: async (title) => { calls.push(`rename:${title}`) },
    quit: () => { calls.push('quit') },
    notice: (level, messageKey) => { notices.push({ key: messageKey, level }) },
    output: (text) => { outputs.push(text) },
  }
}

test('parses slash commands without normalizing trailing input', () => {
  assert.deepEqual(parseSlashCommand('/compact keep context'), { name: 'compact', rawInput: 'keep context' })
  assert.deepEqual(parseSlashCommand(' /HELP '), { name: 'help', rawInput: '' })
  assert.equal(parseSlashCommand('hello'), undefined)
})

test('dispatches local commands and lists remote descriptors', async () => {
  const host = createHost()
  const agent = new FakeAgent()
  const remote: CommandDescriptor[] = [{ name: 'compact', description: 'remote compact' }, { name: 'goal', description: 'goal' }]
  const runtime = {
    list: () => remote,
    execute: async () => undefined,
  } as unknown as CommandRuntime
  const controller = new CommandController({ agent: agent.asAgent(), commands: runtime, i18n, host })

  assert.equal(await controller.execute('/new', new AbortController().signal), true)
  assert.equal(await controller.execute('/resume', new AbortController().signal), true)
  assert.equal(await controller.execute('/model', new AbortController().signal), true)
  assert.equal(await controller.execute('/rename New title', new AbortController().signal), true)
  assert.equal(await controller.execute('/help', new AbortController().signal), true)
  assert.equal(await controller.execute('/quit', new AbortController().signal), true)
  assert.deepEqual(host.calls, ['new', 'resume', 'model', 'rename:New title', 'quit'])
  assert.equal(host.notices.some((notice) => notice.key === 'command.help.body'), true)
  assert.deepEqual(controller.list().map((item) => item.name), ['new', 'resume', 'model', 'rename', 'compact', 'help', 'quit', 'goal'])
})

test('delegates remote commands and reports failures/unknown commands', async () => {
  const host = createHost()
  const agent = new FakeAgent()
  const executed: string[] = []
  const runtime = {
    list: () => [{ name: 'compact', description: 'compact' }],
    execute: async (_agent: unknown, line: string): Promise<CommandExecution> => {
      executed.push(line)
      return {
        commandId: 'c1' as never,
        result: line.includes('fail') ? { kind: 'error', text: 'nope' } : { kind: 'success', text: 'done' },
      }
    },
  } as unknown as CommandRuntime
  const controller = new CommandController({ agent: agent.asAgent(), commands: runtime, i18n, host })

  await controller.execute('/compact', new AbortController().signal)
  assert.deepEqual(executed, ['/compact'])
  assert.deepEqual(host.outputs, ['done'])

  await controller.execute('/missing', new AbortController().signal)
  assert.equal(host.notices.some((notice) => notice.key === 'command.unknown'), true)
})

test('slash provider only suggests commands', async () => {
  const provider = new SlashCommandProvider(() => [
    { name: 'resume', description: 'Resume' },
    { name: 'new', description: 'New' },
  ])
  const suggestions = await provider.getSuggestions(['/re'], 0, 3, { signal: new AbortController().signal })
  assert.deepEqual(suggestions?.items.map((item) => item.label), ['/resume'])
  const applied = provider.applyCompletion(['/re'], 0, 3, { value: 'resume', label: '/resume' }, '/re')
  assert.deepEqual(applied.lines, ['/resume '])
  assert.equal(await provider.getSuggestions(['hello'], 0, 5, { signal: new AbortController().signal }), null)
  assert.equal(await provider.getSuggestions(['/resume now'], 0, 9, { signal: new AbortController().signal }), null)
})

test('editor uses Enter to submit, Ctrl+J to newline, and history navigation', async () => {
  const tui = {
    requestRender: () => {},
    terminal: { columns: 80, rows: 24 },
    setFocus: () => {},
  } as unknown as TUI
  const submitted: string[] = []
  const pane = new EditorPane({
    tui,
    i18n,
    theme,
    commands: () => [{ name: 'help', description: 'Help' }],
    onSubmit: async (text) => { submitted.push(text) },
  })

  pane.setText('first')
  await pane.submit('first')
  assert.deepEqual(submitted, ['first'])
  assert.equal(pane.text, '')

  pane.setText('second')
  pane.editor.handleInput('\r')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(submitted, ['first', 'second'])

  pane.setText('line')
  pane.editor.handleInput('\n')
  assert.match(pane.text, /line\n/)

  pane.setText('')
  pane.editor.handleInput('\x1b[A')
  assert.equal(pane.text, 'second')
})

test('failed submit restores the text and reports instead of rejecting', async () => {
  const tui = {
    requestRender: () => {},
    terminal: { columns: 80, rows: 24 },
    setFocus: () => {},
  } as unknown as TUI
  const errors: unknown[] = []
  const pane = new EditorPane({
    tui,
    i18n,
    theme,
    commands: () => [],
    onSubmit: async () => { throw new Error('no live session') },
    onError: (error) => errors.push(error),
  })
  pane.setText('do not lose me')
  await pane.submit('do not lose me')
  assert.equal(pane.text, 'do not lose me')
  assert.equal(errors.length, 1)
})

test('an unfocused editor hides the fake cursor without hiding its text', () => {
  const tui = {
    requestRender: () => {},
    terminal: { columns: 80, rows: 24 },
    setFocus: () => {},
  } as unknown as TUI
  const pane = new EditorPane({
    tui,
    i18n,
    theme,
    commands: () => [],
    onSubmit: async () => {},
  })
  pane.setText('draft while the editor is blurred')

  pane.editor.focused = true
  const focused = pane.editor.render(40).join('\n')
  assert.match(focused, /\x1b_pi:c\x07/)
  assert.match(focused, /\x1b_pi:fc\x07/)

  // Moving focus elsewhere sets Editor.focused=false. pi-tui would keep the
  // reverse-video fake cursor visible; the pane must strip it.
  pane.editor.focused = false
  const blurred = pane.editor.render(40).join('\n')
  assert.doesNotMatch(blurred, /\x1b_pi:(?:c|fc|\/fc)\x07/)
  assert.match(stripTerminalSequences(blurred), /draft while the editor is blurred/)
})
