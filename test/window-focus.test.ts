import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { SpawnLike, SpawnedProcess } from '../src/dsh/process-run.js'
import { createWindowFocus, NullWindowFocus } from '../src/dsh/window-focus.js'

class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter()
  kills = 0

  kill(): boolean {
    this.kills += 1
    return true
  }

  finish(code: number | null, output = ''): void {
    if (output !== '') this.stdout.emit('data', output)
    this.emit('close', code, null)
  }

  fail(error: Error): void {
    this.emit('error', error)
  }
}

interface SpawnCall {
  command: string
  args: readonly string[]
}

function recordingSpawn(): {
  spawn: SpawnLike
  calls: SpawnCall[]
  children: FakeChild[]
} {
  const calls: SpawnCall[] = []
  const children: FakeChild[] = []
  const spawn: SpawnLike = (command, args) => {
    calls.push({ command, args: [...args] })
    const child = new FakeChild()
    children.push(child)
    return child as unknown as SpawnedProcess
  }
  return { spawn, calls, children }
}

test('non-Linux platforms are a no-op', () => {
  const { spawn, calls } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'darwin', spawn })
  focus.remember()
  focus.raise()
  focus.dispose()
  assert.equal(calls.length, 0)
  assert.ok(focus instanceof NullWindowFocus)
})

test('focus-in records the active window, then raise activates it', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.raise()
  assert.equal(calls.length, 0, 'no remembered window yet')

  focus.remember()
  assert.deepEqual(calls[0], { command: 'xdotool', args: ['getactivewindow'] })
  children[0]?.finish(0, '12345\n')

  focus.raise()
  assert.deepEqual(calls[1], {
    command: 'xdotool',
    args: ['windowactivate', '--sync', '12345'],
  })
  children[1]?.finish(0)
  assert.equal(calls.length, 2)
})

test('rapid raise calls share one in-flight activation', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.remember()
  children[0]?.finish(0, '12345')
  focus.raise()
  focus.raise()
  assert.equal(calls.length, 2, 'the second click does not spawn a second activation')

  children[1]?.finish(0)
  focus.raise()
  assert.equal(calls.length, 3, 'a new raise runs after the first settles')
})

test('a chatty capture is capped and still yields the window id', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.remember()
  children[0]?.finish(0, `12345\n${'x'.repeat(100_000)}`)
  focus.raise()
  assert.deepEqual(calls[1], {
    command: 'xdotool',
    args: ['windowactivate', '--sync', '12345'],
  })
})

test('a failed capture is never retried and leaves raise empty', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.remember()
  children[0]?.fail(new Error('spawn xdotool ENOENT'))
  focus.raise()
  focus.remember()
  assert.equal(calls.length, 1, 'xdotool is not re-spawned after a failure')
})

test('an invalid capture output is treated as unavailable', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.remember()
  children[0]?.finish(0, 'not-a-number\n')
  focus.raise()
  assert.equal(calls.length, 1)
})

test('xdotool activation failure falls back to wmctrl with a hex window id', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.remember()
  children[0]?.finish(0, '12345')
  focus.raise()
  children[1]?.finish(3)
  assert.deepEqual(calls[2], { command: 'wmctrl', args: ['-i', '-a', '0x3039'] })
  children[2]?.finish(0)
  assert.equal(calls.length, 3)
})

test('an xdotool spawn error also falls back to wmctrl', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.remember()
  children[0]?.finish(0, '777')
  focus.raise()
  children[1]?.fail(new Error('ENOENT'))
  assert.deepEqual(calls[2], { command: 'wmctrl', args: ['-i', '-a', '0x309'] })
  assert.equal(calls.length, 3)
})

test('dispose kills an in-flight helper and stops further spawns', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.remember()
  focus.dispose()
  assert.equal(children[0]?.kills, 1)
  children[0]?.finish(0, '12345')

  focus.raise()
  focus.remember()
  assert.equal(calls.length, 1)
})

test('a capture renderer finish after dispose is ignored', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.remember()
  children[0]?.finish(0, '12345')
  focus.dispose()
  focus.raise()
  assert.equal(calls.length, 1)
})

test('wmctrl is not retried after it fails once', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({ platform: 'linux', spawn, env: {} })

  focus.remember()
  children[0]?.finish(0, '12345')
  focus.raise()
  children[1]?.finish(1)
  children[2]?.finish(1)

  focus.raise()
  assert.equal(calls.length, 4, 'xdotool is retried but wmctrl is not')
  assert.equal(calls.filter((call) => call.command === 'wmctrl').length, 1)
})

test('Ghostty presents its own surface through the GTK action', () => {
  const { spawn, calls, children } = recordingSpawn()
  const surface = '0xf62d1ac4ca953a53'
  const focus = createWindowFocus({
    platform: 'linux',
    spawn,
    env: { TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: surface },
  })

  focus.raise()
  assert.deepEqual(calls[0], {
    command: 'gdbus',
    args: [
      'call',
      '--session',
      '--dest',
      'com.mitchellh.ghostty',
      '--object-path',
      '/com/mitchellh/ghostty',
      '--method',
      'org.gtk.Actions.Activate',
      'present-surface',
      `[<uint64 ${surface}>]`,
      '{}',
    ],
  })
  children[0]?.finish(0)
})

test('a failed Ghostty activation falls back to the X11 window', () => {
  const { spawn, calls, children } = recordingSpawn()
  const focus = createWindowFocus({
    platform: 'linux',
    spawn,
    env: { TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '0x1234' },
  })

  focus.remember()
  children[0]?.finish(0, '12345')
  focus.raise()
  children[1]?.finish(1)
  assert.deepEqual(calls[2], {
    command: 'xdotool',
    args: ['windowactivate', '--sync', '12345'],
  })
})

test('an invalid Ghostty surface id is ignored', () => {
  const { spawn, calls } = recordingSpawn()
  const focus = createWindowFocus({
    platform: 'linux',
    spawn,
    env: { TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '$(touch /tmp/pwned)' },
  })

  focus.raise()
  assert.equal(calls.length, 0)
})
