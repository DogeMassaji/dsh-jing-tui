import assert from 'node:assert/strict'
import test from 'node:test'
import { I18n } from '../src/i18n/index.js'
import { en } from '../src/i18n/en.js'

test('renders English messages and interpolates parameters', () => {
  const i18n = new I18n(en)
  assert.equal(i18n.t('status.running', { time: '00:03' }), '● running 00:03')
  assert.equal(i18n.t('modal.resume.turns', { count: 4 }), '4 turns')
  assert.equal(i18n.t('transcript.thinkingCollapsed'), 'Thinking...')
})

test('swaps catalogs without changing call sites', () => {
  const i18n = new I18n(en)
  i18n.setCatalog({ ...en, 'status.idle': '○ 待机' })
  assert.equal(i18n.t('status.idle'), '○ 待机')
  assert.equal(i18n.t('status.running', { time: '00:01' }), '● running 00:01')
})

test('unknown keys remain visible instead of throwing', () => {
  const i18n = new I18n(en)
  assert.equal(i18n.t('missing.key'), 'missing.key')
})

test('english catalog contains the full v0.1.0-dev.1 UI surface', () => {
  const required = [
    'status.running',
    'status.context',
    'status.modelPending',
    'hint.send',
    'transcript.thinkingCollapsed',
    'tool.failed',
    'modal.approval.allowOnce',
    'modal.question.customHint',
    'modal.resume.empty',
    'modal.resume.search',
    'modal.resume.scope.all',
    'modal.model.title',
    'modal.model.unavailable',
    'command.model.description',
    'command.rename.description',
    'command.preset.description',
    'command.preset.locked',
    'command.preset.selected',
    'command.preset.unavailable',
    'completion.file.unavailable',
    'notice.badEvent',
    'error.startup',
  ]
  for (const key of required) assert.ok(key in en, `missing ${key}`)
})
