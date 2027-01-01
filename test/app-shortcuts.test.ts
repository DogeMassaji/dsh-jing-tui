import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SessionStatusStore } from '../src/adapters/dsh/session-status.js'
import { DefaultsStore } from '../src/adapters/platform/preferences.js'
import { EXIT_CONFIRM_MS } from '../src/app/tui-app.js'
import { compactionEnd, compactionStart, resetFixtureSeq, turnEnd, turnStart, userMessage } from './fixtures/events.js'
import { tick } from './harness/app-harness.js'
import { createAppHarness } from './harness/app-harness.js'
import { FakeScheduler } from './fake-scheduler.js'

test('esc cancels an idle compaction and the row keeps the interrupt hint', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const h = createAppHarness({ columns: 120, rows: 40, app: { scheduler, startupHintMs: 0 } })
  await h.start()
  scheduler.advance(1)
  const agent = await h.live()
  agent.emitSession(compactionStart('c1'))
  await tick()
  h.render()
  assert.match(h.screen(), /Compacting context….*esc interrupt/u)

  h.input('\u001b')
  await tick()
  assert.equal(agent.cancels.length, 1)
  assert.deepEqual(agent.cancels[0], { cause: { kind: 'user' }, options: { keepInbox: true } })
  assert.match(h.screen(), /Compacting context….*esc interrupt/u)

  agent.emitSession(compactionEnd('c1', 'cancelled'))
  await tick()
  h.render()
  assert.match(h.screen(), /ctrl\+c clear · ctrl\+d quit/u)
  assert.doesNotMatch(h.screen(), /Working…|Compacting context/u)
  assert.equal(h.app.isRunning(), false)
  await h.quit(0)
})

test('ctrl+c clears a running draft without interrupting the agent', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  let exitCode: number | undefined
  const h = createAppHarness({
    columns: 120,
    rows: 40,
    app: { scheduler, startupHintMs: 0 },
    onExit: (code) => {
      exitCode = code
    },
  })
  await h.start()
  const agent = await h.live()
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()
  h.input('draft')
  h.render()
  assert.match(h.screen(), /Working….*esc interrupt/u)

  h.input('\u0003')
  await tick()
  h.render()
  assert.equal(agent.cancels.length, 0)
  assert.equal(h.app.editorText, '')
  assert.equal(exitCode, undefined)
  assert.match(h.screen(), /Working….*esc interrupt/u)
  await h.quit(0)
})

test('ctrl+c on an empty running prompt arms b, resets on timeout or other keys, and exits on the second press', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  let exitCode: number | undefined
  const h = createAppHarness({
    columns: 120,
    rows: 40,
    app: { scheduler, startupHintMs: 0 },
    onExit: (code) => {
      exitCode = code
    },
  })
  await h.start()
  const agent = await h.live()
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()

  h.input('\u0003')
  await tick()
  h.render()
  assert.equal(exitCode, undefined)
  assert.match(h.screen(), /agent working · press ctrl\+c again to quit/u)

  scheduler.advance(EXIT_CONFIRM_MS - 1)
  h.render()
  assert.match(h.screen(), /agent working · press ctrl\+c again to quit/u)
  scheduler.advance(1)
  h.render()
  assert.doesNotMatch(h.screen(), /agent working · press ctrl\+c again to quit/u)
  assert.match(h.screen(), /Working….*esc interrupt/u)

  h.input('\u0003')
  h.input('x')
  await tick()
  h.render()
  assert.equal(exitCode, undefined)
  assert.equal(h.app.editorText, 'x')
  assert.doesNotMatch(h.screen(), /agent working · press ctrl\+c again to quit/u)

  h.input('\u0003')
  await tick()
  assert.equal(h.app.editorText, '')
  h.input('\u0003')
  await tick()
  scheduler.advance(500)
  h.input('\u0003')
  await tick()
  await tick()
  assert.equal(exitCode, 0)
})

