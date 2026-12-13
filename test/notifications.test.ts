import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DesktopNotifications,
  MAX_ACTIVE_NOTIFICATIONS,
  notificationOutcome,
  type DesktopNotificationsOptions,
  type NotificationSessionLike,
} from '../src/dsh/notifications.js'
import type { NotificationHandle, NotificationRequest, Notifier } from '../src/dsh/notifier.js'
import type { SessionEvent } from '../src/dsh/types.js'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'
import { event, resetFixtureSeq, turnEnd, turnStart } from './fixtures/events.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

class FakeHandle implements NotificationHandle {
  closes = 0
  private readonly settle: (action: string | undefined) => void
  readonly result: Promise<string | undefined>
  private done = false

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
  disposals = 0

  notify(request: NotificationRequest): NotificationHandle {
    this.requests.push(request)
    const handle = new FakeHandle()
    this.handles.push(handle)
    return handle
  }

  dispose(): void {
    this.disposals += 1
  }
}

interface Harness {
  notifications: DesktopNotifications
  notifier: FakeNotifier
  focus: { terminalFocused: boolean; focusKnown: boolean }
  switched: string[]
  raises: () => number
  setCurrent: (id: string) => void
  setNotificationsEnabled: (value: boolean) => void
  setQuitting: (value: boolean) => void
}

function setup(overrides: Partial<DesktopNotificationsOptions> = {}): Harness {
  resetFixtureSeq()
  const notifier = new FakeNotifier()
  const focus = { terminalFocused: true, focusKnown: true }
  const switched: string[] = []
  const raised = { count: 0 }
  let current = 'current'
  let enabled = true
  let quitting = false
  const options: DesktopNotificationsOptions = {
    focus,
    notifier,
    i18n: new I18n(en),
    titleOf: () => undefined,
    currentSessionId: () => current,
    switchTo: (id) => switched.push(id),
    raiseWindow: () => {
      raised.count += 1
    },
    desktopNotifications: () => enabled,
    isQuitting: () => quitting,
    ...overrides,
  }
  return {
    notifications: new DesktopNotifications(options),
    notifier,
    focus,
    switched,
    raises: () => raised.count,
    setCurrent: (id) => {
      current = id
    },
    setNotificationsEnabled: (value) => {
      enabled = value
    },
    setQuitting: (value) => {
      quitting = value
    },
  }
}

function session(id = 's1', origin?: 'subagent'): NotificationSessionLike {
  return origin === undefined ? { id } : { id, header: { origin } }
}

function title(text: string): SessionEvent {
  return event('session/title', { title: text })
}

function runTurn(
  notifications: DesktopNotifications,
  options: { id?: string; origin?: 'subagent'; end?: SessionEvent } = {},
): void {
  const target = session(options.id ?? 's1', options.origin)
  notifications.observe(target, turnStart())
  notifications.observe(target, options.end ?? turnEnd('completed'))
}

test('an unfocused top-level turn notifies once with the live title and outcome', () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  const target = session()
  harness.notifications.observe(target, title('Fix login'))
  runTurn(harness.notifications)

  assert.equal(harness.notifier.requests.length, 1)
  assert.deepEqual(harness.notifier.requests[0], {
    sessionId: 's1',
    summary: 'Fix login',
    body: 'Turn completed',
  })
})

test('the title falls back to the title callback and then to the session id', () => {
  const first = setup({ titleOf: (id) => (id === 's1' ? 'Project Alpha' : undefined) })
  first.focus.terminalFocused = false
  runTurn(first.notifications, { id: 's1' })
  assert.equal(first.notifier.requests[0]?.summary, 'Project Alpha')

  const second = setup()
  second.focus.terminalFocused = false
  runTurn(second.notifications, { id: 's2' })
  assert.equal(second.notifier.requests[0]?.summary, 's2')
})

test('a title with control bytes never leaks them into the notification', () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  const target = session()
  harness.notifications.observe(target, title('Red\u0007\nline \u001b[31mnow\u001b[39m'))
  runTurn(harness.notifications)
  assert.equal(harness.notifier.requests[0]?.summary, 'Red  line now')
  assert.doesNotMatch(harness.notifier.requests[0]?.summary ?? '', /[\u0000-\u001f\u007f-\u009f\u001b]/u)
})

test('a focused terminal stays silent', () => {
  const harness = setup()
  expectNoNotification(harness)
})

test('the master switch off suppresses every notification', () => {
  const harness = setup()
  harness.setNotificationsEnabled(false)
  harness.focus.terminalFocused = false
  expectNoNotification(harness)
})

test('unknown focus notifies only when the master switch is on', () => {
  const harness = setup()
  harness.focus.focusKnown = false
  runTurn(harness.notifications)
  assert.equal(harness.notifier.requests.length, 1, 'enabled treats unknown as unfocused')

  const disabled = setup()
  disabled.focus.focusKnown = false
  disabled.setNotificationsEnabled(false)
  expectNoNotification(disabled)
})

