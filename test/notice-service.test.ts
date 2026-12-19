import assert from 'node:assert/strict'
import test from 'node:test'
import { NoticeService, type NoticeSink } from '../src/app/notice-service.js'

test('notice service forwards levels, keys, params and output to its sink', () => {
  const notices: Array<{ level: string; key: string; params?: Readonly<Record<string, string | number>> }> = []
  const outputs: string[] = []
  const sink: NoticeSink = {
    notice: (level, messageKey, params) => {
      notices.push({ level, key: messageKey, ...(params === undefined ? {} : { params }) })
    },
    output: (text) => {
      outputs.push(text)
    },
  }
  const service = new NoticeService(sink)
  service.info('notice.a')
  service.warn('notice.b', { reason: 'x' })
  service.error('notice.c', { count: 2 })
  service.notice('warn', 'notice.d', { path: '/tmp' })
  service.output('command output')

  assert.deepEqual(notices, [
    { level: 'info', key: 'notice.a' },
    { level: 'warn', key: 'notice.b', params: { reason: 'x' } },
    { level: 'error', key: 'notice.c', params: { count: 2 } },
    { level: 'warn', key: 'notice.d', params: { path: '/tmp' } },
  ])
  assert.deepEqual(outputs, ['command output'])
})

test('a throwing notice sink never breaks the caller', () => {
  const service = new NoticeService({
    notice: () => {
      throw new Error('render failed')
    },
    output: () => {
      throw new Error('output failed')
    },
  })
  assert.doesNotThrow(() => service.info('notice.a'))
  assert.doesNotThrow(() => service.warn('notice.b', { reason: 'x' }))
  assert.doesNotThrow(() => service.error('notice.c'))
  assert.doesNotThrow(() => service.notice('info', 'notice.d'))
  assert.doesNotThrow(() => service.output('text'))
})