test('ctrl+d needs two presses with input, resets on timeout or other keys, and exits once when idle', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  let exitCode: number | undefined
  const h = createAppHarness({
    columns: 120,
    rows: 40,
    app: { scheduler, startupHintMs: 0 },
    onExit: (code) => {
      exitCode = code
    },
  })
  await h.start()
  h.input('zebra')
  h.render()
  h.input('\u0004')
  await tick()
  h.render()
  assert.equal(exitCode, undefined)
  assert.equal(h.app.editorText, 'zebra')
  assert.match(h.screen(), /input present · press ctrl\+d again to quit/u)

  scheduler.advance(EXIT_CONFIRM_MS)
  h.render()
  assert.doesNotMatch(h.screen(), /input present · press ctrl\+d again to quit/u)
  assert.equal(h.app.editorText, 'zebra')

  h.input('\u0004')
  await tick()
  h.render()
  assert.match(h.screen(), /input present · press ctrl\+d again to quit/u)
  h.input('q')
  await tick()
  h.render()
  assert.equal(h.app.editorText, 'zebraq')
  assert.doesNotMatch(h.screen(), /input present · press ctrl\+d again to quit/u)

  h.input('\u0004')
  await tick()
  h.render()
  assert.match(h.screen(), /input present · press ctrl\+d again to quit/u)
  scheduler.advance(500)
  h.input('\u0004')
  await tick()
  await tick()
  assert.equal(exitCode, 0)

  let idleExit: number | undefined
  const idle = createAppHarness({
    columns: 120,
    rows: 40,
    app: { scheduler: new FakeScheduler(10_000), startupHintMs: 0 },
    onExit: (code) => {
      idleExit = code
    },
  })
  await idle.start()
  idle.input('\u0004')
  await tick()
  await tick()
  assert.equal(idleExit, 0)
})

test('an agent working in another workspace arms both exit keys, while background jobs do not', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const status = new SessionStatusStore()
  let exitCode: number | undefined
  const h = createAppHarness({
    columns: 120,
    rows: 40,
    services: { sessionStatus: status },
    app: { scheduler, startupHintMs: 0 },
    onExit: (code) => {
      exitCode = code
    },
  })
  await h.start()
  status.set('other-session', 'running')
  await tick()
  h.render()

  h.input('\u0003')
  await tick()
  h.render()
  assert.equal(exitCode, undefined)
  assert.match(h.screen(), /agent working · press ctrl\+c again to quit/u)
  h.input('x')
  await tick()
  h.render()
  assert.equal(h.app.editorText, 'x')
  h.input('\u0003')
  await tick()
  assert.equal(h.app.editorText, '')

  h.input('\u0004')
  await tick()
  h.render()
  assert.equal(exitCode, undefined)
  assert.match(h.screen(), /agent working · press ctrl\+d again to quit/u)
  scheduler.advance(500)
  h.input('\u0004')
  await tick()
  await tick()
  assert.equal(exitCode, 0)

  let jobsExit: number | undefined
  const jobs = createAppHarness({
    columns: 120,
    rows: 40,
    services: { jobs: { list: () => [{ id: 'bash-1', label: 'job', status: 'running' }] } },
    app: { scheduler: new FakeScheduler(10_000), startupHintMs: 0 },
    onExit: (code) => {
      jobsExit = code
    },
  })
  await jobs.start()
  await tick()
  jobs.render()
  jobs.input('\u0004')
  await tick()
  await tick()
  assert.equal(jobsExit, 0)
})

test('unread settled sessions do not arm the exit confirmation', async () => {
  for (const [state, key] of [
    ['completed', '\u0004'],
    ['failed', '\u0003'],
  ] as const) {
    resetFixtureSeq()
    const scheduler = new FakeScheduler(10_000)
    const status = new SessionStatusStore()
    let exitCode: number | undefined
    const h = createAppHarness({
      columns: 120,
      rows: 40,
      services: { sessionStatus: status },
      app: { scheduler, startupHintMs: 0 },
      onExit: (code) => {
        exitCode = code
      },
    })
    await h.start()
    status.set('other-session', state)
    await tick()
    h.render()

    h.input(key)
    await tick()
    await tick()
    assert.equal(exitCode, 0, `${state} unread must not arm the exit confirmation`)
    assert.doesNotMatch(h.screen(), /agent working/u)
  }
})

test('a running subagent status does not arm the exit confirmation as another top-level session', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const status = new SessionStatusStore()
  let exitCode: number | undefined
  const h = createAppHarness({
    columns: 120,
    rows: 40,
    services: { sessionStatus: status },
    app: { scheduler, startupHintMs: 0 },
    onExit: (code) => {
      exitCode = code
    },
  })
  await h.start()
  status.observe('child', { origin: 'subagent' })
  status.set('child', 'running')
  await tick()
  h.render()

  h.input('\u0004')
  await tick()
  await tick()
  assert.equal(exitCode, 0)
  assert.doesNotMatch(h.screen(), /agent working/u)
})

test('esc interrupt clears a pending idle double-esc timestamp', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const h = createAppHarness({ columns: 120, rows: 40, app: { scheduler, startupHintMs: 0 } })
  await h.start()
  scheduler.advance(1)
  const agent = await h.live()

  h.input('\u001b')
  await tick()
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()
  h.input('\u001b')
  await tick()
  assert.equal(agent.cancels.length, 1)

  agent.emitSession(turnEnd('aborted', 2_000))
  agent.emitStatus('idle')
  await tick()
  h.input('\u001b')
  await tick()
  h.render()
  assert.doesNotMatch(h.screen(), /Branch session/u)
  await h.quit(0)
})