test('a closer without a live turn start (seed or resume repair) is silent', () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  harness.notifications.observe(session(), turnEnd('completed'))
  assert.equal(harness.notifier.requests.length, 0)
})

test('a forked turn end and a subagent turn are silent', () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  runTurn(harness.notifications, {
    end: event('turn/end', { turn: 1, reason: { kind: 'forked' } }),
  })
  assert.equal(harness.notifier.requests.length, 0)

  runTurn(harness.notifications, { id: 'sub', origin: 'subagent' })
  assert.equal(harness.notifier.requests.length, 0)
})

test('aborted and interrupted turns read as interrupted; other failures as failed', () => {
  assert.equal(notificationOutcome('completed', 'completed'), 'completed')
  assert.equal(notificationOutcome('failed', 'aborted'), 'interrupted')
  assert.equal(notificationOutcome('failed', 'interrupted'), 'interrupted')
  assert.equal(notificationOutcome('failed', 'error'), 'failed')
  assert.equal(notificationOutcome('failed', 'blocked'), 'failed')
  assert.equal(notificationOutcome('failed', 'max-tokens'), 'failed')
  assert.equal(notificationOutcome('failed', 'future-plugin-kind' as never), 'failed')
  assert.equal(notificationOutcome('failed', undefined), 'failed')
  assert.equal(notificationOutcome(undefined, 'completed'), undefined)

  const harness = setup()
  harness.focus.terminalFocused = false
  runTurn(harness.notifications, { end: turnEnd('aborted') })
  assert.equal(harness.notifier.requests[0]?.body, 'Turn interrupted')
})

test('a second end for the same session does not stack a dead notification', async () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  runTurn(harness.notifications)
  runTurn(harness.notifications)

  assert.equal(harness.notifier.requests.length, 1, 'the live notification stays the only one')
  assert.equal(harness.notifier.handles[0]?.closes, 0, 'it is still clickable')

  harness.notifier.handles[0]?.click()
  await tick()
  runTurn(harness.notifications)
  assert.equal(harness.notifier.requests.length, 2, 'after a click the next turn notifies again')
})

test('a repeated turn/end after one start notifies only once', () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  const target = session()
  harness.notifications.observe(target, turnStart())
  harness.notifications.observe(target, turnEnd('completed'))
  harness.notifications.observe(target, event('turn/end', { turn: 1, reason: { kind: 'error' } }))

  assert.equal(harness.notifier.requests.length, 1)
})

test('a turn settled during quit stays silent', () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  harness.setQuitting(true)
  runTurn(harness.notifications)
  assert.equal(harness.notifier.requests.length, 0)
})

test('at most five notifications stay active, oldest closed first', () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  for (let index = 0; index < MAX_ACTIVE_NOTIFICATIONS + 1; index += 1) {
    runTurn(harness.notifications, { id: `s${index}` })
  }

  assert.equal(harness.notifier.requests.length, MAX_ACTIVE_NOTIFICATIONS + 1)
  assert.equal(harness.notifier.handles[0]?.closes, 1, 'the oldest is closed')
  for (let index = 1; index < harness.notifier.handles.length; index += 1) {
    assert.equal(harness.notifier.handles[index]?.closes, 0)
  }
})

test('clicking a notification for another session switches, then raises the window', async () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  harness.setCurrent('current')
  runTurn(harness.notifications, { id: 's2' })

  harness.notifier.handles[0]?.click()
  await tick()
  assert.deepEqual(harness.switched, ['s2'])
  assert.equal(harness.raises(), 1)
})

test('clicking the current session only raises the window; other actions do nothing', async () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  runTurn(harness.notifications, { id: 'current' })
  harness.notifier.handles[0]?.click()
  await tick()
  assert.deepEqual(harness.switched, [])
  assert.equal(harness.raises(), 1)

  runTurn(harness.notifications, { id: 'current' })
  harness.notifier.handles[1]?.click('other')
  await tick()
  assert.deepEqual(harness.switched, [])
  assert.equal(harness.raises(), 1, 'a non-default action does not raise either')
})

test('a click during quit is ignored', async () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  runTurn(harness.notifications, { id: 's2' })
  harness.setQuitting(true)
  harness.notifier.handles[0]?.click()
  await tick()
  assert.deepEqual(harness.switched, [])
  assert.equal(harness.raises(), 0)
})

test('dispose closes every notification, stops the notifier and ignores later events', () => {
  const harness = setup()
  harness.focus.terminalFocused = false
  runTurn(harness.notifications, { id: 's1' })
  runTurn(harness.notifications, { id: 's2' })

  harness.notifications.dispose()
  assert.equal(harness.notifier.handles[0]?.closes, 1)
  assert.equal(harness.notifier.handles[1]?.closes, 1)
  assert.equal(harness.notifier.disposals, 1)

  runTurn(harness.notifications, { id: 's3' })
  assert.equal(harness.notifier.requests.length, 2)
})

function expectNoNotification(harness: Harness): void {
  runTurn(harness.notifications)
  assert.equal(harness.notifier.requests.length, 0)
}
