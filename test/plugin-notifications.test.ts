import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { NotificationHandle, NotificationRequest, Notifier } from '../src/dsh/notifier.js'
import { TerminalFocusTracker } from '../src/dsh/focus-tracker.js'
import { installDesktopNotifications } from '../src/plugin.js'
import type { WindowFocus } from '../src/dsh/window-focus.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { FakeTerminal } from './fake-terminal.js'
import { event, resetFixtureSeq, turnEnd, turnStart } from './fixtures/events.js'

type Handler = (...args: never[]) => void

function recordingContext(): { ctx: Context; handlers: Map<string, Handler[]> } {
  const handlers = new Map<string, Handler[]>()
  const ctx = {
    get: () => undefined,
    on: (name: string, handler: Handler) => {
      const list = handlers.get(name) ?? []
      list.push(handler)
      handlers.set(name, list)
      return () => {}
    },
  } as unknown as Context
  return { ctx, handlers }
}

function fire(handlers: Map<string, Handler[]>, name: string, ...args: unknown[]): void {
  const handler = handlers.get(name)?.[0]
  assert.ok(handler !== undefined, `missing ${name} listener`)
  ;(handler as unknown as (...values: unknown[]) => void)(...args)
}

class FakeHandle implements NotificationHandle {
  closes = 0
  private done = false
  private readonly settle: (action: string | undefined) => void
  readonly result: Promise<string | undefined>

  constructor() {
    let settle: (action: string | undefined) => void = () => {}
    this.result = new Promise<string | undefined>((resolve) => {
      settle = resolve
    })
    this.settle = settle
  }

  close(): void {
    if (this.done) return
    this.done = true
    this.closes += 1
    this.settle(undefined)
  }

  click(action = 'default'): void {
    if (this.done) return
    this.done = true
    this.settle(action)
  }
}

class FakeNotifier implements Notifier {
  readonly requests: NotificationRequest[] = []
  readonly handles: FakeHandle[] = []

  notify(request: NotificationRequest): NotificationHandle {
    this.requests.push(request)
    const handle = new FakeHandle()
    this.handles.push(handle)
    return handle
  }

  dispose(): void {}
}

class FakeWindowFocus implements WindowFocus {
  remembers = 0
  raises = 0
  disposals = 0

  remember(): void {
    this.remembers += 1
  }

  raise(): void {
    this.raises += 1
  }

  dispose(): void {
    this.disposals += 1
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function harness(options: { quitting?: () => boolean; enabled?: boolean } = {}): {
  handlers: Map<string, Handler[]>
  notifier: FakeNotifier
  windowFocus: FakeWindowFocus
  switched: string[]
  installed: ReturnType<typeof installDesktopNotifications>
} {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const focus = new TerminalFocusTracker(terminal)
  focus.start(() => {}, () => {})
  terminal.input('\u001b[O')

  const notifier = new FakeNotifier()
  const windowFocus = new FakeWindowFocus()
  const switched: string[] = []
  const { ctx, handlers } = recordingContext()
  const installed = installDesktopNotifications({
    ctx,
    focus,
    i18n: new I18n(en),
    notifier,
    windowFocus,
    titleOf: () => undefined,
    currentSessionId: () => 'current',
    switchTo: (id) => switched.push(id),
    desktopNotifications: () => options.enabled ?? true,
    isQuitting: options.quitting ?? (() => false),
  })
  return { handlers, notifier, windowFocus, switched, installed }
}

test('the production wiring records the window at startup and switches on click', async () => {
  const { handlers, notifier, windowFocus, switched, installed } = harness()
  assert.equal(windowFocus.remembers, 1, 'startup capture does not wait for focus-in')

  const session = { id: 's1', header: {} }
  fire(handlers, 'session/event', session, event('session/title', { title: 'Fix login' }))
  fire(handlers, 'session/event', session, turnStart())
  fire(handlers, 'session/event', session, turnEnd('completed'))

  assert.equal(notifier.requests.length, 1)
  assert.deepEqual(notifier.requests[0], {
    sessionId: 's1',
    summary: 'Fix login',
    body: 'Turn completed',
  })

  notifier.handles[0]?.click()
  await tick()
  assert.deepEqual(switched, ['s1'])
  assert.equal(windowFocus.raises, 1)

  installed.dispose()
  assert.equal(windowFocus.disposals, 1)
})

test('the wiring stays silent while the terminal is focused', () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const focus = new TerminalFocusTracker(terminal)
  focus.start(() => {}, () => {})
  terminal.input('\u001b[I')

  const notifier = new FakeNotifier()
  const { ctx, handlers } = recordingContext()
  const installed = installDesktopNotifications({
    ctx,
    focus,
    i18n: new I18n(en),
    notifier,
    windowFocus: new FakeWindowFocus(),
    titleOf: () => undefined,
    currentSessionId: () => 'current',
    switchTo: () => {},
    desktopNotifications: () => true,
    isQuitting: () => false,
  })

  const session = { id: 's1', header: {} }
  fire(handlers, 'session/event', session, turnStart())
  fire(handlers, 'session/event', session, turnEnd('completed'))
  assert.equal(notifier.requests.length, 0)
  installed.dispose()
})

test('a turn settled while quitting never reaches the notifier', () => {
  const { handlers, notifier, installed } = harness({ quitting: () => true })
  const session = { id: 's1', header: {} }
  fire(handlers, 'session/event', session, turnStart())
  fire(handlers, 'session/event', session, turnEnd('completed'))
  assert.equal(notifier.requests.length, 0)
  installed.dispose()
})

test('dispose closes active notifications and the window helper', () => {
  const { handlers, notifier, windowFocus, installed } = harness()
  const first = { id: 's1', header: {} }
  const second = { id: 's2', header: {} }
  for (const session of [first, second]) {
    fire(handlers, 'session/event', session, turnStart())
    fire(handlers, 'session/event', session, turnEnd('completed'))
  }
  assert.equal(notifier.handles.length, 2)

  installed.dispose()
  assert.deepEqual(notifier.handles.map((handle) => handle.closes), [1, 1])
  assert.equal(windowFocus.disposals, 1)
})

test('the settings master switch silences the notifier even when unfocused', () => {
  const { handlers, notifier, installed } = harness({ enabled: false })
  const session = { id: 's1', header: {} }
  fire(handlers, 'session/event', session, turnStart())
  fire(handlers, 'session/event', session, turnEnd('completed'))
  assert.equal(notifier.requests.length, 0)
  installed.dispose()
})
