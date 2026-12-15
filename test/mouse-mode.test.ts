import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultCopyButtonMode } from '../src/ui/mouse-mode.js'
import { COPY_HOVER_KEEP_MS } from '../src/ui/transcript-view.js'

test('copy buttons default to hover except in multiplexers without pointer motion', () => {
  assert.equal(defaultCopyButtonMode({ TERM: 'xterm-256color' }), 'hover')
  assert.equal(defaultCopyButtonMode({ TERM: 'xterm-256color', TMUX: '/tmp/tmux' }), 'always')
  assert.equal(defaultCopyButtonMode({ TERM: 'xterm-256color', ZELLIJ: '0' }), 'always')
  assert.equal(defaultCopyButtonMode({ TERM: 'xterm-256color', STY: '1.pts' }), 'always')
  assert.equal(defaultCopyButtonMode({ TERM: 'tmux-256color' }), 'always')
  assert.equal(defaultCopyButtonMode({ TERM: 'screen-256color' }), 'always')
})

test('hover copy linger defaults to two seconds', () => {
  assert.equal(COPY_HOVER_KEEP_MS, 2_000)
})
