import assert from 'node:assert/strict'
import test from 'node:test'
import type { ProgramStatus } from '@earendil-works/pi-tui'
import { TerminalFocusTracker } from '../src/dsh/focus-tracker.js'
import { FakeTerminal } from './fake-terminal.js'

const FOCUS_IN = '\u001b[I'
const FOCUS_OUT = '\u001b[O'

class RecordingTerminal extends FakeTerminal {
  readonly calls: string[] = []
  restored: [string, string] | undefined

  write(data: string): void {
    this.calls.push(`write:${data}`)
    super.write(data)
  }

  moveBy(lines: number): void {
    this.calls.push(`moveBy:${lines}`)
  }

  hideCursor(): void {
    this.calls.push('hideCursor')
  }

  showCursor(): void {
    this.calls.push('showCursor')
  }

  clearLine(): void {
    this.calls.push('clearLine')
  }

  clearFromCursor(): void {
    this.calls.push('clearFromCursor')
  }

  clearScreen(): void {
    this.calls.push('clearScreen')
  }

  setTitle(title: string): void {
    this.calls.push(`setTitle:${title}`)
    super.setTitle(title)
  }

  setProgress(active: boolean): void {
    this.calls.push(`setProgress:${active}`)
    super.setProgress(active)
  }

  setProgramStatus(status: ProgramStatus): void {
    this.calls.push(`setProgramStatus:${status.state}`)
    super.setProgramStatus(status)
  }

  override async drainInput(maxMs?: number, idleMs?: number): Promise<void> {
    this.calls.push(`drainInput:${maxMs ?? '-'}:${idleMs ?? '-'}`)
    await super.drainInput(maxMs, idleMs)
  }

  restoreOnExit(before: string, after: string): void {
    this.restored = [before, after]
  }
}

test('starts focused but unknown', () => {
  const tracker = new TerminalFocusTracker(new FakeTerminal())
  assert.equal(tracker.terminalFocused, true)
  assert.equal(tracker.focusKnown, false)
})

test('focus reports flip the state and mark it known', () => {
  const terminal = new FakeTerminal()
  const tracker = new TerminalFocusTracker(terminal)
  tracker.start(() => {}, () => {})

  terminal.input(FOCUS_OUT)
  assert.equal(tracker.terminalFocused, false)
  assert.equal(tracker.focusKnown, true)

  terminal.input(FOCUS_IN)
  assert.equal(tracker.terminalFocused, true)
  assert.equal(tracker.focusKnown, true)
})

test('one chunk uses its last focus report', () => {
  const terminal = new FakeTerminal()
  const tracker = new TerminalFocusTracker(terminal)
  tracker.start(() => {}, () => {})

  terminal.input(`abc${FOCUS_IN}def${FOCUS_OUT}`)
  assert.equal(tracker.terminalFocused, false, 'focus-out wins after focus-in')

  terminal.input(`abc${FOCUS_OUT}def${FOCUS_IN}`)
  assert.equal(tracker.terminalFocused, true, 'focus-in wins after focus-out')

  terminal.input('plain input')
  assert.equal(tracker.terminalFocused, true, 'no report leaves the state alone')
})

test('a focus sequence inside bracketed paste is not a report', () => {
  const terminal = new FakeTerminal()
  const tracker = new TerminalFocusTracker(terminal)
  tracker.start(() => {}, () => {})

  terminal.input(`\u001b[200~pasted ${FOCUS_OUT} text${FOCUS_IN}\u001b[201~`)
  assert.equal(tracker.terminalFocused, true, 'the paste content is not a focus-out')
  assert.equal(tracker.focusKnown, false, 'the paste content is not a focus report')

  terminal.input(FOCUS_OUT)
  assert.equal(tracker.terminalFocused, false)
  assert.equal(tracker.focusKnown, true)
})

