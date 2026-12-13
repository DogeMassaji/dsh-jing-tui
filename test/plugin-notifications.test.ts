import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { NotificationHandle, NotificationRequest, Notifier } from '../src/dsh/notifier.js'
import { TerminalFocusTracker } from '../src/dsh/focus-tracker.js'
import {
  DesktopNotifications,
  installNotificationEvents,
} from '../src/dsh/notifications.js'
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

class Handle implements NotificationHandle {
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
    this.closes += 1
    this.done = true
    this.settle(undefined)
  }

  click(action = 'default'): void {
    if (this.done) return
    this.done = true
    this.settle(action)
  }
}

class Notifier implements Notifier {
  readonly requests: NotificationRequest[] = []
  readonly handles: Handle[] = []

  notify(request: NotificationRequest): NotificationHandle {
    this.requests.push(request)
    const handle = new Handle()
    this.handles.push(handle)
    return handle
  }

  dispose(): void {}
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

test('session events reach the controller and a click switches the app session', async () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const focus = new TerminalFocusTracker(terminal)
  focus.start(() => {}, () => {})
  terminal.input('\u001b[O')

  const notifier = new Notifier()
  const switched: string[] = []
  const notifications = new DesktopNotifications({
    focus,
    notifier,
    i18n: new I18n(en),
    titleOf: () => undefined,
    currentSessionId: () => 'current',
    switchTo: (id) => switched.push(id),
    raiseWindow: () => {},
    notifyWhenFocusUnknown: () => false,
    isQuitting: () => false,
  })
  const { ctx, handlers } = recordingContext()
  installNotificationEvents(ctx, notifications)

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
  notifications.dispose()
})

test('a focused terminal swallows the notification at the wiring layer too', () => {
  resetFixtureSeq()
  const terminal = new FakeTerminal()
  const focus = new TerminalFocusTracker(terminal)
  focus.start(() => {}, () => {})
  terminal.input('\u001b[I')

  const notifier = new Notifier()
  const notifications = new DesktopNotifications({
    focus,
    notifier,
    i18n: new I18n(en),
    titleOf: () => undefined,
    currentSessionId: () => 'current',
    switchTo: () => {},
    raiseWindow: () => {},
    notifyWhenFocusUnknown: () => false,
    isQuitting: () => false,
  })
  const { ctx, handlers } = recordingContext()
  installNotificationEvents(ctx, notifications)

  const session = { id: 's1', header: {} }
  fire(handlers, 'session/event', session, turnStart())
  fire(handlers, 'session/event', session, turnEnd('completed'))
  assert.equal(notifier.requests.length, 0)
  notifications.dispose()
})
