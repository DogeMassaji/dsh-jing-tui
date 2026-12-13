import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  createNotifier,
  notificationText,
  NotifySendNotifier,
  NullNotifier,
  type NotificationRequest,
} from '../src/dsh/notifier.js'
import type { SpawnLike, SpawnOptionsLike, SpawnedProcess } from '../src/dsh/process-run.js'

const REQUEST: NotificationRequest = {
  sessionId: 'session-1',
  summary: 'Build finished',
  body: 'completed',
}

class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter()
  readonly kills: Array<NodeJS.Signals | number | undefined> = []

  kill(signal?: NodeJS.Signals | number): boolean {
    this.kills.push(signal)
    return true
  }

  emitOutput(data: string): void {
    this.stdout.emit('data', data)
  }

  emitClose(code: number | null): void {
    this.emit('close', code, null)
  }

  emitError(error: Error): void {
    this.emit('error', error)
  }
}

interface SpawnCall {
  readonly command: string
  readonly args: readonly string[]
  readonly options: SpawnOptionsLike
}

function fakeSpawn(): {
  spawn: SpawnLike
  calls: SpawnCall[]
  children: FakeChild[]
} {
  const calls: SpawnCall[] = []
  const children: FakeChild[] = []
  const spawn: SpawnLike = (command, args, options) => {
    calls.push({ command, args, options })
    const child = new FakeChild()
    children.push(child)
    return child as unknown as SpawnedProcess
  }
  return { spawn, calls, children }
}

test('notificationText strips newlines, controls and every ANSI sequence', () => {
  assert.equal(notificationText('  hello  '), 'hello')
  assert.equal(notificationText('first\nsecond\r\nthird'), 'first second third')
  assert.equal(notificationText('\u001b[31mred\u001b[39m'), 'red')
  assert.equal(notificationText('\u001b[1m  \u001b[0m'), '')
  assert.equal(notificationText(''), '')
  assert.equal(notificationText('a\u001b[2Jb'), 'ab')
  assert.equal(notificationText('a\u0007b'), 'a b')
  assert.equal(notificationText('a\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007b'), 'alinkb')
  assert.equal(notificationText('\u001b[?25mhi'), 'hi', 'non-SGR CSI parameters do not leak')
  assert.equal(notificationText('\u001b[1 mhi'), 'hi', 'intermediate bytes do not leak')

  const cleaned = notificationText('\u001b[31m  title \u001b[39m\n')
  assert.equal(cleaned, 'title')
  assert.doesNotMatch(cleaned, /[\u0000-\u001f\u007f-\u009f]/u)
  assert.doesNotMatch(cleaned, /\u001b/u)
})

test('notify-send receives the exact argv as data, never as a shell command', () => {
  const { spawn, calls } = fakeSpawn()
  const notifier = new NotifySendNotifier({ spawn })
  const summary = '  \u001b[1m$(touch /tmp/notify-pwned) `id`\u001b[0m  '
  const body = 'completed; rm -rf ~\n'

  notifier.notify({ sessionId: 's1', summary, body })

  assert.equal(calls.length, 1)
  const call = calls[0]!
  assert.equal(call.command, 'notify-send')
  assert.deepEqual(call.args, [
    '--app-name',
    'dsh-jing-tui',
    '--action=default=Open',
    '--wait',
    '--expire-time=0',
    '--',
    '$(touch /tmp/notify-pwned) `id`',
    'completed; rm -rf ~',
  ])
  assert.equal(call.args.length, 8, 'summary and body stay separate arguments after --')
  assert.deepEqual(call.options, {
    stdio: ['ignore', 'pipe', 'ignore'],
    shell: false,
  })
  notifier.dispose()
})

test('an option-looking title stays behind the -- terminator', () => {
  const { spawn, calls } = fakeSpawn()
  const notifier = new NotifySendNotifier({ spawn })

  notifier.notify({ sessionId: 's1', summary: '--version', body: '-u critical' })

  const args = calls[0]!.args
  assert.equal(args[args.length - 2], '--version')
  assert.equal(args[args.length - 1], '-u critical')
  assert.equal(args.indexOf('--'), args.length - 3)
  notifier.dispose()
})

test('a chatty child is capped and still yields the first action line', async () => {
  const { spawn, children } = fakeSpawn()
  const notifier = new NotifySendNotifier({ spawn })

  const handle = notifier.notify(REQUEST)
  children[0]!.emitOutput(`default\n${'x'.repeat(100_000)}`)
  children[0]!.emitOutput('ignored')
  children[0]!.emitClose(0)

  assert.equal(await handle.result, 'default')
  notifier.dispose()
})

test('the first non-empty stdout line is the action and default settles as default', async () => {
  const { spawn, children } = fakeSpawn()
  const notifier = new NotifySendNotifier({ spawn })

  const handle = notifier.notify(REQUEST)
  const child = children[0]!
  child.emitOutput('\n   \n')
  child.emitOutput('default\nignored')
  child.emitClose(0)

  assert.equal(await handle.result, 'default')
  notifier.dispose()
})

test('other actions are returned verbatim; empty output settles undefined', async () => {
  const { spawn, children } = fakeSpawn()
  const notifier = new NotifySendNotifier({ spawn })

  const first = notifier.notify(REQUEST)
  children[0]!.emitOutput('  dismiss  \n')
  children[0]!.emitClose(0)
  assert.equal(await first.result, 'dismiss')

  const second = notifier.notify(REQUEST)
  children[1]!.emitClose(0)
  assert.equal(await second.result, undefined)
  notifier.dispose()
})