test('forwards every chunk byte-for-byte and passes resize through', () => {
  const terminal = new FakeTerminal()
  const tracker = new TerminalFocusTracker(terminal)
  const input: string[] = []
  let resizes = 0
  tracker.start((data) => input.push(data), () => {
    resizes += 1
  })

  const chunk = `\u001b[1;1R${FOCUS_IN}\u001b[200~paste${FOCUS_OUT}\u001b[201~`
  terminal.input(chunk)
  assert.deepEqual(input, [chunk])

  terminal.resize(120, 40)
  assert.equal(resizes, 1)
})

test('onFocusIn fires only on an unknown-or-unfocused to focused transition', () => {
  const terminal = new FakeTerminal()
  let calls = 0
  const tracker = new TerminalFocusTracker(terminal, {
    onFocusIn: () => {
      calls += 1
    },
  })
  tracker.start(() => {}, () => {})

  assert.equal(calls, 0)

  terminal.input(FOCUS_OUT)
  assert.equal(calls, 0, 'focus-out is not a focus-in')

  terminal.input(FOCUS_IN)
  assert.equal(calls, 1, 'first focus-in while unknown reports')

  terminal.input(FOCUS_IN)
  terminal.input(`${FOCUS_IN}text${FOCUS_IN}`)
  assert.equal(calls, 1, 'repeated focus-in does not report again')

  terminal.input(FOCUS_OUT)
  terminal.input(FOCUS_IN)
  assert.equal(calls, 2, 'returning from focus-out reports again')
})

test('a throwing onFocusIn does not break input forwarding', () => {
  const terminal = new FakeTerminal()
  const tracker = new TerminalFocusTracker(terminal, {
    onFocusIn: () => {
      throw new Error('window bookkeeping failed')
    },
  })
  const input: string[] = []
  tracker.start((data) => input.push(data), () => {})

  terminal.input(`${FOCUS_IN}after`)
  assert.deepEqual(input, [`${FOCUS_IN}after`])
  assert.equal(tracker.focusKnown, true)
})

test('delegates the whole Terminal interface', async () => {
  const terminal = new RecordingTerminal()
  const tracker = new TerminalFocusTracker(terminal)

  terminal.columns = 101
  terminal.rows = 42
  assert.equal(tracker.columns, 101)
  assert.equal(tracker.rows, 42)
  assert.equal(tracker.kittyProtocolActive, false)
  const kitty = new FakeTerminal()
  Object.defineProperty(kitty, 'kittyProtocolActive', { value: true })
  assert.equal(new TerminalFocusTracker(kitty).kittyProtocolActive, true)

  tracker.write('hello')
  tracker.moveBy(3)
  tracker.hideCursor()
  tracker.showCursor()
  tracker.clearLine()
  tracker.clearFromCursor()
  tracker.clearScreen()
  tracker.setTitle('session')
  tracker.setProgress(true)
  tracker.setProgramStatus({ state: 'working', app: 'dsh-jing-tui' })
  await tracker.drainInput(250, 25)
  tracker.stop()

  assert.deepEqual(terminal.calls, [
    'write:hello',
    'moveBy:3',
    'hideCursor',
    'showCursor',
    'clearLine',
    'clearFromCursor',
    'clearScreen',
    'setTitle:session',
    'setProgress:true',
    'setProgramStatus:working',
    'drainInput:250:25',
  ])
  assert.equal(terminal.output, 'hello')
  assert.equal(terminal.title, 'session')
  assert.equal(terminal.progress, true)
  assert.equal(terminal.programStatus?.state, 'working')
  assert.equal(terminal.stopped, true)
})

test('restoreOnExit delegates when present and is a no-op when absent', () => {
  const missing = new FakeTerminal()
  assert.equal('restoreOnExit' in missing, false)
  const missingTracker = new TerminalFocusTracker(missing)
  assert.doesNotThrow(() => missingTracker.restoreOnExit('\u001b[?1049l', '\u001b[?25h'))

  const terminal = new RecordingTerminal()
  new TerminalFocusTracker(terminal).restoreOnExit('before', 'after')
  assert.deepEqual(terminal.restored, ['before', 'after'])
})
