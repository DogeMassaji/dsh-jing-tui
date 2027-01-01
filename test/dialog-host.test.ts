import assert from 'node:assert/strict'
import test from 'node:test'
import {
  type CancelReason,
  type DialogHandlers,
  DialogHost,
  type DialogOutcome,
  type DialogPriority,
  type DialogRequest,
  type DockModalView,
} from '../src/app/dialog-host.js'

function view(id: string): DockModalView {
  return {
    render: () => [id],
    handleInput: () => {},
  }
}

interface TestDialog<T> {
  request: DialogRequest<T>
  handlers: DialogHandlers<T>
  cancels: CancelReason[]
  disposed: number
}

function dialog<T>(
  id: string,
  priority: DialogPriority,
  cancel: (reason: CancelReason) => DialogOutcome<T>,
  options: {
    owner?: object
    sessionId?: string
    dispose?: () => void
    canCancel?: (reason: CancelReason) => boolean
  } = {},
): TestDialog<T> {
  let handlers: DialogHandlers<T> | undefined
  const record: TestDialog<T> = {
    request: {
      id,
      priority,
      ...(options.owner === undefined && options.sessionId === undefined
        ? {}
        : {
            scope: {
              ...(options.owner === undefined ? {} : { owner: options.owner }),
              ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
            },
          }),
      createView: (created) => {
        handlers = created
        return view(id)
      },
      cancel: (reason) => {
        record.cancels.push(reason)
        return cancel(reason)
      },
      dispose: () => {
        record.disposed += 1
        options.dispose?.()
      },
      ...(options.canCancel === undefined ? {} : { canCancel: options.canCancel }),
    } as DialogRequest<T>,
    handlers: undefined as never,
    cancels: [],
    disposed: 0,
  }
  record.handlers = {
    resolve: (value) => handlers?.resolve(value),
    reject: (error) => handlers?.reject(error),
  }
  return record
}

test('dialogs stack by priority with stable order and expose only the top view', async () => {
  const changes: number[] = []
  const host = new DialogHost({ onChange: () => changes.push(host.size) })
  const picker = dialog<string>('picker', 'picker', () => ({ ok: true, value: 'cancelled' }))
  const question = dialog<string>('question', 'question', () => ({ ok: true, value: 'cancelled' }))
  const approval = dialog<string>('approval', 'approval', () => ({ ok: true, value: 'cancelled' }))
  const picker2 = dialog<string>('picker2', 'picker', () => ({ ok: true, value: 'cancelled' }))

  const p1 = host.open(picker.request)
  assert.equal(host.top?.request.id, 'picker')
  const p2 = host.open(picker2.request)
  assert.equal(host.top?.request.id, 'picker2', 'same priority keeps insertion order')
  const pApproval = host.open(approval.request)
  assert.equal(host.top?.request.id, 'approval')
  const pQuestion = host.open(question.request)
  assert.equal(host.top?.request.id, 'approval', 'approval stays above question')
  assert.equal(host.size, 4)
  assert.deepEqual(changes, [1, 2, 3, 4])

  approval.handlers.resolve('allowed')
  assert.equal(await pApproval, 'allowed')
  assert.equal(host.top?.request.id, 'question')
  picker.handlers.resolve('first')
  picker2.handlers.resolve('second')
  assert.equal(await p1, 'first')
  assert.equal(await p2, 'second')
  assert.equal(host.size, 1)
  assert.equal(host.top?.request.id, 'question')
  host.closeAll('shutdown')
  await pQuestion
})

test('resolve and reject are idempotent and remove the entry and dispose once', async () => {
  const changes: number[] = []
  const host = new DialogHost({ onChange: () => changes.push(host.size) })
  const first = dialog<string>('first', 'picker', () => ({ ok: true, value: 'cancelled' }))
  const pending = host.open(first.request)
  first.handlers.resolve('done')
  first.handlers.resolve('again')
  first.handlers.reject(new Error('late'))
  assert.equal(await pending, 'done')
  assert.equal(first.disposed, 1)
  assert.equal(host.size, 0)
  assert.deepEqual(changes, [1, 0])

  const second = dialog<string>('second', 'picker', () => ({ ok: true, value: 'cancelled' }))
  const rejected = host.open(second.request)
  second.handlers.reject(new Error('failed'))
  second.handlers.reject(new Error('again'))
  await assert.rejects(rejected, /failed/u)
  assert.equal(second.disposed, 1)
  assert.equal(host.size, 0)
})