test('close kills the child and settles undefined exactly once', async () => {
  const diagnostics: string[] = []
  const { spawn, children } = fakeSpawn()
  const notifier = new NotifySendNotifier({
    spawn,
    onDiagnostic: (message) => diagnostics.push(message),
  })

  const handle = notifier.notify(REQUEST)
  const child = children[0]!
  handle.close()

  assert.deepEqual(child.kills, [undefined])
  assert.equal(await handle.result, undefined)

  handle.close()
  child.emitOutput('default\n')
  child.emitClose(1)
  assert.deepEqual(child.kills, [undefined], 'close is idempotent')
  assert.equal(await handle.result, undefined, 'a late exit cannot change the result')
  assert.deepEqual(diagnostics, [], 'closing is not a failure')
  notifier.dispose()
})

test('dispose closes every live handle and stops spawning', async () => {
  const { spawn, calls, children } = fakeSpawn()
  const notifier = new NotifySendNotifier({ spawn })

  const first = notifier.notify(REQUEST)
  const second = notifier.notify({ ...REQUEST, sessionId: 'session-2' })
  assert.equal(children.length, 2)

  notifier.dispose()

  assert.deepEqual(children.map((child) => child.kills.length), [1, 1])
  assert.equal(await first.result, undefined)
  assert.equal(await second.result, undefined)

  const late = notifier.notify({ ...REQUEST, sessionId: 'session-3' })
  assert.equal(calls.length, 2, 'notify after dispose does not spawn')
  assert.equal(await late.result, undefined)
})

test('ENOENT settles silently and diagnoses only the first failure', async () => {
  const diagnostics: string[] = []
  const { spawn, children } = fakeSpawn()
  const notifier = new NotifySendNotifier({
    spawn,
    onDiagnostic: (message) => diagnostics.push(message),
  })

  const first = notifier.notify(REQUEST)
  children[0]!.emitError(Object.assign(new Error('spawn notify-send ENOENT'), { code: 'ENOENT' }))
  // Node may also emit close after a spawn error; it must not double-settle.
  children[0]!.emitClose(-2)
  assert.equal(await first.result, undefined)

  const second = notifier.notify(REQUEST)
  children[1]!.emitError(Object.assign(new Error('spawn notify-send ENOENT'), { code: 'ENOENT' }))
  assert.equal(await second.result, undefined)

  assert.equal(diagnostics.length, 1, 'only the first failure is reported')
  assert.match(diagnostics[0] ?? '', /notify-send/u)
})

test('a non-zero exit settles silently and diagnoses only once', async () => {
  const diagnostics: string[] = []
  const { spawn, children } = fakeSpawn()
  const notifier = new NotifySendNotifier({
    spawn,
    onDiagnostic: (message) => diagnostics.push(message),
  })

  const first = notifier.notify(REQUEST)
  children[0]!.emitOutput('default\n')
  children[0]!.emitClose(1)
  assert.equal(await first.result, undefined, 'a failed notification has no action')

  const second = notifier.notify(REQUEST)
  children[1]!.emitClose(2)
  assert.equal(await second.result, undefined)
  assert.equal(diagnostics.length, 1)
  assert.match(diagnostics[0] ?? '', /code 1/u)
})

test('a throwing spawn settles silently instead of escaping notify', async () => {
  const diagnostics: string[] = []
  const spawn: SpawnLike = () => {
    throw new Error('EACCES')
  }
  const notifier = new NotifySendNotifier({
    spawn,
    onDiagnostic: (message) => diagnostics.push(message),
  })

  const handle = notifier.notify(REQUEST)
  assert.equal(await handle.result, undefined)
  assert.equal(diagnostics.length, 1)
  assert.match(diagnostics[0] ?? '', /failed to start/u)
})

test('non-Linux platforms use the null notifier without spawning', async () => {
  const { spawn, calls } = fakeSpawn()
  for (const platform of ['darwin', 'win32'] as const) {
    const notifier = createNotifier({ platform, spawn })
    assert.ok(notifier instanceof NullNotifier)
    const handle = notifier.notify(REQUEST)
    assert.equal(await handle.result, undefined)
    handle.close()
    notifier.dispose()
  }
  assert.equal(calls.length, 0)
})

test('Linux creates the notify-send notifier', () => {
  const { spawn, calls } = fakeSpawn()
  const notifier = createNotifier({ platform: 'linux', spawn })
  assert.ok(notifier instanceof NotifySendNotifier)
  notifier.notify(REQUEST)
  assert.equal(calls.length, 1)
  notifier.dispose()
})

test('Ghostty uses one native OSC 777 notification instead of notify-send', async () => {
  const writes: string[] = []
  const { spawn, calls } = fakeSpawn()
  const notifier = createNotifier({
    platform: 'linux',
    env: { TERM_PROGRAM: 'ghostty' },
    write: (data) => writes.push(data),
    spawn,
  })

  const handle = notifier.notify({
    sessionId: 's1',
    summary: 'Fix; login',
    body: 'Turn\ncompleted\u001b[31m',
  })

  assert.equal(calls.length, 0, 'the native transport never spawns notify-send')
  assert.equal(writes.length, 1)
  assert.equal(writes[0], '\u001b]777;notify;Fix  login;Turn completed\u0007')
  assert.equal(await handle.result, undefined)
  notifier.dispose()
})

test('the native OSC payload stays under the terminal byte limit', () => {
  const writes: string[] = []
  const notifier = createNotifier({
    platform: 'linux',
    env: { TERM_PROGRAM: 'ghostty' },
    write: (data) => writes.push(data),
  })
  notifier.notify({ sessionId: 's1', summary: 'x'.repeat(4_000), body: 'y'.repeat(4_000) })
  const payload = writes[0] ?? ''
  assert.ok(Buffer.byteLength(payload) <= 2_048, `${Buffer.byteLength(payload)} bytes`)
  assert.match(payload, /…\u0007$/u)
  notifier.dispose()
})
