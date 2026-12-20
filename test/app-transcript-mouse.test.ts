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
import { FakeTerminal } from './fake-terminal.js'
import {
  assistantMessage,
  resetFixtureSeq,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from './fixtures/events.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

class Registry implements AgentRegistryLike {
  agent: FakeAgent | undefined

  async create(_options?: { meta?: { cwd?: string } }, id = 'session-test'): Promise<AgentHandle> {
    const agent = new FakeAgent(id)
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
