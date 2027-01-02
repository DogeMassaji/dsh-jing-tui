import assert from 'node:assert/strict'
import test from 'node:test'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { stripTerminalSequences, TuiAltScreen } from '@earendil-works/pi-tui'
import { type AgentRegistryLike, DshRuntime } from '../src/adapters/dsh/session-host.js'
import { en } from '../src/i18n/en.js'
import { I18n } from '../src/i18n/index.js'
import { App } from '../src/app/tui-app.js'
import type { ClipboardTextWriter } from '../src/ui/clipboard-text.js'
import { createTheme } from '../src/ui/theme.js'
import { FakeAgent } from './fake-dsh.js'
import { FakeScheduler } from './fake-scheduler.js'
import { FakeTerminal } from './fake-terminal.js'
import {
  assistantMessage,
  presented,
  resetFixtureSeq,
  todoWrite,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

class Registry implements AgentRegistryLike {
  agent: FakeAgent | undefined

  async create(options?: { sessionId?: unknown; meta?: { cwd?: string } }, id = 'session-test'): Promise<AgentHandle> {
    const sessionId = options?.sessionId === undefined ? id : String(options.sessionId)
    const agent = new FakeAgent(sessionId)
    this.agent = agent
    return { agent: agent.asAgent(), dispose: async () => {} }
  }

  async resume(options?: { resumeSessionId?: string }): Promise<AgentHandle> {
    return this.create(undefined, options?.resumeSessionId)
  }

  get(id?: unknown): Agent | undefined {
    if (this.agent === undefined) return undefined
    if (id !== undefined && String(this.agent.id) !== String(id)) return undefined
    return this.agent.asAgent()
  }
}

function fakeQuery(): SessionQueryEngine {
  return {
    observeSession: async (id: string) => ({
      source: 'live',
      header: { id },
      inheritedEventCount: 0,
      events: [],
      cursor: -1,
      retain() {
        return this
      },
      [Symbol.dispose]: () => {},
    }),
    readSession: async () => {
      throw new Error('the adapter must not read the log')
    },
    listSessions: async () => [],
    readTitleSnapshots: async () => [],
  } as unknown as SessionQueryEngine
}

function screen(tui: TuiAltScreen): string[] {
  return tui.getScreenLines().map(stripTerminalSequences)
}

function clickCell(terminal: FakeTerminal, column: number, row: number): void {
  terminal.input(`\u001b[<0;${column + 1};${row + 1}M`)
  terminal.input(`\u001b[<0;${column + 1};${row + 1}m`)
}

function moveCell(terminal: FakeTerminal, column: number, row: number): void {
  terminal.input(`\u001b[<35;${column + 1};${row + 1}M`)
}

function editorFocused(app: App): boolean {
  return (app as unknown as { editor: { editor: { focused: boolean } } }).editor.editor.focused
}

function findCell(lines: readonly string[], needle: string, offset = 0): { row: number; column: number } {
  const row = lines.findIndex((line) => line.includes(needle))
  assert.ok(row >= 0, `missing ${needle}`)
  const column = (lines[row] ?? '').indexOf(needle)
  assert.ok(column >= 0, `missing ${needle}`)
  return { row, column: column + offset }
}

test('clicking You and Assistant copy buttons writes pure text and flashes feedback without session writes', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  const writes: string[] = []
  let result: boolean | string = true
  const clipboardText: ClipboardTextWriter = {
    write: async (text) => {
      writes.push(text)
      return result
    },
  }
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboardText,
    copyHoverKeepMs: 20,
  })
  try {
    await app.start()
    const agent = registry.agent
    assert.ok(agent !== undefined)
    agent.emitSession(userMessage('copy me'))
    agent.emitSession(turnStart(1_000))
    agent.emitSession(assistantMessage('answer text'))
    agent.emitSession(turnEnd('completed', 2_000))
    tui.renderNow(true)
    const logBefore = agent.log.length
    const followupsBefore = agent.followups.length

    let lines = screen(tui)
    assert.doesNotMatch(lines.join('\n'), /\[copy\]/u, 'hover mode hides copy until the pointer enters the text')

    const userBody = findCell(lines, 'copy me', 2)
    moveCell(terminal, userBody.column, userBody.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    let withHover = screen(tui)
    assert.match(withHover.join('\n'), /You\s+.*?\[copy\]/u)
    assert.doesNotMatch(withHover.join('\n'), /Assistant\b[^\n]*\[copy\]/u)
    // Moving within the same text area must not hide the icon.
    const sameBody = findCell(withHover, 'copy me', 3)
    moveCell(terminal, sameBody.column, sameBody.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.match(screen(tui).join('\n'), /You\s+.*?\[copy\]/u, 'moving inside the same block keeps the icon')
    const userButton = findCell(withHover, '[copy]')
    clickCell(terminal, userButton.column, userButton.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.deepEqual(writes, ['copy me'])
    assert.match(screen(tui).join('\n'), /Copied/u)

    lines = screen(tui)
    const assistantBody = findCell(lines, 'answer text', 2)
    moveCell(terminal, assistantBody.column, assistantBody.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    withHover = screen(tui)
    assert.match(withHover.join('\n'), /Assistant\s+.*?\[copy\]/u)
    assert.doesNotMatch(withHover.join('\n'), /You\s+.*?\[copy\]/u)
    const assistantRow = withHover.findIndex((line) => line.includes('Assistant') && line.includes('[copy]'))
    assert.ok(assistantRow >= 0)
    const assistantColumn = (withHover[assistantRow] ?? '').indexOf('[copy]')
    clickCell(terminal, assistantColumn, assistantRow)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.deepEqual(writes, ['copy me', 'answer text'])

    result = 'clipboard unavailable'
    lines = screen(tui)
    const userAgain = findCell(lines, 'copy me', 2)
    moveCell(terminal, userAgain.column, userAgain.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    withHover = screen(tui)
    const again = findCell(withHover, '[copy]')
    clickCell(terminal, again.column, again.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.equal(writes.length, 3)
    assert.match(screen(tui).join('\n'), /Copy failed/u)

    moveCell(terminal, 1, screen(tui).length - 1)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.match(screen(tui).join('\n'), /\[copy\]/u, 'leaving keeps the icon during the linger window')
    await new Promise((resolve) => setTimeout(resolve, 40))
    tui.renderNow(true)
    assert.doesNotMatch(screen(tui).join('\n'), /\[copy\]/u, 'leaving the transcript clears the hovered icon')
    assert.equal(agent.log.length, logBefore, 'copying never writes transcript events')
    assert.equal(agent.followups.length, followupsBefore, 'clicking copy never submits the editor')
  } finally {
    await app.quit(0)
  }
})

test('real mouse clicks toggle step summaries and tool titles in the alt-screen layout', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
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
    const agent = registry.agent
    assert.ok(agent !== undefined)
    agent.emitSession(userMessage('run a tool'))
    agent.emitSession(turnStart(1_000))
    agent.emitSession(toolCall('call-mouse', 'bash', '{"command":"echo click"}'))
    agent.emitSession(toolResult('call-mouse', 'tool output'))
    agent.emitSession(assistantMessage('done'))
    agent.emitSession(turnEnd('completed', 2_000))
    tui.renderNow(true)
    assert.match(screen(tui).join('\n'), /Show steps \(1\)/u)
    assert.doesNotMatch(screen(tui).join('\n'), /tool output/u)

    const summary = findCell(screen(tui), 'Show steps (1)', 2)
    clickCell(terminal, summary.column, summary.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.match(screen(tui).join('\n'), /Hide steps \(1\)/u)
    assert.match(screen(tui).join('\n'), /bash command="echo click"/u)
    assert.doesNotMatch(screen(tui).join('\n'), /tool output/u)

    const toolTitle = findCell(screen(tui), 'bash command="echo click"', 2)
    clickCell(terminal, toolTitle.column, toolTitle.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.match(screen(tui).join('\n'), /tool output/u)
  } finally {
    await app.quit(0)
  }
})

test('clicking a presented file row copies its full path with flash feedback and no session writes', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  const writes: string[] = []
  let result: boolean | string = true
  const clipboardText: ClipboardTextWriter = {
    write: async (text) => {
      writes.push(text)
      return result
    },
  }
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboardText,
    home: '/home/me',
  })
  try {
    await app.start()
    const agent = registry.agent
    assert.ok(agent !== undefined)
    agent.emitSession(userMessage('ship the report'))
    agent.emitSession(turnStart(1_000))
    agent.emitSession(toolCall('call-report', 'bash', '{"command":"echo report"}'))
    agent.emitSession(toolResult('call-report', 'report output'))
    agent.emitSession(assistantMessage('ready'))
    agent.emitSession(
      presented(1, 'call-present', [
        { path: '/home/me/out/report.md', description: 'Final report' },
        { path: '/tmp/plain.txt' },
      ]),
    )
    agent.emitSession(
      todoWrite([
        { content: 'done task', status: 'completed' },
        { content: 'next task', status: 'in_progress' },
      ]),
    )
    agent.emitSession(turnEnd('completed', 2_000))
    tui.renderNow(true)
    const logBefore = agent.log.length
    const followupsBefore = agent.followups.length
    assert.equal(editorFocused(app), true)

    let lines = screen(tui)
    const text = lines.join('\n')
    assert.match(text, /Presented files \(2\)/u)
    assert.doesNotMatch(text, /click(?: below)? to copy/u, 'hover mode hides the Presented hint initially')
    assert.match(text, /report\.md · ~\/out\/report\.md — Final report/u)
    assert.match(text, /plain\.txt · \/tmp\/plain\.txt/u)
    assert.match(text, /Todo · 1\/2 done/u)
    assert.match(text, /✓ done task/u)

    const fileForHover = findCell(lines, 'report.md', 2)
    moveCell(terminal, fileForHover.column, fileForHover.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    lines = screen(tui)
    assert.match(lines.join('\n'), /Presented files \(2\) \[click below to copy\]/u)

    const first = findCell(lines, 'report.md', 2)
    clickCell(terminal, first.column, first.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.deepEqual(writes, ['/home/me/out/report.md'])
    assert.match(screen(tui).join('\n'), /Copied/u)
    assert.equal(editorFocused(app), true, 'copying keeps focus in the editor')
    assert.equal(agent.log.length, logBefore, 'copying writes no events')
    assert.equal(agent.followups.length, followupsBefore, 'copying submits nothing')

    result = 'clipboard unavailable'
    lines = screen(tui)
    const secondForHover = findCell(lines, 'plain.txt', 2)
    moveCell(terminal, secondForHover.column, secondForHover.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    lines = screen(tui)
    assert.match(lines.join('\n'), /Presented files \(2\) \[click below to copy\]/u)
    const second = findCell(lines, 'plain.txt', 2)
    clickCell(terminal, second.column, second.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.deepEqual(writes, ['/home/me/out/report.md', '/tmp/plain.txt'])
    assert.match(screen(tui).join('\n'), /Copy failed/u)
    assert.equal(editorFocused(app), true)
    assert.equal(agent.log.length, logBefore)
    assert.equal(agent.followups.length, followupsBefore)
  } finally {
    await app.quit(0)
  }
})

test('switching sessions clears the temporary todo fold state', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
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
    const first = registry.agent
    assert.ok(first !== undefined)
    first.emitSession(userMessage('first session'))
    first.emitSession(turnStart(1_000))
    first.emitSession(todoWrite([{ content: 'fold me', status: 'pending' }]))
    tui.renderNow(true)
    const lines = screen(tui)
    assert.match(lines.join('\n'), /▾ Todo · 0\/1 done/u)
    const header = findCell(lines, 'Todo · 0/1 done')
    clickCell(terminal, header.column, header.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.match(screen(tui).join('\n'), /▸ Todo · 0\/1 done/u)
    assert.doesNotMatch(screen(tui).join('\n'), /fold me/u)

    terminal.input('/new')
    terminal.input('\r')
    for (let step = 0; step < 8; step += 1) await tick()
    tui.renderNow(true)
    const second = registry.agent
    assert.ok(second !== undefined && second !== first, 'a new session was created')
    second.emitSession(userMessage('second session'))
    second.emitSession(turnStart(1_100))
    second.emitSession(todoWrite([{ content: 'fresh task', status: 'pending' }]))
    tui.renderNow(true)
    const text = screen(tui).join('\n')
    assert.match(text, /▾ Todo · 0\/1 done/u)
    assert.match(text, /fresh task/u)
  } finally {
    await app.quit(0)
  }
})

test('copy feedback is a centered overlay above the jump badge with one blank row', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  terminal.columns = 80
  terminal.rows = 24
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  const scheduler = new FakeScheduler(10_000)
  const clipboardText: ClipboardTextWriter = { write: async () => true }
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color', false),
    onExit: () => {},
    clipboardText,
    copyButtonMode: 'always',
    scheduler,
    startupHintMs: 0,
  })
  try {
    await app.start()
    scheduler.advance(1)
    const agent = registry.agent
    assert.ok(agent !== undefined)
    for (let index = 1; index <= 30; index += 1) {
      agent.emitSession(userMessage(`question ${index}`))
      agent.emitSession(turnStart(1_000 * index))
      agent.emitSession(assistantMessage(`answer ${index}`))
      agent.emitSession(turnEnd('completed', 1_000 * index + 500))
    }
    tui.renderNow(true)

    // While following the end, copy feedback sits on the transcript bottom row.
    let lines = screen(tui)
    const labelRow = lines.findIndex((line) => line.includes('ctrl+c clear · ctrl+d quit'))
    const copyCell = findCell(lines, '[copy]')
    clickCell(terminal, copyCell.column, copyCell.row)
    for (let step = 0; step < 6; step += 1) await tick()
    tui.renderNow(true)
    lines = screen(tui)
    const copiedRow = lines.findIndex((line) => line.includes('Copied'))
    assert.ok(copiedRow >= 0)
    assert.equal(copiedRow, labelRow - 1, 'copy badge sits on the transcript bottom row when the jump badge is hidden')
    const copiedLine = lines[copiedRow] ?? ''
    assert.equal(copiedLine.indexOf('Copied'), Math.floor((80 - 8) / 2) + 1, 'copy badge is centered')
    assert.ok(copiedLine.includes('Copied'), 'copy feedback replaces the top-right flash')

    // Scrolled away: jump badge sits at the transcript bottom row, copy two rows above.
    app.scrollTranscriptTo(0)
    tui.renderNow(true)
    lines = screen(tui)
    const jumpRow = lines.findIndex((line) => line.includes('Jump to latest'))
    assert.ok(jumpRow >= 0)
    assert.match(lines[jumpRow] ?? '', /↓ Jump to latest · ctrl\+end/u)
    assert.equal(lines[jumpRow]?.indexOf('↓'), Math.floor((80 - 29) / 2) + 1, 'jump badge is centered')

    // Re-trigger the copy feedback while the jump badge is visible.
    tui.flash('Copied!', 5_000)
    for (let step = 0; step < 3; step += 1) await tick()
    tui.renderNow(true)
    lines = screen(tui)
    const scrolledCopyRow = lines.findIndex((line) => line.includes('Copied') && !line.includes('Jump'))
    assert.equal(scrolledCopyRow, jumpRow - 2, 'copy badge sits two rows above the jump badge')
    assert.doesNotMatch(lines[jumpRow - 1] ?? '', /Copied|Jump to latest/u, 'one untouched row separates them')
    assert.equal(lines[scrolledCopyRow]?.indexOf('Copied'), Math.floor((80 - 8) / 2) + 1)
    assert.doesNotMatch(lines.join('\n'), /Copied!/u, 'selection-copy text uses the localized Copied label')

    // The overlay expires after its duration without touching the transcript.
    scheduler.advance(5_000)
    tui.renderNow(true)
    assert.doesNotMatch(screen(tui).join('\n'), /Copied/u)
  } finally {
    await app.quit(0)
  }
})

test('clicking an assistant code block copies its code with Copied feedback and no session writes', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  const writes: string[] = []
  const clipboardText: ClipboardTextWriter = {
    write: async (text) => {
      writes.push(text)
      return true
    },
  }
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboardText,
  })
  try {
    await app.start()
    const agent = registry.agent
    assert.ok(agent !== undefined)
    agent.emitSession(userMessage('show code'))
    agent.emitSession(turnStart(1_000))
    agent.emitSession(assistantMessage('```ts\nconst answer = 42\n```'))
    agent.emitSession(turnEnd('completed', 2_000))
    tui.renderNow(true)
    const logBefore = agent.log.length
    const followupsBefore = agent.followups.length
    assert.equal(editorFocused(app), true)

    const lines = screen(tui)
    assert.doesNotMatch(lines.join('\n'), /click(?: below)? to copy/u, 'hover mode hides the code hint initially')
    const code = findCell(lines, 'const answer = 42', 2)
    moveCell(terminal, code.column, code.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    const hovered = screen(tui)
    assert.match(hovered.join('\n'), /```ts \[click below to copy\]/u)
    const hoveredCode = findCell(hovered, 'const answer = 42', 2)
    clickCell(terminal, hoveredCode.column, hoveredCode.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.deepEqual(writes, ['const answer = 42'])
    assert.match(screen(tui).join('\n'), /Copied/u)
    assert.equal(editorFocused(app), true, 'copying keeps focus in the editor')
    assert.equal(agent.log.length, logBefore, 'copying writes no events')
    assert.equal(agent.followups.length, followupsBefore, 'copying submits nothing')
  } finally {
    await app.quit(0)
  }
})

test('code block copy failures show Copy failed for false results and thrown errors', async () => {
  for (const failure of ['false', 'throw'] as const) {
    resetFixtureSeq()
    const terminal = new FakeTerminal()
    const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
    const registry = new Registry()
    const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
    const writes: string[] = []
    const clipboardText: ClipboardTextWriter = {
      write: async (text) => {
        writes.push(text)
        if (failure === 'throw') throw new Error('clipboard exploded')
        return false
      },
    }
    const app = new App({
      tui,
      terminal,
      runtime,
      i18n: new I18n(en),
      theme: createTheme('256color'),
      onExit: () => {},
      clipboardText,
    })
    try {
      await app.start()
      const agent = registry.agent
      assert.ok(agent !== undefined)
      agent.emitSession(userMessage('show code'))
      agent.emitSession(turnStart(1_000))
      agent.emitSession(assistantMessage('```ts\nconst answer = 42\n```'))
      agent.emitSession(turnEnd('completed', 2_000))
      tui.renderNow(true)
      const logBefore = agent.log.length
      const followupsBefore = agent.followups.length
      assert.doesNotMatch(
        screen(tui).join('\n'),
        /click(?: below)? to copy/u,
        'hover mode hides the code hint before any pointer movement',
      )
      const code = findCell(screen(tui), 'const answer = 42', 2)
      clickCell(terminal, code.column, code.row)
      for (let step = 0; step < 4; step += 1) await tick()
      tui.renderNow(true)
      assert.deepEqual(writes, ['const answer = 42'])
      assert.match(screen(tui).join('\n'), /Copy failed/u)
      assert.equal(editorFocused(app), true, `copying keeps focus after ${failure}`)
      assert.equal(agent.log.length, logBefore, `copying writes no events after ${failure}`)
      assert.equal(agent.followups.length, followupsBefore, `copying submits nothing after ${failure}`)
    } finally {
      await app.quit(0)
    }
  }
})

test('clicking an empty code block neither writes the clipboard nor flashes feedback', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true })
  const registry = new Registry()
  const runtime = new DshRuntime({ agents: registry, sessionQuery: fakeQuery(), cwd: '/tmp' })
  const writes: string[] = []
  const clipboardText: ClipboardTextWriter = {
    write: async (text) => {
      writes.push(text)
      return true
    },
  }
  const app = new App({
    tui,
    terminal,
    runtime,
    i18n: new I18n(en),
    theme: createTheme('256color'),
    onExit: () => {},
    clipboardText,
  })
  try {
    await app.start()
    const agent = registry.agent
    assert.ok(agent !== undefined)
    agent.emitSession(userMessage('empty block'))
    agent.emitSession(turnStart(1_000))
    agent.emitSession(assistantMessage('```\n```'))
    agent.emitSession(turnEnd('completed', 2_000))
    tui.renderNow(true)
    const lines = screen(tui)
    assert.doesNotMatch(
      lines.join('\n'),
      /click(?: below)? to copy/u,
      'hover mode hides the empty block hint initially',
    )
    const start = findCell(lines, '```')
    moveCell(terminal, start.column, start.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    const hovered = screen(tui)
    assert.match(hovered.join('\n'), /``` \[click below to copy\]/u)
    const hoveredStart = findCell(hovered, '```')
    clickCell(terminal, hoveredStart.column, hoveredStart.row)
    for (let step = 0; step < 4; step += 1) await tick()
    tui.renderNow(true)
    assert.deepEqual(writes, [])
    assert.doesNotMatch(screen(tui).join('\n'), /Copied|Copy failed/u)
    assert.equal(editorFocused(app), true, 'clicking an empty code block keeps focus in the editor')
  } finally {
    await app.quit(0)
  }
})