test('external cancel uses the request outcome and always settles', async () => {
  const changes: number[] = []
  const host = new DialogHost({ onChange: () => changes.push(host.size) })
  const cancelled = dialog<string>('choice', 'picker', (reason) => ({ ok: true, value: `cancelled:${reason}` }), {
    sessionId: 'session-a',
  })
  const pending = host.open(cancelled.request)
  assert.equal(host.cancelTop('ctrl-c'), true)
  assert.deepEqual(cancelled.cancels, ['ctrl-c'])
  assert.equal(await pending, 'cancelled:ctrl-c')
  assert.equal(cancelled.disposed, 1)
  assert.equal(host.size, 0)
  assert.equal(host.cancelTop('ctrl-c'), false)

  const failing = dialog<string>('ask', 'question', () => {
    throw new Error('cancel failed')
  })
  const rejected = host.open(failing.request)
  assert.equal(host.cancelTop('shutdown'), true)
  await assert.rejects(rejected, /cancel failed/u)
  assert.equal(failing.disposed, 1)
  assert.equal(host.size, 0)
  assert.deepEqual(changes, [1, 0, 1, 0])
})

test('closeOwner, closeSession and closeAll cancel matching entries top-down once', async () => {
  const host = new DialogHost()
  const ownerA = {}
  const ownerB = {}
  const a1 = dialog<string>('a1', 'picker', (reason) => ({ ok: true, value: `${reason}:a1` }), { owner: ownerA })
  const b1 = dialog<string>('b1', 'picker', (reason) => ({ ok: true, value: `${reason}:b1` }), {
    owner: ownerB,
    sessionId: 's1',
  })
  const a2 = dialog<string>('a2', 'approval', (reason) => ({ ok: true, value: `${reason}:a2` }), { owner: ownerA })
  const s2 = dialog<string>('s2', 'question', (reason) => ({ ok: true, value: `${reason}:s2` }), {
    owner: ownerB,
    sessionId: 's2',
  })
  const pa1 = host.open(a1.request)
  const pb1 = host.open(b1.request)
  const pa2 = host.open(a2.request)
  const ps2 = host.open(s2.request)

  assert.equal(host.closeOwner(ownerA, 'scope'), 2)
  assert.equal(await pa1, 'scope:a1')
  assert.equal(await pa2, 'scope:a2')
  assert.deepEqual(a1.cancels, ['scope'])
  assert.deepEqual(a2.cancels, ['scope'])
  assert.equal(host.size, 2)

  assert.equal(host.closeSession('s2', 'session-switch'), 1)
  assert.equal(await ps2, 'session-switch:s2')

  assert.equal(host.closeAll('shutdown'), 1)
  assert.equal(await pb1, 'shutdown:b1')
  assert.equal(host.size, 0)
  assert.equal(a1.disposed + a2.disposed + b1.disposed + s2.disposed, 4)
})