test('ctrl+c exits on the second press even if a paste writes input in between', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  let exitCode: number | undefined
  let release!: (value: { kind: 'text'; text: string }) => void
  const gate = new Promise<{ kind: 'text'; text: string }>((resolve) => {
    release = resolve
  })
  const h = createAppHarness({
    columns: 120,
    rows: 40,
    app: { scheduler, startupHintMs: 0, clipboard: { read: () => gate } },
    onExit: (code) => {
      exitCode = code
    },
  })
  await h.start()
  scheduler.advance(1)
  const agent = await h.live()
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()

  h.input('\u0016')
  await tick()
  h.input('\u0003')
  await tick()
  h.render()
  assert.match(h.screen(), /agent working · press ctrl\+c again to quit/u)

  release({ kind: 'text', text: 'late' })
  await tick()
  await tick()
  h.render()
  assert.equal(h.app.editorText, 'late')
  assert.match(h.screen(), /agent working · press ctrl\+c again to quit/u)

  h.input('\u0003')
  await tick()
  await tick()
  assert.equal(exitCode, 0)
})

test('ctrl+d shows both reasons when input exists and an agent is working', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  let exitCode: number | undefined
  const h = createAppHarness({
    columns: 120,
    rows: 40,
    app: { scheduler, startupHintMs: 0 },
    onExit: (code) => {
      exitCode = code
    },
  })
  await h.start()
  scheduler.advance(1)
  const agent = await h.live()
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()
  h.input('draft')
  h.render()

  h.input('\u0004')
  await tick()
  h.render()
  assert.equal(exitCode, undefined)
  assert.equal(h.app.editorText, 'draft')
  assert.match(h.screen(), /input present · agent working · press ctrl\+d again to quit/u)

  scheduler.advance(500)
  h.input('\u0004')
  await tick()
  await tick()
  assert.equal(exitCode, 0)
})

test('esc closes an open autocomplete list before interrupting a running turn', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const h = createAppHarness({ columns: 120, rows: 40, app: { scheduler, startupHintMs: 0 } })
  await h.start()
  scheduler.advance(1)
  const agent = await h.live()
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()

  h.input('/')
  for (let step = 0; step < 8; step += 1) await tick()
  h.render()
  const editor = (h.app as unknown as { editor: { editor: { isShowingAutocomplete(): boolean } } }).editor.editor
  assert.equal(editor.isShowingAutocomplete(), true, 'slash completion is open')
  assert.match(h.screen(), /\/(help|new|resume|model)/u)

  h.input('\u001b')
  await tick()
  h.render()
  assert.equal(editor.isShowingAutocomplete(), false, 'first esc closes the completion list')
  assert.equal(agent.cancels.length, 0, 'closing the list does not interrupt the agent')
  assert.equal(h.app.editorText, '/', 'the typed slash stays in the editor')

  h.input('\u001b')
  await tick()
  assert.equal(agent.cancels.length, 1, 'next esc interrupts the running agent')
  await h.quit(0)
})

test('approval and question dialogs consume esc before interrupting a running turn', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const h = createAppHarness({ columns: 120, rows: 40, app: { scheduler, startupHintMs: 0 } })
  await h.start()
  scheduler.advance(1)
  const agent = await h.live()
  agent.emitStatus('running')
  agent.emitSession(turnStart(1_000))
  await tick()

  const approval = agent.emitApproval({
    agent: agent.asAgent(),
    toolName: 'bash',
    reason: 'run tests',
  } as never)
  await tick()
  h.render()
  assert.match(h.screen(), /Confirmation needed/u)
  h.input('\u001b')
  await tick()
  assert.equal(await approval, 'cancelled')
  assert.equal(agent.cancels.length, 0, 'approval esc does not interrupt the turn')

  const question = agent.emitQuestion({
    agent: agent.asAgent(),
    questions: [{ id: 'q1', question: 'Pick a color', options: [{ label: 'Red' }] }],
  } as never)
  const questionRejected = assert.rejects(
    question as Promise<unknown>,
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  )
  await tick()
  h.render()
  assert.match(h.screen(), /Question/u)
  h.input('\u001b')
  await tick()
  await questionRejected
  assert.equal(agent.cancels.length, 0, 'question esc does not interrupt the turn')

  h.input('\u001b')
  await tick()
  assert.equal(agent.cancels.length, 1, 'esc interrupts once no dialog or list owns it')
  await h.quit(0)
})

test('esc cancels pending interjections in FILO order before interrupting a running agent', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const h = createAppHarness({ columns: 120, rows: 40, app: { scheduler, startupHintMs: 0 } })
  await h.start()
  const agent = await h.live()
  agent.mirrorInbox = true
  agent.emitStatus('running')

  h.input('first pending')
  h.input('\r')
  await h.settle()
  h.input('second pending')
  h.input('\r')
  await h.settle()
  h.render()
  assert.equal(agent.inbox.nextStep.length, 2)
  assert.match(h.screen(), /Interjection · pending · esc undo/u)
  assert.match(h.screen(), /first pending/u)
  assert.match(h.screen(), /second pending/u)

  h.input('\u001b')
  await h.settle()
  h.render()
  assert.equal(agent.inbox.nextStep.length, 1, 'the first esc removes only the newest pending message')
  assert.equal(agent.cancels.length, 0, 'cancelling pending does not interrupt the agent')
  assert.match(h.screen(), /first pending/u)
  assert.doesNotMatch(h.screen(), /second pending/u)

  h.input('\u001b')
  await h.settle()
  h.render()
  assert.equal(agent.inbox.nextStep.length, 0)
  assert.equal(agent.cancels.length, 0, 'cancelling the last pending message still does not interrupt the agent')
  assert.doesNotMatch(h.screen(), /Interjection · pending/u)

  h.input('\u001b')
  await h.settle()
  assert.equal(agent.cancels.length, 1, 'esc interrupts the running agent once pending is empty')
  await h.quit(0)
})

test('esc cancels idle queued pending messages and then restores double-esc branching', async () => {
  resetFixtureSeq()
  const dir = mkdtempSync(join(tmpdir(), 'jing-pending-esc-'))
  try {
    const defaults = new DefaultsStore({ path: join(dir, 'defaults.json') })
    defaults.setSettings({ sendWhileRunning: 'queue' })
    const now = { value: 1_000 }
    const scheduler = new FakeScheduler(10_000)
    const h = createAppHarness({
      columns: 120,
      rows: 40,
      services: { defaults },
      app: { scheduler, startupHintMs: 0, clock: () => now.value },
    })
    await h.start()
    const agent = await h.live()
    agent.emitSession(userMessage('durable question'))
    agent.mirrorInbox = true
    agent.emitStatus('running')

    h.input('queued one')
    h.input('\r')
    await h.settle()
    h.input('queued two')
    h.input('\r')
    await h.settle()
    agent.emitStatus('idle')
    await h.settle()
    h.render()
    assert.equal(agent.inbox.nextTurn.length, 2, 'the agent stopped while its queued messages stayed pending')
    assert.match(h.screen(), /Queued · pending · esc undo/u)
    assert.match(h.screen(), /queued one/u)
    assert.match(h.screen(), /queued two/u)

    now.value = 1_000
    h.input('\u001b')
    await h.settle()
    h.render()
    assert.equal(agent.inbox.nextTurn.length, 1, 'esc removes the newest pending message while the agent is idle')
    assert.equal(agent.cancels.length, 0)
    assert.match(h.screen(), /queued one/u)
    assert.doesNotMatch(h.screen(), /queued two/u)
    assert.doesNotMatch(h.screen(), /Branch session/u)

    now.value = 1_100
    h.input('\u001b')
    await h.settle()
    h.render()
    assert.equal(agent.inbox.nextTurn.length, 0)
    assert.equal(agent.cancels.length, 0)
    assert.doesNotMatch(h.screen(), /Queued · pending/u)
    assert.doesNotMatch(h.screen(), /Branch session/u)

    now.value = 1_200
    h.input('\u001b')
    await h.settle()
    h.render()
    assert.doesNotMatch(
      h.screen(),
      /Branch session/u,
      'a lone esc after pending is cleared only arms the branch gesture',
    )

    now.value = 1_300
    h.input('\u001b')
    await h.settle()
    h.render()
    assert.match(h.screen(), /Branch session/u, 'double esc still opens the branch picker once pending is empty')
    await h.quit(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ctrl+z on the main screen leaves pending submissions alone and the pending row advertises esc undo', async () => {
  resetFixtureSeq()
  const scheduler = new FakeScheduler(10_000)
  const h = createAppHarness({ columns: 120, rows: 40, app: { scheduler, startupHintMs: 0 } })
  await h.start()
  const agent = await h.live()
  agent.mirrorInbox = true
  agent.emitStatus('running')

  h.input('pending stays')
  h.input('\r')
  await h.settle()
  h.render()
  assert.equal(agent.inbox.nextStep.length, 1)
  assert.match(h.screen(), /Interjection · pending · esc undo/u)

  h.input('\u001a')
  await h.settle()
  h.render()
  assert.equal(agent.inbox.nextStep.length, 1, 'ctrl+z no longer removes pending on the main screen')
  assert.equal(agent.cancels.length, 0)
  assert.match(h.screen(), /pending stays/u)
  assert.match(h.screen(), /Interjection · pending · esc undo/u)
  await h.quit(0)
})