test('canCancel refuses top and scoped closes until the guard allows cancellation', async () => {
  const changes: number[] = []
  const host = new DialogHost({ onChange: () => changes.push(host.size) })
  const ownerA = {}
  const ownerB = {}
  let cancellable = false
  const guarded = dialog<string>('guarded', 'picker', (reason) => ({ ok: true, value: `guarded:${reason}` }), {
    owner: ownerA,
    sessionId: 'shared',
    canCancel: () => cancellable,
  })
  const other = dialog<string>('other', 'picker', (reason) => ({ ok: true, value: `other:${reason}` }), {
    owner: ownerA,
  })
  const session = dialog<string>('session', 'picker', (reason) => ({ ok: true, value: `session:${reason}` }), {
    owner: ownerB,
    sessionId: 'shared',
  })
  const last = dialog<string>('last', 'picker', (reason) => ({ ok: true, value: `last:${reason}` }), {
    owner: ownerB,
  })

  const pOther = host.open(other.request)
  const pGuarded = host.open(guarded.request)
  assert.equal(host.top?.request.id, 'guarded')
  assert.deepEqual(changes, [1, 2])
  let guardedSettled = false
  void pGuarded.then(() => {
    guardedSettled = true
  })
  await Promise.resolve()

  assert.equal(host.cancelTop('escape'), false)
  assert.deepEqual(guarded.cancels, [])
  assert.equal(guarded.disposed, 0)
  assert.equal(host.size, 2)
  assert.equal(host.top?.request.id, 'guarded')
  assert.deepEqual(changes, [1, 2])
  await Promise.resolve()
  assert.equal(guardedSettled, false)

  assert.equal(host.closeOwner(ownerA, 'scope'), 1)
  assert.equal(await pOther, 'other:scope')
  assert.deepEqual(other.cancels, ['scope'])
  assert.equal(other.disposed, 1)
  assert.deepEqual(guarded.cancels, [])
  assert.equal(guarded.disposed, 0)
  assert.equal(host.size, 1)
  assert.equal(host.top?.request.id, 'guarded')
  assert.deepEqual(changes, [1, 2, 1])
  await Promise.resolve()
  assert.equal(guardedSettled, false)

  const pSession = host.open(session.request)
  assert.equal(host.top?.request.id, 'session')
  assert.equal(host.closeSession('shared', 'session-switch'), 1)
  assert.equal(await pSession, 'session:session-switch')
  assert.deepEqual(session.cancels, ['session-switch'])
  assert.equal(session.disposed, 1)
  assert.deepEqual(guarded.cancels, [])
  assert.equal(guarded.disposed, 0)
  assert.equal(host.size, 1)
  assert.equal(host.top?.request.id, 'guarded')
  assert.deepEqual(changes, [1, 2, 1, 2, 1])
  await Promise.resolve()
  assert.equal(guardedSettled, false)

  const pLast = host.open(last.request)
  assert.equal(host.top?.request.id, 'last')
  assert.equal(host.closeAll('shutdown'), 1)
  assert.equal(await pLast, 'last:shutdown')
  assert.deepEqual(last.cancels, ['shutdown'])
  assert.equal(last.disposed, 1)
  assert.deepEqual(guarded.cancels, [])
  assert.equal(guarded.disposed, 0)
  assert.equal(host.size, 1)
  assert.equal(host.top?.request.id, 'guarded')
  assert.deepEqual(changes, [1, 2, 1, 2, 1, 2, 1])
  await Promise.resolve()
  assert.equal(guardedSettled, false)

  cancellable = true
  assert.equal(host.cancelTop('ctrl-c'), true)
  assert.equal(await pGuarded, 'guarded:ctrl-c')
  assert.deepEqual(guarded.cancels, ['ctrl-c'])
  assert.equal(guarded.disposed, 1)
  assert.equal(host.size, 0)
  assert.deepEqual(changes, [1, 2, 1, 2, 1, 2, 1, 0])
})

test('closeSession rejects with a cancel error when the request asks to abort', async () => {
  const host = new DialogHost()
  const abort = new Error('ASK_ABORTED')
  const question = dialog<string>('question', 'question', () => ({ ok: false, error: abort }), {
    sessionId: 'session-a',
  })
  const pending = host.open(question.request)
  assert.equal(host.closeSession('session-a', 'session-switch'), 1)
  await assert.rejects(pending, (error: unknown) => error === abort)
  assert.equal(host.size, 0)
})

test('a view that settles synchronously during createView never enters the stack', async () => {
  const changes: number[] = []
  const host = new DialogHost({ onChange: () => changes.push(host.size) })
  let disposed = 0
  const request: DialogRequest<string> = {
    id: 'sync',
    priority: 'picker',
    createView: (handlers) => {
      handlers.resolve('immediate')
      return view('sync')
    },
    cancel: () => ({ ok: true, value: 'cancelled' }),
    dispose: () => {
      disposed += 1
    },
  }
  assert.equal(await host.open(request), 'immediate')
  assert.equal(host.size, 0)
  assert.deepEqual(changes, [])
  assert.equal(disposed, 1)
})

test('a view that throws during creation still disposes the request and rejects with the original error', async () => {
  const host = new DialogHost()
  const original = new Error('view failed')
  let disposed = 0
  const request: DialogRequest<string> = {
    id: 'throws',
    priority: 'picker',
    createView: () => {
      throw original
    },
    cancel: () => ({ ok: true, value: 'cancelled' }),
    dispose: () => {
      disposed += 1
      throw new Error('dispose failed')
    },
  }
  await assert.rejects(host.open(request), (error: unknown) => error === original)
  assert.equal(disposed, 1)
  assert.equal(host.size, 0)
})
